import { Command, FolderOpen, GitBranch, Keyboard, Moon, Settings, Sun, ChevronDown, Download, Upload } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { formatTokens } from '../lib/tokens'
import { useBackend } from '../store/backend'
import { useProject } from '../store/project'
import { useSettings } from '../store/settings'
import { useUi } from '../store/ui'
import { useUsage } from '../store/usage'
import { exportCurrentZip } from './ProjectDialogs'
import { modKey, useIsMobile } from './ui'

const DOT: Record<string, string> = {
  ready: 'bg-emerald-500',
  checking: 'bg-amber-400 cp-pulse',
  waking: 'bg-amber-400 cp-pulse',
  offline: 'bg-red-500',
  unconfigured: 'bg-red-500',
  idle: 'bg-zinc-400',
}
const DOT_LABEL: Record<string, string> = {
  ready: 'Server ready',
  checking: 'Connecting to the server',
  waking: 'Waking the server',
  offline: 'Server not reachable',
  unconfigured: 'Server address not set',
  idle: 'Server not checked yet',
}

function Menu() {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const on = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    window.addEventListener('mousedown', on)
    window.addEventListener('keydown', key)
    return () => { window.removeEventListener('mousedown', on); window.removeEventListener('keydown', key) }
  }, [open])
  const ui = useUi.getState()
  const item = (label: string, icon: React.ReactNode, run: () => void) => (
    <button type="button" role="menuitem" className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800" onClick={() => { setOpen(false); run() }}>{icon}{label}</button>
  )
  return (
    <div className="relative" ref={ref}>
      <button type="button" className="btn !h-8" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        Project <ChevronDown className="size-3.5" />
      </button>
      {open && (
        <div role="menu" className="absolute top-full left-0 z-40 mt-1 w-56 rounded-lg border border-zinc-200 bg-white py-1 shadow-lg dark:border-zinc-700 dark:bg-zinc-900">
          {item('New project…', <FolderOpen className="size-4" />, () => ui.openDialog('new-project'))}
          {item('All projects…', <FolderOpen className="size-4" />, () => ui.openDialog('projects'))}
          <div className="my-1 border-t border-zinc-200 dark:border-zinc-800" />
          {item('Import ZIP…', <Upload className="size-4" />, () => document.getElementById('zip-import-input')?.click())}
          {item('Export ZIP', <Download className="size-4" />, exportCurrentZip)}
          <div className="my-1 border-t border-zinc-200 dark:border-zinc-800" />
          {item('Import from GitHub…', <GitBranch className="size-4" />, () => ui.openDialog('github-import'))}
          {item('Push to GitHub…', <GitBranch className="size-4" />, () => ui.openDialog('github-push'))}
          <div className="my-1 border-t border-zinc-200 dark:border-zinc-800" />
          {item('Keyboard shortcuts', <Keyboard className="size-4" />, () => ui.openDialog('shortcuts'))}
        </div>
      )}
    </div>
  )
}

export function Header() {
  const mobile = useIsMobile()
  const name = useProject((s) => s.projects.find((p) => p.id === s.projectId)?.name)
  const pendingCount = useProject((s) => Object.keys(s.pending).length)
  const status = useBackend((s) => s.status)
  const day = useUsage((s) => s.day)
  const session = useUsage((s) => s.session)
  const dark = useSettings((s) => s.dark)
  const lastSlot = useUi((s) => s.lastSlot)
  const total = day.tokensIn + day.tokensOut

  return (
    <header className="flex h-11 shrink-0 items-center gap-2 border-b border-zinc-200 bg-white px-2 dark:border-zinc-800 dark:bg-zinc-900">
      <span className="px-1 text-sm font-bold tracking-tight text-indigo-600 dark:text-indigo-400">CodePilot</span>
      <Menu />
      <button type="button" className="min-w-0 truncate rounded px-1 text-sm text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100" onClick={() => useUi.getState().openDialog('projects')} title="Switch project">
        {name ?? 'No project'}
      </button>
      <div className="flex-1" />
      {pendingCount > 0 && (
        <button type="button" className="chip !bg-amber-100 !text-amber-900 dark:!bg-amber-950 dark:!text-amber-200" onClick={() => { useUi.getState().setCenterView('review'); useUi.getState().setMobileTab('code') }}>
          {pendingCount} to review
        </button>
      )}
      {!mobile && (
        <span className="chip" title={`Today: ${day.requests} requests, about ${formatTokens(day.tokensIn)} in and ${formatTokens(day.tokensOut)} out. This session: ${session.requests} requests. Token counts are estimates.${lastSlot ? ` Last answered by the ${lastSlot.toUpperCase()} model.` : ''}`}>
          ≈{formatTokens(total)} tokens today
        </span>
      )}
      <span className="flex items-center" role="status" aria-label={DOT_LABEL[status]} title={DOT_LABEL[status]}>
        <span className={`size-2.5 rounded-full ${DOT[status]}`} />
      </span>
      <button type="button" className="icon-btn" onClick={() => useUi.getState().setPalette(true)} aria-label="Command palette" title={`Command palette (${modKey}+Shift+P)`}><Command className="size-4" /></button>
      <button type="button" className="icon-btn" onClick={() => void useSettings.getState().update({ theme: dark ? 'light' : 'dark' })} aria-label={dark ? 'Switch to the light theme' : 'Switch to the dark theme'}>{dark ? <Sun className="size-4" /> : <Moon className="size-4" />}</button>
      <button type="button" className="icon-btn" onClick={() => useUi.getState().openDialog('settings')} aria-label="Settings" title={`Settings (${modKey}+,)`}><Settings className="size-4" /></button>
    </header>
  )
}
