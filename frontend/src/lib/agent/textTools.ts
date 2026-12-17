import { parseSearchReplaceBlocks } from '../patch'
import { isToolName, type ToolName } from './tools'

export interface ParsedTextCall {
  name: string
  args: Record<string, unknown>
}

export interface TextParseResult {
  calls: ParsedTextCall[]
  errors: string[]
  /** The model's text with all tool blocks removed. */
  text: string
}

const BLOCK = /<tool\s+([^>]*?)>([\s\S]*?)<\/tool>/g
const ATTR = /([a-z_]+)\s*=\s*"([^"]*)"/g

function trimBody(body: string): string {
  return body.replace(/^\r?\n/, '').replace(/\r?\n[ \t]*$/, '')
}

/** Reads tool blocks written in the strict text format used for models without native tool calling. */
export function parseTextTools(output: string): TextParseResult {
  const calls: ParsedTextCall[] = []
  const errors: string[] = []

  for (const m of output.matchAll(BLOCK)) {
    const attrs: Record<string, string> = {}
    for (const a of m[1].matchAll(ATTR)) attrs[a[1]] = a[2]
    const name = attrs.name
    if (!name) {
      errors.push('A <tool> block has no name attribute. Use <tool name="read_file" path="...">.')
      continue
    }
    const { name: _name, ...rest } = attrs
    void _name
    const args: Record<string, unknown> = { ...rest }
    const body = trimBody(m[2])

    if (name === 'create_file') {
      args.content = body
    } else if (name === 'edit_file') {
      if (body.trim()) {
        const parsed = parseSearchReplaceBlocks(body)
        if (parsed.error) {
          errors.push(`edit_file ${attrs.path ?? ''}: ${parsed.error}`)
          continue
        }
        args.edits = parsed.edits
      }
    } else if (name === 'run_command') {
      if (!args.command && body.trim()) args.command = body.trim()
    } else if (body.trim().startsWith('{')) {
      try {
        Object.assign(args, JSON.parse(body))
      } catch {
        // attributes alone may be enough
      }
    }
    calls.push({ name, args })
  }

  // An opening tag with no closing tag usually means the answer was cut off.
  const opens = (output.match(/<tool\s/g) ?? []).length
  if (opens > 0 && opens > calls.length + errors.length) {
    errors.push('A <tool> block was not closed with </tool>. Write the whole block again.')
  }

  const text = output.replace(BLOCK, '').replace(/<tool\s[\s\S]*$/, '').trim()
  return { calls, errors, text }
}

const esc = (v: string) => v.replace(/"/g, "'")

/** The inverse of parseTextTools: writes a call in the text format (used when replaying history). */
export function formatTextCall(name: string, args: Record<string, unknown>): string {
  const attr = (key: string) => (typeof args[key] === 'string' ? ` ${key}="${esc(args[key] as string)}"` : '')
  switch (name) {
    case 'create_file':
      return `<tool name="create_file"${attr('path')}${args.overwrite === true ? ' overwrite="true"' : ''}>\n${String(args.content ?? '')}\n</tool>`
    case 'edit_file': {
      const edits = Array.isArray(args.edits) ? (args.edits as { search?: string; replace?: string }[]) : []
      const body = edits
        .map((e) => `<<<<<<< SEARCH\n${e.search ?? ''}\n=======\n${e.replace ?? ''}\n>>>>>>> REPLACE`)
        .join('\n')
      return `<tool name="edit_file"${attr('path')}>\n${body}\n</tool>`
    }
    case 'run_command':
      return `<tool name="run_command">\n${String(args.command ?? '')}\n</tool>`
    default: {
      const keys = ['path', 'directory', 'query', 'start_line', 'end_line']
      const parts = keys
        .filter((k) => args[k] !== undefined && args[k] !== null)
        .map((k) => ` ${k}="${esc(String(args[k]))}"`)
        .join('')
      return `<tool name="${name}"${parts}></tool>`
    }
  }
}

/** Instructions that teach a model the text tool format. Kept short to save tokens. */
export function textToolPrompt(names: ToolName[]): string {
  const doc: Record<ToolName, string> = {
    list_files: '<tool name="list_files" directory="src"></tool>   (directory is optional)',
    read_file: '<tool name="read_file" path="src/app.js" start_line="1" end_line="80"></tool>   (line range is optional)',
    search_code: '<tool name="search_code" query="useState"></tool>',
    create_file: '<tool name="create_file" path="src/new.js">\nfull file content here\n</tool>',
    edit_file:
      '<tool name="edit_file" path="src/app.js">\n<<<<<<< SEARCH\nexact existing lines\n=======\nnew lines\n>>>>>>> REPLACE\n</tool>',
    delete_file: '<tool name="delete_file" path="old.js"></tool>',
    run_command: '<tool name="run_command">\nnpm install\n</tool>',
  }
  return [
    'TOOL FORMAT. You cannot call functions, so write each tool call as a block exactly like these examples, and nothing else inside the block:',
    ...names.filter(isToolName).map((n) => doc[n]),
    'Write one or more blocks, then stop and wait: the results come back in the next message as <tool_result>. Never invent results. When the task is finished, answer without any tool block.',
  ].join('\n')
}
