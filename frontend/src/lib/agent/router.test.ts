import { describe, expect, it } from 'vitest'
import { chooseSlot, resolveSlot, useNativeTools } from './router'

const base = { mode: 'agent' as const, text: 'rename the button label', mentionCount: 0, step: 1, failures: 0, choice: 'auto' as const }

describe('chooseSlot', () => {
  it('uses FAST for small tasks', () => {
    expect(chooseSlot(base)).toBe('fast')
    expect(chooseSlot({ ...base, mode: 'chat', text: 'what does this do?' })).toBe('fast')
  })
  it('uses SMART for planning, auto-fix, big or risky tasks', () => {
    expect(chooseSlot({ ...base, mode: 'plan' })).toBe('smart')
    expect(chooseSlot({ ...base, autoFix: true })).toBe('smart')
    expect(chooseSlot({ ...base, text: 'refactor the whole auth module' })).toBe('smart')
    expect(chooseSlot({ ...base, mentionCount: 3 })).toBe('smart')
    expect(chooseSlot({ ...base, text: 'x'.repeat(400) })).toBe('smart')
  })
  it('escalates after repeated tool failures', () => {
    expect(chooseSlot({ ...base, failures: 2 })).toBe('smart')
  })
  it('respects a manual choice', () => {
    expect(chooseSlot({ ...base, text: 'refactor everything', choice: 'fast' })).toBe('fast')
    expect(chooseSlot({ ...base, choice: 'smart' })).toBe('smart')
  })
})

describe('resolveSlot', () => {
  const cfg = (model: string) => ({ provider: 'gemini' as const, model, toolMode: 'auto' as const })
  it('falls back to the other slot', () => {
    expect(resolveSlot({ fast: null, smart: cfg('s') }, 'fast')).toMatchObject({ slot: 'smart' })
    expect(resolveSlot({ fast: cfg('f'), smart: cfg('s') }, 'smart')).toMatchObject({ slot: 'smart' })
    expect(resolveSlot({ fast: null, smart: null }, 'fast')).toBeNull()
  })
})

describe('useNativeTools', () => {
  it('follows the model flag in auto mode', () => {
    expect(useNativeTools('auto', { tools: true })).toBe(true)
    expect(useNativeTools('auto', { tools: null })).toBe(false)
    expect(useNativeTools('auto', undefined)).toBe(false)
    expect(useNativeTools('native', { tools: false })).toBe(true)
    expect(useNativeTools('text', { tools: true })).toBe(false)
  })
})
