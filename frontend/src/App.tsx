import { lazy, Suspense, useEffect } from 'react'

import { AppLayout } from '@/shared/components/layout/AppLayout'
import { Spinner } from '@/shared/components/ui/Spinner'
import { useUIStore } from '@/shared/store/ui.store'
import { useAuthStore } from '@/features/auth/store'

import { LoginModal } from '@/features/auth/components/LoginModal'
import { ChannelSidebar } from '@/features/channels/components/ChannelSidebar'
import { ChannelDetail } from '@/features/channels/components/ChannelDetail'
import { EmptyState } from '@/features/channels/components/EmptyState'
import { useChannels } from '@/features/channels/hooks'
import { useKeyboardShortcuts } from '@/shared/hooks/useKeyboardShortcuts'
import { Logo } from '@/shared/components/ui/Logo'

// Lazy-load modals and heavy views — only loaded when first opened/displayed
const ChannelFormModal = lazy(() =>
  import('@/features/channels/components/ChannelFormModal').then((m) => ({
    default: m.ChannelFormModal,
  })),
)
const BlockFormModal = lazy(() =>
  import('@/features/blocks/components/BlockFormModal').then((m) => ({
    default: m.BlockFormModal,
  })),
)
const TemplatesLibraryModal = lazy(() =>
  import('@/features/blocks/components/TemplatesLibraryModal').then((m) => ({
    default: m.TemplatesLibraryModal,
  })),
)
const SettingsView = lazy(() =>
  import('@/features/settings/components/SettingsView').then((m) => ({
    default: m.SettingsView,
  })),
)
const ItemDetailModal = lazy(() =>
  import('@/features/plex/components/ItemDetailModal').then((m) => ({
    default: m.ItemDetailModal,
  })),
)
const AiContentAdvisorModal = lazy(() =>
  import('@/features/ai/components/AiContentAdvisorModal').then((m) => ({
    default: m.AiContentAdvisorModal,
  })),
)
const NetworkAdvisorModal = lazy(() =>
  import('@/features/ai/components/NetworkAdvisorModal').then((m) => ({
    default: m.NetworkAdvisorModal,
  })),
)
const TunarrPreviewModal = lazy(() =>
  import('@/features/tunarr/components/TunarrPreviewModal').then((m) => ({
    default: m.TunarrPreviewModal,
  })),
)
const TunarrCollectionPickerModal = lazy(() =>
  import('@/features/tunarr/components/TunarrCollectionPickerModal').then((m) => ({
    default: m.TunarrCollectionPickerModal,
  })),
)
const AssignCollectionModal = lazy(() =>
  import('@/features/collections/components/AssignCollectionModal').then((m) => ({
    default: m.AssignCollectionModal,
  })),
)
const SmartCollectionBuilderModal = lazy(() =>
  import('@/features/collections/components/SmartCollectionBuilderModal').then((m) => ({
    default: m.SmartCollectionBuilderModal,
  })),
)
const IconEditorModal = lazy(() =>
  import('@/features/channels/components/IconEditorModal').then((m) => ({
    default: m.IconEditorModal,
  })),
)
const IconGeneratorModal = lazy(() =>
  import('@/features/icons/components/IconGeneratorModal').then((m) => ({
    default: m.IconGeneratorModal,
  })),
)
const ChannelIconUrlModal = lazy(() =>
  import('@/features/icons/components/ChannelIconUrlModal').then((m) => ({
    default: m.ChannelIconUrlModal,
  })),
)
const IconPickerModal = lazy(() =>
  import('@/features/channels/components/IconPickerModal').then((m) => ({
    default: m.IconPickerModal,
  })),
)
const WatermarkEditorModal = lazy(() =>
  import('@/features/watermark/components/WatermarkEditorModal').then((m) => ({
    default: m.WatermarkEditorModal,
  })),
)
const AddContentModal = lazy(() =>
  import('@/features/cable-plex/components/AddContentModal').then((m) => ({
    default: m.AddContentModal,
  })),
)
const ChannelGuideModal = lazy(() =>
  import('@/features/tunarr/components/ChannelGuideModal').then((m) => ({
    default: m.ChannelGuideModal,
  })),
)
// Lazy matters here: this pulls hls.js (~150 KB) on first open only.
const ChannelStreamModal = lazy(() =>
  import('@/features/tunarr/components/ChannelStreamModal').then((m) => ({
    default: m.ChannelStreamModal,
  })),
)
const TunarrView = lazy(() =>
  import('@/features/tunarr/components/TunarrView').then((m) => ({ default: m.TunarrView })),
)
const GenericBlocksView = lazy(() =>
  import('@/features/generic-blocks/components/GenericBlocksView').then((m) => ({
    default: m.GenericBlocksView,
  })),
)
const CablePlexView = lazy(() =>
  import('@/features/cable-plex/components/CablePlexView').then((m) => ({
    default: m.CablePlexView,
  })),
)
const PlexView = lazy(() =>
  import('@/features/plex/components/PlexView').then((m) => ({ default: m.PlexView })),
)
const HealthView = lazy(() =>
  import('@/features/health/components/HealthView').then((m) => ({
    default: m.HealthView,
  })),
)
const IconLibraryView = lazy(() =>
  import('@/features/icons/components/IconLibraryView').then((m) => ({
    default: m.IconLibraryView,
  })),
)

export default function App() {
  useKeyboardShortcuts()
  const isLoggedIn = useAuthStore((s) => s.isLoggedIn)
  const setLoggedIn = useAuthStore((s) => s.setLoggedIn)
  const activeView = useUIStore((s) => s.activeView)
  const selectedChannel = useUIStore((s) => s.selectedChannel)

  useEffect(() => {
    const handler = () => setLoggedIn(false)
    window.addEventListener('session-expired', handler)
    return () => window.removeEventListener('session-expired', handler)
  }, [setLoggedIn])

  const { isLoading } = useChannels({ enabled: isLoggedIn })

  if (!isLoggedIn) {
    return <LoginModal />
  }

  if (isLoading) {
    return (
      <div
        role="status"
        className="flex flex-col h-screen bg-[#020617] items-center justify-center"
      >
        <div className="splash-pulse" style={{ animation: 'splash-pulse 2s ease-in-out infinite' }}>
          <Logo size={80} />
        </div>
        <p className="mt-4 text-lg font-semibold tracking-wide text-slate-400">Linearr</p>
        <span className="sr-only">Loading Linearr</span>
      </div>
    )
  }

  return (
    <AppLayout sidebar={<ChannelSidebar />}>
      <Suspense
        fallback={
          <div className="flex-1 flex items-center justify-center">
            <Spinner />
          </div>
        }
      >
        {activeView === 'channel' && !selectedChannel && <EmptyState />}
        {activeView === 'channel' && selectedChannel && <ChannelDetail />}
        {activeView === 'generic' && <GenericBlocksView />}
        {activeView === 'tunarr' && <TunarrView />}
        {activeView === 'cableplex' && <CablePlexView />}
        {activeView === 'plex' && <PlexView />}
        {activeView === 'icons' && <IconLibraryView />}
        {activeView === 'health' && <HealthView />}
        {activeView === 'settings' && <SettingsView />}

        {/* Modals — lazy-loaded, only fetched when first opened */}
        <ChannelFormModal />
        <BlockFormModal />
        <TemplatesLibraryModal />
        <ItemDetailModal />
        <AiContentAdvisorModal />
        <NetworkAdvisorModal />
        <TunarrPreviewModal />
        <TunarrCollectionPickerModal />
        <AssignCollectionModal />
        <SmartCollectionBuilderModal />
        <IconEditorModal />
        <IconGeneratorModal />
        <ChannelIconUrlModal />
        <IconPickerModal />
        <WatermarkEditorModal />
        <AddContentModal />
        <ChannelGuideModal />
        <ChannelStreamModal />
      </Suspense>
    </AppLayout>
  )
}
