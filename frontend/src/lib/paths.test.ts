import { describe, expect, it } from 'vitest'
import { buildTree, compactTreeText, fuzzyScore, isIgnoredPath, languageFor, normalizePath, uniquePath } from './paths'

describe('normalizePath', () => {
  it('cleans separators and dots', () => {
    expect(normalizePath('./src//app.js')).toBe('src/app.js')
    expect(normalizePath('src\\a\\b.ts')).toBe('src/a/b.ts')
  })
  it('rejects traversal, empty and control characters', () => {
    expect(normalizePath('../etc/passwd')).toBeNull()
    expect(normalizePath('a/../b')).toBeNull()
    expect(normalizePath('  ')).toBeNull()
    expect(normalizePath('a\u0000b')).toBeNull()
  })
})

describe('helpers', () => {
  it('ignores dependency folders', () => {
    expect(isIgnoredPath('node_modules/x/index.js')).toBe(true)
    expect(isIgnoredPath('src/node_modules/x.js')).toBe(true)
    expect(isIgnoredPath('src/app.js')).toBe(false)
  })
  it('detects languages', () => {
    expect(languageFor('a/b.tsx')).toBe('typescript')
    expect(languageFor('Dockerfile')).toBe('dockerfile')
    expect(languageFor('x.unknown')).toBe('plaintext')
  })
  it('builds a sorted tree with folders first', () => {
    const tree = buildTree(['b.js', 'src/z.js', 'src/a.js', 'a.js'])
    expect(tree.map((n) => n.name)).toEqual(['src', 'a.js', 'b.js'])
    expect(tree[0].children.map((n) => n.name)).toEqual(['a.js', 'z.js'])
  })
  it('summarises a very large tree', () => {
    const paths = Array.from({ length: 600 }, (_, i) => `src/components/part${i}/file${i}.js`)
    const text = compactTreeText(paths, 200)
    expect(text.length).toBeLessThan(200 * 3.7 + 60)
    expect(text).toContain('src/components/')
  })
  it('scores fuzzy matches', () => {
    expect(fuzzyScore('app', 'src/App.jsx')).toBeGreaterThan(fuzzyScore('app', 'src/components/application-list.jsx') - 1)
    expect(fuzzyScore('sa', 'src/app.js')).toBeGreaterThan(0)
    expect(fuzzyScore('zzz', 'src/app.js')).toBe(-1)
  })
  it('makes names unique', () => {
    expect(uniquePath(['a.js', 'a-2.js'], 'a.js')).toBe('a-3.js')
    expect(uniquePath([], 'a.js')).toBe('a.js')
  })
})
