import { create } from 'zustand'
import { ApiError, streamChat, type ChatResult } from '../lib/api'
import { buildContext, resolveMentions } from '../lib/agent/context'
import { runAgentLoop, type LoopDeps, type ModelRef } from '../lib/agent/loop'
import { autoFixPrompt, SUMMARY_PROMPT } from '../lib/agent/prompts'
import { AUTO_MODEL, buildChain, classifyFailure, coolDown, isCooling, pickAuto, type Candidate } from '../lib/agent/fallback'
import { chooseSlot, resolveSlot, useNativeTools } from '../lib/agent/router'
import { heuristicSummary, renderTurns, turnsFromMessages, type Turn } from '../lib/agent/turns'
import type { CommandResult, ToolEnv } from '../lib/agent/tools'
import { db } from '../lib/db'
import { checkJsonFiles, checkStaticPage } from '../lib/staticCheck'
import { estimateTokens, truncate } from '../lib/tokens'
import {
  MAX_AUTOFIX_TRIES,
  uid,
  type ChatRecord,
  type Msg,
  type ModelInfo,
  type MsgMeta,
  type ProviderId,
  type Slot,
  type ToolCall,
} from '../lib/types'
import { bootRuntime, execCommand, fileExistsInRuntime, runtimeReady, runtimeSupported, syncFiles, useRuntime } from '../lib/runtime'
import { useBackend } from './backend'
import { useModels } from './models'
import { useProject } from './project'
import { configuredProviders, useSettings } from './settings'
import { useUi } from './ui'
import { useUsage } from './usage'

/** Older messages are folded into a summary once this many are unsummarized. */
const KEEP_RECENT = 8
const SUMMARIZE_AFTER = 16

interface ChatState {
  chats: ChatRecord[]
  chatId: string | null
  messages: Msg[]
  running: boolean
  status: string
  autoFixTry: number
  loadForProject: (projectId: string | null) => Promise<void>
  newChat: () => Promise<string | null>
  openChat: (id: string) => Promise<void>
  deleteChat: (id: string) => Promise<void>
  send: (text: string, opts?: { mode?: 'chat' | 'plan' | 'agent'; hidden?: boolean }) => Promise<void>
  stop: () => void
  retry: (override?: { slot?: Slot }) => Promise<void>
  approvePlan: (msgId: string) => Promise<void>
  discardPlan: (msgId: string) => void
  fixIssues: () => Promise<void>
}

let abort: AbortController | null = null
const forcedText = new Set<string>()
let lastUsedKey: string | null = null
let lastUsedFallback = false

const modelKey = (ref: { provider: string; model: string }) => `${ref.provider}:${ref.model}`

// Streaming text arrives many times a second. It is batched into one state update per frame.
let flushHandle = 0
const pendingText = new Map<string, string>()

function queueText(id: string, delta: string): void {
  pendingText.set(id, (pendingText.get(id) ?? '') + delta)
  if (flushHandle) return
  const run = () => {
    flushHandle = 0
    flushText()
  }
  flushHandle = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(run) : (setTimeout(run, 30) as unknown as number)
}

function flushText(): void {
  if (pendingText.size === 0) return
  const add = new Map(pendingText)
  pendingText.clear()
  useChat.setState((s) => ({
    messages: s.messages.map((m) => (add.has(m.id) ? { ...m, content: m.content + (add.get(m.id) as string) } : m)),
  }))
}

export const useChat = create<ChatState>((set, get) => {
  const patchMsg = (id: string, patch: Partial<Msg> | ((m: Msg) => Partial<Msg>)) =>
    set((s) => ({ messages: s.messages.map((m) => (m.id === id ? { ...m, ...(typeof patch === 'function' ? patch(m) : patch) } : m)) }))

  const addMsg = (m: Omit<Msg, 'id' | 'createdAt' | 'chatId'> & { id?: string }): Msg => {
    const msg: Msg = { id: uid(), createdAt: Date.now(), chatId: get().chatId as string, ...m }
    set((s) => ({ messages: [...s.messages, msg] }))
    return msg
  }

  const persist = async (id: string) => {
    const m = get().messages.find((x) => x.id === id)
    if (m && !m.streaming) await db.messages.put(m)
  }

  const touchChat = async (patch: Partial<ChatRecord> = {}) => {
    const chat = get().chats.find((c) => c.id === get().chatId)
    if (!chat) return
    const next = { ...chat, updatedAt: Date.now(), ...patch }
    set((s) => ({ chats: s.chats.map((c) => (c.id === next.id ? next : c)).sort((a, b) => b.updatedAt - a.updatedAt) }))
    await db.chats.put(next)
  }

  /** The functions an agent tool can use. Writes are staged so the user can review them. */
  const makeToolEnv = (): ToolEnv => ({
    files: () => useProject.getState().effective(),
    stage: (path, entry) => useProject.getState().stage(path, entry),
    confirmDelete: (path) =>
      useUi.getState().confirm({
        title: 'Delete this file?',
        body: `The assistant wants to delete ${path}. You can still reject the change in the review.`,
        confirmLabel: 'Delete',
        danger: true,
      }),
    confirmCommand: (command) =>
      useUi.getState().confirm({
        title: 'Run this command?',
        body: 'The assistant wants to run a command in the project terminal.',
        code: command,
        confirmLabel: 'Run',
      }),
    runtimeAvailable: () => runtimeSupported() && useRuntime.getState().status !== 'error',
    runCommand: async (command, signal): Promise<CommandResult> => {
      if (!runtimeReady()) {
        set({ status: 'Starting the Node.js runtime...' })
        const ok = await bootRuntime(useProject.getState().effective())
        if (!ok) return { output: useRuntime.getState().reason ?? 'The runtime could not start.', exitCode: 1 }
      }
      useUi.getState().setTerminalOpen(true)
      set({ status: `Running ${truncate(command, 40)}` })
      await syncFiles(useProject.getState().effective())
      return execCommand(command, signal)
    },
  })

  /** Tells the user once when the answering model changes, and when the preferred one is back. */
  const noteModelUsed = (preferred: Candidate, used: Candidate) => {
    const usedKey = `${used.provider}:${used.model}`
    const fallback = used.provider !== preferred.provider || used.model !== preferred.model
    if (fallback && lastUsedKey !== usedKey) {
      useUi.getState().toast(`${preferred.model} is busy or limited right now. Using ${used.model} instead. The best model is tried again automatically.`, 'info')
    } else if (!fallback && lastUsedFallback) {
      useUi.getState().toast(`Back on ${preferred.model}.`, 'success')
    }
    lastUsedKey = usedKey
    lastUsedFallback = fallback
  }

  /** Loads the model list for every slot set to "auto", so the best model can be chosen. */
  const preloadAuto = async () => {
    const { settings } = useSettings.getState()
    const providers = new Set<ProviderId>()
    for (const c of [settings.fast, settings.smart]) if (c?.model === AUTO_MODEL) providers.add(c.provider)
    for (const p of providers) await useModels.getState().load(p)
  }

  const ensureBackend = async () => {
    await useBackend.getState().ensureReady()
  }

  const loopDeps = (): LoopDeps => {
    let currentId = ''
    const turnCallMsgs = new Map<string, string>()
    return {
      resolveModel: (slot, textOnly) => {
        const { settings } = useSettings.getState()
        const r = resolveSlot(settings, slot)
        if (!r) return null
        let model = r.config.model
        if (model === AUTO_MODEL) {
          // "auto" means the best model that is not cooling down right now, so a busy model is
          // skipped and the best one is used again as soon as it recovers.
          const list = useModels.getState().byProvider[r.config.provider]?.models
          const best = list?.length ? pickAuto(r.config.provider, list, r.slot) : null
          if (!best) return null
          model = best
        }
        const info = useModels.getState().info(r.config.provider, model)
        const key = modelKey({ provider: r.config.provider, model })
        const native = !textOnly && !forcedText.has(key) && useNativeTools(r.config.toolMode, info)
        return { slot: r.slot, provider: r.config.provider, model, native }
      },
      forceText: (ref) => forcedText.add(modelKey(ref)),
      callModel: async (req): Promise<ChatResult> => {
        const { settings } = useSettings.getState()
        const preferred: Candidate = { provider: req.ref.provider as ProviderId, model: req.ref.model }
        if (!settings.keys[preferred.provider]?.trim()) {
          throw new ApiError('auth', `No API key for ${preferred.provider}. Add one in Settings.`)
        }
        await ensureBackend()

        let emitted = false
        let chain: Candidate[] = [preferred]
        let expanded = false
        let firstError: unknown
        let retriedAlone = false
        const expand = async () => {
          expanded = true
          const providers = configuredProviders(settings)
          await Promise.all(providers.map((p) => useModels.getState().load(p).catch(() => [] as ModelInfo[])))
          const lists: Partial<Record<ProviderId, ModelInfo[]>> = {}
          for (const p of providers) lists[p] = useModels.getState().byProvider[p]?.models ?? []
          chain = buildChain({ preferred, slot: req.ref.slot, lists, providers, needTools: !!req.tools?.length, allowSwitch: settings.autoSwitch })
        }

        for (let i = 0; i < chain.length; i++) {
          const cand = chain[i]
          if (i === 0 && settings.autoSwitch && isCooling(cand)) {
            // The preferred model failed recently: go straight to the backups.
            if (!expanded) await expand()
            if (chain.length > 1) continue
          }
          if (i > 0 && isCooling(cand)) continue
          const key = settings.keys[cand.provider]?.trim()
          if (!key) continue
          set({ status: `Thinking (${req.ref.slot.toUpperCase()}: ${cand.model})` })
          try {
            const result = await streamChat({
              provider: cand.provider,
              apiKey: key,
              model: cand.model,
              messages: req.messages,
              tools: req.tools,
              temperature: 0.2,
              signal: req.signal,
              onText: (d) => {
                emitted = true
                req.onText(d)
                if (currentId) queueText(currentId, d)
              },
            })
            noteModelUsed(preferred, cand)
            if (currentId && (cand.model !== req.ref.model || cand.provider !== req.ref.provider)) {
              patchMsg(currentId, (m) => ({ meta: { ...m.meta, model: cand.model, provider: cand.provider } }))
            }
            const input = result.usage?.input ?? estimateTokens(JSON.stringify(req.messages))
            const output = result.usage?.output ?? estimateTokens(result.text + JSON.stringify(result.toolCalls))
            useUsage.getState().record(cand.provider, input, output)
            useUi.getState().setLastSlot(req.ref.slot)
            return { ...result, usage: { input, output } }
          } catch (e) {
            if (e instanceof DOMException && e.name === 'AbortError') throw e
            firstError ??= e
            const f = classifyFailure(e)
            // Text already shown cannot be taken back, so a half-finished answer is not retried elsewhere.
            if (emitted) throw e
            if (i === 0 && (!f.switchModel || !settings.autoSwitch)) throw e
            if (f.switchModel) coolDown(cand, f.cooldownMs)
            else if (i > 0) coolDown(cand, 30 * 60_000)
            if (!expanded) await expand()
            // With nothing else to try, a short overload gets one more attempt before giving up.
            if (chain.length === 1 && !retriedAlone && e instanceof ApiError && e.code === 'upstream') {
              retriedAlone = true
              await new Promise<void>((resolve, reject) => {
                const t = setTimeout(resolve, 3000)
                req.signal.addEventListener('abort', () => { clearTimeout(t); reject(new DOMException('Aborted', 'AbortError')) }, { once: true })
              })
              coolDown(cand, 0)
              i--
            }
          }
        }
        throw firstError ?? new ApiError('upstream', 'No model is available right now. Try again in a moment.')
      },
      tools: makeToolEnv(),
      hooks: {
        onAssistantStart: (ref: ModelRef) => {
          const m = addMsg({
            role: 'assistant',
            content: '',
            streaming: true,
            meta: { slot: ref.slot, model: ref.model, provider: ref.provider as ProviderId },
          })
          currentId = m.id
        },
        onAssistantText: () => {},
        onAssistantEnd: ({ text, calls, usage }) => {
          flushText()
          const id = currentId
          currentId = ''
          if (!id) return
          const hasContent = text.trim() !== '' || calls.length > 0
          if (!hasContent) {
            set((s) => ({ messages: s.messages.filter((m) => m.id !== id) }))
            return
          }
          patchMsg(id, (m) => ({
            content: text,
            streaming: false,
            toolCalls: calls.length ? calls : undefined,
            meta: { ...m.meta, tokensIn: usage?.input, tokensOut: usage?.output },
          }))
          void persist(id)
        },
        onToolStart: (call: ToolCall) => {
          const m = addMsg({ role: 'tool', content: '', toolCallId: call.id, toolName: call.name, streaming: true })
          turnCallMsgs.set(call.id, m.id)
          let target = ''
          try {
            const a = JSON.parse(call.arguments) as Record<string, unknown>
            target = String(a.path ?? a.directory ?? a.query ?? a.command ?? '')
          } catch {
            // arguments may be malformed
          }
          set({ status: `${call.name} ${truncate(target, 40)}`.trim() })
        },
        onToolEnd: (call, outcome) => {
          const id = turnCallMsgs.get(call.id)
          if (!id) return
          patchMsg(id, {
            content: outcome.output,
            streaming: false,
            toolStatus: outcome.denied ? 'denied' : outcome.ok ? 'ok' : 'error',
            meta: { summary: outcome.summary, changedFiles: outcome.changed ? [outcome.changed] : undefined },
          })
          void persist(id)
        },
        onNotice: (text) => {
          const m = addMsg({ role: 'assistant', content: text, meta: { kind: 'notice' } })
          void persist(m.id)
        },
      },
    }
  }

  const historyTurns = (): Turn[] => {
    const chat = get().chats.find((c) => c.id === get().chatId)
    const msgs = get().messages
    const recent = msgs.slice(chat?.summarizedCount ?? 0)
    const turns = turnsFromMessages(recent)
    if (chat?.summary) {
      return [
        { role: 'user', text: `Summary of the earlier conversation:\n${chat.summary}` },
        { role: 'assistant', text: 'Understood.', calls: [] },
        ...turns,
      ]
    }
    return turns
  }

  /** Folds old messages into a short summary, using the FAST model when one is available. */
  const maybeSummarize = async () => {
    const chat = get().chats.find((c) => c.id === get().chatId)
    if (!chat) return
    const all = get().messages
    const live = all.length - chat.summarizedCount
    if (live < SUMMARIZE_AFTER) return
    const cut = all.length - KEEP_RECENT
    const old = all.slice(chat.summarizedCount, cut)
    if (old.length === 0) return
    let summary = heuristicSummary(old, chat.summary)
    try {
      const { settings } = useSettings.getState()
      const r = resolveSlot(settings, 'fast')
      const key = r ? settings.keys[r.config.provider]?.trim() : undefined
      if (r && key && useBackend.getState().status === 'ready') {
        const transcript = renderTurns(turnsFromMessages(old, { maxToolChars: 200 }), false)
          .map((m) => `${m.role}: ${truncate(m.content ?? '', 700)}`)
          .join('\n')
        const res = await streamChat({
          provider: r.config.provider,
          apiKey: key,
          model: r.config.model,
          messages: [
            { role: 'system', content: SUMMARY_PROMPT },
            { role: 'user', content: `${chat.summary ? `Earlier summary:\n${chat.summary}\n\n` : ''}${transcript}` },
          ],
          temperature: 0.2,
        })
        useUsage.getState().record(r.config.provider, estimateTokens(transcript), estimateTokens(res.text))
        if (res.text.trim().length > 20) summary = truncate(res.text.trim(), 2400)
      }
    } catch {
      // The plain-text summary is good enough.
    }
    await touchChat({ summary, summarizedCount: cut })
  }

  const errorMessage = (e: unknown, provider?: ProviderId): MsgMeta['error'] => {
    if (e instanceof ApiError) return { code: e.code, message: e.message, retryAfter: e.retryAfter, provider }
    return { code: 'upstream', message: e instanceof Error ? e.message : 'Something went wrong.', provider }
  }

  const runTask = async (opts: {
    text: string
    mode: 'chat' | 'plan' | 'agent'
    mentions: string[]
    autoFix: boolean
    choice: 'auto' | Slot
  }): Promise<{ changed: string[]; aborted: boolean; failed: boolean }> => {
    const ui = useUi.getState()
    const project = useProject.getState()
    const { settings } = useSettings.getState()
    const files = project.effective()
    const cursor = ui.cursor
    const ctx = buildContext({
      files,
      openPath: project.activePath && files[project.activePath] ? project.activePath : null,
      cursorLine: cursor.path === project.activePath ? cursor.line : 1,
      mentions: opts.mentions,
      query: opts.text,
      budget: settings.contextBudget,
    })
    const userText = `${ctx.text ? `${ctx.text}\n\n` : ''}Request:\n${opts.text}`
    // The request being answered is added by the loop together with its context.
    const history = historyTurns()
    if (history.at(-1)?.role === 'user') history.pop()
    abort = new AbortController()
    let result
    let failedProvider: ProviderId | undefined
    try {
      await preloadAuto()
      result = await runAgentLoop(
        {
          mode: opts.mode,
          history,
          userText,
          routeText: opts.text,
          mentionCount: opts.mentions.length,
          choice: opts.choice,
          autoFix: opts.autoFix,
          signal: abort.signal,
        },
        loopDeps(),
      )
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) {
        const slot = chooseSlot({ mode: opts.mode, text: opts.text, mentionCount: opts.mentions.length, step: 1, failures: 0, autoFix: opts.autoFix, choice: opts.choice })
        failedProvider = resolveSlot(settings, slot)?.config.provider
        const m = addMsg({ role: 'assistant', content: '', meta: { kind: 'error', error: errorMessage(e, failedProvider) } })
        void persist(m.id)
        return { changed: [], aborted: false, failed: true }
      }
      return { changed: [], aborted: true, failed: false }
    }
    return { changed: result.changed, aborted: result.status === 'aborted', failed: result.status === 'failed' }
  }

  /** Finds problems in the project: a failing check command, broken JSON, or errors in the page. */
  const collectProblems = async (): Promise<string | null> => {
    const { settings } = useSettings.getState()
    const files = useProject.getState().effective()
    const found: string[] = []
    found.push(...checkJsonFiles(files))

    const cmd = settings.checkCommand.trim()
    if (runtimeReady()) {
      await syncFiles(files)
      let command = cmd
      if (!command && files['package.json']) {
        try {
          const pkg = JSON.parse(files['package.json'].content) as { scripts?: Record<string, string> }
          if (pkg.scripts?.build && (await fileExistsInRuntime('node_modules'))) command = 'npm run build'
        } catch {
          // invalid package.json is reported above
        }
      }
      if (command) {
        const r = await execCommand(command, abort?.signal)
        if (r.exitCode !== 0 && !r.stillRunning) {
          const { truncateOutput } = await import('../lib/tokens')
          found.push(`Command \`${command}\` failed (exit ${r.exitCode ?? 'timeout'}):\n${truncateOutput(r.output, 2500)}`)
        }
      }
      const live = useRuntime.getState().issues
      if (live.length) found.push(...live.slice(-4).map((i) => `Preview error: ${i.message}`))
    } else if (!cmd) {
      found.push(...(await checkStaticPage(files)))
    }
    return found.length ? found.slice(0, 8).join('\n\n') : null
  }

  const finishRun = async (changedFiles: string[]) => {
    const n = Object.keys(useProject.getState().pending).length
    if (changedFiles.length || n) {
      const m = addMsg({
        role: 'assistant',
        content: `${n} file${n === 1 ? '' : 's'} changed and waiting for your review.`,
        meta: { kind: 'notice', changedFiles: Object.keys(useProject.getState().pending) },
      })
      void persist(m.id)
    }
  }

  return {
    chats: [],
    chatId: null,
    messages: [],
    running: false,
    status: '',
    autoFixTry: 0,

    loadForProject: async (projectId) => {
      get().stop()
      if (!projectId) {
        set({ chats: [], chatId: null, messages: [] })
        return
      }
      const chats = (await db.chats.where('projectId').equals(projectId).toArray()).sort((a, b) => b.updatedAt - a.updatedAt)
      set({ chats, chatId: null, messages: [] })
      if (chats.length) await get().openChat(chats[0].id)
    },

    newChat: async () => {
      const projectId = useProject.getState().projectId
      if (!projectId || get().running) return null
      const chat: ChatRecord = { id: uid(), projectId, title: 'New chat', createdAt: Date.now(), updatedAt: Date.now(), summary: '', summarizedCount: 0 }
      await db.chats.put(chat)
      set({ chats: [chat, ...get().chats], chatId: chat.id, messages: [] })
      return chat.id
    },

    openChat: async (id) => {
      if (get().running) return
      const messages = (await db.messages.where('chatId').equals(id).toArray()).sort((a, b) => a.createdAt - b.createdAt)
      // A message left "streaming" means the page was closed mid-answer.
      set({ chatId: id, messages: messages.map((m) => (m.streaming ? { ...m, streaming: false } : m)) })
    },

    deleteChat: async (id) => {
      if (get().running) return
      await db.messages.where('chatId').equals(id).delete()
      await db.chats.delete(id)
      const rest = get().chats.filter((c) => c.id !== id)
      set({ chats: rest })
      if (get().chatId === id) {
        if (rest.length) await get().openChat(rest[0].id)
        else set({ chatId: null, messages: [] })
      }
    },

    send: async (text, opts = {}) => {
      const trimmed = text.trim()
      if (!trimmed || get().running) return
      const ui = useUi.getState()
      const mode = opts.mode ?? ui.mode
      if (!get().chatId && !(await get().newChat())) return

      const files = useProject.getState().effective()
      const mentions = resolveMentions(trimmed, Object.keys(files))
      const userMsg = addMsg({ role: 'user', content: trimmed, meta: { mode } })
      void persist(userMsg.id)
      if (get().messages.filter((m) => m.role === 'user').length === 1) {
        void touchChat({ title: truncate(trimmed.replace(/\s+/g, ' '), 48) })
      }

      set({ running: true, status: 'Starting...', autoFixTry: 0 })
      try {
        if (mode === 'agent') {
          const hasFiles = Object.keys(useProject.getState().files).length > 0
          if (hasFiles) await useProject.getState().createCheckpoint(`Before: ${truncate(trimmed.replace(/\s+/g, ' '), 40)}`, true)
        }
        const first = await runTask({ text: trimmed, mode, mentions, autoFix: false, choice: ui.slotChoice })
        if (mode === 'plan' && !first.failed && !first.aborted) {
          const last = [...get().messages].reverse().find((m) => m.role === 'assistant' && !m.meta?.kind && m.content.trim())
          if (last) {
            patchMsg(last.id, { meta: { ...last.meta, plan: true, planState: 'pending' } })
            void persist(last.id)
          }
        }
        if (mode === 'agent' && !first.aborted) {
          await finishRun(first.changed)
          const settings = useSettings.getState().settings
          if (settings.autoFix && !first.failed && Object.keys(useProject.getState().pending).length + first.changed.length > 0) {
            for (let attempt = 1; attempt <= MAX_AUTOFIX_TRIES; attempt++) {
              if (abort?.signal.aborted) break
              set({ status: 'Checking for errors...', autoFixTry: attempt - 1 })
              if (runtimeReady()) await syncFiles(useProject.getState().effective())
              const problems = await collectProblems()
              if (!problems) {
                if (attempt > 1) {
                  const m = addMsg({ role: 'assistant', content: 'No more errors found.', meta: { kind: 'notice' } })
                  void persist(m.id)
                }
                break
              }
              set({ autoFixTry: attempt })
              const prompt = autoFixPrompt(problems, attempt, MAX_AUTOFIX_TRIES)
              const um = addMsg({ role: 'user', content: prompt, meta: { mode: 'agent', kind: 'autofix' } })
              void persist(um.id)
              useRuntime.getState().clearIssues()
              const fix = await runTask({ text: prompt, mode: 'agent', mentions: [], autoFix: true, choice: 'auto' })
              if (fix.aborted || fix.failed) break
              if (attempt === MAX_AUTOFIX_TRIES) {
                const left = await collectProblems()
                if (left) {
                  const m = addMsg({ role: 'assistant', content: `Automatic fixing stopped after ${MAX_AUTOFIX_TRIES} tries and some errors remain:\n\n${truncate(left, 600)}`, meta: { kind: 'notice' } })
                  void persist(m.id)
                }
              }
            }
          }
        }
      } finally {
        flushText()
        // Anything still marked as streaming was interrupted.
        const loose = get().messages.filter((m) => m.streaming)
        for (const m of loose) {
          patchMsg(m.id, { streaming: false, ...(m.role === 'tool' ? { content: m.content || '(cancelled)', toolStatus: 'error' as const } : {}) })
          void persist(m.id)
        }
        abort = null
        useUi.getState().cancelConfirms()
        set({ running: false, status: '', autoFixTry: 0 })
        await touchChat()
        void maybeSummarize()
      }
    },

    stop: () => {
      abort?.abort()
      useUi.getState().cancelConfirms()
    },

    retry: async (override) => {
      if (get().running) return
      const msgs = get().messages
      // Drop the failed answer and everything after the last request, then ask again.
      const lastUserIndex = msgs.findLastIndex((m) => m.role === 'user' && m.meta?.kind !== 'autofix')
      if (lastUserIndex < 0) return
      const user = msgs[lastUserIndex]
      await db.messages.bulkDelete(msgs.slice(lastUserIndex).map((m) => m.id))
      set({ messages: msgs.slice(0, lastUserIndex) })
      if (override?.slot) useUi.getState().setSlotChoice(override.slot)
      await get().send(user.content, { mode: user.meta?.mode })
    },

    approvePlan: async (msgId) => {
      const m = get().messages.find((x) => x.id === msgId)
      if (!m || get().running) return
      patchMsg(msgId, { meta: { ...m.meta, planState: 'approved' } })
      void persist(msgId)
      useUi.getState().setMode('agent')
      await get().send('The plan above is approved. Implement it now.', { mode: 'agent' })
    },

    discardPlan: (msgId) => {
      const m = get().messages.find((x) => x.id === msgId)
      if (!m) return
      patchMsg(msgId, { meta: { ...m.meta, planState: 'discarded' } })
      void persist(msgId)
    },

    fixIssues: async () => {
      if (get().running) return
      set({ running: true, status: 'Checking for errors...' })
      let problems: string | null = null
      try {
        problems = await collectProblems()
      } finally {
        set({ running: false, status: '' })
      }
      if (!problems) {
        useUi.getState().toast('No errors found.', 'success')
        return
      }
      useUi.getState().setMode('agent')
      await get().send(`Fix these errors:\n\n${problems}`, { mode: 'agent' })
    },
  }
})