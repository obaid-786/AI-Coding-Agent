import { describe, expect, it } from 'vitest'
import { extractCode, replaceLines } from './inline'

describe('extractCode', () => {
  it('takes the first fenced block', () => {
    expect(extractCode('Here:\n```js\nconst a = 1\nconst b = 2\n```\nDone')).toBe('const a = 1\nconst b = 2')
  })
  it('accepts a reply without fences', () => {
    expect(extractCode('const a = 1')).toBe('const a = 1')
  })
  it('keeps backticks inside code', () => {
    expect(extractCode('```js\nconst s = `x`\n```')).toBe('const s = `x`')
  })
})

describe('replaceLines', () => {
  it('replaces a range of lines', () => {
    expect(replaceLines('a\nb\nc\nd', 2, 3, 'X\nY\nZ')).toBe('a\nX\nY\nZ\nd')
  })
  it('replaces one line and the last line', () => {
    expect(replaceLines('a\nb\nc', 1, 1, 'A')).toBe('A\nb\nc')
    expect(replaceLines('a\nb\nc', 3, 3, 'C')).toBe('a\nb\nC')
  })
  it('can remove lines', () => {
    expect(replaceLines('a\nb\nc', 2, 2, '')).toBe('a\n\nc')
  })
})
