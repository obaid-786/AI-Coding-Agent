import { Bot, ClipboardList, KeyRound, MessageSquare, Plus, Trash2, Wand2 } from 'lucide-react'
import { useEffect, useMemo, useRef } from 'react'
import { providerLabel, type Mode, type ToolCall } from '../lib/types'
import { useChat } from '../store/chat'
import { configuredProviders, useSettings } from '../store/settings'
import { useUi } from '../store/ui'
import { MAX_AUTOFIX_TRIES } from '../lib/types'
import { Composer } from './Composer'
import { MessageView } from './MessageView'
import { Spinner } from './ui'

const MODES: { id: Mode; label: string; icon: typeof Bot; hint: string }[] = [
  { id: 'chat', label: 'Chat', icon: MessageSquare, hint: 'Ask questions. No files are changed.' },
  { id: 'plan', label: 'Plan', icon: ClipboardList, hint: 'Get a plan to approve before anything is built.' },
  { id: 'agent', label: 'Agent', icon: Bot, hint: 'The assistant reads and edits files, and asks before running commands.' },
]

export function ChatPanel() {
  const messages = useChat((s) => s.messages)
  const chats = useChat((s) => s.chats)
  const chatId = useChat((s) => s.chatId)
  const running = useChat((s) => s.running)
  const status = useChat((s) => s.status)
  const autoFixTry = useChat((s) => s.autoFixTry)
  const mode = useUi((s) => s.mode)
  const slotChoice = useUi((s) => s.slotChoice)
  const settings = useSettings((s) => s.settings)
  const loaded = useSettings((s) => s.loaded)
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)

  const hasModel = !!(settings.fast?.model || settings.smart?.model) && configuredProviders(settings).length > 0

  // Follow new text, unless the reader has scrolled up.
  useEffect(() => {
    const el = scroller.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [messages, status])

  const callsById = useMemo(() => {
    const map = new Map<string, ToolCall>()
    for (const m of messages) for (const c of m.toolCalls ?? []) map.set(c.id, c)
    return map
  }, [messages])

  const current = MODES.find((m) => m.id === mode) ?? MODES[2]
  const lastIndex = messages.length - 1
  const lastVisible = messages.findLastIndex((m) => m.meta?.kind === 'error')

  return (
    <div className="flex h-full min-h-0 flex-col bg-white dark:bg-zinc-950">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-zinc-200 px-2 py-1.5 dark:border-zinc-800">
        <div className="flex rounded-lg border border-zinc-300 p-0.5 dark:border-zinc-700" role="tablist" aria-label="Mode">
          {MODES.map((m) => (
            <button key={m.id} type="button" role="tab" aria-selected={mode === m.id} disabled={running} title={m.hint} onClick={() => useUi.getState().setMode(m.id)} className={`flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium disabled:opacity-60 ${mode === m.id ? 'bg-indigo-600 text-white' : 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800'}`}>
              <m.icon className="size-3.5" /> {m.label}
            </button>
          ))}
        </div>
        <select className="input !h-7 !w-auto !py-0 !text-xs" value={slotChoice} disabled={running} onChange={(e) => useUi.getState().setSlotChoice(e.target.value as 'auto' | 'fast' | 'smart')} aria-label="Model to use" title="Which model answers. Auto picks FAST or SMART for each request.">
          <option value="auto">Auto model</option>
          <option value="fast">FAST{settings.fast ? `: ${settings.fast.model}` : ''}</option>
          <option value="smart">SMART{settings.smart ? `: ${settings.smart.model}` : ''}</option>
        </select>
        <span className="flex-1" />
        <select className="input !h-7 !w-28 !py-0 !text-xs" value={chatId ?? ''} disabled={running || chats.length === 0} onChange={(e) => void useChat.getState().openChat(e.target.value)} aria-label="Chat history">
          {chats.length === 0 && <option value="">No chats</option>}
          {chats.map((c) => (
            <option key={c.id} value={c.id}>{c.title}</option>
          ))}
        </select>
        <button type="button" className="icon-btn" disabled={running} onClick={() => void useChat.getState().newChat()} title="New chat" aria-label="New chat"><Plus className="size-4" /></button>
        <button type="button" className="icon-btn" disabled={running || !chatId} onClick={() => chatId && void useChat.getState().deleteChat(chatId)} title="Delete this chat" aria-label="Delete this chat"><Trash2 className="size-4" /></button>
      </div>

      <div ref={scroller} className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3" onScroll={(e) => {
        const el = e.currentTarget
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
      }}>
        {loaded && !hasModel && <Onboarding />}
        {messages.length === 0 && hasModel && (
          <div className="mx-auto max-w-sm pt-8 text-center text-sm text-zinc-500">
            <Wand2 className="mx-auto mb-2 size-7 opacity-40" />
            <p>Describe what you want to build or change. Type <b>@</b> to point at a file.</p>
            <p className="mt-2 text-xs">{current.hint}</p>
          </div>
        )}
        {messages.map((m, i) => (
          <MessageView key={m.id} msg={m} call={m.toolCallId ? callsById.get(m.toolCallId) : undefined} isLast={i === lastVisible && i === lastIndex} />
        ))}
      </div>

      {running && (
        <div className="flex shrink-0 items-center gap-2 border-t border-zinc-200 bg-zinc-50 px-3 py-1.5 text-xs text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400" role="status">
          <Spinner className="size-3.5" />
          <span className="min-w-0 flex-1 truncate">{status || 'Working...'}</span>
          {autoFixTry > 0 && <span className="shrink-0 rounded bg-amber-100 px-1.5 text-amber-800 dark:bg-amber-950 dark:text-amber-300">auto-fix {autoFixTry}/{MAX_AUTOFIX_TRIES}</span>}
        </div>
      )}
      <Composer disabled={!hasModel} placeholder={hasModel ? `${current.label} mode: ask or describe a task` : 'Set up a model in Settings to start'} />
    </div>
  )
}

function Onboarding() {
  const settings = useSettings((s) => s.settings)
  const hasKey = configuredProviders(settings).length > 0
  return (
    <div className="rounded-xl border border-indigo-300 bg-indigo-50 p-4 text-sm dark:border-indigo-800 dark:bg-indigo-950/40">
      <h3 className="flex items-center gap-2 font-semibold"><KeyRound className="size-4" /> Set up your AI model</h3>
      <ol className="mt-2 list-decimal space-y-1 pl-5 text-zinc-700 dark:text-zinc-300">
        <li>Get a free API key from Google Gemini, Groq or OpenRouter.</li>
        <li>Paste it in Settings. It stays in this browser.</li>
        <li>Choose a model for FAST (quick tasks) and SMART (harder tasks). One is enough.</li>
      </ol>
      <p className="mt-2 text-xs text-zinc-500">{hasKey ? `Key found for ${configuredProviders(settings).map(providerLabel).join(', ')}. Now pick a model.` : 'Your key is sent only to your own backend and then to the provider you chose.'}</p>
      <button type="button" className="btn btn-primary mt-3" onClick={() => useUi.getState().openDialog('settings', hasKey ? 'models' : 'providers')}>Open settings</button>
    </div>
  )
}
