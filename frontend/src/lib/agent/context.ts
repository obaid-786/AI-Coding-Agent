import { compactTreeText, isIgnoredPath, listUnder } from '../paths'
import { keywordSearch } from '../search'
import { estimateTokens } from '../tokens'
import type { FileEntry } from '../types'

export interface ContextInput {
  files: Record<string, FileEntry>
  openPath: string | null
  cursorLine?: number
  mentions: string[]
  query: string
  budget: number
}

export interface ContextResult {
  text: string
  tokens: number
  included: string[]
}

export const RULES_FILE = 'AGENTS.md'

const take = (text: string, maxTokens: number): string => {
  const maxChars = Math.floor(maxTokens * 3.7)
  if (text.length <= maxChars) return text
  const cut = text.slice(0, maxChars)
  return `${cut.slice(0, Math.max(cut.lastIndexOf('\n'), maxChars - 200))}\n[... truncated ...]`
}

/** Shows the start of a big file plus the area around the cursor, and says which lines are shown. */
export function excerpt(
  content: string,
  maxTokens: number,
  cursorLine = 1,
): { text: string; range: string; partial: boolean } {
  if (estimateTokens(content) <= maxTokens) {
    return { text: content, range: `1-${content.split('\n').length}`, partial: false }
  }
  const lines = content.split('\n')
  const total = lines.length
  const maxChars = Math.floor(maxTokens * 3.7)
  const picked = new Set<number>()
  let used = 0
  const add = (i: number): boolean => {
    if (i < 0 || i >= total || picked.has(i)) return true
    const cost = lines[i].length + 1
    if (used + cost > maxChars) return false
    picked.add(i)
    used += cost
    return true
  }
  const cursor = Math.min(Math.max(cursorLine - 1, 0), total - 1)
  // The first lines (imports, headers) cost little and orient the model.
  for (let i = 0; i < Math.min(25, total) && used < maxChars * 0.2; i++) add(i)
  // Expand outwards from the cursor until the budget is used.
  for (let d = 0; d < total; d++) {
    const a = add(cursor - d)
    const b = d === 0 ? true : add(cursor + d)
    if (!a && !b) break
  }
  const sorted = [...picked].sort((x, y) => x - y)
  const out: string[] = []
  const ranges: string[] = []
  let start = sorted[0]
  let prev = sorted[0]
  for (let k = 0; k <= sorted.length; k++) {
    const cur = sorted[k]
    if (k === 0) {
      out.push(lines[cur])
      continue
    }
    if (cur === undefined || cur !== prev + 1) {
      ranges.push(`${start + 1}-${prev + 1}`)
      if (cur === undefined) break
      out.push(`[... lines ${prev + 2}-${cur} omitted ...]`)
      start = cur
    }
    out.push(lines[cur])
    prev = cur
  }
  return { text: out.join('\n'), range: `${ranges.join(',')} of ${total}`, partial: true }
}

/**
 * Builds the project context for one request, in priority order, inside a token budget:
 * rules, file tree, open file, @mentions, then keyword search results.
 */
export function buildContext(input: ContextInput): ContextResult {
  const { files, openPath, mentions, query, budget } = input
  const parts: string[] = []
  const included: string[] = []
  let used = 0
  const room = () => Math.max(0, budget - used)
  const push = (text: string): void => {
    parts.push(text)
    used += estimateTokens(text)
  }

  const rules = files[RULES_FILE]
  if (rules && !rules.binary && rules.content.trim()) {
    push(`<project_rules file="${RULES_FILE}">\n${take(rules.content.trim(), Math.min(700, budget * 0.15))}\n</project_rules>`)
    included.push(RULES_FILE)
  }

  const paths = Object.keys(files).filter((p) => !isIgnoredPath(p))
  if (paths.length) {
    const treeCap = Math.max(250, Math.floor(budget * 0.15))
    push(`<file_tree>\n${compactTreeText(paths, Math.min(treeCap, room()))}\n</file_tree>`)
  }

  const fileBlock = (tag: string, path: string, cap: number, cursor?: number): string | null => {
    const f = files[path]
    if (!f || f.binary || cap < 60) return null
    const ex = excerpt(f.content, cap, cursor)
    included.push(path)
    const note = ex.partial ? ` lines="${ex.range}"` : ''
    return `<${tag} path="${path}"${note}>\n${ex.text}\n</${tag}>`
  }

  if (openPath && files[openPath]) {
    const block = fileBlock('open_file', openPath, Math.min(Math.floor(budget * 0.3), room()), input.cursorLine)
    if (block) push(block)
  }

  // Mentions: files directly, folders as a listing of their files.
  const mentionedFiles: string[] = []
  const mentionedDirs: string[] = []
  for (const m of mentions) {
    if (files[m]) mentionedFiles.push(m)
    else if (listUnder(Object.keys(files), m).length) mentionedDirs.push(m)
  }
  const mentionBudget = Math.floor(budget * 0.35)
  let mentionUsed = 0
  for (const dir of mentionedDirs) {
    const listing = listUnder(Object.keys(files), dir).slice(0, 80).join('\n')
    const block = `<mentioned_folder path="${dir}">\n${listing}\n</mentioned_folder>`
    mentionUsed += estimateTokens(block)
    push(block)
  }
  const perFile = Math.max(120, Math.floor((mentionBudget - mentionUsed) / Math.max(1, mentionedFiles.length)))
  for (const path of mentionedFiles) {
    if (path === openPath) continue // already included
    const block = fileBlock('mentioned_file', path, Math.min(perFile, room()))
    if (block) push(block)
  }

  if (room() > 200) {
    const exclude = new Set(included)
    const matches = keywordSearch(files, query, { exclude, maxFiles: 4, contextLines: 3 })
    const lines: string[] = []
    let cost = 0
    for (const m of matches) {
      const entry = `${m.path} (from line ${m.line}):\n${m.snippet}`
      const c = estimateTokens(entry)
      if (cost + c > room() - 40) break
      cost += c
      lines.push(entry)
    }
    if (lines.length) push(`<search_results>\n${lines.join('\n---\n')}\n</search_results>`)
  }

  return { text: parts.join('\n\n'), tokens: used, included }
}

/** Finds @path tokens in a message and keeps those that match a real file or folder. */
export function resolveMentions(text: string, paths: string[]): string[] {
  const dirs = new Set<string>()
  for (const p of paths) {
    const parts = p.split('/')
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'))
  }
  const found: string[] = []
  for (const m of text.matchAll(/(?:^|\s)@([^\s@]+)/g)) {
    const raw = m[1].replace(/[.,;:!?)]+$/, '').replace(/\/+$/, '')
    if ((paths.includes(raw) || dirs.has(raw)) && !found.includes(raw)) found.push(raw)
  }
  return found
}
