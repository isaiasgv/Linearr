import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useToastStore } from '@/shared/store/toast.store'
import { healthApi } from './api'

const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong')

export function usePlexSync() {
  return useQuery({ queryKey: ['health', 'plex-sync'], queryFn: healthApi.plexSync, retry: false })
}

export function useFixPlexSync() {
  const queryClient = useQueryClient()
  const addToast = useToastStore((s) => s.addToast)
  return useMutation({
    mutationFn: (reloadGuide: boolean) => healthApi.fixPlexSync(reloadGuide),
    onSuccess: (report) => {
      queryClient.setQueryData(['health', 'plex-sync'], report)
      addToast(
        report.in_sync
          ? `Plex is in sync: ${report.mapped} channels mapped`
          : 'Plex was updated, but some channels still need attention',
        !report.in_sync,
      )
    },
    onError: (e) => addToast(`Plex sync failed: ${errorText(e)}`, true),
  })
}

export function useSetExcluded() {
  const queryClient = useQueryClient()
  const addToast = useToastStore((s) => s.addToast)
  return useMutation({
    mutationFn: (channels: number[]) => healthApi.setExcluded(channels),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['health'] })
      addToast('Never-map list saved')
    },
    onError: (e) => addToast(`Could not save the list: ${errorText(e)}`, true),
  })
}

/** Both reports are cut from one server-side scan, so they share a stale time. */
const SCAN_STALE_MS = 5 * 60_000

export function useLineups() {
  return useQuery({
    queryKey: ['health', 'lineups'],
    queryFn: () => healthApi.lineups(),
    staleTime: SCAN_STALE_MS,
    retry: false,
  })
}

export function useRescan() {
  const queryClient = useQueryClient()
  const addToast = useToastStore((s) => s.addToast)
  return useMutation({
    mutationFn: () => healthApi.lineups(true),
    onSuccess: (report) => {
      queryClient.setQueryData(['health', 'lineups'], report)
      void queryClient.invalidateQueries({ queryKey: ['health', 'overlap'] })
    },
    onError: (e) => addToast(`Scan failed: ${errorText(e)}`, true),
  })
}

export function useOverlap(kind: 'show' | 'movie', minChannels: number) {
  return useQuery({
    queryKey: ['health', 'overlap', kind, minChannels],
    queryFn: () => healthApi.overlap(kind, minChannels),
    staleTime: SCAN_STALE_MS,
    retry: false,
  })
}

export function useRebuildLineup() {
  const queryClient = useQueryClient()
  const addToast = useToastStore((s) => s.addToast)
  return useMutation({
    mutationFn: ({ channel, force }: { channel: number; force?: boolean }) =>
      healthApi.rebuild(channel, force),
    onSuccess: (r) => {
      void queryClient.invalidateQueries({ queryKey: ['health', 'lineups'] })
      void queryClient.invalidateQueries({ queryKey: ['health', 'overlap'] })
      addToast(`Channel ${r.number} rebuilt: ${r.after} programs (was ${r.before})`)
    },
    onError: (e) => addToast(errorText(e), true),
  })
}
