/**
 * Network Health — is what Linearr built actually what viewers get?
 *
 * Three questions, one tab each, every answer with its fix beside it:
 * is Plex showing the right channels, does anything air in too many places,
 * and is any channel running on an empty or broken lineup.
 */
import { useState } from 'react'
import {
  Button,
  EmptyState,
  SegmentedControl,
  Spinner,
  StatusDot,
  confirmDialog,
} from '@/shared/components/ui'
import {
  useFixPlexSync,
  useLineups,
  useOverlap,
  usePlexSync,
  useRebuildLineup,
  useRescan,
  useSetExcluded,
} from '../hooks'
import type { ChannelRef, LineupFlag, LineupRow, PlexSyncIssue } from '../api'

type Tab = 'plex' | 'overlap' | 'lineups'

const TABS: { value: Tab; label: string }[] = [
  { value: 'plex', label: 'Plex sync' },
  { value: 'overlap', label: 'Overlap' },
  { value: 'lineups', label: 'Lineups' },
]

const ISSUE_TEXT: Record<PlexSyncIssue, { title: string; help: string }> = {
  missing: { title: 'Not in Plex', help: 'In Tunarr but not mapped on the Plex tuner.' },
  disabled: { title: 'Switched off in Plex', help: 'Mapped, but disabled on the tuner.' },
  excluded_but_mapped: {
    title: 'Should not be in Plex',
    help: 'On your never-map list, but currently mapped.',
  },
  removed_from_tunarr: {
    title: 'Left over in Plex',
    help: 'Mapped in Plex, but the channel no longer exists in Tunarr.',
  },
  stale_key: {
    title: 'Pointing at an old channel',
    help: 'The number was reused; Plex still tunes the previous channel.',
  },
  not_in_guide: {
    title: 'Missing from the Plex guide',
    help: 'Plex has not loaded this channel from the guide yet.',
  },
  renamed: { title: 'Old name in Plex', help: 'Plex still shows the previous channel name.' },
}

const FLAG_TEXT: Record<LineupFlag, string> = {
  empty: 'Nothing scheduled',
  short: 'Repeats within a day',
  missing_files: 'Files missing',
  unreadable: 'Could not be read',
}

const card = 'rounded-xl border border-slate-800 bg-slate-900/60 p-4'

function ChannelChips({ channels }: { channels: ChannelRef[] }) {
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {channels.map((c) => (
        <span
          key={c.number}
          className="rounded-md border border-slate-700 bg-slate-800 px-2 py-0.5 text-xs text-slate-200"
        >
          <span className="font-mono text-slate-400">{c.number}</span> {c.name}
        </span>
      ))}
    </div>
  )
}

function scannedLabel(epoch?: number) {
  if (!epoch) return ''
  return `Scanned ${new Date(epoch * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
}

// ── Plex sync ────────────────────────────────────────────────────────────────

function PlexSyncPanel() {
  const { data, isLoading, error, refetch, isFetching } = usePlexSync()
  const fix = useFixPlexSync()
  const setExcluded = useSetExcluded()
  const [draft, setDraft] = useState<string | null>(null)

  if (isLoading) return <Spinner />
  if (error || !data)
    return (
      <EmptyState
        title="Could not check Plex"
        description={error instanceof Error ? error.message : undefined}
        action={
          <Button size="sm" variant="secondary" onClick={() => void refetch()}>
            Try again
          </Button>
        }
      />
    )

  const problems = (Object.keys(ISSUE_TEXT) as PlexSyncIssue[]).filter(
    (k) => data.issues[k]?.length,
  )
  const excludedText = draft ?? data.excluded.join(', ')
  const saveExcluded = () => {
    const numbers = excludedText
      .split(/[\s,]+/)
      .map(Number)
      .filter((n) => Number.isInteger(n) && n > 0)
    setExcluded.mutate(numbers, { onSuccess: () => setDraft(null) })
  }

  return (
    <div className="space-y-4">
      <div className={`${card} flex flex-wrap items-center justify-between gap-3`}>
        <div>
          <StatusDot
            state={data.in_sync ? 'ok' : 'warn'}
            pulse={false}
            label={data.in_sync ? 'Plex matches Tunarr' : 'Plex is out of step with Tunarr'}
          />
          <p className="mt-1 text-sm text-slate-400">
            {data.mapped} of {data.expected} channels mapped on the “{data.tuner.title}” tuner
            {data.excluded.length > 0 && ` · ${data.excluded.length} kept out on purpose`}
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void refetch()}
            loading={isFetching && !fix.isPending}
          >
            Check again
          </Button>
          <Button size="sm" onClick={() => fix.mutate(true)} loading={fix.isPending}>
            {data.in_sync ? 'Refresh guide and re-sync' : 'Fix in Plex'}
          </Button>
        </div>
      </div>

      {fix.isPending && (
        <p className="text-xs text-slate-500">
          Refreshing the guide and waiting for Plex to reload it. This can take up to a minute.
        </p>
      )}

      {problems.map((k) => (
        <div key={k} className={card}>
          <h3 className="text-sm font-semibold text-amber-300">
            {ISSUE_TEXT[k].title} · {data.issues[k].length}
          </h3>
          <p className="text-xs text-slate-500">{ISSUE_TEXT[k].help}</p>
          <ChannelChips channels={data.issues[k]} />
        </div>
      ))}

      <div className={card}>
        <h3 className="text-sm font-semibold text-slate-100">Never map in Plex</h3>
        <p className="text-xs text-slate-500">
          Channel numbers that stay out of Plex Live TV no matter what, such as adults-only
          channels. Sync never adds them and removes them if they slip in.
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          <input
            aria-label="Channel numbers to keep out of Plex"
            value={excludedText}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="e.g. 178, 179, 180"
            className="min-w-56 flex-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 font-mono text-sm text-slate-100 focus:border-indigo-500 focus:outline-hidden"
          />
          <Button
            size="sm"
            variant="secondary"
            onClick={saveExcluded}
            disabled={draft === null}
            loading={setExcluded.isPending}
          >
            Save list
          </Button>
        </div>
      </div>
    </div>
  )
}

// ── Overlap ──────────────────────────────────────────────────────────────────

function OverlapPanel() {
  const [kind, setKind] = useState<'show' | 'movie'>('show')
  const [min, setMin] = useState<'2' | '3' | '4'>('3')
  const [query, setQuery] = useState('')
  const { data, isLoading, error } = useOverlap(kind, Number(min))

  const items = (data?.items ?? []).filter((i) =>
    i.title.toLowerCase().includes(query.trim().toLowerCase()),
  )

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <SegmentedControl
          value={kind}
          onChange={setKind}
          options={[
            { value: 'show', label: 'Shows' },
            { value: 'movie', label: 'Films' },
          ]}
        />
        <SegmentedControl
          tone="neutral"
          value={min}
          onChange={setMin}
          options={[
            { value: '2', label: '2+ channels' },
            { value: '3', label: '3+' },
            { value: '4', label: '4+' },
          ]}
        />
        <input
          aria-label="Filter by title"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter by title"
          className="min-w-48 flex-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-sm text-slate-100 focus:border-indigo-500 focus:outline-hidden"
        />
        <span className="text-xs text-slate-500">{scannedLabel(data?.scanned_at)}</span>
      </div>

      {isLoading && (
        <div className="flex items-center gap-2 text-sm text-slate-400">
          <Spinner /> Reading every channel’s lineup from Tunarr…
        </div>
      )}
      {error && (
        <EmptyState
          title="Could not read the lineups"
          description={error instanceof Error ? error.message : undefined}
        />
      )}
      {data && items.length === 0 && (
        <EmptyState
          title="Nothing overlaps"
          description={`No ${kind === 'show' ? 'show' : 'film'} airs on ${min} or more channels.`}
        />
      )}

      <div className="space-y-2">
        {items.map((item) => (
          <div key={item.title} className={card}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-100">{item.title}</h3>
              <span className="text-xs text-slate-500">
                {item.channels.length} channels
                {item.has_home && ' · has its own channel'}
              </span>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {item.channels.map((c) => (
                <span
                  key={c.number}
                  title={`${c.count} ${kind === 'show' ? 'episodes' : 'airings'} in the current lineup`}
                  className={`rounded-md border px-2 py-0.5 text-xs ${
                    c.dedicated
                      ? 'border-emerald-700 bg-emerald-900/40 text-emerald-200'
                      : 'border-slate-700 bg-slate-800 text-slate-200'
                  }`}
                >
                  <span className="font-mono text-slate-400">{c.number}</span> {c.name}
                  {kind === 'show' && (
                    <span className="ml-1.5 text-slate-400">{Math.round(c.share * 100)}%</span>
                  )}
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>
      {data && items.length > 0 && (
        <p className="text-xs text-slate-500">
          {kind === 'show' &&
            'The percentage is how much of that channel’s lineup the show fills. Green marks the channel it mostly lives on. '}
          Channels on the never-map list are left out of this report.
        </p>
      )}
    </div>
  )
}

// ── Lineups ──────────────────────────────────────────────────────────────────

function LineupsPanel() {
  const { data, isLoading, error } = useLineups()
  const rescan = useRescan()
  const rebuild = useRebuildLineup()
  const [onlyProblems, setOnlyProblems] = useState<'problems' | 'all'>('problems')

  const doRebuild = async (row: LineupRow) => {
    const ok = await confirmDialog({
      title: `Rebuild ${row.name}?`,
      text: 'Tunarr regenerates the lineup from this channel’s saved schedule. What is airing right now may change.',
      confirmText: 'Rebuild',
    })
    if (!ok) return
    rebuild.mutate(
      { channel: row.number },
      {
        onError: async (e) => {
          // The server refuses a rebuild that would gut the lineup; offer the override.
          if (!(e instanceof Error) || !e.message.includes('with force')) return
          const force = await confirmDialog({
            title: 'Rebuild anyway?',
            text: e.message,
            confirmText: 'Rebuild anyway',
            danger: true,
          })
          if (force) rebuild.mutate({ channel: row.number, force: true })
        },
      },
    )
  }

  if (isLoading)
    return (
      <div className="flex items-center gap-2 text-sm text-slate-400">
        <Spinner /> Reading every channel’s lineup from Tunarr…
      </div>
    )
  if (error || !data)
    return (
      <EmptyState
        title="Could not read the lineups"
        description={error instanceof Error ? error.message : undefined}
      />
    )

  const rows = data.channels.filter((c) => onlyProblems === 'all' || c.flags.length > 0)

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <StatusDot
          state={data.problems ? 'warn' : 'ok'}
          pulse={false}
          label={
            data.problems
              ? `${data.problems} of ${data.channels.length} channels need attention`
              : `All ${data.channels.length} lineups look healthy`
          }
        />
        <SegmentedControl
          tone="neutral"
          value={onlyProblems}
          onChange={setOnlyProblems}
          options={[
            { value: 'problems', label: 'Problems' },
            { value: 'all', label: 'All channels' },
          ]}
        />
        <span className="ml-auto text-xs text-slate-500">{scannedLabel(data.scanned_at)}</span>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => rescan.mutate()}
          loading={rescan.isPending}
        >
          Scan again
        </Button>
      </div>

      {rows.length === 0 ? (
        <EmptyState
          title="No problems found"
          description="Every channel has a lineup longer than a day and no missing files."
        />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-800">
          <table className="w-full min-w-[640px] text-sm">
            <thead className="bg-slate-900 text-left text-xs text-slate-400">
              <tr>
                <th className="px-3 py-2 font-medium">Channel</th>
                <th className="px-3 py-2 font-medium">Programs</th>
                <th className="px-3 py-2 font-medium">Loop length</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.number} className="border-t border-slate-800">
                  <td className="px-3 py-2 text-slate-100">
                    <span className="mr-2 font-mono text-slate-400">{c.number}</span>
                    {c.name}
                  </td>
                  <td className="px-3 py-2 text-slate-300 tabular-nums">
                    {c.programs}
                    <span className="ml-2 text-xs text-slate-500">
                      {c.shows} shows · {c.movies} films
                    </span>
                  </td>
                  <td className="px-3 py-2 text-slate-300 tabular-nums">
                    {c.hours >= 48 ? `${Math.round(c.hours / 24)} days` : `${c.hours} h`}
                  </td>
                  <td className="px-3 py-2">
                    {c.flags.length === 0 ? (
                      <span className="text-emerald-400">Healthy</span>
                    ) : (
                      <span className="text-amber-300">
                        {c.flags
                          .map((f) =>
                            f === 'missing_files'
                              ? `${c.missing} ${c.missing === 1 ? 'file' : 'files'} missing`
                              : FLAG_TEXT[f],
                          )
                          .join(' · ')}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-right">
                    {c.has_schedule && (
                      <Button
                        size="xs"
                        variant="secondary"
                        onClick={() => void doRebuild(c)}
                        loading={rebuild.isPending && rebuild.variables?.channel === c.number}
                      >
                        Rebuild
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-xs text-slate-500">
        A short loop is normal for a single-film or single-season channel. “Files missing” means the
        lineup still points at files Tunarr can no longer find, usually after a rename; rebuilding
        fixes it.
      </p>
    </div>
  )
}

export function HealthView() {
  const [tab, setTab] = useState<Tab>('plex')

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <div className="shrink-0 border-b border-slate-800 px-6 pt-4 pb-3">
        <h1 className="text-xl font-bold text-slate-100">Network Health</h1>
        <p className="mt-0.5 text-sm text-slate-400">
          Check that Plex, Tunarr and your lineups agree, and fix what does not.
        </p>
        <SegmentedControl className="mt-3" value={tab} onChange={setTab} options={TABS} />
      </div>
      <div className="flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-5xl">
          {tab === 'plex' && <PlexSyncPanel />}
          {tab === 'overlap' && <OverlapPanel />}
          {tab === 'lineups' && <LineupsPanel />}
        </div>
      </div>
    </div>
  )
}
