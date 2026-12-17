import { diffLines } from 'diff'

export interface Edit {
  search: string
  replace: string
}

export type PatchResult = { ok: true; content: string } | { ok: false; error: string }

const normEol = (s: string) => s.replace(/\r\n/g, '\n')

function countOccurrences(haystack: string, needle: string): number {
  let count = 0
  let from = 0
  for (;;) {
    const i = haystack.indexOf(needle, from)
    if (i < 0) return count
    count++
    from = i + Math.max(needle.length, 1)
  }
}

const indentOf = (line: string) => /^[ \t]*/.exec(line)?.[0] ?? ''

/** Applies one SEARCH/REPLACE edit. Exact match first, then a match that ignores indentation. */
export function applyEdit(content: string, search: string, replace: string): PatchResult {
  const crlf = content.includes('\r\n')
  const text = normEol(content)
  const s = normEol(search)
  const r = normEol(replace)

  if (s.trim() === '') {
    if (text.trim() === '') return finish(r, crlf)
    return { ok: false, error: 'SEARCH is empty but the file has content. Copy the exact lines to change.' }
  }

  const exact = countOccurrences(text, s)
  if (exact === 1) {
    const i = text.indexOf(s)
    return finish(text.slice(0, i) + r + text.slice(i + s.length), crlf)
  }
  if (exact > 1) {
    return {
      ok: false,
      error: `SEARCH matches ${exact} places. Include more surrounding lines so it matches exactly one place.`,
    }
  }

  // Indentation-insensitive match on whole lines.
  const lines = text.split('\n')
  const sLines = s.replace(/^\n+|\n+$/g, '').split('\n')
  const hits: number[] = []
  for (let i = 0; i + sLines.length <= lines.length; i++) {
    let all = true
    for (let j = 0; j < sLines.length; j++) {
      if (lines[i + j].trim() !== sLines[j].trim()) {
        all = false
        break
      }
    }
    if (all) hits.push(i)
  }
  if (hits.length === 1) {
    const at = hits[0]
    const actualIndent = indentOf(lines[at])
    const wantedIndent = indentOf(sLines[0])
    const rLines = r.replace(/^\n+|\n+$/g, '').split('\n')
    const rebased = rLines.map((l) =>
      l.trim() === '' ? l : l.startsWith(wantedIndent) ? actualIndent + l.slice(wantedIndent.length) : l,
    )
    const out = [...lines.slice(0, at), ...(r.trim() === '' ? [] : rebased), ...lines.slice(at + sLines.length)]
    return finish(out.join('\n'), crlf)
  }
  if (hits.length > 1) {
    return { ok: false, error: `SEARCH matches ${hits.length} places (ignoring indentation). Add more context lines.` }
  }
  return { ok: false, error: `SEARCH text was not found.${closestHint(lines, sLines)}` }
}

function finish(text: string, crlf: boolean): PatchResult {
  return { ok: true, content: crlf ? text.replace(/\n/g, '\r\n') : text }
}

function closestHint(lines: string[], sLines: string[]): string {
  const probe = sLines.find((l) => l.trim().length > 3)?.trim()
  if (!probe) return ''
  let bestLine = -1
  let bestScore = 0
  const words = new Set(probe.split(/\W+/).filter((w) => w.length > 2))
  lines.forEach((line, i) => {
    let score = 0
    for (const w of words) if (line.includes(w)) score++
    if (score > bestScore) {
      bestScore = score
      bestLine = i
    }
  })
  if (bestLine < 0) return ' Read the file again and copy the lines exactly.'
  const start = Math.max(0, bestLine - 1)
  const snippet = lines.slice(start, bestLine + 3).join('\n')
  return ` Closest text is near line ${bestLine + 1}:\n${snippet}`
}

/** Applies edits in order. Nothing is changed unless every edit succeeds. */
export function applyEdits(content: string, edits: Edit[]): PatchResult {
  let current = content
  for (let i = 0; i < edits.length; i++) {
    const res = applyEdit(current, edits[i].search, edits[i].replace)
    if (!res.ok) return { ok: false, error: `Edit ${i + 1} of ${edits.length} failed: ${res.error}` }
    current = res.content
  }
  return { ok: true, content: current }
}

/** Parses blocks written as <<<<<<< SEARCH / ======= / >>>>>>> REPLACE. */
export function parseSearchReplaceBlocks(text: string): { edits: Edit[]; error?: string } {
  const lines = normEol(text).split('\n')
  const edits: Edit[] = []
  let state: 'out' | 'search' | 'replace' = 'out'
  let search: string[] = []
  let replace: string[] = []
  for (const line of lines) {
    const t = line.trimEnd()
    if (state === 'out') {
      if (/^<{5,9} SEARCH$/.test(t)) {
        state = 'search'
        search = []
        replace = []
      }
    } else if (state === 'search') {
      if (/^={5,9}$/.test(t)) state = 'replace'
      else search.push(line)
    } else if (/^>{5,9} REPLACE$/.test(t)) {
      edits.push({ search: search.join('\n'), replace: replace.join('\n') })
      state = 'out'
    } else {
      replace.push(line)
    }
  }
  if (state !== 'out') return { edits, error: 'A SEARCH/REPLACE block was not closed with >>>>>>> REPLACE.' }
  if (edits.length === 0) return { edits, error: 'No SEARCH/REPLACE block found.' }
  return { edits }
}

export function lineStats(before: string | null, after: string | null): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const part of diffLines(before ?? '', after ?? '')) {
    if (part.added) added += part.count ?? 0
    else if (part.removed) removed += part.count ?? 0
  }
  return { added, removed }
}
