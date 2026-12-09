import { get, post, put } from '@/shared/api/client'

export interface ChannelRef {
  number: number
  name: string
}

export type PlexSyncIssue =
  | 'missing'
  | 'disabled'
  | 'excluded_but_mapped'
  | 'removed_from_tunarr'
  | 'stale_key'
  | 'not_in_guide'
  | 'renamed'

export interface PlexSyncReport {
  tunarr_channels: number
  mapped: number
  expected: number
  excluded: number[]
  issues: Record<PlexSyncIssue, ChannelRef[]>
  in_sync: boolean
  tuner: { title: string; status?: string; state?: string }
}

export type LineupFlag = 'empty' | 'short' | 'missing_files' | 'unreadable'

export interface LineupRow extends ChannelRef {
  group: string
  programs: number
  hours: number
  missing: number
  flags: LineupFlag[]
  has_schedule: boolean
  shows: number
  movies: number
}

export interface LineupsReport {
  scanned_at: number
  channels: LineupRow[]
  problems: number
}

export interface OverlapChannel extends ChannelRef {
  count: number
  /** Fraction (0–1) of that channel's lineup this title fills. */
  share: number
  dedicated: boolean
}

export interface OverlapItem {
  title: string
  kind: 'show' | 'movie'
  channels: OverlapChannel[]
  has_home: boolean
}

export interface OverlapReport {
  scanned_at: number
  kind: 'show' | 'movie'
  items: OverlapItem[]
}

export interface RebuildResult {
  ok: boolean
  number: number
  before: number
  after: number
}

const BASE = '/api/network-health'

export const healthApi = {
  plexSync: () => get<PlexSyncReport>(`${BASE}/plex-sync`),
  fixPlexSync: (reloadGuide: boolean) =>
    post<PlexSyncReport>(`${BASE}/plex-sync/fix`, { reload_guide: reloadGuide }),
  setExcluded: (channels: number[]) =>
    put<{ channels: number[] }>(`${BASE}/excluded`, { channels }),
  lineups: (refresh = false) =>
    get<LineupsReport>(`${BASE}/lineups${refresh ? '?refresh=true' : ''}`),
  overlap: (kind: 'show' | 'movie', minChannels: number) =>
    get<OverlapReport>(`${BASE}/overlap?kind=${kind}&min_channels=${minChannels}`),
  rebuild: (channel: number, force = false) =>
    post<RebuildResult>(`${BASE}/lineups/${channel}/rebuild${force ? '?force=true' : ''}`),
}
