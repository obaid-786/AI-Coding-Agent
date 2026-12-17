import { describe, expect, it } from 'vitest'
import { ApiError, type ChatResult } from '../api'
import type { ApiMessage, FileEntry, ToolCall } from '../types'
import { runAgentLoop, type LoopDeps, type LoopInput, type ModelRef, type ModelRequest } from './loop'
import type { ToolEnv, ToolOutcome } from './tools'

const native: ModelRef = { slot: 'fast', provider: 'gemini', model: 'm-native', native: true }
const text: ModelRef = { slot: 'fast', provider: 'groq', model: 'm-text', native: false }

const call = (id: string, name: string, args: object): ToolCall => ({ id, name, arguments: JSON.stringify(args) })
const reply = (t: string, toolCalls: ToolCall[] = []): ChatResult => ({ text: t, toolCalls })

function setup(script: (ChatResult | Error)[], opts: { ref?: ModelRef; refs?: ModelRef[]; files?: Record<string, string> } = {}) {
  const files: Record<string, FileEntry> = Object.fromEntries(
    Object.entries(opts.files ?? { 'a.js': 'let a = 1\n' }).map(([k, v]) => [k, { content: v }]),
  )
  const requests: ModelRequest[] = []
  const events: string[] = []
  const toolOutcomes: { name: string; outcome: ToolOutcome }[] = []
  const forced: ModelRef[] = []
  let cursor = 0
  let forceText = false
  const env: ToolEnv = {
    files: () => files,
    stage: (p, e) => {
      if (e) files[p] = e
      else delete files[p]
    },
    confirmDelete: async () => true,
    confirmCommand: async () => true,
    runtimeAvailable: () => false,
    runCommand: async () => ({ output: '', exitCode: 0 }),
  }
  const deps: LoopDeps = {
    resolveModel: (_slot, textOnly) => {
      const base = opts.ref ?? native
      if (textOnly || forceText) return { ...base, native: false }
      return base
    },
    forceText: (ref) => {
      forced.push(ref)
      forceText = true
    },
    callModel: async (req) => {
      requests.push(req)
      const item = script[cursor++]
      if (!item) throw new Error('script ran out')
      if (item instanceof Error) throw item
      req.onText(item.text)
      return item
    },
    tools: env,
    sleep: async () => {},
    hooks: {
      onAssistantStart: () => events.push('start'),
      onAssistantText: () => {},
      onAssistantEnd: (i) => events.push(`end:${i.calls.length}`),
      onToolEnd: (c, o) => toolOutcomes.push({ name: c.name, outcome: o }),
      onNotice: (t) => events.push(`notice:${t}`),
    },
  }
  const input = (over: Partial<LoopInput> = {}): LoopInput => ({
    mode: 'agent',
    history: [],
    userText: 'do it',
    routeText: 'do it',
    mentionCount: 0,
    choice: 'auto',
    signal: new AbortController().signal,
    ...over,
  })
  return { deps, input, requests, events, toolOutcomes, files, forced }
}

describe('runAgentLoop', () => {
  it('runs a tool call and then finishes with the final answer', async () => {
    const s = setup([
      reply('', [call('c1', 'edit_file', { path: 'a.js', edits: [{ search: 'let a = 1', replace: 'let a = 2' }] })]),
      reply('Changed a to 2.'),
    ])
    const r = await runAgentLoop(s.input(), s.deps)
    expect(r).toMatchObject({ status: 'done', steps: 2, changed: ['a.js'], finalText: 'Changed a to 2.' })
    expect(s.files['a.js'].content).toBe('let a = 2\n')
    // The second request carries the assistant tool call and its tool result.
    const second = s.requests[1].messages
    expect(second.map((m: ApiMessage) => m.role)).toEqual(['system', 'user', 'assistant', 'tool'])
    expect(second[2].tool_calls?.[0].function.name).toBe('edit_file')
    expect(second[3].tool_call_id).toBe('c1')
    expect(s.requests[0].tools?.length).toBe(7)
  })

  it('stops at 15 steps', async () => {
    const script = Array.from({ length: 20 }, (_, i) => reply('', [call(`c${i}`, 'list_files', {})]))
    const s = setup(script)
    const r = await runAgentLoop(s.input(), s.deps)
    expect(r.status).toBe('step-limit')
    expect(r.steps).toBe(15)
    expect(s.requests).toHaveLength(15)
    expect(s.events.some((e) => e.includes('15-step limit'))).toBe(true)
  })

  it('lets a failing call retry twice, then blocks it', async () => {
    const bad = (i: number) => reply('', [call(`c${i}`, 'edit_file', { path: 'a.js', edits: [{ search: 'missing', replace: 'x' }] })])
    const s = setup([bad(1), bad(2), bad(3), bad(4), reply('giving up')])
    const r = await runAgentLoop(s.input(), s.deps)
    const outs = s.toolOutcomes.map((t) => t.outcome.output)
    expect(outs[0]).toContain('Retry 1 of 2')
    expect(outs[1]).toContain('Retry 2 of 2')
    expect(outs[2]).toContain('failed 3 times')
    expect(outs[3]).toContain('Blocked')
    expect(r.failures).toBe(4)
    expect(r.status).toBe('done')
    expect(s.files['a.js'].content).toBe('let a = 1\n')
  })

  it('returns validation errors to the model', async () => {
    const s = setup([reply('', [call('c1', 'read_file', {})]), reply('ok')])
    await runAgentLoop(s.input(), s.deps)
    expect(s.toolOutcomes[0].outcome.output).toContain('Invalid arguments')
    expect(s.requests[1].messages.at(-1)?.content).toContain('"path" is required')
  })

  it('handles malformed JSON arguments and unknown tools', async () => {
    const s = setup([
      reply('', [{ id: 'c1', name: 'read_file', arguments: '{"path": ' }, call('c2', 'hack', {})]),
      reply('done'),
    ])
    await runAgentLoop(s.input(), s.deps)
    expect(s.toolOutcomes[0].outcome.output).toContain('not valid JSON')
    expect(s.toolOutcomes[1].outcome.output).toContain('Unknown tool')
  })

  it('uses the text format for models without native tools', async () => {
    const s = setup(
      [
        reply('Reading.\n<tool name="read_file" path="a.js"></tool>'),
        reply('The file sets a to 1.'),
      ],
      { ref: text },
    )
    const r = await runAgentLoop(s.input(), s.deps)
    expect(r.status).toBe('done')
    expect(s.requests[0].tools).toBeUndefined()
    expect(s.requests[0].messages[0].content).toContain('TOOL FORMAT')
    const second = s.requests[1].messages
    expect(second.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user'])
    expect(second[2].content).toContain('<tool name="read_file" path="a.js">')
    expect(second[3].content).toContain('<tool_result name="read_file">')
    expect(second[3].content).toContain('let a = 1')
  })

  it('switches to the text format when a model rejects tool definitions', async () => {
    const s = setup([
      new ApiError('bad_request', 'tools are not supported', 400),
      reply('<tool name="list_files"></tool>'),
      reply('listed'),
    ])
    const r = await runAgentLoop(s.input(), s.deps)
    expect(r.status).toBe('done')
    expect(s.forced).toHaveLength(1)
    expect(s.requests[0].tools).toBeDefined()
    expect(s.requests[1].tools).toBeUndefined()
    expect(s.toolOutcomes[0].name).toBe('list_files')
  })

  it('waits out a short rate limit once, then reports a long one', async () => {
    const s = setup([new ApiError('rate_limit', 'slow', 429, 5), reply('fine')])
    expect((await runAgentLoop(s.input(), s.deps)).status).toBe('done')
    expect(s.events.some((e) => e.includes('Waiting 5s'))).toBe(true)

    const long = setup([new ApiError('rate_limit', 'slow', 429, 300)])
    await expect(runAgentLoop(long.input(), long.deps)).rejects.toMatchObject({ code: 'rate_limit', retryAfter: 300 })
  })

  it('does not run tools in chat mode, and only reads in plan mode', async () => {
    const chat = setup([reply('just text', [call('c1', 'delete_file', { path: 'a.js' })])])
    const rc = await runAgentLoop(chat.input({ mode: 'chat' }), chat.deps)
    expect(rc.status).toBe('done')
    expect(chat.requests[0].tools).toBeUndefined()
    expect(chat.files['a.js']).toBeDefined()

    const plan = setup([reply('', [call('c1', 'list_files', {})]), reply('## Plan\n1. Do it')])
    await runAgentLoop(plan.input({ mode: 'plan' }), plan.deps)
    expect(plan.requests[0].tools?.map((t) => t.function.name)).toEqual(['list_files', 'read_file', 'search_code'])
  })

  it('stops quickly when aborted and marks the unrun calls as cancelled', async () => {
    const ctrl = new AbortController()
    const s = setup([reply('', [call('c1', 'list_files', {}), call('c2', 'list_files', {})]), reply('never')])
    s.deps.tools.confirmCommand = async () => true
    const origEnd = s.deps.hooks.onToolEnd
    s.deps.hooks.onToolEnd = (c, o) => {
      origEnd(c, o)
      ctrl.abort()
    }
    const r = await runAgentLoop(s.input({ signal: ctrl.signal }), s.deps)
    expect(r.status).toBe('aborted')
    expect(s.requests).toHaveLength(1)
  })

  it('stops when no model is configured', async () => {
    const s = setup([])
    s.deps.resolveModel = () => null
    const r = await runAgentLoop(s.input(), s.deps)
    expect(r.status).toBe('failed')
    expect(s.events.some((e) => e.includes('No model is set up'))).toBe(true)
  })

  it('tells the user when the model sends an empty reply', async () => {
    const s = setup([reply('')])
    const r = await runAgentLoop(s.input(), s.deps)
    expect(r.status).toBe('done')
    expect(s.events.some((e) => e.includes('empty reply'))).toBe(true)
  })
})
