import { describe, expect, it, vi } from 'vitest'
import type { FileEntry } from '../types'
import { parseTextTools, formatTextCall } from './textTools'
import { executeTool, validateToolCall, type ToolEnv } from './tools'

function makeEnv(initial: Record<string, string>, over: Partial<ToolEnv> = {}) {
  const files: Record<string, FileEntry> = Object.fromEntries(Object.entries(initial).map(([k, v]) => [k, { content: v }]))
  const staged: Record<string, FileEntry | null> = {}
  const env: ToolEnv = {
    files: () => files,
    stage: (p, e) => {
      staged[p] = e
      if (e) files[p] = e
      else delete files[p]
    },
    confirmDelete: async () => true,
    confirmCommand: async () => true,
    runtimeAvailable: () => true,
    runCommand: async () => ({ output: 'ok', exitCode: 0 }),
    ...over,
  }
  return { env, files, staged }
}

const run = async (env: ToolEnv, name: string, args: Record<string, unknown>) => {
  const v = validateToolCall(name, args)
  if (!v.ok) return { ok: false, output: v.error, summary: v.error }
  return executeTool(v.args, env)
}

describe('validateToolCall', () => {
  it('rejects bad paths, missing fields and unknown tools', () => {
    expect(validateToolCall('read_file', { path: '../x' }).ok).toBe(false)
    expect(validateToolCall('read_file', {}).ok).toBe(false)
    expect(validateToolCall('read_file', { path: 'a', start_line: 0 }).ok).toBe(false)
    expect(validateToolCall('read_file', { path: 'a', start_line: 5, end_line: 2 }).ok).toBe(false)
    expect(validateToolCall('edit_file', { path: 'a', edits: [] }).ok).toBe(false)
    expect(validateToolCall('edit_file', { path: 'a', edits: [{ search: 'x' }] }).ok).toBe(false)
    expect(validateToolCall('nope', {}).ok).toBe(false)
    expect(validateToolCall('run_command', { command: '  ' }).ok).toBe(false)
  })
  it('accepts numeric strings and single search/replace', () => {
    const r = validateToolCall('read_file', { path: './a.js', start_line: '3', end_line: '9' })
    expect(r.ok && r.args).toMatchObject({ path: 'a.js', start: 3, end: 9 })
    const e = validateToolCall('edit_file', { path: 'a.js', search: 'x', replace: 'y' })
    expect(e.ok && e.args).toMatchObject({ edits: [{ search: 'x', replace: 'y' }] })
    const s = validateToolCall('edit_file', { path: 'a.js', edits: '[{"search":"x","replace":"y"}]' })
    expect(s.ok).toBe(true)
  })
})

describe('executeTool', () => {
  it('lists, reads ranges and searches', async () => {
    const { env } = makeEnv({ 'a.js': 'one\ntwo\nthree', 'src/b.js': 'hello two' })
    expect((await run(env, 'list_files', {})).output).toBe('a.js\nsrc/b.js')
    expect((await run(env, 'list_files', { directory: 'src' })).output).toBe('src/b.js')
    expect((await run(env, 'read_file', { path: 'a.js', start_line: 2, end_line: 3 })).output).toContain('two\nthree')
    expect((await run(env, 'search_code', { query: 'TWO' })).output).toBe('a.js:2: two\nsrc/b.js:1: hello two')
    const missing = await run(env, 'read_file', { path: 'src/zzz.js' })
    expect(missing.ok).toBe(false)
    expect(missing.output).toContain('src/b.js')
  })
  it('pages very large files', async () => {
    const big = Array.from({ length: 3000 }, (_, i) => `line ${i}`).join('\n')
    const { env } = makeEnv({ 'big.txt': big })
    const r = await run(env, 'read_file', { path: 'big.txt' })
    expect(r.ok).toBe(true)
    expect(r.output.length).toBeLessThan(15_000)
    expect(r.output).toContain('start_line')
  })
  it('creates files and refuses to overwrite without the flag', async () => {
    const { env, staged } = makeEnv({ 'a.js': 'x' })
    expect((await run(env, 'create_file', { path: 'new.js', content: 'hi' })).ok).toBe(true)
    expect(staged['new.js']).toEqual({ content: 'hi' })
    const dup = await run(env, 'create_file', { path: 'a.js', content: 'y' })
    expect(dup.ok).toBe(false)
    expect(dup.output).toContain('edit_file')
    expect((await run(env, 'create_file', { path: 'a.js', content: 'y', overwrite: true })).ok).toBe(true)
  })
  it('edits with SEARCH/REPLACE and reports failures without changing the file', async () => {
    const { env, files } = makeEnv({ 'a.js': 'const a = 1\nconst b = 2\n' })
    const ok = await run(env, 'edit_file', { path: 'a.js', edits: [{ search: 'const b = 2', replace: 'const b = 3' }] })
    expect(ok).toMatchObject({ ok: true, changed: 'a.js' })
    expect(files['a.js'].content).toBe('const a = 1\nconst b = 3\n')
    const bad = await run(env, 'edit_file', { path: 'a.js', edits: [{ search: 'nothing', replace: 'x' }] })
    expect(bad.ok).toBe(false)
    expect(files['a.js'].content).toBe('const a = 1\nconst b = 3\n')
    const none = await run(env, 'edit_file', { path: 'zzz.js', edits: [{ search: 'a', replace: 'b' }] })
    expect(none.output).toContain('create_file')
  })
  it('asks before deleting and before running commands', async () => {
    const confirmDelete = vi.fn(async () => false)
    const confirmCommand = vi.fn(async () => false)
    const runCommand = vi.fn(async () => ({ output: 'x', exitCode: 0 }))
    const { env, files } = makeEnv({ 'a.js': 'x' }, { confirmDelete, confirmCommand, runCommand })
    const d = await run(env, 'delete_file', { path: 'a.js' })
    expect(d).toMatchObject({ ok: false, denied: true })
    expect(files['a.js']).toBeDefined()
    const c = await run(env, 'run_command', { command: 'npm test' })
    expect(c).toMatchObject({ ok: false, denied: true })
    expect(runCommand).not.toHaveBeenCalled()
  })
  it('reports command results and a missing runtime', async () => {
    const { env } = makeEnv({}, { runCommand: async () => ({ output: 'boom', exitCode: 2 }) })
    const r = await run(env, 'run_command', { command: 'npm run build' })
    expect(r.ok).toBe(false)
    expect(r.output).toContain('Exit code 2')
    const none = makeEnv({}, { runtimeAvailable: () => false })
    expect((await run(none.env, 'run_command', { command: 'ls' })).output).toContain('cannot run')
    const bg = makeEnv({}, { runCommand: async () => ({ output: 'ready', exitCode: null, stillRunning: true }) })
    expect((await run(bg.env, 'run_command', { command: 'npm run dev' })).ok).toBe(true)
  })
})

describe('text tool format', () => {
  it('parses every kind of block and strips them from the text', () => {
    const out = [
      'I will look.',
      '<tool name="read_file" path="a.js" start_line="1" end_line="5"></tool>',
      '<tool name="create_file" path="b.js">',
      'const x = "<b>"',
      '</tool>',
      '<tool name="edit_file" path="a.js">',
      '<<<<<<< SEARCH',
      'old',
      '=======',
      'new',
      '>>>>>>> REPLACE',
      '</tool>',
      '<tool name="run_command">',
      'npm test',
      '</tool>',
    ].join('\n')
    const r = parseTextTools(out)
    expect(r.errors).toEqual([])
    expect(r.text).toBe('I will look.')
    expect(r.calls.map((c) => c.name)).toEqual(['read_file', 'create_file', 'edit_file', 'run_command'])
    expect(r.calls[1].args.content).toBe('const x = "<b>"')
    expect(r.calls[2].args.edits).toEqual([{ search: 'old', replace: 'new' }])
    expect(r.calls[3].args.command).toBe('npm test')
    for (const c of r.calls) expect(validateToolCall(c.name, c.args).ok).toBe(true)
  })
  it('reports unclosed and malformed blocks', () => {
    expect(parseTextTools('<tool name="read_file" path="a.js">').errors[0]).toMatch(/not closed/)
    expect(parseTextTools('<tool path="a.js"></tool>').errors[0]).toMatch(/no name/)
    expect(parseTextTools('<tool name="edit_file" path="a">\n<<<<<<< SEARCH\nx\n</tool>').errors.length).toBeGreaterThan(0)
  })
  it('formats calls so they parse back to the same arguments', () => {
    const edit = { path: 'a.js', edits: [{ search: 'x\ny', replace: 'z' }] }
    const back = parseTextTools(formatTextCall('edit_file', edit)).calls[0]
    expect(back.args).toMatchObject({ path: 'a.js', edits: edit.edits })
    const create = parseTextTools(formatTextCall('create_file', { path: 'n.txt', content: 'a\nb' })).calls[0]
    expect(create.args).toMatchObject({ path: 'n.txt', content: 'a\nb' })
  })
})
