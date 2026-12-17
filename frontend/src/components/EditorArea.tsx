import { Check, FileCode2, X } from 'lucide-react'
import { lazy, Suspense } from 'react'
import { lineStats } from '../lib/patch'
import { basename, languageFor } from '../lib/paths'
import { dataUrlFor } from '../lib/preview'
import { useProject } from '../store/project'
import { useSettings } from '../store/settings'
import { useUi } from '../store/ui'
import { InlineEdit } from './InlineEdit'
import { isMac, Kbd, modKey, Spinner, useIsMobile } from './ui'

const CodeEditor = lazy(() => import('./MonacoViews'))

export function EditorArea() {
  const openTabs = useProject((s) => s.openTabs)
  const activePath = useProject((s) => s.activePath)
  const pending = useProject((s) => s.pending)
  const files = useProject((s) => s.files)
  const setActive = useProject((s) => s.setActive)
  const closeFile = useProject((s) => s.closeFile)
  const inlineEditOpen = useUi((s) => s.inlineEditOpen)
  const reveal = useUi((s) => s.reveal)
  const dark = useSettings((s) => s.dark)
  const mobile = useIsMobile()

  const entry = activePath ? (pending[activePath] ? pending[activePath].proposed : (files[activePath] ?? null)) : null
  const change = activePath ? pending[activePath] : undefined

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 overflow-x-auto border-b border-zinc-200 bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900" role="tablist" aria-label="Open files">
        {openTabs.map((path) => {
          const active = path === activePath
          const p = pending[path]
          return (
            <div
              key={path}
              role="tab"
              aria-selected={active}
              className={`group flex shrink-0 items-center gap-1.5 border-r border-zinc-200 py-1.5 pr-1 pl-3 text-[13px] dark:border-zinc-800 ${active ? 'bg-white text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100' : 'cursor-pointer text-zinc-600 hover:bg-zinc-200/60 dark:text-zinc-400 dark:hover:bg-zinc-800/60'}`}
              onClick={() => setActive(path)}
              title={path}
            >
              <span className={p ? (p.proposed === null ? 'line-through' : 'text-amber-600 dark:text-amber-400') : ''}>{basename(path)}</span>
              {p && <span className="size-1.5 rounded-full bg-amber-500" aria-label="Has pending AI changes" />}
              <button
                type="button"
                className="icon-btn !size-5 opacity-60 hover:opacity-100"
                aria-label={`Close ${basename(path)}`}
                onClick={(e) => {
                  e.stopPropagation()
                  closeFile(path)
                }}
              >
                <X className="size-3" />
              </button>
            </div>
          )
        })}
      </div>

      {change && activePath && <PendingBanner path={activePath} />}

      <div className="relative min-h-0 flex-1">
        {inlineEditOpen && <InlineEdit />}
        {!activePath || (!entry && !change) ? (
          <EmptyState />
        ) : change && change.proposed === null ? (
          <div className="flex h-full items-center justify-center p-6 text-center text-sm text-zinc-500">This file will be deleted when you accept the change.</div>
        ) : entry?.binary ? (
          <BinaryView path={activePath} content={entry.content} />
        ) : entry ? (
          <Suspense fallback={<div className="flex h-full items-center justify-center text-zinc-500"><Spinner /></div>}>
            <CodeEditor
              path={activePath}
              value={entry.content}
              language={languageFor(activePath)}
              dark={dark}
              wordWrap={mobile}
              reveal={reveal && reveal.path === activePath ? { line: reveal.line, n: reveal.n } : null}
              onChange={(v) => useProject.getState().userWrite(activePath, v)}
              onCursor={(line) => useUi.getState().setCursor(activePath, line)}
              onInlineEdit={(sel) => {
                useUi.getState().setSelection({ path: activePath, ...sel })
                useUi.getState().setInlineEdit(true)
              }}
              onPalette={(mode) => useUi.getState().setPalette(true, mode)}
            />
          </Suspense>
        ) : null}
      </div>
    </div>
  )
}

function PendingBanner({ path }: { path: string }) {
  const p = useProject((s) => s.pending[path])
  const accept = useProject((s) => s.acceptChange)
  const reject = useProject((s) => s.rejectChange)
  if (!p) return null
  const { added, removed } = lineStats(p.original?.content ?? null, p.proposed?.content ?? null)
  const kind = p.original === null ? 'New file' : p.proposed === null ? 'Deleted' : 'Changed by AI'
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-amber-300 bg-amber-50 px-3 py-1.5 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/60 dark:text-amber-200">
      <span className="font-medium">{kind}</span>
      <span className="font-mono text-emerald-700 dark:text-emerald-400">+{added}</span>
      <span className="font-mono text-red-700 dark:text-red-400">-{removed}</span>
      <span className="flex-1" />
      <button type="button" className="btn !h-6 !px-2 !text-xs" onClick={() => useUi.getState().setCenterView('review')}>
        View diff
      </button>
      <button type="button" className="btn !h-6 !px-2 !text-xs" onClick={() => reject(path)}>
        <X className="size-3" /> Reject
      </button>
      <button type="button" className="btn btn-primary !h-6 !px-2 !text-xs" onClick={() => accept(path)}>
        <Check className="size-3" /> Accept
      </button>
    </div>
  )
}

function EmptyState() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-zinc-500">
      <FileCode2 className="size-9 opacity-40" />
      <p className="text-sm">Open a file from the explorer, or ask the assistant to build something.</p>
      <p className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs">
        <span><Kbd>{modKey}</Kbd> <Kbd>P</Kbd> open file</span>
        <span><Kbd>{modKey}</Kbd> <Kbd>{isMac ? '⇧' : 'Shift'}</Kbd> <Kbd>P</Kbd> commands</span>
        <span><Kbd>{modKey}</Kbd> <Kbd>K</Kbd> edit with AI</span>
      </p>
    </div>
  )
}

function BinaryView({ path, content }: { path: string; content: string }) {
  const url = dataUrlFor(path, { content, binary: true })
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 overflow-auto p-6 text-center text-sm text-zinc-500">
      {url ? <img src={url} alt={path} className="max-h-[70%] max-w-full rounded border border-zinc-200 bg-[repeating-conic-gradient(#e4e4e7_0_25%,transparent_0_50%)] bg-[length:16px_16px] dark:border-zinc-800" /> : null}
      <p>{url ? 'Image file' : 'Binary file: it cannot be shown as text.'}</p>
    </div>
  )
}
