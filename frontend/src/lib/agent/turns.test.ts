import { describe, expect, it } from 'vitest'
import type { Msg } from '../types'
import { heuristicSummary, renderTurns, turnsFromMessages } from './turns'

const msg = (m: Partial<Msg> & Pick<Msg, 'role' | 'content'>): Msg => ({ id: Math.random().toString(), chatId: 'c', createdAt: 0, ...m })

describe('turnsFromMessages', () => {
  const stored: Msg[] = [
    msg({ role: 'user', content: 'add a footer' }),
    msg({ role: 'assistant', content: '', toolCalls: [{ id: 't1', name: 'read_file', arguments: '{"path":"index.html"}' }] }),
    msg({ role: 'tool', content: `index.html:\n${'x'.repeat(2000)}`, toolCallId: 't1', toolName: 'read_file' }),
    msg({ role: 'assistant', content: 'Done.' }),
    msg({ role: 'assistant', content: 'notice text', meta: { kind: 'notice' } }),
    msg({ role: 'assistant', content: 'partial', streaming: true }),
  ]
  it('rebuilds turns, shortens old tool output and skips notices and unfinished messages', () => {
    const turns = turnsFromMessages(stored, { maxToolChars: 100 })
    expect(turns.map((t) => t.role)).toEqual(['user', 'assistant', 'tool', 'assistant'])
    const tool = turns[2]
    expect(tool.role === 'tool' && tool.output.length).toBeLessThanOrEqual(100)
  })
  it('adds a result for calls that never finished', () => {
    const turns = turnsFromMessages([
      msg({ role: 'user', content: 'go' }),
      msg({ role: 'assistant', content: '', toolCalls: [{ id: 'x', name: 'run_command', arguments: '{"command":"ls"}' }] }),
    ])
    expect(turns.at(-1)).toMatchObject({ role: 'tool', callId: 'x', output: expect.stringContaining('cancelled') })
  })
})

describe('renderTurns', () => {
  const turns = turnsFromMessages([
    msg({ role: 'user', content: 'hi' }),
    msg({ role: 'assistant', content: 'ok', toolCalls: [{ id: 'a', name: 'list_files', arguments: '{}', extra: { sig: 'z' } }, { id: 'b', name: 'read_file', arguments: '{"path":"x"}' }] }),
    msg({ role: 'tool', content: 'files', toolCallId: 'a' }),
    msg({ role: 'tool', content: 'text', toolCallId: 'b' }),
  ])
  it('renders native tool calls with provider extras', () => {
    const out = renderTurns(turns, true)
    expect(out.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'tool'])
    expect(out[1].tool_calls?.[0].extra_content).toEqual({ sig: 'z' })
    expect(out[2].tool_call_id).toBe('a')
  })
  it('renders text tool calls and merges results into one user message', () => {
    const out = renderTurns(turns, false)
    expect(out.map((m) => m.role)).toEqual(['user', 'assistant', 'user'])
    expect(out[1].content).toContain('<tool name="read_file" path="x">')
    expect(out[2].content?.match(/<tool_result/g)).toHaveLength(2)
  })
})

describe('heuristicSummary', () => {
  it('lists user requests and tool use briefly', () => {
    const s = heuristicSummary([msg({ role: 'user', content: 'build a todo app' }), msg({ role: 'assistant', content: 'Created files', toolCalls: [{ id: '1', name: 'create_file', arguments: '{}' }] })], 'Earlier: setup')
    expect(s).toContain('Earlier: setup')
    expect(s).toContain('User: build a todo app')
    expect(s).toContain('[tools: create_file]')
  })
})
