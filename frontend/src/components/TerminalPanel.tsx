import { Play, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { attachTerminalSink, bootRuntime, resizeShell, runtimeSupported, sendInput, startShell, useRuntime } from '../lib/runtime'
import { useProject } from '../store/project'
import { useSettings } from '../store/settings'
import { Spinner } from './ui'

export function TerminalPanel() {
  const status = useRuntime((s) => s.status)
  const reason = useRuntime((s) => s.reason)
  const running = useRuntime((s) => s.running)

  const start = () => void bootRuntime(useProject.getState().effective())

  return (
    <div className="flex h-full min-h-0 flex-col bg-zinc-50 dark:bg-zinc-950">
      <div className="flex shrink-0 items-center gap-2 border-b border-zinc-200 px-3 py-1 text-xs dark:border-zinc-800">
        <span className="font-medium">Terminal</span>
        {running && (
          <span className="flex min-w-0 items-center gap-1 text-zinc-500">
            <Spinner className="size-3" /> <span className="truncate">{running}</span>
          </span>
        )}
      </div>
      <div className="min-h-0 flex-1">
        {status === 'ready' ? (
          <XtermView />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-4 text-center text-sm text-zinc-600 dark:text-zinc-400">
            {runtimeSupported() && status !== 'error' ? (
              <>
                <p className="max-w-md">Run Node.js and npm inside your browser. The runtime downloads on first use. Installed packages are not saved: run npm install again after reloading the page.</p>
                <button type="button" className="btn btn-primary" onClick={start} disabled={status === 'booting'}>
                  {status === 'booting' ? <Spinner className="size-3.5" /> : <Play className="size-3.5" />} {status === 'booting' ? 'Starting...' : 'Start terminal'}
                </button>
              </>
            ) : (
              <p className="max-w-md text-xs text-amber-700 dark:text-amber-400">{reason}</p>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function XtermView() {
  const host = useRef<HTMLDivElement>(null)
  const dark = useSettings((s) => s.dark)
  const termRef = useRef<import('@xterm/xterm').Terminal | null>(null)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    let disposed = false
    let cleanup = () => {}
    void (async () => {
      const [{ Terminal }, { FitAddon }] = await Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit'), import('@xterm/xterm/css/xterm.css')])
      if (disposed || !host.current) return
      const term = new Terminal({ fontSize: 12, fontFamily: 'ui-monospace, Menlo, Consolas, monospace', cursorBlink: true, convertEol: false, scrollback: 3000, theme: themeFor(dark) })
      const fit = new FitAddon()
      term.loadAddon(fit)
      term.open(host.current)
      fit.fit()
      termRef.current = term
      term.write(attachTerminalSink((d) => term.write(d)))
      const sub = term.onData((d) => sendInput(d))
      await startShell(term.cols || 80, term.rows || 24)
      const ro = new ResizeObserver(() => {
        try {
          fit.fit()
          resizeShell(term.cols, term.rows)
        } catch {
          // hidden while resizing
        }
      })
      ro.observe(host.current)
      setReady(true)
      cleanup = () => {
        ro.disconnect()
        sub.dispose()
        attachTerminalSink(null)
        term.dispose()
        termRef.current = null
      }
    })()
    return () => {
      disposed = true
      cleanup()
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (termRef.current) termRef.current.options.theme = themeFor(dark)
  }, [dark])

  return (
    <div className="relative size-full">
      <div ref={host} className="size-full" />
      {ready && (
        <button type="button" className="icon-btn absolute top-1 right-3 z-10 bg-zinc-100/70 dark:bg-zinc-800/70" title="Clear" aria-label="Clear terminal" onClick={() => termRef.current?.clear()}>
          <Trash2 className="size-3.5" />
        </button>
      )}
    </div>
  )
}

function themeFor(dark: boolean) {
  return dark
    ? { background: '#09090b', foreground: '#e4e4e7', cursor: '#e4e4e7', selectionBackground: '#3f3f46' }
    : { background: '#fafafa', foreground: '#18181b', cursor: '#18181b', selectionBackground: '#c7d2fe' }
}
