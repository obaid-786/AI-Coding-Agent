import { AlertTriangle, ExternalLink, Play, RefreshCw, Wrench } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { buildStaticPreview, findEntryHtml, locateError, type StaticPreview } from '../lib/preview'
import { bootRuntime, runtimeSupported, typeCommand, useRuntime } from '../lib/runtime'
import { useChat } from '../store/chat'
import { useProject } from '../store/project'
import { useUi } from '../store/ui'
import { Spinner } from './ui'

export function PreviewPanel() {
  const files = useProject((s) => s.files)
  const pending = useProject((s) => s.pending)
  const previewUrl = useRuntime((s) => s.previewUrl)
  const status = useRuntime((s) => s.status)
  const reason = useRuntime((s) => s.reason)
  const issues = useRuntime((s) => s.issues)
  const running = useChat((s) => s.running)
  const frame = useRef<HTMLIFrameElement>(null)
  const [nonce, setNonce] = useState(0)
  const [built, setBuilt] = useState<StaticPreview | null>(null)

  const effective = useMemo(() => useProject.getState().effective(), [files, pending]) // eslint-disable-line react-hooks/exhaustive-deps
  const entry = useMemo(() => findEntryHtml(effective), [effective])
  const hasPackage = !!effective['package.json']

  // Rebuild the static page shortly after the files stop changing.
  useEffect(() => {
    if (previewUrl || !entry) {
      setBuilt(null)
      return
    }
    const t = setTimeout(() => {
      useRuntime.getState().clearIssues()
      setBuilt(buildStaticPreview(effective, entry))
    }, 400)
    return () => clearTimeout(t)
  }, [effective, entry, previewUrl, nonce])

  // Errors from the sandboxed static page arrive as messages.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return
      const d = e.data as { __codepilot?: boolean; message?: string; line?: number }
      if (!d?.__codepilot || !d.message) return
      useRuntime.getState().addIssue({ message: d.message, location: built ? locateError(built.ranges, d.line) : undefined })
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [built])

  const startNode = async () => {
    useUi.getState().setTerminalOpen(true)
    if (await bootRuntime(useProject.getState().effective())) {
      await typeCommand('npm install && npm run dev')
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b border-zinc-200 px-2 py-1 dark:border-zinc-800">
        <span className="min-w-0 flex-1 truncate px-1 text-xs text-zinc-500">{previewUrl ? 'Dev server' : entry ? `Static page: ${entry}` : 'Preview'}</span>
        <button type="button" className="icon-btn" onClick={() => setNonce((n) => n + 1)} title="Reload preview" aria-label="Reload preview">
          <RefreshCw className="size-4" />
        </button>
        {previewUrl && (
          <a className="icon-btn" href={previewUrl} target="_blank" rel="noopener noreferrer" title="Open in a new tab" aria-label="Open in a new tab">
            <ExternalLink className="size-4" />
          </a>
        )}
      </div>

      <div className="relative min-h-0 flex-1 bg-white">
        {previewUrl ? (
          <iframe key={`${previewUrl}-${nonce}`} ref={frame} src={previewUrl} title="Live preview" className="size-full border-0" sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups" allow="clipboard-write" />
        ) : built ? (
          <iframe key={nonce} ref={frame} srcDoc={built.html} title="Live preview" className="size-full border-0" sandbox="allow-scripts allow-forms allow-modals allow-popups" />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-3 bg-zinc-50 p-6 text-center text-sm text-zinc-600 dark:bg-zinc-900 dark:text-zinc-400">
            {hasPackage ? (
              <>
                <p className="max-w-sm">This project needs Node.js to run. Start the in-browser runtime to install packages and start the dev server.</p>
                {runtimeSupported() && status !== 'error' ? (
                  <button type="button" className="btn btn-primary" onClick={() => void startNode()} disabled={status === 'booting'}>
                    {status === 'booting' ? <Spinner className="size-3.5" /> : <Play className="size-3.5" />} Install and start
                  </button>
                ) : (
                  <p className="max-w-sm text-xs text-amber-700 dark:text-amber-400">{reason}</p>
                )}
              </>
            ) : (
              <p className="max-w-sm">There is nothing to preview yet. Add an index.html file, or ask the assistant to build a page.</p>
            )}
          </div>
        )}
      </div>

      {issues.length > 0 && (
        <div className="max-h-32 shrink-0 overflow-y-auto border-t border-red-300 bg-red-50 p-2 text-xs dark:border-red-900 dark:bg-red-950/50">
          <div className="mb-1 flex items-center gap-2 font-medium text-red-800 dark:text-red-300">
            <AlertTriangle className="size-3.5" /> {issues.length} error{issues.length === 1 ? '' : 's'} in the preview
            <span className="flex-1" />
            <button type="button" className="btn !h-6 !px-2 !text-xs" disabled={running} onClick={() => void useChat.getState().fixIssues()}>
              <Wrench className="size-3" /> Fix with AI
            </button>
          </div>
          <ul className="space-y-0.5 font-mono text-red-900 dark:text-red-200">
            {issues.map((i, n) => (
              <li key={n} className="break-words">{i.location ? `${i.location}: ` : ''}{i.message}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
