import { ApiError, type ChatResult } from '../api'
import { MAX_STEPS, type ApiMessage, type Mode, type Slot, type ToolCall, type ToolDef } from '../types'
import { buildSystemPrompt } from './prompts'
import { chooseSlot, type SlotChoice } from './router'
import { parseTextTools } from './textTools'
import {
  READ_ONLY_TOOLS,
  ALL_TOOLS,
  describeCall,
  executeTool,
  isToolName,
  toolDefs,
  validateToolCall,
  type ToolEnv,
  type ToolName,
  type ToolOutcome,
} from './tools'
import { renderTurns, type Turn } from './turns'

export interface ModelRef {
  slot: Slot
  provider: string
  model: string
  /** Send native function definitions (true) or use the text format (false). */
  native: boolean
}

export interface ModelRequest {
  ref: ModelRef
  messages: ApiMessage[]
  tools?: ToolDef[]
  signal: AbortSignal
  onText: (delta: string) => void
}

export interface LoopDeps {
  /** Picks the configured model for a slot (falls back to the other slot). Null when none is set up. */
  resolveModel(slot: Slot, textOnly: boolean): ModelRef | null
  /** Forces the text format for a model after its native tool call was rejected. */
  forceText?(ref: ModelRef): void
  callModel(req: ModelRequest): Promise<ChatResult>
  tools: ToolEnv
  sleep?(ms: number, signal: AbortSignal): Promise<void>
  hooks: LoopHooks
}

export interface LoopHooks {
  onModel?(ref: ModelRef, step: number): void
  onAssistantStart(ref: ModelRef): void
  onAssistantText(delta: string): void
  /** The assistant turn is complete. `text` has any text-format tool blocks removed. */
  onAssistantEnd(info: { text: string; calls: ToolCall[]; usage?: ChatResult['usage']; ref: ModelRef }): void
  onToolStart?(call: ToolCall): void
  onToolEnd(call: ToolCall, outcome: ToolOutcome): void
  onNotice(text: string): void
}

export interface LoopInput {
  mode: Mode
  /** Earlier conversation, already shortened. */
  history: Turn[]
  /** The new user message, with project context already attached. */
  userText: string
  /** The raw request text, used for routing. */
  routeText: string
  mentionCount: number
  choice: SlotChoice
  autoFix?: boolean
  maxSteps?: number
  signal: AbortSignal
}

export interface LoopResult {
  status: 'done' | 'step-limit' | 'aborted' | 'failed'
  steps: number
  failures: number
  changed: string[]
  finalText: string
}

const defaultSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(t)
        reject(new DOMException('Aborted', 'AbortError'))
      },
      { once: true },
    )
  })

const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError'

/** The agent loop: ask the model, run its tool calls, repeat. At most 15 steps. */
export async function runAgentLoop(input: LoopInput, deps: LoopDeps): Promise<LoopResult> {
  const { mode, signal } = input
  const maxSteps = Math.min(input.maxSteps ?? (mode === 'plan' ? 6 : MAX_STEPS), MAX_STEPS)
  const toolNames: ToolName[] = mode === 'chat' ? [] : mode === 'plan' ? READ_ONLY_TOOLS : ALL_TOOLS
  const sleep = deps.sleep ?? defaultSleep
  const turns: Turn[] = [...input.history, { role: 'user', text: input.userText }]
  const changed = new Set<string>()
  const streaks = new Map<string, number>()
  let failures = 0
  let steps = 0
  let finalText = ''
  let rateRetried = false

  const finish = (status: LoopResult['status']): LoopResult => ({
    status,
    steps,
    failures,
    changed: [...changed],
    finalText,
  })

  while (steps < maxSteps) {
    if (signal.aborted) return finish('aborted')
    steps++

    const slot = chooseSlot({
      mode,
      text: input.routeText,
      mentionCount: input.mentionCount,
      step: steps,
      failures,
      autoFix: input.autoFix,
      choice: input.choice,
    })
    let ref = deps.resolveModel(slot, false)
    if (!ref) {
      deps.hooks.onNotice('No model is set up. Open Settings and choose a model for FAST or SMART.')
      return finish('failed')
    }
    deps.hooks.onModel?.(ref, steps)

    // One attempt, plus at most one retry: after a rate-limit wait, or after switching to the text format.
    let result: ChatResult | null = null
    for (let attempt = 0; attempt < 3 && !result; attempt++) {
      const useTools = toolNames.length > 0 && ref.native
      const messages: ApiMessage[] = [
        {
          role: 'system',
          content: buildSystemPrompt({ mode, tools: toolNames, textTools: toolNames.length > 0 && !ref.native, runtime: deps.tools.runtimeAvailable() }),
        },
        ...renderTurns(turns, ref.native),
      ]
      deps.hooks.onAssistantStart(ref)
      try {
        result = await deps.callModel({
          ref,
          messages,
          tools: useTools ? toolDefs(toolNames) : undefined,
          signal,
          onText: deps.hooks.onAssistantText,
        })
      } catch (e) {
        if (isAbort(e)) {
          deps.hooks.onAssistantEnd({ text: '', calls: [], ref })
          return finish('aborted')
        }
        deps.hooks.onAssistantEnd({ text: '', calls: [], ref })
        if (e instanceof ApiError) {
          // A model that rejects function definitions can still work with the text format.
          if (e.code === 'bad_request' && useTools && deps.forceText) {
            deps.forceText(ref)
            deps.hooks.onNotice(`${ref.model} does not accept tool definitions. Switching to the text tool format.`)
            const next = deps.resolveModel(slot, true)
            if (next && !next.native) {
              ref = next
              continue
            }
          }
          if (e.code === 'rate_limit' && !rateRetried && e.retryAfter !== undefined && e.retryAfter <= 20) {
            rateRetried = true
            deps.hooks.onNotice(`Rate limit reached. Waiting ${e.retryAfter}s, then trying again.`)
            try {
              await sleep((e.retryAfter + 1) * 1000, signal)
            } catch {
              return finish('aborted')
            }
            continue
          }
        }
        throw e
      }
    }
    if (!result) return finish('failed')

    let text = result.text
    let calls: ToolCall[] = result.toolCalls
    const parseErrors: string[] = []
    if (!ref.native && toolNames.length > 0) {
      const parsed = parseTextTools(result.text)
      text = parsed.text
      parseErrors.push(...parsed.errors)
      calls = parsed.calls.map((c, i) => ({
        id: `txt_${steps}_${i}_${Date.now().toString(36)}`,
        name: c.name,
        arguments: JSON.stringify(c.args),
      }))
    }
    // Plan mode and chat mode never act, even if a model tries to.
    if (toolNames.length === 0) calls = []

    deps.hooks.onAssistantEnd({ text, calls, usage: result.usage, ref })
    turns.push({ role: 'assistant', text, calls })

    if (calls.length === 0 && parseErrors.length === 0) {
      finalText = text
      if (text.trim() === '') deps.hooks.onNotice('The model sent an empty reply. Try again, or choose a different model in Settings.')
      return finish('done')
    }

    if (calls.length === 0) {
      // Only malformed blocks: tell the model what was wrong and let it try again.
      failures++
      turns.push({ role: 'user', text: `Your tool block could not be read. ${parseErrors.join(' ')}\nWrite it again in the exact format.` })
      continue
    }

    for (const call of calls) {
      if (signal.aborted) {
        for (const rest of calls.slice(calls.indexOf(call))) {
          turns.push({ role: 'tool', callId: rest.id, name: rest.name, output: '(cancelled before it ran)' })
        }
        return finish('aborted')
      }
      deps.hooks.onToolStart?.(call)
      const outcome = await runOne(call, deps.tools, streaks, signal)
      if (!outcome.ok && !outcome.denied) failures++
      if (outcome.changed) changed.add(outcome.changed)
      deps.hooks.onToolEnd(call, outcome)
      turns.push({ role: 'tool', callId: call.id, name: call.name, output: outcome.output })
    }
    if (parseErrors.length) {
      failures++
      turns.push({ role: 'user', text: `Note: ${parseErrors.join(' ')}` })
    }
    if (failures >= 8) {
      deps.hooks.onNotice('Stopped: too many failed tool calls. Try rephrasing the request or pick a stronger model.')
      return finish('failed')
    }
  }

  deps.hooks.onNotice(`Reached the ${maxSteps}-step limit. Send a follow-up message to continue.`)
  return finish('step-limit')
}

/**
 * Validates and runs one tool call. A call that fails the same way again and again is stopped:
 * two retries are allowed, then it is refused.
 */
async function runOne(
  call: ToolCall,
  env: ToolEnv,
  streaks: Map<string, number>,
  signal: AbortSignal,
): Promise<ToolOutcome> {
  let raw: Record<string, unknown> = {}
  let parseError: string | null = null
  if (call.arguments.trim()) {
    try {
      const v = JSON.parse(call.arguments)
      if (v && typeof v === 'object' && !Array.isArray(v)) raw = v as Record<string, unknown>
      else parseError = 'Arguments must be a JSON object.'
    } catch {
      parseError = 'Arguments were not valid JSON.'
    }
  }
  const key = describeCall(call.name, raw)
  const previous = streaks.get(key) ?? 0
  if (previous >= 3) {
    return {
      ok: false,
      summary: 'blocked after repeated failures',
      output: `Blocked: ${key} already failed ${previous} times. Do not repeat it. Use a different approach, or tell the user what is wrong.`,
    }
  }

  let outcome: ToolOutcome
  if (!isToolName(call.name)) {
    outcome = { ok: false, summary: 'unknown tool', output: `Unknown tool "${call.name}".` }
  } else if (parseError) {
    outcome = { ok: false, summary: 'invalid arguments', output: parseError }
  } else {
    const v = validateToolCall(call.name, raw)
    if (!v.ok) {
      outcome = { ok: false, summary: 'invalid arguments', output: `Invalid arguments: ${v.error}` }
    } else {
      try {
        outcome = await executeTool(v.args, env, signal)
      } catch (e) {
        if (isAbort(e)) throw e
        outcome = { ok: false, summary: 'error', output: `The tool failed: ${e instanceof Error ? e.message : 'unknown error'}` }
      }
    }
  }

  if (outcome.ok || outcome.denied) {
    streaks.delete(key)
  } else {
    const n = previous + 1
    streaks.set(key, n)
    if (n === 3) outcome.output += '\nThis call failed 3 times in a row. Do not retry it again: change approach or explain the problem to the user.'
    else if (n < 3) outcome.output += `\n(Retry ${n} of 2 is allowed.)`
  }
  return outcome
}
