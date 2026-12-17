import { useEffect, useMemo, useRef, useState } from 'react'
import { fuzzyScore } from '../lib/paths'
import { bootRuntime, runtimeSupported, useRuntime } from '../lib/runtime'
import { useChat } from '../store/chat'
import { useProject } from '../store/project'
import { useSettings } from '../store/settings'
import { useUi } from '../store/ui'
import { exportCurrentZip } from './ProjectDialogs'
import { Kbd, modKey } from './ui'

interface Item {
  id: string
  label: string
  hint?: string
  run: () => void
}

function commands(): Item[] {
  const ui = useUi.getState()
  const open = (d: Parameters<typeof ui.openDialog>[0], tab?: Parameters<typeof ui.openDialog>[1]) => () => ui.openDialog(d, tab)
  const items: Item[] = [
    { id: 'new-project', label: 'New project', run: open('new-project') },
    { id: 'projects', label: 'Switch or manage projects', run: open('projects') },
    { id: 'settings', label: 'Open settings', hint: `${modKey}+,`, run: open('settings') },
    { id: 'keys', label: 'Set API keys', run: open('settings', 'providers') },
    { id: 'models', label: 'Choose models', run: open('settings', 'models') },
    { id: 'mode-chat', label: 'Mode: Chat', run: () => ui.setMode('chat') },
    { id: 'mode-plan', label: 'Mode: Plan', run: () => ui.setMode('plan') },
    { id: 'mode-agent', label: 'Mode: Agent', run: () => ui.setMode('agent') },
    { id: 'view-code', label: 'Show code', run: () => { ui.setCenterView('code'); ui.setMobileTab('code') } },
    { id: 'view-preview', label: 'Show live preview', run: () => { ui.setCenterView('preview'); ui.setMobileTab('preview') } },
    { id: 'view-review', label: 'Review changes', run: () => ui.setCenterView('review') },
    { id: 'terminal', label: 'Show or hide the terminal', hint: `${modKey}+J`, run: () => ui.setTerminalOpen(!useUi.getState().terminalOpen) },
    { id: 'accept-all', label: 'Accept all AI changes', run: () => useProject.getState().acceptAll() },
    { id: 'reject-all', label: 'Reject all AI changes', run: () => useProject.getState().rejectAll() },
    { id: 'checkpoint', label: 'Save a checkpoint', run: () => void useProject.getState().createCheckpoint('Manual checkpoint').then(() => ui.toast('Checkpoint saved.', 'success')) },
    { id: 'new-chat', label: 'New chat', run: () => void useChat.getState().newChat() },
    { id: 'fix', label: 'Check the project and fix errors', run: () => void useChat.getState().fixIssues() },
    { id: 'zip-export', label: 'Export project as ZIP', run: exportCurrentZip },
    { id: 'zip-import', label: 'Import a ZIP', run: () => document.getElementById('zip-import-input')?.click() },
    { id: 'gh-import', label: 'Import from GitHub', run: open('github-import') },
    { id: 'gh-push', label: 'Push to GitHub', run: open('github-push') },
    { id: 'theme-light', label: 'Theme: light', run: () => void useSettings.getState().update({ theme: 'light' }) },
    { id: 'theme-dark', label: 'Theme: dark', run: () => void useSettings.getState().update({ theme: 'dark' }) },
    { id: 'theme-system', label: 'Theme: follow the system', run: () => void useSettings.getState().update({ theme: 'system' }) },
    { id: 'shortcuts', label: 'Keyboard shortcuts', run: open('shortcuts') },
  ]
  if (runtimeSupported() && useRuntime.getState().status === 'idle') {
    items.push({ id: 'runtime', label: 'Start the Node.js runtime', run: () => { ui.setTerminalOpen(true); void bootRuntime(useProject.getState().effective()) } })
  }
  return items
}

export function CommandPalette() {
  const open = useUi((s) => s.paletteOpen)
  const mode = useUi((s) => s.paletteMode)
  const files = useProject((s) => s.files)
  const pending = useProject((s) => s.pending)
  const [q, setQ] = useState('')
  const [sel, setSel] = useState(0)
  const list = useRef<HTMLUListElement>(null)

  useEffect(() => {
    if (open) { setQ(''); setSel(0) }
  }, [open, mode])

  const results = useMemo(() => {
    if (!open) return []
    const paths = [...new Set([...Object.keys(files), ...Object.keys(pending).filter((p) => pending[p].proposed)])]
    const fileItems: Item[] = paths.map((p) => ({ id: `f:${p}`, label: p, run: () => { useProject.getState().openFile(p); useUi.getState().setCenterView('code'); useUi.getState().setMobileTab('code') } }))
    const pool = mode === 'files' ? fileItems : [...commands(), ...fileItems]
    return pool
      .map((i) => ({ i, s: fuzzyScore(q, i.label) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s || a.i.label.localeCompare(b.i.label))
      .slice(0, 40)
      .map((x) => x.i)
  }, [open, mode, q, files, pending])

  useEffect(() => { setSel(0) }, [q])
  useEffect(() => { list.current?.children[sel]?.scrollIntoView({ block: 'nearest' }) }, [sel])

  if (!open) return null
  const close = () => useUi.getState().setPalette(false)
  const choose = (item?: Item) => {
    if (!item) return
    close()
    // Let the palette unmount first so focus moves to wherever the command puts it.
    setTimeout(item.run, 0)
  }
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-3 pt-[12vh]" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div role="dialog" aria-modal="true" aria-label="Command palette" className="w-full max-w-xl overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-700 dark:bg-zinc-900">
        <input
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={results[sel] ? `pal-${sel}` : undefined}
          className="w-full border-b border-zinc-200 bg-transparent px-4 py-3 text-sm outline-none dark:border-zinc-700"
          placeholder={mode === 'files' ? 'Open a file by name' : 'Type a command or a file name'}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(s + 1, results.length - 1)) }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)) }
            else if (e.key === 'Enter') { e.preventDefault(); choose(results[sel]) }
            else if (e.key === 'Escape') { e.preventDefault(); close() }
          }}
        />
        <ul id="palette-list" role="listbox" ref={list} className="max-h-[50vh] overflow-y-auto py-1">
          {results.length === 0 && <li className="px-4 py-3 text-sm text-zinc-500">Nothing matches.</li>}
          {results.map((r, i) => (
            <li key={r.id} id={`pal-${i}`} role="option" aria-selected={i === sel} onMouseMove={() => setSel(i)} onClick={() => choose(r)} className={`flex cursor-pointer items-center justify-between gap-3 px-4 py-1.5 text-sm ${i === sel ? 'bg-indigo-600 text-white' : ''}`}>
              <span className={`truncate ${r.id.startsWith('f:') ? 'font-mono text-xs' : ''}`}>{r.label}</span>
              {r.hint && <Kbd>{r.hint}</Kbd>}
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
