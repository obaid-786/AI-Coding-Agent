import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { useBackend } from '../store/backend'
import { useUi } from '../store/ui'
import { Spinner } from './ui'

export function ConfirmHost() {
  const confirm = useUi((s) => s.confirms[0])
  const resolve = useUi((s) => s.resolveConfirm)
  const yes = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!confirm) return
    yes.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') resolve(confirm.id, false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [confirm, resolve])
  if (!confirm) return null
  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4" role="alertdialog" aria-modal="true" aria-label={confirm.title}>
      <div className="w-full rounded-t-xl border border-zinc-200 bg-white p-4 shadow-2xl sm:max-w-md sm:rounded-xl dark:border-zinc-800 dark:bg-zinc-900">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <AlertTriangle className={`size-4 ${confirm.danger ? 'text-red-500' : 'text-amber-500'}`} />
          {confirm.title}
        </h2>
        <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">{confirm.body}</p>
        {confirm.code && <pre className="mt-3 max-h-40 overflow-auto rounded-md border border-zinc-200 bg-zinc-100 p-2.5 font-mono text-xs break-all whitespace-pre-wrap dark:border-zinc-800 dark:bg-zinc-950">{confirm.code}</pre>}
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" className="btn" onClick={() => resolve(confirm.id, false)}>
            Cancel
          </button>
          <button ref={yes} type="button" className={`btn ${confirm.danger ? 'btn-danger' : 'btn-primary'}`} onClick={() => resolve(confirm.id, true)}>
            {confirm.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}

export function Toasts() {
  const toasts = useUi((s) => s.toasts)
  const dismiss = useUi((s) => s.dismissToast)
  return (
    <div className="pointer-events-none fixed right-3 bottom-3 z-[70] flex w-[min(24rem,calc(100vw-1.5rem))] flex-col gap-2" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className="pointer-events-auto flex items-start gap-2 rounded-lg border border-zinc-200 bg-white p-3 text-sm shadow-lg dark:border-zinc-700 dark:bg-zinc-800">
          {t.kind === 'error' ? <AlertTriangle className="mt-0.5 size-4 shrink-0 text-red-500" /> : t.kind === 'success' ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-500" /> : <Info className="mt-0.5 size-4 shrink-0 text-indigo-500" />}
          <span className="min-w-0 flex-1 break-words">{t.text}</span>
          <button type="button" className="icon-btn !size-5" onClick={() => dismiss(t.id)} aria-label="Dismiss">
            <X className="size-3" />
          </button>
        </div>
      ))}
    </div>
  )
}

/** Shown while the free backend wakes up, or when it cannot be reached. */
export function BackendBanner() {
  const status = useBackend((s) => s.status)
  const attempts = useBackend((s) => s.attempts)
  const connect = useBackend((s) => s.connect)
  if (status === 'ready' || status === 'idle') return null
  if (status === 'unconfigured') {
    return (
      <div className="border-b border-amber-300 bg-amber-50 px-3 py-1.5 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
        The backend address is not set. Set <code className="font-mono">VITE_API_URL</code> when you build the app (see the README).
      </div>
    )
  }
  if (status === 'offline') {
    return (
      <div className="flex items-center gap-3 border-b border-red-300 bg-red-50 px-3 py-1.5 text-xs text-red-900 dark:border-red-900 dark:bg-red-950 dark:text-red-200">
        <span>The server did not answer. Check that it is deployed and that ALLOWED_ORIGINS includes this site.</span>
        <button type="button" className="btn !h-6 !px-2 !text-xs" onClick={() => void connect()}>
          Try again
        </button>
      </div>
    )
  }
  return (
    <div className="flex items-center gap-2 border-b border-indigo-300 bg-indigo-50 px-3 py-1.5 text-xs text-indigo-900 dark:border-indigo-900 dark:bg-indigo-950 dark:text-indigo-200" role="status">
      <Spinner className="size-3.5" />
      <span>
        {status === 'checking' ? 'Connecting to the server...' : 'Waking server...'}
        {status === 'waking' && attempts > 1 ? ' The free plan can take about a minute after being idle.' : ''}
      </span>
    </div>
  )
}
