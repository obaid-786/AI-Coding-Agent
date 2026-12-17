import { Check, FilePlus2, FileX2, FileDiff, X } from 'lucide-react'
import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { lineStats } from '../lib/patch'
import { basename, languageFor } from '../lib/paths'
import { useProject } from '../store/project'
import { useSettings } from '../store/settings'
import { useUi } from '../store/ui'
import { Spinner, useIsMobile } from './ui'

const DiffView = lazy(() => import('./MonacoViews').then((m) => ({ default: m.DiffView })))

export function ReviewPanel() {
  const pending = useProject((s) => s.pending)
  const accept = useProject((s) => s.acceptChange)
  const reject = useProject((s) => s.rejectChange)
  const acceptAll = useProject((s) => s.acceptAll)
  const rejectAll = useProject((s) => s.rejectAll)
  const dark = useSettings((s) => s.dark)
  const mobile = useIsMobile()
  const paths = useMemo(() => Object.keys(pending).sort(), [pending])
  const [selected, setSelected] = useState<string | null>(null)
  const current = selected && pending[selected] ? selected : (paths[0] ?? null)

  useEffect(() => {
    if (paths.length === 0) useUi.getState().setCenterView('code')
  }, [paths.length])

  const p = current ? pending[current] : null
  if (!p || !current) {
    return <div className="flex h-full items-center justify-center p-6 text-sm text-zinc-500">No changes to review.</div>
  }
  const stats = (path: string) => lineStats(pending[path].original?.content ?? null, pending[path].proposed?.content ?? null)

  return (
    <div className="flex h-full min-h-0 flex-col md:flex-row">
      <div className="flex max-h-44 shrink-0 flex-col border-b border-zinc-200 md:max-h-none md:w-60 md:border-r md:border-b-0 dark:border-zinc-800">
        <div className="flex items-center gap-1.5 border-b border-zinc-200 p-2 dark:border-zinc-800">
          <button type="button" className="btn btn-primary !h-7 flex-1 !px-2 !text-xs" onClick={acceptAll}>
            <Check className="size-3" /> Accept all
          </button>
          <button type="button" className="btn !h-7 flex-1 !px-2 !text-xs" onClick={rejectAll}>
            <X className="size-3" /> Reject all
          </button>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto">
          {paths.map((path) => {
            const ch = pending[path]
            const st = stats(path)
            const Icon = ch.original === null ? FilePlus2 : ch.proposed === null ? FileX2 : FileDiff
            return (
              <li key={path}>
                <button
                  type="button"
                  onClick={() => setSelected(path)}
                  className={`flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[13px] ${path === current ? 'bg-indigo-50 dark:bg-indigo-950/50' : 'hover:bg-zinc-100 dark:hover:bg-zinc-800/60'}`}
                  title={path}
                >
                  <Icon className={`size-3.5 shrink-0 ${ch.original === null ? 'text-emerald-500' : ch.proposed === null ? 'text-red-500' : 'text-amber-500'}`} />
                  <span className="min-w-0 flex-1 truncate">{basename(path)}</span>
                  <span className="font-mono text-[11px] text-emerald-600 dark:text-emerald-400">+{st.added}</span>
                  <span className="font-mono text-[11px] text-red-600 dark:text-red-400">-{st.removed}</span>
                </button>
              </li>
            )
          })}
        </ul>
      </div>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center gap-2 border-b border-zinc-200 px-3 py-1.5 text-xs dark:border-zinc-800">
          <span className="min-w-0 flex-1 truncate font-mono" title={current}>{current}</span>
          <button type="button" className="btn !h-6 !px-2 !text-xs" onClick={() => reject(current)}>
            <X className="size-3" /> Reject
          </button>
          <button type="button" className="btn btn-primary !h-6 !px-2 !text-xs" onClick={() => accept(current)}>
            <Check className="size-3" /> Accept
          </button>
        </div>
        <div className="min-h-0 flex-1">
          {p.original?.binary || p.proposed?.binary ? (
            <div className="flex h-full items-center justify-center text-sm text-zinc-500">Binary file</div>
          ) : (
            <Suspense fallback={<div className="flex h-full items-center justify-center"><Spinner /></div>}>
              <DiffView path={current} original={p.original?.content ?? ''} modified={p.proposed?.content ?? ''} language={languageFor(current)} dark={dark} inline={mobile} />
            </Suspense>
          )}
        </div>
      </div>
    </div>
  )
}
