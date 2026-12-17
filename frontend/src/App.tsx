import { Eye, FileCode2, FolderTree, GitCompare, MessageSquare, SquareTerminal } from 'lucide-react'
import { lazy, Suspense, useEffect, useRef } from 'react'
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels'
import { ChatPanel } from './components/ChatPanel'
import { CommandPalette } from './components/CommandPalette'
import { EditorArea } from './components/EditorArea'
import { Explorer } from './components/Explorer'
import { Header } from './components/Header'
import { InlineEdit } from './components/InlineEdit'
import { BackendBanner, ConfirmHost, Toasts } from './components/Overlays'
import { PreviewPanel } from './components/PreviewPanel'
import { GithubImportDialog, GithubPushDialog, importZipFile, NewProjectDialog, ProjectsDialog, ShortcutsDialog } from './components/ProjectDialogs'
import { ReviewPanel } from './components/ReviewPanel'
import { SettingsDialog } from './components/SettingsDialog'
import { Spinner, useIsMobile } from './components/ui'
import { resetRuntime, runtimeReady, syncFiles } from './lib/runtime'
import { useBackend } from './store/backend'
import { useChat } from './store/chat'
import { flushSaves, useProject } from './store/project'
import { useSettings } from './store/settings'
import { useUi, type CenterView, type MobileTab } from './store/ui'
import { useUsage } from './store/usage'

const TerminalPanel = lazy(() => import('./components/TerminalPanel').then((m) => ({ default: m.TerminalPanel })))

function Lazy({ children }: { children: React.ReactNode }) {
  return <Suspense fallback={<div className="flex h-full items-center justify-center"><Spinner /></div>}>{children}</Suspense>
}

function CenterTabs({ views }: { views: CenterView[] }) {
  const view = useUi((s) => s.centerView)
  const pending = useProject((s) => Object.keys(s.pending).length)
  const meta: Record<CenterView, { label: string; icon: React.ReactNode }> = {
    code: { label: 'Code', icon: <FileCode2 className="size-3.5" /> },
    preview: { label: 'Preview', icon: <Eye className="size-3.5" /> },
    review: { label: 'Changes', icon: <GitCompare className="size-3.5" /> },
  }
  return (
    <div className="flex shrink-0 items-center gap-1 border-b border-zinc-200 bg-white px-2 py-1 dark:border-zinc-800 dark:bg-zinc-900" role="tablist" aria-label="Main view">
      {views.map((v) => (
        <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => useUi.getState().setCenterView(v)} className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium ${view === v ? 'bg-indigo-600 text-white' : 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800'}`}>
          {meta[v].icon}
          {meta[v].label}
          {v === 'review' && pending > 0 && <span className={`rounded-full px-1.5 text-[10px] ${view === v ? 'bg-white/25' : 'bg-amber-500 text-white'}`}>{pending}</span>}
        </button>
      ))}
    </div>
  )
}

function CenterBody() {
  const view = useUi((s) => s.centerView)
  return (
    <div className="min-h-0 flex-1">
      {view === 'code' && <EditorArea />}
      {view === 'preview' && <PreviewPanel />}
      {view === 'review' && <ReviewPanel />}
    </div>
  )
}

function Desktop() {
  const terminalOpen = useUi((s) => s.terminalOpen)
  return (
    <PanelGroup direction="horizontal" autoSaveId="codepilot-main" className="min-h-0 flex-1">
      <Panel id="files" order={1} defaultSize={17} minSize={11} maxSize={35} className="bg-white dark:bg-zinc-900">
        <Explorer />
      </Panel>
      <PanelResizeHandle />
      <Panel id="center" order={2} defaultSize={53} minSize={25}>
        <PanelGroup direction="vertical" autoSaveId="codepilot-center">
          <Panel id="editor" order={1} defaultSize={70} minSize={25}>
            <div className="flex h-full min-h-0 flex-col">
              <CenterTabs views={['code', 'preview', 'review']} />
              <CenterBody />
            </div>
          </Panel>
          {terminalOpen && (
            <>
              <PanelResizeHandle />
              <Panel id="terminal" order={2} defaultSize={30} minSize={10}>
                <Lazy><TerminalPanel /></Lazy>
              </Panel>
            </>
          )}
        </PanelGroup>
      </Panel>
      <PanelResizeHandle />
      <Panel id="chat" order={3} defaultSize={30} minSize={20} maxSize={50} className="bg-white dark:bg-zinc-900">
        <ChatPanel />
      </Panel>
    </PanelGroup>
  )
}

function Mobile() {
  const tab = useUi((s) => s.mobileTab)
  const view = useUi((s) => s.centerView)
  const pending = useProject((s) => Object.keys(s.pending).length)
  const set = (t: MobileTab) => {
    useUi.getState().setMobileTab(t)
    if (t === 'preview') useUi.getState().setCenterView('preview')
    if (t === 'code' && useUi.getState().centerView === 'preview') useUi.getState().setCenterView('code')
  }
  const tabs: { id: MobileTab; label: string; icon: React.ReactNode }[] = [
    { id: 'chat', label: 'Chat', icon: <MessageSquare className="size-5" /> },
    { id: 'files', label: 'Files', icon: <FolderTree className="size-5" /> },
    { id: 'code', label: 'Code', icon: <FileCode2 className="size-5" /> },
    { id: 'preview', label: 'Preview', icon: <Eye className="size-5" /> },
    { id: 'terminal', label: 'Terminal', icon: <SquareTerminal className="size-5" /> },
  ]
  return (
    <>
      <main className="min-h-0 flex-1 bg-white dark:bg-zinc-900">
        {tab === 'chat' && <ChatPanel />}
        {tab === 'files' && <Explorer />}
        {tab === 'code' && (
          <div className="flex h-full min-h-0 flex-col">
            <CenterTabs views={['code', 'review']} />
            <div className="min-h-0 flex-1">{view === 'review' ? <ReviewPanel /> : <EditorArea />}</div>
          </div>
        )}
        {tab === 'preview' && <PreviewPanel />}
        {tab === 'terminal' && <Lazy><TerminalPanel /></Lazy>}
      </main>
      <nav className="grid shrink-0 grid-cols-5 border-t border-zinc-200 bg-white pb-[env(safe-area-inset-bottom)] dark:border-zinc-800 dark:bg-zinc-900" aria-label="Sections">
        {tabs.map((t) => (
          <button key={t.id} type="button" onClick={() => set(t.id)} aria-current={tab === t.id ? 'page' : undefined} className={`relative flex flex-col items-center gap-0.5 py-1.5 text-[11px] ${tab === t.id ? 'text-indigo-600 dark:text-indigo-400' : 'text-zinc-500'}`}>
            {t.icon}
            {t.label}
            {t.id === 'code' && pending > 0 && <span className="absolute top-1 right-[28%] size-2 rounded-full bg-amber-500" aria-label={`${pending} changes to review`} />}
          </button>
        ))}
      </nav>
    </>
  )
}

function Dialogs() {
  const d = useUi((s) => s.dialog)
  return (
    <>
      {d === 'settings' && <SettingsDialog />}
      {d === 'new-project' && <NewProjectDialog />}
      {d === 'projects' && <ProjectsDialog />}
      {d === 'github-import' && <GithubImportDialog />}
      {d === 'github-push' && <GithubPushDialog />}
      {d === 'shortcuts' && <ShortcutsDialog />}
    </>
  )
}

/** Wires stores together: startup, project switching, runtime file sync, shortcuts, saving on exit. */
function useAppEffects() {
  const projectId = useProject((s) => s.projectId)
  const ready = useProject((s) => s.ready)
  const lastProject = useRef<string | null>(null)

  useEffect(() => {
    void (async () => {
      await useSettings.getState().load()
      await useUsage.getState().load()
      await useProject.getState().init()
    })()
    void useBackend.getState().connect()
  }, [])

  useEffect(() => {
    if (!ready || !projectId) return
    void useChat.getState().loadForProject(projectId)
    if (lastProject.current && lastProject.current !== projectId && runtimeReady()) {
      void resetRuntime(useProject.getState().effective())
    }
    lastProject.current = projectId
  }, [projectId, ready])

  // Keep the Node.js runtime's files equal to the project's files.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let prev = useProject.getState()
    const unsub = useProject.subscribe((s) => {
      if (s.files === prev.files && s.pending === prev.pending) return
      prev = s
      if (!runtimeReady()) return
      clearTimeout(timer)
      timer = setTimeout(() => void syncFiles(useProject.getState().effective()), 500)
    })
    return () => { unsub(); clearTimeout(timer) }
  }, [])

  useEffect(() => {
    const flush = () => void flushSaves()
    const vis = () => { if (document.visibilityState === 'hidden') flush() }
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', vis)
    return () => { window.removeEventListener('pagehide', flush); document.removeEventListener('visibilitychange', vis) }
  }, [])

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return
      const k = e.key.toLowerCase()
      const ui = useUi.getState()
      if (k === 'p' && e.shiftKey) { e.preventDefault(); ui.setPalette(true, 'all') }
      else if (k === 'p') { e.preventDefault(); ui.setPalette(true, 'files') }
      else if (k === ',') { e.preventDefault(); ui.openDialog('settings') }
      else if (k === 'j') { e.preventDefault(); ui.setTerminalOpen(!ui.terminalOpen) }
      else if (k === 's') { e.preventDefault(); void flushSaves().then(() => ui.toast('Saved.', 'success')) }
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [])
}

export default function App() {
  const mobile = useIsMobile()
  const ready = useProject((s) => s.ready)
  useAppEffects()
  return (
    <div className="flex h-dvh flex-col bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
      <Header />
      <BackendBanner />
      {ready ? (mobile ? <Mobile /> : <Desktop />) : <div className="flex flex-1 items-center justify-center"><Spinner className="size-6" /></div>}
      <Dialogs />
      <CommandPalette />
      <InlineEdit />
      <ConfirmHost />
      <Toasts />
      <input id="zip-import-input" type="file" accept=".zip,application/zip" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void importZipFile(f) }} />
    </div>
  )
}
