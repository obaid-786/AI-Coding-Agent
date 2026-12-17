import { describe, expect, it } from 'vitest'
import { estimateTokens, truncateOutput } from '../tokens'
import type { FileEntry } from '../types'
import { buildContext, excerpt, resolveMentions } from './context'

const f = (content: string): FileEntry => ({ content })
const lines = (n: number) => Array.from({ length: n }, (_, i) => `const value${i} = ${i}`).join('\n')

describe('excerpt', () => {
  it('returns small files whole', () => {
    expect(excerpt('a\nb', 500)).toMatchObject({ text: 'a\nb', partial: false })
  })
  it('keeps the head and the area around the cursor for big files', () => {
    const ex = excerpt(lines(2000), 400, 1500)
    expect(ex.partial).toBe(true)
    expect(ex.text).toContain('const value0 = 0')
    expect(ex.text).toContain('const value1499 = 1499')
    expect(ex.text).toContain('omitted')
    expect(ex.text).not.toContain('const value800 = 800')
    expect(estimateTokens(ex.text)).toBeLessThan(500)
    expect(ex.range).toContain('of 2000')
  })
})

describe('buildContext', () => {
  const files = {
    'AGENTS.md': f('Use tabs. Never add dependencies.'),
    'src/app.js': f(lines(40)),
    'src/cart.js': f('export function addToCart(item) {\n  return item\n}\n'),
    'src/other.js': f('const unrelated = 1\n'),
  }
  it('includes rules, tree, open file and keyword matches', () => {
    const ctx = buildContext({ files, openPath: 'src/app.js', mentions: [], query: 'fix addToCart bug', budget: 3000 })
    expect(ctx.text).toContain('<project_rules')
    expect(ctx.text).toContain('Never add dependencies')
    expect(ctx.text).toContain('<file_tree>')
    expect(ctx.text).toContain('<open_file path="src/app.js"')
    expect(ctx.text).toContain('<search_results>')
    expect(ctx.text).toContain('src/cart.js')
    expect(ctx.text).not.toContain('unrelated')
  })
  it('stays inside the token budget', () => {
    const many: Record<string, FileEntry> = {}
    for (let i = 0; i < 300; i++) many[`src/mod${i}/index.js`] = f(lines(300))
    const ctx = buildContext({ files: many, openPath: 'src/mod1/index.js', mentions: ['src/mod2/index.js', 'src/mod3'], query: 'value index mod', budget: 2000 })
    expect(ctx.tokens).toBeLessThanOrEqual(2300)
  })
  it('attaches mentioned files and folders', () => {
    const ctx = buildContext({ files, openPath: null, mentions: ['src/cart.js', 'src'], query: '', budget: 3000 })
    expect(ctx.text).toContain('<mentioned_file path="src/cart.js">')
    expect(ctx.text).toContain('<mentioned_folder path="src">')
  })
})

describe('resolveMentions', () => {
  it('keeps real files and folders only', () => {
    const paths = ['src/app.js', 'src/ui/button.js']
    expect(resolveMentions('see @src/app.js, and @src/ui and @nope plus me@example.com', paths)).toEqual(['src/app.js', 'src/ui'])
  })
})

describe('truncateOutput', () => {
  it('keeps both ends and strips colour codes', () => {
    const text = `\u001b[31mstart\u001b[0m${'x'.repeat(10_000)}end`
    const out = truncateOutput(text, 1000)
    expect(out.length).toBeLessThan(1100)
    expect(out.startsWith('start')).toBe(true)
    expect(out.endsWith('end')).toBe(true)
    expect(out).toContain('omitted')
  })
})
