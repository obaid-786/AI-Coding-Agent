import { beforeEach, describe, expect, it } from 'vitest'
import { ApiError } from '../api'
import type { ModelInfo } from '../types'
import { buildChain, classifyFailure, coolDown, isCooling, pickAuto, rankModels, resetCooldowns } from './fallback'

const m = (id: string, tools: boolean | null = null): ModelInfo => ({ id, name: id, context: null, tools, vision: null })

const gemini = [
  m('gemini-2.0-flash'),
  m('gemini-2.5-flash-lite'),
  m('gemini-2.5-pro'),
  m('gemini-2.5-flash'),
  m('gemini-embedding-001'),
  m('gemini-2.5-flash-preview-tts'),
  m('gemini-3-pro-preview'),
]

beforeEach(() => resetCooldowns())

describe('ranking', () => {
  it('puts the newest Pro first for SMART and drops non-chat models', () => {
    const ids = rankModels('gemini', gemini, 'smart').map((x) => x.id)
    expect(ids[0]).toBe('gemini-3-pro-preview')
    expect(ids).not.toContain('gemini-embedding-001')
    expect(ids).not.toContain('gemini-2.5-flash-preview-tts')
    expect(ids.indexOf('gemini-2.5-pro')).toBeLessThan(ids.indexOf('gemini-2.5-flash'))
    expect(ids.indexOf('gemini-2.5-flash')).toBeLessThan(ids.indexOf('gemini-2.5-flash-lite'))
  })
  it('prefers Flash over Pro of the same version for FAST', () => {
    const ids = rankModels('gemini', [m('gemini-2.5-pro'), m('gemini-2.5-flash')], 'fast').map((x) => x.id)
    expect(ids[0]).toBe('gemini-2.5-flash')
  })
  it('prefers bigger Groq models', () => {
    const ids = rankModels('groq', [m('llama-3.1-8b-instant'), m('openai/gpt-oss-120b'), m('llama-3.3-70b-versatile')]).map((x) => x.id)
    expect(ids).toEqual(['openai/gpt-oss-120b', 'llama-3.3-70b-versatile', 'llama-3.1-8b-instant'])
  })
  it('prefers free OpenRouter models', () => {
    const ids = rankModels('openrouter', [m('vendor/big-70b'), m('vendor/small-20b:free')]).map((x) => x.id)
    expect(ids[0]).toBe('vendor/small-20b:free')
  })
})

describe('cooldowns and auto pick', () => {
  it('skips a cooling model and returns to it afterwards', () => {
    const best = rankModels('gemini', gemini, 'smart')[0].id
    coolDown({ provider: 'gemini', model: best }, 60_000, 1000)
    expect(isCooling({ provider: 'gemini', model: best }, 2000)).toBe(true)
    expect(pickAuto('gemini', gemini, 'smart', 2000)).not.toBe(best)
    expect(pickAuto('gemini', gemini, 'smart', 62_000)).toBe(best)
  })
})

describe('failure classification', () => {
  it('switches on overload and rate limits', () => {
    expect(classifyFailure(new ApiError('upstream', 'This model is currently experiencing high demand.', 503)).switchModel).toBe(true)
    const r = classifyFailure(new ApiError('rate_limit', 'slow down', 429, 30))
    expect(r.switchModel).toBe(true)
    expect(r.cooldownMs).toBe(31_000)
  })
  it('uses a long cooldown for daily quota', () => {
    expect(classifyFailure(new ApiError('rate_limit', 'Quota exceeded: limit: 0', 429)).cooldownMs).toBeGreaterThanOrEqual(30 * 60_000)
  })
  it('does not switch on bad keys or network problems', () => {
    expect(classifyFailure(new ApiError('auth', 'bad key', 401)).switchModel).toBe(false)
    expect(classifyFailure(new ApiError('network', 'offline')).switchModel).toBe(false)
    expect(classifyFailure(new Error('x')).switchModel).toBe(false)
  })
  it('switches when a model is not found', () => {
    expect(classifyFailure(new ApiError('bad_request', 'model not found', 404)).switchModel).toBe(true)
    expect(classifyFailure(new ApiError('bad_request', 'invalid parameter', 400)).switchModel).toBe(false)
  })
})

describe('chain', () => {
  const base = { slot: 'smart' as const, lists: { gemini, groq: [m('openai/gpt-oss-120b')] }, providers: ['gemini' as const, 'groq' as const], needTools: false, allowSwitch: true }
  it('starts with the preferred model, then same-provider backups, then other providers', () => {
    const chain = buildChain({ ...base, preferred: { provider: 'gemini', model: 'gemini-2.5-flash' } })
    expect(chain[0].model).toBe('gemini-2.5-flash')
    expect(chain.filter((c) => c.model === 'gemini-2.5-flash')).toHaveLength(1)
    expect(chain[1].provider).toBe('gemini')
    expect(chain.at(-1)).toEqual({ provider: 'groq', model: 'openai/gpt-oss-120b' })
  })
  it('keeps only the preferred model when switching is off', () => {
    expect(buildChain({ ...base, allowSwitch: false, preferred: { provider: 'gemini', model: 'gemini-2.5-flash' } })).toHaveLength(1)
  })
  it('skips models known not to support tools', () => {
    const lists = { gemini: [m('gemini-2.5-flash'), m('gemini-2.5-pro', false)] }
    const chain = buildChain({ ...base, lists, needTools: true, preferred: { provider: 'gemini', model: 'gemini-2.5-flash' } })
    expect(chain.map((c) => c.model)).toEqual(['gemini-2.5-flash'])
  })
})