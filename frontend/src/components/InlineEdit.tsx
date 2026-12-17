import { Check, Sparkles, X } from 'lucide-react'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { ApiError, streamChat } from '../lib/api'
import { INLINE_EDIT_PROMPT } from '../lib/agent/prompts'
import { resolveSlot } from '../lib/agent/router'
import { extractCode, replaceLines } from '../lib/inline'
import { languageFor } from '../lib/paths'
import { estimateTokens } from '../lib/tokens'
import { useBackend } from '../store/backend'
import { useProject } from '../store/project'
import { useSettings } from '../store/settings'
import { useUi } from '../store/ui'
import { useUsage } from '../store/usage'
import { Spinner } from './ui'

const DiffView = lazy(() => import('./MonacoViews').then((m) => ({ default: m.DiffView })))

export function InlineEdit() {
  const selection = useUi((s) => s.selection)
  const close = () => {
    useUi.getState().setInlineEdit(false)
    useUi.getState().setSelection(null)
  }
  const dark = useSettings((s) => s.dark)
  const [instruction, setInstruction] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<string | null>(null)
  const abort = useRef<AbortController | null>(null)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    input.current?.focus()
    return () => abort.current?.abort()
  }, [])
  if (!selection) return null

  const run = async () => {
    const { settings } = useSettings.getState()
    // Small, targeted edits use the FAST model.
    const r = resolveSlot(settings, 'fast')
    const key = r ? settings.keys[r.config.provider]?.trim() : undefined
    if (!r || !key) {
      setError('Choose a model and add an API key in Settings first.')
      return
    }
    setBusy(true)
    setError('')
    abort.current = new AbortController()
    try {
      await useBackend.getState().ensureReady()
      const content = useProject.getState().getText(selection.path) ?? ''
      const lines = content.split('\n')
      const before = lines.slice(Math.max(0, selection.startLine - 21), selection.startLine - 1).join('\n')
      const after = lines.slice(selection.endLine, selection.endLine + 20).join('\n')
      const user = `File: ${selection.path}\n\nContext before (do not change):\n${before}\n\nSelected code (lines ${selection.startLine}-${selection.endLine}):\n${selection.text}\n\nContext after (do not change):\n${after}\n\nInstruction: ${instruction}`
      const res = await streamChat({
        provider: r.config.provider,
        apiKey: key,
        model: r.config.model,
        messages: [
          { role: 'system', content: INLINE_EDIT_PROMPT },
          { role: 'user', content: user },
        ],
        temperature: 0.2,
        signal: abort.current.signal,
      })
      useUsage.getState().record(r.config.provider, res.usage?.input ?? estimateTokens(user), res.usage?.output ?? estimateTokens(res.text))
      const code = extractCode(res.text)
      if (!code.trim() && selection.text.trim()) throw new ApiError('upstream', 'The model returned no code. Try rephrasing.')
      setResult(code)
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) setError(e instanceof Error ? e.message : 'The edit failed.')
    } finally {
      setBusy(false)
    }
  }

  const apply = () => {
    if (result === null) return
    const content = useProject.getState().getText(selection.path)
    if (content === null) return
    useProject.getState().userWrite(selection.path, replaceLines(content, selection.startLine, selection.endLine, result))
    close()
  }

  if (result !== null) {
    return (
      <div className="absolute inset-x-2 top-2 z-30 flex max-h-[80%] flex-col rounded-lg border border-zinc-300 bg-white shadow-xl dark:border-zinc-700 dark:bg-zinc-900">
        <div className="flex items-center justify-between border-b border-zinc-200 px-3 py-2 text-sm dark:border-zinc-800">
          <span className="font-medium">Review edit: lines {selection.startLine}-{selection.endLine}</span>
          <div className="flex gap-2">
            <button type="button" className="btn" onClick={() => setResult(null)}>
              Back
            </button>
            <button type="button" className="btn" onClick={close}>
              <X className="size-3.5" /> Reject
            </button>
            <button type="button" className="btn btn-primary" onClick={apply} autoFocus>
              <Check className="size-3.5" /> Accept
            </button>
          </div>
        </div>
        <div className="h-64 min-h-0">
          <Suspense fallback={<Spinner />}>
            <DiffView path={`inline:${selection.path}`} original={selection.text} modified={result} language={languageFor(selection.path)} dark={dark} inline />
          </Suspense>
        </div>
      </div>
    )
  }

  return (
    <div className="absolute inset-x-2 top-2 z-30 rounded-lg border border-indigo-400 bg-white p-2 shadow-xl dark:border-indigo-500 dark:bg-zinc-900">
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (instruction.trim() && !busy) void run()
        }}
      >
        <Sparkles className="size-4 shrink-0 text-indigo-500" />
        <input
          ref={input}
          className="input !h-8 flex-1"
          placeholder={`Describe the change to lines ${selection.startLine}-${selection.endLine}`}
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') close()
          }}
          disabled={busy}
          aria-label="Edit instruction"
        />
        {busy ? (
          <button type="button" className="btn" onClick={() => abort.current?.abort()}>
            <Spinner className="size-3.5" /> Stop
          </button>
        ) : (
          <button type="submit" className="btn btn-primary" disabled={!instruction.trim()}>
            Edit
          </button>
        )}
        <button type="button" className="icon-btn" onClick={close} aria-label="Close">
          <X className="size-4" />
        </button>
      </form>
      {error && <p className="mt-1.5 text-xs text-red-600 dark:text-red-400">{error}</p>}
    </div>
  )
}
