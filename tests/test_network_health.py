"""Network health — the decision logic, and the routes against a fake Plex/Tunarr."""
import httpx
import pytest

import main
import network_health as nh

TUNARR = [
    {"id": "a", "number": 100, "name": "Galaxy ONE", "duration": 14 * 86_400_000},
    {"id": "b", "number": 101, "name": "Galaxy 2", "duration": 3_600_000},
    {"id": "c", "number": 178, "name": "Galaxy+ Adult", "duration": 86_400_000 * 2},
]
GUIDE = {"100": {"key": "C100", "title": "100 Galaxy ONE"}, "101": {"key": "C101", "title": "101 Galaxy 2"},
         "178": {"key": "C178", "title": "178 Galaxy+ Adult"}}


def _map(*pairs):
    return {n: {"deviceIdentifier": n, "channelKey": k, "enabled": e} for n, k, e in pairs}


# ── plan_plex_sync ────────────────────────────────────────────────────────────

def test_in_sync_when_every_wanted_channel_is_mapped_and_excluded_ones_are_not():
    plan = nh.plan_plex_sync(TUNARR, GUIDE, _map(("100", "C100", "1"), ("101", "C101", "1")), {178})
    assert plan["in_sync"] is True
    assert plan["expected"] == 2 and plan["mapped"] == 2


def test_reports_each_kind_of_drift():
    mapping = _map(("100", "OLD", "1"), ("178", "C178", "1"), ("150", "C150", "1"))
    issues = nh.plan_plex_sync(TUNARR, GUIDE, mapping, {178})["issues"]
    numbers = {k: [c["number"] for c in v] for k, v in issues.items()}
    assert numbers["missing"] == [101]
    assert numbers["stale_key"] == [100]
    assert numbers["excluded_but_mapped"] == [178]
    assert numbers["removed_from_tunarr"] == [150]


def test_a_disabled_or_renamed_channel_is_not_in_sync():
    guide = {**GUIDE, "101": {"key": "C101", "title": "101 Galaxy Premium"}}
    plan = nh.plan_plex_sync(TUNARR, guide, _map(("100", "C100", "0"), ("101", "C101", "1")), {178})
    assert [c["number"] for c in plan["issues"]["disabled"]] == [100]
    assert [c["number"] for c in plan["issues"]["renamed"]] == [101]
    assert plan["in_sync"] is False


def test_channelmap_params_map_and_enable_exactly_the_given_channels():
    params = nh.channelmap_params(["100", "101"], GUIDE)
    assert ("channelMappingByKey[100]", "C100") in params
    assert ("channelMapping[101]", "101") in params
    assert params[-1] == ("channelsEnabled", "100,101")
    assert not any("178" in k for k, _ in params)


def test_parse_excluded_tolerates_junk():
    assert nh.parse_excluded("[181, 178, 178]") == [178, 181]
    assert nh.parse_excluded("not json") == []
    assert nh.parse_excluded(None) == []


# ── lineups + overlap ─────────────────────────────────────────────────────────

def _ep(show, state="ok"):
    return {"program": {"type": "episode", "show": {"title": show}, "state": state}}


def _film(title, year=None):
    return {"program": {"type": "movie", "title": title, "year": year, "state": "ok"}}


def _programming(*entries, schedule=True):
    return {"programs": {str(i): e for i, e in enumerate(entries)},
            "schedule": {"type": "time"} if schedule else None}


def test_summarize_flags_short_lineups_and_missing_files():
    s = nh.summarize_channel(TUNARR[1], _programming(_ep("Friends"), _ep("Friends", "missing"), _film("Alien", 1979)))
    assert s["flags"] == ["short", "missing_files"]
    assert s["shows"] == {"Friends": 2} and s["movies"] == {"Alien (1979)": 1}
    assert nh.summarize_channel(TUNARR[0], _programming())["flags"] == ["empty"]
    assert nh.summarize_channel(TUNARR[0], _programming(_ep("Friends")))["flags"] == []


def test_overlap_finds_shared_shows_and_marks_the_home_channel():
    chans = [
        nh.summarize_channel(TUNARR[0], _programming(_ep("The Simpsons"), _ep("Friends"), _ep("Friends"), _ep("Suits"))),
        nh.summarize_channel(TUNARR[1], _programming(_ep("The Simpsons"), _ep("The Simpsons"))),
        nh.summarize_channel(TUNARR[2], _programming(_ep("The Simpsons"))),
    ]
    items = nh.find_overlaps(chans, "show", 2, excluded={178})
    assert [i["title"] for i in items] == ["The Simpsons"]
    where = items[0]["channels"]
    assert [w["number"] for w in where] == [101, 100]          # biggest share first
    assert where[0]["dedicated"] is True and where[1]["dedicated"] is False
    assert items[0]["has_home"] is True


def test_rebuild_guard_rejects_a_collapsed_lineup():
    assert nh.rebuild_is_safe(400, 380)
    assert nh.rebuild_is_safe(0, 5)
    assert not nh.rebuild_is_safe(400, 150)
    assert not nh.rebuild_is_safe(400, 0)


def test_lineup_ids_are_unique_and_skip_flex():
    gen = {"lineup": [{"type": "content", "id": "x"}, {"type": "flex"}, {"type": "custom", "id": "y"},
                      {"type": "content", "id": "x"}]}
    assert nh.lineup_ids(gen) == ["x", "y"]


# ── routes, with Plex and Tunarr faked at the transport ───────────────────────

class _Upstream:
    """One fake for both servers; records the writes."""

    def __init__(self):
        self.mapping = [{"deviceIdentifier": "100", "channelKey": "C100", "enabled": "1"},
                        {"deviceIdentifier": "178", "channelKey": "C178", "enabled": "1"}]
        self.put_query = None
        self.saved = None
        self.generated = [{"type": "content", "id": f"p{i}"} for i in range(10)]

    def __call__(self, request: httpx.Request) -> httpx.Response:
        path, method = request.url.path, request.method
        if path == "/api/channels":
            return httpx.Response(200, json=TUNARR)
        if path == "/livetv/dvrs":
            return httpx.Response(200, json={"MediaContainer": {"Dvr": [{
                "key": "22", "Lineup": [{"id": "lineup://x#Tunarr", "title": "Tunarr"}],
                "Device": [{"key": "5", "make": "Tunarr - Silicondust", "title": "Tunarr", "status": "alive",
                            "state": "enabled", "ChannelMapping": self.mapping}]}]}})
        if path == "/livetv/epg/lineupchannels":
            return httpx.Response(200, json={"MediaContainer": {"Channel": [
                {"identifier": n, **g} for n, g in GUIDE.items()]}})
        if path == "/media/grabbers/devices/5/channelmap" and method == "PUT":
            self.put_query = dict(request.url.params)
            enabled = self.put_query["channelsEnabled"].split(",")
            self.mapping = [{"deviceIdentifier": n, "channelKey": GUIDE[n]["key"], "enabled": "1"} for n in enabled]
            return httpx.Response(200)
        if path.endswith("/programming") and method == "GET":
            return httpx.Response(200, json={
                "programs": {f"p{i}": _ep("Friends") for i in range(20)}, "schedule": {"type": "time", "slots": []}})
        if path.endswith("/schedule-time-slots"):
            return httpx.Response(200, json={"lineup": self.generated})
        if path.endswith("/programming") and method == "POST":
            self.saved = request.read()
            return httpx.Response(200, json={})
        return httpx.Response(200, json={})


@pytest.fixture()
def upstream(monkeypatch, auth_client):
    fake = _Upstream()
    real = httpx.AsyncClient

    def client(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(fake)
        return real(*args, **kwargs)

    monkeypatch.setattr(nh.httpx, "AsyncClient", client)
    monkeypatch.setattr(main, "get_plex_config", lambda: ("http://plex", "token"))
    auth_client.put("/api/network-health/excluded", json={"channels": [178]})
    return fake


def test_routes_require_a_session(client):
    assert client.get("/api/network-health/plex-sync").status_code == 401


def test_status_reports_the_missing_and_the_excluded_channel(auth_client, upstream):
    body = auth_client.get("/api/network-health/plex-sync").json()
    assert body["in_sync"] is False
    assert [c["number"] for c in body["issues"]["missing"]] == [101]
    assert [c["number"] for c in body["issues"]["excluded_but_mapped"]] == [178]


def test_fix_maps_everything_except_the_excluded_channel(auth_client, upstream):
    body = auth_client.post("/api/network-health/plex-sync/fix", json={"reload_guide": False}).json()
    assert upstream.put_query["channelsEnabled"] == "100,101"
    assert "channelMapping[178]" not in upstream.put_query
    assert body["in_sync"] is True


def test_excluded_list_round_trips_and_drops_bad_numbers(auth_client, upstream):
    r = auth_client.put("/api/network-health/excluded", json={"channels": [181, 178, 178, -1]})
    assert r.json() == {"channels": [178, 181]}
    assert auth_client.get("/api/network-health/excluded").json() == {"channels": [178, 181]}


def test_rebuild_is_refused_when_the_lineup_collapses_then_allowed_with_force(auth_client, upstream):
    upstream.generated = [{"type": "content", "id": "only"}]
    r = auth_client.post("/api/network-health/lineups/100/rebuild")
    assert r.status_code == 409 and upstream.saved is None
    r = auth_client.post("/api/network-health/lineups/100/rebuild?force=true")
    assert r.status_code == 200 and r.json()["after"] == 1 and upstream.saved is not None


def test_rebuild_saves_a_healthy_lineup(auth_client, upstream):
    upstream.generated = [{"type": "content", "id": f"p{i}"} for i in range(18)]
    r = auth_client.post("/api/network-health/lineups/100/rebuild")
    assert r.status_code == 200 and r.json() == {"ok": True, "number": 100, "before": 20, "after": 18}


def test_lineups_and_overlap_read_from_one_scan(auth_client, upstream):
    rows = auth_client.get("/api/network-health/lineups?refresh=true").json()
    assert rows["problems"] == 1                       # 101 repeats within a day
    assert {c["number"]: c["flags"] for c in rows["channels"]}[101] == ["short"]
    items = auth_client.get("/api/network-health/overlap").json()["items"]
    assert items[0]["title"] == "Friends"
    assert [w["number"] for w in items[0]["channels"]] == [100, 101]   # 178 is excluded
