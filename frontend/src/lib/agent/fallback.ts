import { ApiError } from '../api'
import type { ModelInfo, ProviderId, Slot } from '../types'

/** Model id that means "use the best model that is available right now". */
export const AUTO_MODEL = 'auto'

export interface Candidate {
  provider: ProviderId
  model: string
}

const NON_CHAT = /(embed|tts|image|imagen|veo|aqa|live|audio|whisper|guard|moderation|transcribe|rerank|robotics|computer-use|learnlm|compound|safeguard|allam|orpheus)/i

export function isChatModel(m: Pick<ModelInfo, 'id'>): boolean {
  return !NON_CHAT.test(m.id)
}

/** Higher is better. A plain guess from the model's name and size; the backend gives nothing more. */
export function modelScore(provider: ProviderId, info: Pick<ModelInfo, 'id' | 'context'>, slot: Slot = 'smart'): number {
  const id = info.id.toLowerCase().replace(/^models\//, '')
  let score = 10
  if (provider === 'gemini') {
    const v = /gemini-(\d+(?:\.\d+)?)/.exec(id)
    const version = v ? Number(v[1]) : 1
    const lite = /lite/.test(id)
    const flash = !lite && /flash/.test(id)
    const pro = /pro/.test(id)
    // The best model for hard work is Pro; for quick work a Flash model is best and Pro is still a fine backup.
    const tier = slot === 'smart' ? (pro ? 60 : flash ? 40 : lite ? 20 : 10) : flash ? 60 : lite ? 45 : pro ? 40 : 10
    score = version * 100 + tier
    if (/preview|exp/.test(id)) score -= 8
    if (/gemma/.test(id)) score = 5 + version
    return score
  }
  const size = /(?:^|[^a-z0-9])(\d{1,4})b(?![a-z])/.exec(id)
  let params = size ? Number(size[1]) : 0
  if (/kimi|k2|deepseek-(r1|v3)|qwen3-coder|glm-4\.[5-9]|llama-4/.test(id)) params = Math.max(params, 100)
  score = Math.min(params, 250) / 2
  if (/gpt-oss-120b/.test(id)) score += 15
  if (/instruct|chat|versatile|coder/.test(id)) score += 2
  if (provider === 'openrouter' && /:free$/.test(id)) score += 40
  if (info.context) score += Math.min(info.context, 1_000_000) / 100_000
  return score
}

export function rankModels(provider: ProviderId, models: ModelInfo[], slot: Slot = 'smart'): ModelInfo[] {
  return models
    .filter(isChatModel)
    .map((m) => ({ m, s: modelScore(provider, m, slot) }))
    .sort((a, b) => b.s - a.s || a.m.id.localeCompare(b.m.id))
    .map((x) => x.m)
}

// ---- Cooldowns: a model that failed is skipped for a while, then tried again automatically. ----

const cooling = new Map<string, number>()
const keyOf = (c: Candidate) => `${c.provider}:${c.model}`

export function coolDown(c: Candidate, ms: number, now = Date.now()): void {
  cooling.set(keyOf(c), now + ms)
}
export function isCooling(c: Candidate, now = Date.now()): boolean {
  const until = cooling.get(keyOf(c))
  if (until === undefined) return false
  if (until <= now) {
    cooling.delete(keyOf(c))
    return false
  }
  return true
}
export function coolingLeft(c: Candidate, now = Date.now()): number {
  return Math.max(0, Math.ceil(((cooling.get(keyOf(c)) ?? 0) - now) / 1000))
}
export function resetCooldowns(): void {
  cooling.clear()
}

/** Whether an error is the model's or the provider's problem, so another model might work. */
export function classifyFailure(e: unknown): { switchModel: boolean; cooldownMs: number } {
  if (!(e instanceof ApiError)) return { switchModel: false, cooldownMs: 0 }
  if (e.code === 'rate_limit') {
    const daily = /per ?day|daily|quota|limit: ?0/i.test(e.message)
    const ms = e.retryAfter !== undefined ? e.retryAfter * 1000 + 1000 : daily ? 30 * 60_000 : 2 * 60_000
    return { switchModel: true, cooldownMs: Math.min(Math.max(ms, 15_000), 60 * 60_000) }
  }
  if (e.code === 'upstream') return { switchModel: true, cooldownMs: 60_000 }
  if (e.code === 'too_large') return { switchModel: true, cooldownMs: 5 * 60_000 }
  // An unknown or unsupported model is not going to start working soon.
  if (e.code === 'bad_request' && /not found|not supported|does not exist|unknown model|no longer available|deprecated/i.test(e.message)) {
    return { switchModel: true, cooldownMs: 30 * 60_000 }
  }
  return { switchModel: false, cooldownMs: 0 }
}

export interface ChainInput {
  preferred: Candidate
  slot: Slot
  /** Cached model lists. Providers without a list contribute nothing. */
  lists: Partial<Record<ProviderId, ModelInfo[]>>
  /** Providers that have an API key, in order of preference. */
  providers: ProviderId[]
  needTools: boolean
  /** When false, only the preferred model is used. */
  allowSwitch: boolean
  perProvider?: number
}

/** The preferred model first, then the best of the rest of the same provider, then other providers. */
export function buildChain(i: ChainInput): Candidate[] {
  const chain: Candidate[] = [i.preferred]
  if (!i.allowSwitch) return chain
  const per = i.perProvider ?? 4
  const order = [i.preferred.provider, ...i.providers.filter((p) => p !== i.preferred.provider)]
  for (const provider of order) {
    if (provider !== i.preferred.provider && !i.providers.includes(provider)) continue
    const list = i.lists[provider]
    if (!list?.length) continue
    const ranked = rankModels(provider, list, i.slot).filter((m) => !i.needTools || m.tools !== false)
    let added = 0
    for (const m of ranked) {
      if (provider === i.preferred.provider && m.id === i.preferred.model) continue
      chain.push({ provider, model: m.id })
      if (++added >= per) break
    }
  }
  return chain
}

/** The best model that is not cooling down, used to resolve the "auto" setting. */
export function pickAuto(provider: ProviderId, models: ModelInfo[], slot: Slot, now = Date.now()): string | null {
  const ranked = rankModels(provider, models, slot)
  const withTools = ranked.filter((m) => m.tools !== false)
  const pool = withTools.length ? withTools : ranked
  const free = pool.find((m) => !isCooling({ provider, model: m.id }, now))
  return (free ?? pool[0])?.id ?? null
}