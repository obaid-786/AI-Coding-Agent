import { readSse } from './sse'
import type { ApiMessage, ModelInfo, ProviderId, ToolCall, ToolDef } from './types'

export type ApiErrorCode =
  | 'bad_request'
  | 'auth'
  | 'rate_limit'
  | 'too_large'
  | 'upstream'
  | 'network'
  | 'config'

export class ApiError extends Error {
  code: ApiErrorCode
  status: number
  retryAfter?: number
  constructor(code: ApiErrorCode, message: string, status = 0, retryAfter?: number) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.status = status
    this.retryAfter = retryAfter
  }
}

const BASE = (import.meta.env.VITE_API_URL ?? '').trim().replace(/\/+$/, '')

/** In development an empty VITE_API_URL is fine (Vite proxies /api). In production it must be set. */
export const apiConfigured = BASE !== '' || import.meta.env.DEV
export const apiBase = BASE || (import.meta.env.DEV ? 'http://localhost:8000 (dev proxy)' : '')

const url = (path: string) => `${BASE}${path}`

export async function checkHealth(timeoutMs = 8000): Promise<boolean> {
  try {
    const res = await fetch(url('/api/health'), { signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) return false
    const data = (await res.json()) as { status?: string }
    return data.status === 'ok'
  } catch {
    return false
  }
}

const authHeaders = (provider: ProviderId, key: string) => ({
  'X-Provider': provider,
  'X-API-Key': key,
})

async function toApiError(res: Response): Promise<ApiError> {
  let body: unknown = null
  try {
    body = await res.json()
  } catch {
    // Not JSON: a proxy or Render's wake-up page.
  }
  const err = (body as { error?: { code?: string; message?: string; retry_after?: number } } | null)
    ?.error
  if (err?.code && err.message) {
    return new ApiError(err.code as ApiErrorCode, err.message, res.status, err.retry_after)
  }
  if (res.status >= 500) {
    return new ApiError('upstream', 'The server is not responding. It may be waking up.', res.status)
  }
  return new ApiError('bad_request', `Unexpected response (HTTP ${res.status}).`, res.status)
}

function networkError(e: unknown): ApiError {
  if (e instanceof DOMException && e.name === 'AbortError') throw e
  return new ApiError(
    'network',
    'Could not reach the server. Check your connection and that VITE_API_URL and ALLOWED_ORIGINS are set.',
  )
}

export async function fetchModels(
  provider: ProviderId,
  key: string,
  signal?: AbortSignal,
): Promise<ModelInfo[]> {
  let res: Response
  try {
    res = await fetch(url('/api/models'), { headers: authHeaders(provider, key), signal })
  } catch (e) {
    throw networkError(e)
  }
  if (!res.ok) throw await toApiError(res)
  const data = (await res.json()) as { models: ModelInfo[] }
  return data.models
}

export interface ChatUsage {
  input: number
  output: number
}

export interface ChatResult {
  text: string
  toolCalls: ToolCall[]
  usage?: ChatUsage
  finishReason?: string
}

export interface ChatOptions {
  provider: ProviderId
  apiKey: string
  model: string
  messages: ApiMessage[]
  tools?: ToolDef[]
  temperature?: number
  maxTokens?: number
  signal?: AbortSignal
  onText?: (delta: string) => void
}

interface DeltaToolCall {
  index?: number
  id?: string
  function?: { name?: string; arguments?: string }
  extra_content?: unknown
}

interface Chunk {
  choices?: { delta?: { content?: string | null; tool_calls?: DeltaToolCall[] }; finish_reason?: string | null }[]
  usage?: { prompt_tokens?: number; completion_tokens?: number }
  x_groq?: { usage?: { prompt_tokens?: number; completion_tokens?: number } }
}

/** Streams one chat completion through the backend and returns the assembled result. */
export async function streamChat(opts: ChatOptions): Promise<ChatResult> {
  const body: Record<string, unknown> = { model: opts.model, messages: opts.messages }
  if (opts.tools?.length) {
    body.tools = opts.tools
    body.tool_choice = 'auto'
  }
  if (opts.temperature !== undefined) body.temperature = opts.temperature
  if (opts.maxTokens !== undefined) body.max_tokens = opts.maxTokens

  let res: Response
  try {
    res = await fetch(url('/api/chat'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders(opts.provider, opts.apiKey) },
      body: JSON.stringify(body),
      signal: opts.signal,
    })
  } catch (e) {
    throw networkError(e)
  }
  if (!res.ok) throw await toApiError(res)
  if (!res.body) throw new ApiError('upstream', 'The server sent an empty response.')

  let text = ''
  let finishReason: string | undefined
  let usage: ChatUsage | undefined
  const calls: ToolCall[] = []

  try {
    for await (const ev of readSse(res.body)) {
      if (ev.event === 'error') {
        const parsed = safeJson(ev.data) as { error?: { code?: string; message?: string } } | null
        throw new ApiError(
          (parsed?.error?.code as ApiErrorCode) ?? 'upstream',
          parsed?.error?.message ?? 'The response was interrupted.',
        )
      }
      if (ev.data.trim() === '[DONE]') break
      const chunk = safeJson(ev.data) as Chunk | null
      if (!chunk) continue
      const u = chunk.usage ?? chunk.x_groq?.usage
      if (u && (u.prompt_tokens || u.completion_tokens)) {
        usage = { input: u.prompt_tokens ?? 0, output: u.completion_tokens ?? 0 }
      }
      const choice = chunk.choices?.[0]
      if (!choice) continue
      if (choice.finish_reason) finishReason = choice.finish_reason
      const delta = choice.delta
      if (delta?.content) {
        text += delta.content
        opts.onText?.(delta.content)
      }
      for (const tc of delta?.tool_calls ?? []) accumulateToolCall(calls, tc)
    }
  } catch (e) {
    if (e instanceof ApiError || (e instanceof DOMException && e.name === 'AbortError')) throw e
    throw new ApiError('network', 'The connection was interrupted while streaming.')
  }

  const toolCalls = calls
    .filter((c) => c.name)
    .map((c, i) => ({ ...c, id: c.id || `call_${Date.now().toString(36)}_${i}` }))
  return { text, toolCalls, usage, finishReason }
}

/** Joins streamed tool-call fragments. Some providers repeat index 0 for parallel calls. */
export function accumulateToolCall(calls: ToolCall[], tc: DeltaToolCall): void {
  let index = tc.index ?? 0
  const existing = calls[index]
  if (existing && tc.id && existing.id && tc.id !== existing.id && existing.arguments) {
    index = calls.length
  }
  while (calls.length <= index) calls.push({ id: '', name: '', arguments: '' })
  const target = calls[index]
  if (tc.id) target.id = tc.id
  if (tc.function?.name) target.name += tc.function.name
  if (tc.function?.arguments) target.arguments += tc.function.arguments
  if (tc.extra_content !== undefined) target.extra = tc.extra_content
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
