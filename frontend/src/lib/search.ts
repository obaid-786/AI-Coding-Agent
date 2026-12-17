import { isIgnoredPath } from './paths'
import type { FileEntry } from './types'

export interface SearchHit {
  path: string
  line: number
  text: string
}

/** Case-insensitive literal search across text files. */
export function searchCode(
  files: Record<string, FileEntry>,
  query: string,
  opts: { directory?: string; max?: number } = {},
): SearchHit[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return []
  const max = opts.max ?? 40
  const prefix = opts.directory ? `${opts.directory.replace(/\/+$/, '')}/` : ''
  const hits: SearchHit[] = []
  for (const path of Object.keys(files).sort()) {
    const f = files[path]
    if (f.binary || isIgnoredPath(path) || (prefix && !path.startsWith(prefix))) continue
    const lines = f.content.split('\n')
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].toLowerCase().includes(needle)) {
        hits.push({ path, line: i + 1, text: lines[i].trim().slice(0, 200) })
        if (hits.length >= max) return hits
      }
    }
  }
  return hits
}

export function formatHits(hits: SearchHit[]): string {
  return hits.map((h) => `${h.path}:${h.line}: ${h.text}`).join('\n')
}

const STOP = new Set(
  'the and for with that this from have has had are was were will would should could can you your please make add change update use using into onto about what when where how why not but all any file files code function new more also then than they them their there here need want like some just fix show let get set out our its'.split(
    ' ',
  ),
)

export function extractKeywords(text: string, max = 8): string[] {
  const words = text.toLowerCase().match(/[a-z_][a-z0-9_]{2,}/g) ?? []
  const seen = new Set<string>()
  const out: string[] = []
  for (const w of words) {
    if (STOP.has(w) || seen.has(w)) continue
    seen.add(w)
    out.push(w)
    if (out.length >= max) break
  }
  return out
}

export interface KeywordMatch {
  path: string
  score: number
  line: number
  snippet: string
}

/** Ranks files by how often the request's keywords appear, and returns a short snippet from each. */
export function keywordSearch(
  files: Record<string, FileEntry>,
  text: string,
  opts: { exclude?: Set<string>; maxFiles?: number; contextLines?: number } = {},
): KeywordMatch[] {
  const keywords = extractKeywords(text)
  if (keywords.length === 0) return []
  const matches: KeywordMatch[] = []
  for (const [path, f] of Object.entries(files)) {
    if (f.binary || isIgnoredPath(path) || opts.exclude?.has(path)) continue
    if (f.content.length > 200_000) continue
    const lowerPath = path.toLowerCase()
    const lines = f.content.split('\n')
    let score = 0
    let bestLine = -1
    let bestLineScore = 0
    for (const k of keywords) if (lowerPath.includes(k)) score += 5
    for (let i = 0; i < lines.length; i++) {
      const lower = lines[i].toLowerCase()
      let lineScore = 0
      for (const k of keywords) if (lower.includes(k)) lineScore++
      if (lineScore) {
        score += Math.min(lineScore, 3)
        if (lineScore > bestLineScore) {
          bestLineScore = lineScore
          bestLine = i
        }
      }
    }
    if (score === 0) continue
    const ctx = opts.contextLines ?? 3
    const from = Math.max(0, (bestLine < 0 ? 0 : bestLine) - ctx)
    const to = Math.min(lines.length, (bestLine < 0 ? 0 : bestLine) + ctx + 1)
    matches.push({ path, score, line: from + 1, snippet: lines.slice(from, to).join('\n') })
  }
  return matches.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path)).slice(0, opts.maxFiles ?? 5)
}
