import { describe, expect, it } from 'vitest'
import { applyEdit, applyEdits, lineStats, parseSearchReplaceBlocks } from './patch'

describe('applyEdit', () => {
  it('replaces one exact match', () => {
    const r = applyEdit('a\nb\nc\n', 'b', 'B')
    expect(r).toEqual({ ok: true, content: 'a\nB\nc\n' })
  })
  it('rejects text that is not found and shows the closest lines', () => {
    const r = applyEdit('function foo() {\n  return 1\n}\n', 'function bar() {', 'x')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toMatch(/not found/)
  })
  it('rejects an ambiguous match', () => {
    const r = applyEdit('x = 1\nx = 1\n', 'x = 1', 'x = 2')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toMatch(/2 places/)
  })
  it('matches when only indentation differs and keeps the file indentation', () => {
    const file = 'if (a) {\n    run()\n    stop()\n}\n'
    const r = applyEdit(file, '  run()\n  stop()', '  run()\n  log()\n  stop()')
    expect(r).toEqual({ ok: true, content: 'if (a) {\n    run()\n    log()\n    stop()\n}\n' })
  })
  it('keeps CRLF line endings', () => {
    const r = applyEdit('a\r\nb\r\n', 'b', 'c')
    expect(r).toEqual({ ok: true, content: 'a\r\nc\r\n' })
  })
  it('allows an empty search only for an empty file', () => {
    expect(applyEdit('', '', 'hello')).toEqual({ ok: true, content: 'hello' })
    expect(applyEdit('x', '', 'hello').ok).toBe(false)
  })
  it('can delete text with an empty replace', () => {
    expect(applyEdit('a\nb\nc', 'b\n', '')).toEqual({ ok: true, content: 'a\nc' })
  })
})

describe('applyEdits', () => {
  it('applies edits in order and changes nothing when one fails', () => {
    expect(applyEdits('one two', [{ search: 'one', replace: '1' }, { search: 'two', replace: '2' }])).toEqual({
      ok: true,
      content: '1 2',
    })
    const bad = applyEdits('one two', [{ search: 'one', replace: '1' }, { search: 'nope', replace: '2' }])
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.error).toMatch(/Edit 2 of 2/)
  })
})

describe('parseSearchReplaceBlocks', () => {
  it('parses several blocks', () => {
    const text = '<<<<<<< SEARCH\na\n=======\nb\n>>>>>>> REPLACE\ntext\n<<<<<<< SEARCH\nc\nd\n=======\n>>>>>>> REPLACE'
    expect(parseSearchReplaceBlocks(text).edits).toEqual([
      { search: 'a', replace: 'b' },
      { search: 'c\nd', replace: '' },
    ])
  })
  it('reports unclosed and missing blocks', () => {
    expect(parseSearchReplaceBlocks('<<<<<<< SEARCH\na\n=======\nb').error).toMatch(/not closed/)
    expect(parseSearchReplaceBlocks('nothing here').error).toMatch(/No SEARCH/)
  })
})

describe('lineStats', () => {
  it('counts added and removed lines', () => {
    expect(lineStats('a\nb\n', 'a\nc\nd\n')).toEqual({ added: 2, removed: 1 })
    expect(lineStats(null, 'x\ny\n')).toEqual({ added: 2, removed: 0 })
  })
})
