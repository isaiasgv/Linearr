"""Network health: is what Linearr built actually what viewers get?

Three checks that used to be done by hand, each with a one-click fix:

- **Plex sync** — every Tunarr channel should be mapped and enabled on the
  Tunarr tuner in Plex Live TV, except the channels the owner never wants there
  (the `plex_sync_excluded_channels` setting).
- **Overlap** — which shows and films air on more than one channel, and how
  much of each channel they take up.
- **Lineups** — channels whose Tunarr lineup is empty, repeats within a day, or
  still points at files Tunarr has lost (the "stale after a rename" symptom),
  with a guarded rebuild from the channel's own schedule.

Like `linearr_mcp`, this module never imports `main`: the app module is handed
to `register()` and helpers are read off it, so there is no import cycle. The
decision logic is in pure functions at the top so it can be tested without
Plex or Tunarr.
"""
from __future__ import annotations

import asyncio
import json
import time
from urllib.parse import quote, urlsplit

import httpx
from fastapi import HTTPException
from pydantic import BaseModel

EXCLUDED_KEY = "plex_sync_excluded_channels"
SNAPSHOT_TTL = 600          # seconds a lineup snapshot is reused
SHORT_LINEUP_HOURS = 24     # a lineup shorter than this repeats within a day
DEDICATED_SHARE = 0.4       # a title filling this much of a channel "lives" there
REBUILD_MIN_RATIO = 0.5     # refuse a rebuild that loses more than half the programs


# ── Pure logic ────────────────────────────────────────────────────────────────

def parse_excluded(raw: str | None) -> list[int]:
    """The stored exclusion list, tolerant of junk (a bad value means "none")."""
    try:
        return sorted({int(n) for n in json.loads(raw or "[]")})
    except (ValueError, TypeError):
        return []


def plan_plex_sync(tunarr: list[dict], guide: dict[str, dict],
                   mapping: dict[str, dict], excluded: set[int]) -> dict:
    """Compare Tunarr's channels with the Plex tuner's channel map.

    `guide` is Plex's view of the Tunarr lineup ({number: {key, title}}) and
    `mapping` is the tuner's current map ({number: {channelKey, enabled}}).
    """
    names = {str(c["number"]): (c.get("name") or "").strip() for c in tunarr}
    wanted = {n for n in names if int(n) not in excluded}
    by_num = lambda ns: sorted(ns, key=int)  # noqa: E731
    issues = {
        "missing": by_num(wanted - set(mapping)),
        "disabled": by_num(n for n in wanted & set(mapping)
                           if str(mapping[n].get("enabled")) != "1"),
        "excluded_but_mapped": by_num(n for n in mapping
                                      if n in names and int(n) in excluded),
        "removed_from_tunarr": by_num(n for n in mapping if n not in names),
        "stale_key": by_num(n for n in wanted & set(mapping) & set(guide)
                            if mapping[n].get("channelKey") != guide[n].get("key")),
        "not_in_guide": by_num(wanted - set(guide)),
        "renamed": by_num(n for n in wanted & set(guide)
                          if names[n] and names[n] not in (guide[n].get("title") or "")),
    }
    return {
        "tunarr_channels": len(names),
        "mapped": len(mapping),
        "expected": len(wanted),
        "excluded": sorted(excluded),
        "issues": {k: [{"number": int(n), "name": names.get(n, "")} for n in v]
                   for k, v in issues.items()},
        "in_sync": not any(issues.values()),
    }


def channelmap_params(numbers: list[str], guide: dict[str, dict]) -> list[tuple[str, str]]:
    """Query parameters for Plex's `PUT …/channelmap` that map exactly `numbers`."""
    params: list[tuple[str, str]] = []
    for n in numbers:
        params += [(f"channelMappingByKey[{n}]", guide[n]["key"]), (f"channelMapping[{n}]", n)]
    params.append(("channelsEnabled", ",".join(numbers)))
    return params


def summarize_channel(channel: dict, programming: dict) -> dict:
    """Boil one Tunarr channel's lineup down to what the checks need."""
    shows: dict[str, int] = {}
    movies: dict[str, int] = {}
    missing = 0
    for entry in (programming.get("programs") or {}).values():
        p = entry.get("program") or entry
        if p.get("state") not in (None, "ok"):
            missing += 1
        if p.get("type") == "episode":
            title = (p.get("show") or {}).get("title") or "Unknown show"
            shows[title] = shows.get(title, 0) + 1
        elif p.get("type") == "movie":
            title = p.get("title") or "Unknown film"
            if p.get("year"):
                title = f"{title} ({p['year']})"
            movies[title] = movies.get(title, 0) + 1
    total = len(programming.get("programs") or {})
    hours = round((channel.get("duration") or 0) / 3_600_000, 1)
    flags = []
    if total == 0:
        flags.append("empty")
    elif hours < SHORT_LINEUP_HOURS:
        flags.append("short")
    if missing:
        flags.append("missing_files")
    return {
        "number": channel["number"], "name": (channel.get("name") or "").strip(),
        "group": channel.get("groupTitle") or "", "programs": total,
        "hours": hours, "missing": missing, "flags": flags,
        "has_schedule": bool(programming.get("schedule")),
        "shows": shows, "movies": movies,
    }


def find_overlaps(channels: list[dict], kind: str = "show",
                  min_channels: int = 2, excluded: set[int] | None = None) -> list[dict]:
    """Titles that air on `min_channels` or more channels, widest spread first.

    `excluded` channels are left out entirely (the owner's private channels
    should not show up in a report meant to be read on a shared screen).
    """
    field = "shows" if kind == "show" else "movies"
    seen: dict[str, list[dict]] = {}
    for ch in channels:
        if excluded and ch["number"] in excluded:
            continue
        pool = sum(ch["shows"].values()) + sum(ch["movies"].values())
        for title, count in ch[field].items():
            share = count / pool if pool else 0
            seen.setdefault(title, []).append({
                "number": ch["number"], "name": ch["name"], "count": count,
                "share": round(share, 3), "dedicated": share >= DEDICATED_SHARE,
            })
    out = []
    for title, where in seen.items():
        if len(where) < min_channels:
            continue
        where.sort(key=lambda w: (-w["share"], w["number"]))
        out.append({"title": title, "kind": kind, "channels": where,
                    "has_home": any(w["dedicated"] for w in where)})
    out.sort(key=lambda o: (-len(o["channels"]), not o["has_home"], o["title"].lower()))
    return out


def lineup_ids(generated: dict) -> list[str]:
    """Program ids of a generated lineup, de-duplicated, in first-seen order."""
    return list(dict.fromkeys(
        item["id"] for item in generated.get("lineup") or []
        if item.get("type") in ("content", "custom") and item.get("id")))


def rebuild_is_safe(old_count: int, new_count: int) -> bool:
    """A rebuild that drops most of a lineup usually means Tunarr is mid-scan."""
    if new_count == 0:
        return False
    return old_count == 0 or new_count >= old_count * REBUILD_MIN_RATIO


# ── Routes ────────────────────────────────────────────────────────────────────

class ExcludedIn(BaseModel):
    channels: list[int]


class PlexSyncFixIn(BaseModel):
    reload_guide: bool = True


def register(app, api) -> None:
    """Attach the network-health routes to `app`. `api` is the main module."""
    snapshot: dict = {"at": 0.0, "channels": []}
    lock = asyncio.Lock()

    def excluded_channels() -> list[int]:
        with api.get_db() as conn:
            row = conn.execute("SELECT value FROM settings WHERE key=?", (EXCLUDED_KEY,)).fetchone()
        return parse_excluded(row["value"] if row else None)

    def plex():
        url, token = api.get_plex_config()
        if not token:
            raise HTTPException(400, "Plex is not connected — add a Plex token in Settings")
        return url, {**api._plex_client_headers(), "X-Plex-Token": token}

    async def tunarr_channels(client: httpx.AsyncClient) -> list[dict]:
        try:
            r = await client.get(f"{api.get_tunarr_url()}/api/channels")
            r.raise_for_status()
        except httpx.HTTPError as e:
            raise HTTPException(502, f"Could not reach Tunarr: {type(e).__name__}")
        return sorted(r.json(), key=lambda c: c["number"])

    async def find_tuner(client: httpx.AsyncClient, url: str, hdrs: dict):
        """The Plex DVR, device and guide lineup that belong to Tunarr."""
        try:
            r = await client.get(f"{url}/livetv/dvrs", headers=hdrs)
            r.raise_for_status()
        except httpx.HTTPError as e:
            raise HTTPException(502, f"Could not reach Plex Live TV: {type(e).__name__}")
        hosts = {urlsplit(u).netloc for u in (api.get_tunarr_url(), api.get_tunarr_public_url()) if u}
        for dvr in r.json().get("MediaContainer", {}).get("Dvr", []) or []:
            for dev in dvr.get("Device", []) or []:
                label = " ".join(str(dev.get(k, "")) for k in ("make", "model", "title", "deviceId")).lower()
                if "tunarr" in label or urlsplit(dev.get("uri", "")).netloc in hosts:
                    lineup = next((ln for ln in dvr.get("Lineup", []) or []
                                   if "tunarr" in (ln.get("title", "") + ln.get("id", "")).lower()), None)
                    if lineup is None and len(dvr.get("Lineup") or []) == 1:
                        lineup = dvr["Lineup"][0]
                    return dvr, dev, lineup
        raise HTTPException(404, "No Tunarr tuner found in Plex Live TV — add Tunarr as a DVR tuner in Plex first")

    async def plex_state(client: httpx.AsyncClient):
        url, hdrs = plex()
        dvr, dev, lineup = await find_tuner(client, url, hdrs)
        guide: dict[str, dict] = {}
        if lineup:
            r = await client.get(f"{url}/livetv/epg/lineupchannels",
                                 params={"lineup": lineup["id"]}, headers=hdrs)
            if r.status_code == 200:
                mc = r.json().get("MediaContainer", {})
                chans = (mc.get("Lineup") or [{}])[0].get("Channel") if mc.get("Lineup") else mc.get("Channel")
                guide = {c["identifier"]: {"key": c.get("key"), "title": c.get("title")}
                         for c in chans or [] if c.get("identifier")}
        mapping = {m["deviceIdentifier"]: m for m in dev.get("ChannelMapping", []) or []
                   if m.get("deviceIdentifier")}
        return url, hdrs, dvr, dev, guide, mapping

    async def report(client: httpx.AsyncClient) -> dict:
        channels = await tunarr_channels(client)
        _, _, _, dev, guide, mapping = await plex_state(client)
        plan = plan_plex_sync(channels, guide, mapping, set(excluded_channels()))
        plan["tuner"] = {"title": dev.get("title") or dev.get("model") or "Tunarr",
                         "status": dev.get("status"), "state": dev.get("state")}
        return plan

    @app.get("/api/network-health/plex-sync")
    async def plex_sync_status():
        """How the Plex Live TV channel map compares with Tunarr's channels."""
        async with httpx.AsyncClient(timeout=30.0) as client:
            return await report(client)

    @app.post("/api/network-health/plex-sync/fix")
    async def plex_sync_fix(body: PlexSyncFixIn):
        """Reload Plex's guide, then map every non-excluded Tunarr channel."""
        async with httpx.AsyncClient(timeout=60.0) as client:
            channels = await tunarr_channels(client)
            wanted = [str(c["number"]) for c in channels]
            url, hdrs, dvr, dev, guide, _ = await plex_state(client)
            if body.reload_guide:
                await api._tunarr_run_task_request(client, api.get_tunarr_url(), "UpdateXmlTvTask", background=False)
                await client.post(f"{url}/livetv/dvrs/{dvr['key']}/reloadGuide", headers=hdrs)
                # Plex reloads in the background; poll until it knows every channel.
                for _ in range(20):
                    await asyncio.sleep(3)
                    _, _, _, dev, guide, _ = await plex_state(client)
                    if set(wanted) <= set(guide):
                        break
            excluded = set(excluded_channels())
            final = [n for n in wanted if int(n) not in excluded and n in guide]
            if not final:
                raise HTTPException(409, "Plex's guide does not list any Tunarr channel yet — try again in a minute")
            query = "&".join(f"{quote(k, safe='')}={quote(v, safe='')}" for k, v in channelmap_params(final, guide))
            r = await client.put(f"{url}/media/grabbers/devices/{dev['key']}/channelmap?{query}", headers=hdrs)
            if r.status_code not in (200, 204):
                raise HTTPException(502, f"Plex rejected the channel map ({r.status_code})")
            result = await report(client)
        api._log_app("plex", f"Synced Plex channel map: {len(final)} channels",
                     metadata={"mapped": len(final), "excluded": sorted(excluded)})
        return result

    @app.get("/api/network-health/excluded")
    def get_excluded():
        return {"channels": excluded_channels()}

    @app.put("/api/network-health/excluded")
    def set_excluded(body: ExcludedIn):
        """Channels that must never be mapped in Plex (e.g. adults-only ones)."""
        clean = sorted({n for n in body.channels if n > 0})
        with api.get_db() as conn:
            conn.execute("INSERT OR REPLACE INTO settings VALUES (?, ?)", (EXCLUDED_KEY, json.dumps(clean)))
        return {"channels": clean}

    async def load_snapshot(refresh: bool) -> list[dict]:
        async with lock:
            if not refresh and snapshot["channels"] and time.time() - snapshot["at"] < SNAPSHOT_TTL:
                return snapshot["channels"]
            url = api.get_tunarr_url()
            gate = asyncio.Semaphore(4)
            async with httpx.AsyncClient(timeout=120.0) as client:
                channels = await tunarr_channels(client)

                async def one(ch: dict) -> dict:
                    async with gate:
                        try:
                            r = await client.get(f"{url}/api/channels/{ch['id']}/programming")
                            r.raise_for_status()
                            return summarize_channel(ch, r.json())
                        except (httpx.HTTPError, ValueError):
                            s = summarize_channel(ch, {})
                            s["flags"] = ["unreadable"]
                            return s
                snapshot["channels"] = list(await asyncio.gather(*(one(c) for c in channels)))
            snapshot["at"] = time.time()
            return snapshot["channels"]

    @app.get("/api/network-health/lineups")
    async def lineups(refresh: bool = False):
        """Per-channel lineup size and problems (empty, short, missing files)."""
        chans = await load_snapshot(refresh)
        rows = [{k: v for k, v in c.items() if k not in ("shows", "movies")}
                | {"shows": len(c["shows"]), "movies": len(c["movies"])} for c in chans]
        return {"scanned_at": int(snapshot["at"]), "channels": rows,
                "problems": sum(1 for c in rows if c["flags"])}

    @app.get("/api/network-health/overlap")
    async def overlap(kind: str = "show", min_channels: int = 2, refresh: bool = False):
        """Shows (or films) that air on several channels at once."""
        if kind not in ("show", "movie"):
            raise HTTPException(400, "kind must be 'show' or 'movie'")
        chans = await load_snapshot(refresh)
        items = find_overlaps(chans, kind, max(2, min_channels), set(excluded_channels()))
        return {"scanned_at": int(snapshot["at"]), "kind": kind, "items": items}

    @app.post("/api/network-health/lineups/{channel_number}/rebuild")
    async def rebuild_lineup(channel_number: int, force: bool = False):
        """Regenerate a channel's Tunarr lineup from its own saved schedule.

        Refuses when the new lineup would lose most of its programs — that is
        what a rebuild during a Tunarr library scan looks like — unless `force`.
        """
        url = api.get_tunarr_url()
        async with httpx.AsyncClient(timeout=300.0) as client:
            ch = next((c for c in await tunarr_channels(client) if c["number"] == channel_number), None)
            if ch is None:
                raise HTTPException(404, f"Channel {channel_number} is not in Tunarr")
            r = await client.get(f"{url}/api/channels/{ch['id']}/programming")
            if r.status_code != 200:
                raise HTTPException(502, "Could not read the channel's lineup from Tunarr")
            current = r.json()
            schedule = current.get("schedule")
            if not schedule:
                raise HTTPException(409, "This channel has a hand-built lineup with no schedule to rebuild from")
            endpoint = "schedule-time-slots" if schedule.get("type") == "time" else "schedule-slots"
            g = await client.post(f"{url}/api/channels/{ch['id']}/{endpoint}", json={"schedule": schedule})
            if g.status_code != 200:
                raise HTTPException(502, f"Tunarr could not generate the lineup ({g.status_code})")
            ids = lineup_ids(g.json())
            old = len(current.get("programs") or {})
            if not force and not rebuild_is_safe(old, len(ids)):
                raise HTTPException(409, (
                    f"The rebuilt lineup has {len(ids)} programs, down from {old}. Tunarr may be "
                    "scanning its libraries — wait for the scan to finish, or rebuild with force."))
            s = await client.post(f"{url}/api/channels/{ch['id']}/programming",
                                  json={"type": schedule["type"], "programs": ids, "schedule": schedule})
            if s.status_code not in (200, 201):
                raise HTTPException(502, f"Tunarr rejected the new lineup ({s.status_code})")
        snapshot["at"] = 0.0
        api._log_app("tunarr", f"Rebuilt lineup for channel {channel_number}",
                     metadata={"channel": channel_number, "before": old, "after": len(ids)})
        return {"ok": True, "number": channel_number, "before": old, "after": len(ids)}
