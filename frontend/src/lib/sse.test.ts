import { describe, expect, it } from 'vitest'
import { accumulateToolCall } from './api'
import { readSse } from './sse'
import type { ToolCall } from './types'

function stream(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder()
  return new ReadableStream({
    start(c) {
      for (const ch of chunks) c.enqueue(enc.encode(ch))
      c.close()
    },
  })
}

async function collect(chunks: string[]) {
  const out = []
  for await (const e of readSse(stream(chunks))) out.push(e)
  return out
}

describe('readSse', () => {
  it('parses events split across chunks', async () => {
    const events = await collect(['data: {"a":', '1}\n\ndata: [DO', 'NE]\n\n'])
    expect(events).toEqual([
      { event: 'message', data: '{"a":1}' },
      { event: 'message', data: '[DONE]' },
    ])
  })
  it('reads named error events and CRLF', async () => {
    const events = await collect(['event: error\r\ndata: {"error":{"code":"upstream"}}\r\n\r\n'])
    expect(events).toEqual([{ event: 'error', data: '{"error":{"code":"upstream"}}' }])
  })
  it('ignores comments and handles a final event without a blank line', async () => {
    const events = await collect([': ping\n\ndata: x'])
    expect(events).toEqual([{ event: 'message', data: 'x' }])
  })
})

describe('accumulateToolCall', () => {
  it('joins argument fragments by index', () => {
    const calls: ToolCall[] = []
    accumulateToolCall(calls, { index: 0, id: 'c1', function: { name: 'read_file', arguments: '{"pa' } })
    accumulateToolCall(calls, { index: 0, function: { arguments: 'th":"a.js"}' } })
    accumulateToolCall(calls, { index: 1, id: 'c2', function: { name: 'list_files', arguments: '{}' } })
    expect(calls).toEqual([
      { id: 'c1', name: 'read_file', arguments: '{"path":"a.js"}' },
      { id: 'c2', name: 'list_files', arguments: '{}' },
    ])
  })
  it('splits parallel calls that all arrive with index 0', () => {
    const calls: ToolCall[] = []
    accumulateToolCall(calls, { index: 0, id: 'a', function: { name: 'list_files', arguments: '{}' } })
    accumulateToolCall(calls, { index: 0, id: 'b', function: { name: 'read_file', arguments: '{"path":"x"}' } })
    expect(calls.map((c) => c.id)).toEqual(['a', 'b'])
  })
  it('keeps provider extra data for replay', () => {
    const calls: ToolCall[] = []
    accumulateToolCall(calls, { index: 0, id: 'a', function: { name: 'x', arguments: '{}' }, extra_content: { sig: 1 } })
    expect(calls[0].extra).toEqual({ sig: 1 })
  })
})
