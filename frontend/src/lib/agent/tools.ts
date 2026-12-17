import { applyEdits, lineStats, type Edit } from '../patch'
import { listUnder, normalizePath } from '../paths'
import { formatHits, searchCode } from '../search'
import { truncateOutput } from '../tokens'
import type { FileEntry, ToolDef } from '../types'

export type ToolName =
  | 'list_files'
  | 'read_file'
  | 'search_code'
  | 'create_file'
  | 'edit_file'
  | 'delete_file'
  | 'run_command'

export const READ_ONLY_TOOLS: ToolName[] = ['list_files', 'read_file', 'search_code']
export const ALL_TOOLS: ToolName[] = [...READ_ONLY_TOOLS, 'create_file', 'edit_file', 'delete_file', 'run_command']

export interface CommandResult {
  output: string
  exitCode: number | null
  /** The process was still running when we stopped waiting (for example a dev server). */
  stillRunning?: boolean
  timedOut?: boolean
}

/** Everything a tool can touch. The agent store implements this; tests use a fake. */
export interface ToolEnv {
  files(): Record<string, FileEntry>
  stage(path: string, entry: FileEntry | null): void
  confirmDelete(path: string): Promise<boolean>
  confirmCommand(command: string): Promise<boolean>
  runtimeAvailable(): boolean
  runCommand(command: string, signal?: AbortSignal): Promise<CommandResult>
}

export interface ToolOutcome {
  ok: boolean
  output: string
  /** Short text for the UI row. */
  summary: string
  denied?: boolean
  changed?: string
}

type Args = Record<string, unknown>

const MAX_CREATE_BYTES = 80_000
const MAX_READ_CHARS = 14_000

export const TOOL_DEFS: Record<ToolName, ToolDef> = {
  list_files: {
    type: 'function',
    function: {
      name: 'list_files',
      description: 'List project files, optionally only inside one directory.',
      parameters: {
        type: 'object',
        properties: { directory: { type: 'string', description: 'Directory path. Leave out for the whole project.' } },
      },
    },
  },
  read_file: {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a file. For large files pass start_line and end_line (1-based) to read only part.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          start_line: { type: 'integer' },
          end_line: { type: 'integer' },
        },
        required: ['path'],
      },
    },
  },
  search_code: {
    type: 'function',
    function: {
      name: 'search_code',
      description: 'Find lines containing a text (case-insensitive). Returns path:line: text.',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' }, directory: { type: 'string' } },
        required: ['query'],
      },
    },
  },
  create_file: {
    type: 'function',
    function: {
      name: 'create_file',
      description:
        'Create a new file with full content. For existing files use edit_file instead (set overwrite only when a full rewrite is really needed).',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          content: { type: 'string' },
          overwrite: { type: 'boolean' },
        },
        required: ['path', 'content'],
      },
    },
  },
  edit_file: {
    type: 'function',
    function: {
      name: 'edit_file',
      description:
        'Change an existing file with SEARCH/REPLACE edits. Each search must be copied exactly from the file and match one place only. Edits apply in order.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          edits: {
            type: 'array',
            items: {
              type: 'object',
              properties: { search: { type: 'string' }, replace: { type: 'string' } },
              required: ['search', 'replace'],
            },
          },
        },
        required: ['path', 'edits'],
      },
    },
  },
  delete_file: {
    type: 'function',
    function: {
      name: 'delete_file',
      description: 'Delete a file. The user must approve.',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    },
  },
  run_command: {
    type: 'function',
    function: {
      name: 'run_command',
      description: 'Run a shell command in the project (Node.js, npm). The user must approve each command.',
      parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
    },
  },
}

export function toolDefs(names: ToolName[]): ToolDef[] {
  return names.map((n) => TOOL_DEFS[n])
}

export function isToolName(name: string): name is ToolName {
  return name in TOOL_DEFS
}

// ---- validation ---------------------------------------------------------------------------

type Validated<T> = { ok: true; args: T } | { ok: false; error: string }

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)

function toInt(v: unknown): number | null | undefined {
  if (v === undefined || v === null || v === '') return undefined
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
  return Number.isInteger(n) && n >= 1 ? n : null
}

function pathArg(args: Args, key = 'path'): Validated<string> {
  const raw = str(args[key])
  if (raw === null || raw.trim() === '') return { ok: false, error: `"${key}" is required and must be a string.` }
  const path = normalizePath(raw)
  if (!path) return { ok: false, error: `"${raw}" is not a valid project path. Use a relative path without "..".` }
  return { ok: true, args: path }
}

function parseEditList(value: unknown): Validated<Edit[]> {
  let list = value
  if (typeof list === 'string') {
    try {
      list = JSON.parse(list)
    } catch {
      return { ok: false, error: '"edits" must be an array of {search, replace} objects.' }
    }
  }
  if (!Array.isArray(list) || list.length === 0) {
    return { ok: false, error: '"edits" must be a non-empty array of {search, replace} objects.' }
  }
  const edits: Edit[] = []
  for (let i = 0; i < list.length; i++) {
    const item = list[i] as Args | null
    const search = item && typeof item === 'object' ? str(item.search) : null
    const replace = item && typeof item === 'object' ? str(item.replace) : null
    if (search === null || replace === null) {
      return { ok: false, error: `Edit ${i + 1} needs string fields "search" and "replace".` }
    }
    edits.push({ search, replace })
  }
  return { ok: true, args: edits }
}

export type ToolArgs =
  | { tool: 'list_files'; directory?: string }
  | { tool: 'read_file'; path: string; start?: number; end?: number }
  | { tool: 'search_code'; query: string; directory?: string }
  | { tool: 'create_file'; path: string; content: string; overwrite: boolean }
  | { tool: 'edit_file'; path: string; edits: Edit[] }
  | { tool: 'delete_file'; path: string }
  | { tool: 'run_command'; command: string }

export function validateToolCall(name: string, raw: Args): Validated<ToolArgs> {
  switch (name) {
    case 'list_files': {
      const dirRaw = str(raw.directory) ?? str(raw.path)
      if (!dirRaw || !dirRaw.trim() || dirRaw.trim() === '.' || dirRaw.trim() === '/') {
        return { ok: true, args: { tool: 'list_files' } }
      }
      const dir = normalizePath(dirRaw)
      if (!dir) return { ok: false, error: `"${dirRaw}" is not a valid directory path.` }
      return { ok: true, args: { tool: 'list_files', directory: dir } }
    }
    case 'read_file': {
      const p = pathArg(raw)
      if (!p.ok) return p
      const start = toInt(raw.start_line ?? raw.start)
      const end = toInt(raw.end_line ?? raw.end)
      if (start === null || end === null) return { ok: false, error: 'start_line and end_line must be whole numbers from 1.' }
      if (start !== undefined && end !== undefined && end < start) {
        return { ok: false, error: 'end_line must not be smaller than start_line.' }
      }
      return { ok: true, args: { tool: 'read_file', path: p.args, start, end } }
    }
    case 'search_code': {
      const query = str(raw.query)
      if (!query || !query.trim()) return { ok: false, error: '"query" is required and must be a non-empty string.' }
      const dirRaw = str(raw.directory)
      const dir = dirRaw ? normalizePath(dirRaw) : null
      return { ok: true, args: { tool: 'search_code', query, directory: dir ?? undefined } }
    }
    case 'create_file': {
      const p = pathArg(raw)
      if (!p.ok) return p
      const content = str(raw.content)
      if (content === null) return { ok: false, error: '"content" is required and must be a string.' }
      if (content.length > MAX_CREATE_BYTES) {
        return { ok: false, error: `Content is too large (${content.length} characters). Split it into smaller files.` }
      }
      const overwrite = raw.overwrite === true || raw.overwrite === 'true'
      return { ok: true, args: { tool: 'create_file', path: p.args, content, overwrite } }
    }
    case 'edit_file': {
      const p = pathArg(raw)
      if (!p.ok) return p
      let editsRaw: unknown = raw.edits
      if (editsRaw === undefined && (str(raw.search) !== null || str(raw.replace) !== null)) {
        editsRaw = [{ search: raw.search, replace: raw.replace }]
      }
      const e = parseEditList(editsRaw)
      if (!e.ok) return e
      return { ok: true, args: { tool: 'edit_file', path: p.args, edits: e.args } }
    }
    case 'delete_file': {
      const p = pathArg(raw)
      if (!p.ok) return p
      return { ok: true, args: { tool: 'delete_file', path: p.args } }
    }
    case 'run_command': {
      const command = str(raw.command)
      if (!command || !command.trim()) return { ok: false, error: '"command" is required and must be a non-empty string.' }
      if (command.length > 1000) return { ok: false, error: 'The command is too long.' }
      return { ok: true, args: { tool: 'run_command', command: command.trim() } }
    }
    default:
      return { ok: false, error: `Unknown tool "${name}". Available tools: ${Object.keys(TOOL_DEFS).join(', ')}.` }
  }
}

/** A short label for the UI and for failure tracking, for example "edit_file src/App.jsx". */
export function describeCall(name: string, raw: Args): string {
  const target = str(raw.path) ?? str(raw.directory) ?? str(raw.query) ?? str(raw.command) ?? ''
  return `${name}${target ? ` ${target.length > 60 ? `${target.slice(0, 59)}…` : target}` : ''}`
}

// ---- execution ----------------------------------------------------------------------------

const fail = (output: string): ToolOutcome => ({ ok: false, output, summary: output.split('\n')[0].slice(0, 140) })

function readText(files: Record<string, FileEntry>, path: string): { ok: true; text: string } | { ok: false; error: string } {
  const f = files[path]
  if (!f) {
    const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
    const near = listUnder(Object.keys(files), dir).slice(0, 8)
    const hint = near.length ? ` Files nearby: ${near.join(', ')}.` : ' Use list_files to see what exists.'
    return { ok: false, error: `File not found: ${path}.${hint}` }
  }
  if (f.binary) return { ok: false, error: `${path} is a binary file and cannot be read as text.` }
  return { ok: true, text: f.content }
}

export async function executeTool(call: ToolArgs, env: ToolEnv, signal?: AbortSignal): Promise<ToolOutcome> {
  const files = env.files()
  switch (call.tool) {
    case 'list_files': {
      const all = Object.keys(files).sort()
      const list = call.directory ? listUnder(all, call.directory) : all
      if (list.length === 0) {
        return { ok: true, output: call.directory ? `No files under ${call.directory}.` : 'The project has no files yet.', summary: 'No files' }
      }
      const shown = list.slice(0, 200)
      const more = list.length > shown.length ? `\n... and ${list.length - shown.length} more files` : ''
      return { ok: true, output: shown.join('\n') + more, summary: `${list.length} file${list.length === 1 ? '' : 's'}` }
    }
    case 'read_file': {
      const r = readText(files, call.path)
      if (!r.ok) return fail(r.error)
      const lines = r.text.split('\n')
      const total = lines.length
      if (call.start !== undefined || call.end !== undefined) {
        const start = Math.min(call.start ?? 1, total)
        const end = Math.min(call.end ?? total, total)
        let text = lines.slice(start - 1, end).join('\n')
        if (text.length > MAX_READ_CHARS) text = `${text.slice(0, MAX_READ_CHARS)}\n[... cut: ask for a smaller range ...]`
        return { ok: true, output: `${call.path} (lines ${start}-${end} of ${total}):\n${text}`, summary: `lines ${start}-${end}` }
      }
      if (r.text.length > MAX_READ_CHARS) {
        let used = 0
        let n = 0
        while (n < total && used + lines[n].length + 1 <= MAX_READ_CHARS) used += lines[n++].length + 1
        return {
          ok: true,
          output: `${call.path} (lines 1-${n} of ${total}; file is large, call read_file with start_line and end_line for the rest):\n${lines.slice(0, n).join('\n')}`,
          summary: `lines 1-${n} of ${total}`,
        }
      }
      return { ok: true, output: `${call.path} (${total} lines):\n${r.text}`, summary: `${total} lines` }
    }
    case 'search_code': {
      const hits = searchCode(files, call.query, { directory: call.directory })
      if (hits.length === 0) return { ok: true, output: `No matches for "${call.query}".`, summary: 'No matches' }
      return { ok: true, output: formatHits(hits) + (hits.length >= 40 ? '\n[... first 40 matches shown ...]' : ''), summary: `${hits.length} match${hits.length === 1 ? '' : 'es'}` }
    }
    case 'create_file': {
      const existing = files[call.path]
      if (existing && existing.content.trim() !== '' && !call.overwrite) {
        return fail(`${call.path} already exists. Use edit_file to change it, or set overwrite to true for a full rewrite.`)
      }
      if (existing?.binary) return fail(`${call.path} is a binary file and cannot be overwritten with text.`)
      env.stage(call.path, { content: call.content })
      const n = call.content.split('\n').length
      return {
        ok: true,
        output: `${existing ? 'Rewrote' : 'Created'} ${call.path} (${n} lines).`,
        summary: `${existing ? 'rewrote' : 'created'}, ${n} lines`,
        changed: call.path,
      }
    }
    case 'edit_file': {
      const r = readText(files, call.path)
      if (!r.ok) {
        return fail(files[call.path] ? r.error : `${r.error} To make a new file use create_file.`)
      }
      const res = applyEdits(r.text, call.edits)
      if (!res.ok) return fail(`${res.error}\nNo changes were made to ${call.path}.`)
      env.stage(call.path, { content: res.content })
      const { added, removed } = lineStats(r.text, res.content)
      return {
        ok: true,
        output: `Edited ${call.path}: ${call.edits.length} edit${call.edits.length === 1 ? '' : 's'} applied (+${added} -${removed}).`,
        summary: `+${added} -${removed}`,
        changed: call.path,
      }
    }
    case 'delete_file': {
      if (!files[call.path]) return fail(`File not found: ${call.path}.`)
      const ok = await env.confirmDelete(call.path)
      if (!ok) return { ok: false, denied: true, output: `The user did not approve deleting ${call.path}.`, summary: 'not approved' }
      env.stage(call.path, null)
      return { ok: true, output: `Deleted ${call.path}.`, summary: 'deleted', changed: call.path }
    }
    case 'run_command': {
      if (!env.runtimeAvailable()) {
        return fail(
          'Commands cannot run here: the in-browser Node.js runtime is not available (it needs a desktop browser with cross-origin isolation). Use create_file and edit_file only, and let the user preview the result.',
        )
      }
      const ok = await env.confirmCommand(call.command)
      if (!ok) return { ok: false, denied: true, output: `The user did not approve running: ${call.command}`, summary: 'not approved' }
      const res = await env.runCommand(call.command, signal)
      const out = truncateOutput(res.output)
      const status = res.stillRunning
        ? 'The process is still running in the background (for example a dev server). Output so far:'
        : res.timedOut
          ? 'The command timed out and was stopped. Output so far:'
          : `Exit code ${res.exitCode}. Output:`
      const good = res.stillRunning || res.exitCode === 0
      return {
        ok: good,
        output: `${status}\n${out || '(no output)'}`,
        summary: res.stillRunning ? 'running' : res.timedOut ? 'timed out' : `exit ${res.exitCode}`,
      }
    }
  }
}
