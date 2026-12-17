import { AlertTriangle, Ban, Check, ChevronDown, ChevronRight, ClipboardCheck, FilePen, FilePlus2, FileSearch, FileText, FileX2, ListTree, RefreshCw, Settings as SettingsIcon, Terminal, Wrench, X } from 'lucide-react'
import { memo, useEffect, useState } from 'react'
import { hideToolBlocks, Markdown } from './Markdown'
import { CopyButton, formatWait, Spinner } from './ui'
import { providerLabel, type Msg, type Slot, type ToolCall } from '../lib/types'
import { truncate } from '../lib/tokens'
import { useChat } from '../store/chat'
import { useSettings } from '../store/settings'
import { useUi } from '../store/ui'

const TOOL_ICON: Record<string, typeof FileText> = {
  list_files: ListTree,
  read_file: FileText,
  search_code: FileSearch,
  create_file: FilePlus2,
  edit_file: FilePen,
  delete_file: FileX2,
  run_command: Terminal,
}

function callTarget(call: ToolCall | undefined): string {
  if (!call) return ''
  try {
    const a = JSON.parse(call.arguments) as Record<string, unknown>
    return String(a.path ?? a.directory ?? a.query ?? a.command ?? '')
  } catch {
    return ''
  }
}

export const MessageView = memo(function MessageView({ msg, call, isLast }: { msg: Msg; call?: ToolCall; isLast: boolean }) {
  if (msg.role === 'tool') return <ToolRow msg={msg} call={call} />
  if (msg.role === 'user') {
    if (msg.meta?.kind === 'autofix') {
      return (
        <div className="mx-1 flex items-start gap-2 rounded-lg border border-dashed border-amber-400 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
          <Wrench className="mt-0.5 size-3.5 shrink-0" />
          <div className="min-w-0">
            <div className="font-medium">Automatic fix</div>
            <div className="break-words whitespace-pre-wrap opacity-80">{truncate(msg.content, 280)}</div>
          </div>
        </div>
      )
    }
    return (
      <div className="flex justify-end">
        <div className="max-w-[88%] rounded-2xl rounded-br-sm bg-indigo-600 px-3 py-2 text-[14px] break-words whitespace-pre-wrap text-white">{msg.content}</div>
      </div>
    )
  }
  if (msg.meta?.kind === 'notice') return <Notice msg={msg} />
  if (msg.meta?.kind === 'error') return <ErrorCard msg={msg} isLast={isLast} />
  return <AssistantMessage msg={msg} />
})

function AssistantMessage({ msg }: { msg: Msg }) {
  const text = hideToolBlocks(msg.content)
  const calls = msg.toolCalls?.length ?? 0
  if (!text && !msg.streaming) return null
  const plan = msg.meta?.plan
  const state = msg.meta?.planState
  const running = useChat((s) => s.running)
  return (
    <div className="min-w-0">
      {msg.meta?.model && (
        <div className="mb-0.5 flex items-center gap-1 text-[11px] text-zinc-500">
          <span className={`rounded px-1 font-medium ${msg.meta.slot === 'smart' ? 'bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300' : 'bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300'}`}>{msg.meta.slot === 'smart' ? 'SMART' : 'FAST'}</span>
          <span className="truncate">{msg.meta.model}</span>
        </div>
      )}
      <div className={plan ? 'rounded-lg border border-indigo-300 bg-indigo-50/60 p-3 dark:border-indigo-800 dark:bg-indigo-950/30' : ''}>
        {text ? <Markdown text={text} /> : msg.streaming ? <Spinner className="size-3.5 text-zinc-400" /> : null}
        {msg.streaming && text && <span className="cp-pulse ml-0.5 inline-block h-3.5 w-1.5 translate-y-0.5 bg-zinc-400" aria-hidden />}
        {plan && (
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-indigo-200 pt-2 dark:border-indigo-900">
            {state === 'pending' ? (
              <>
                <button type="button" className="btn btn-primary" disabled={running} onClick={() => void useChat.getState().approvePlan(msg.id)}>
                  <ClipboardCheck className="size-3.5" /> Approve and build
                </button>
                <button type="button" className="btn" disabled={running} onClick={() => useChat.getState().discardPlan(msg.id)}>
                  Discard
                </button>
                <span className="text-xs text-zinc-500">Or reply to change the plan.</span>
              </>
            ) : (
              <span className="text-xs text-zinc-500">{state === 'approved' ? 'Plan approved.' : 'Plan discarded.'}</span>
            )}
          </div>
        )}
      </div>
      {!msg.streaming && text && !plan && calls === 0 && (
        <div className="mt-0.5 flex justify-end"><CopyButton text={text} label="Copy reply" /></div>
      )}
    </div>
  )
}

function Notice({ msg }: { msg: Msg }) {
  const files = msg.meta?.changedFiles
  return (
    <div className="flex flex-wrap items-center justify-center gap-2 rounded-md bg-zinc-100 px-3 py-1.5 text-center text-xs text-zinc-600 dark:bg-zinc-800/70 dark:text-zinc-400">
      <span className="break-words whitespace-pre-wrap">{msg.content}</span>
      {files && files.length > 0 && (
        <button type="button" className="btn !h-6 !px-2 !text-xs" onClick={() => {
          useUi.getState().setCenterView('review')
          useUi.getState().setMobileTab('code')
        }}>
          Review changes
        </button>
      )}
    </div>
  )
}

function ErrorCard({ msg, isLast }: { msg: Msg; isLast: boolean }) {
  const err = msg.meta?.error
  const settings = useSettings((s) => s.settings)
  const running = useChat((s) => s.running)
  const [left, setLeft] = useState(() => Math.max(0, Math.ceil(((err?.retryAfter ?? 0) * 1000 - (Date.now() - msg.createdAt)) / 1000)))
  useEffect(() => {
    if (!err?.retryAfter || left <= 0) return
    const t = setInterval(() => setLeft(Math.max(0, Math.ceil((err.retryAfter! * 1000 - (Date.now() - msg.createdAt)) / 1000))), 500)
    return () => clearInterval(t)
  }, [err?.retryAfter, left, msg.createdAt])
  if (!err) return null

  // Other configured slots on a different provider can take over after a rate limit.
  const others: { slot: Slot; provider: string; model: string }[] = []
  if (err.code === 'rate_limit') {
    for (const slot of ['fast', 'smart'] as const) {
      const c = settings[slot]
      if (c?.model && c.provider !== err.provider && settings.keys[c.provider]?.trim()) others.push({ slot, provider: providerLabel(c.provider), model: c.model })
    }
  }
  const title =
    err.code === 'rate_limit' ? 'Rate limit reached' : err.code === 'auth' ? 'API key problem' : err.code === 'network' || err.code === 'config' ? 'Cannot reach the server' : err.code === 'too_large' ? 'Request too large' : 'The request failed'

  return (
    <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm dark:border-red-900 dark:bg-red-950/40" role="alert">
      <div className="flex items-center gap-2 font-medium text-red-800 dark:text-red-300">
        <AlertTriangle className="size-4" /> {title}
      </div>
      <p className="mt-1 text-red-900 dark:text-red-200">{err.message}</p>
      {err.code === 'too_large' && <p className="mt-1 text-xs text-red-800 dark:text-red-300">Lower the context budget in Settings, or start a new chat.</p>}
      {err.code === 'rate_limit' && err.retryAfter !== undefined && (
        <p className="mt-1 text-xs text-red-800 dark:text-red-300">{left > 0 ? `You can try again in ${formatWait(left)}.` : 'You can try again now.'}</p>
      )}
      {isLast && (
        <div className="mt-2 flex flex-wrap gap-2">
          {err.code === 'auth' && (
            <button type="button" className="btn" onClick={() => useUi.getState().openDialog('settings', 'providers')}>
              <SettingsIcon className="size-3.5" /> Open settings
            </button>
          )}
          <button type="button" className="btn" disabled={running} onClick={() => void useChat.getState().retry()}>
            <RefreshCw className="size-3.5" /> {err.code === 'rate_limit' && left > 0 ? `Retry (${formatWait(left)})` : 'Retry'}
          </button>
          {others.map((o) => (
            <button key={o.slot} type="button" className="btn btn-primary" disabled={running} onClick={() => void useChat.getState().retry({ slot: o.slot })}>
              Try with {o.provider} ({o.slot.toUpperCase()})
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function ToolRow({ msg, call }: { msg: Msg; call?: ToolCall }) {
  const [open, setOpen] = useState(false)
  const name = msg.toolName ?? call?.name ?? 'tool'
  const Icon = TOOL_ICON[name] ?? Wrench
  const target = callTarget(call)
  const status = msg.streaming ? 'running' : (msg.toolStatus ?? 'ok')
  const summary = msg.meta?.summary
  return (
    <div className="rounded-md border border-zinc-200 bg-zinc-50 text-xs dark:border-zinc-800 dark:bg-zinc-900/60">
      <button type="button" className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <Icon className="size-3.5 shrink-0 text-zinc-500" />
        <span className="font-medium">{name}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-zinc-500" title={target}>{target}</span>
        {summary && !msg.streaming && <span className="shrink-0 text-zinc-500">{summary}</span>}
        {status === 'running' ? <Spinner className="size-3.5 shrink-0" /> : status === 'ok' ? <Check className="size-3.5 shrink-0 text-emerald-500" /> : status === 'denied' ? <Ban className="size-3.5 shrink-0 text-amber-500" /> : <X className="size-3.5 shrink-0 text-red-500" />}
        {open ? <ChevronDown className="size-3.5 shrink-0" /> : <ChevronRight className="size-3.5 shrink-0" />}
      </button>
      {open && <pre className="max-h-56 overflow-auto border-t border-zinc-200 p-2 font-mono text-[11px] break-words whitespace-pre-wrap dark:border-zinc-800">{truncate(msg.content || '(no output)', 4000)}</pre>}
    </div>
  )
}
