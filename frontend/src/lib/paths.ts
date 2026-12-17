import type { FileEntry } from './types'
import { estimateTokens } from './tokens'

const IGNORED_DIRS = ['node_modules/', '.git/', 'dist/', '.next/', '.cache/', '__pycache__/']

/** Returns a clean relative path, or null when the path is unsafe or empty. */
export function normalizePath(input: string): string | null {
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(input)) return null
  const parts = input.trim().replace(/\\/g, '/').split('/')
  const out: string[] = []
  for (const part of parts) {
    if (part === '' || part === '.') continue
    if (part === '..') return null
    out.push(part)
  }
  const path = out.join('/')
  if (!path || path.length > 200) return null
  return path
}

export function isIgnoredPath(path: string): boolean {
  const p = `${path}/`
  return IGNORED_DIRS.some((d) => p.startsWith(d) || p.includes(`/${d}`))
}

export const dirname = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')
export const basename = (p: string) => p.slice(p.lastIndexOf('/') + 1)

const LANG: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript', mjs: 'javascript',
  cjs: 'javascript', json: 'json', css: 'css', scss: 'scss', less: 'less', html: 'html',
  htm: 'html', md: 'markdown', py: 'python', rb: 'ruby', go: 'go', rs: 'rust', java: 'java',
  c: 'c', h: 'c', cpp: 'cpp', cs: 'csharp', php: 'php', sh: 'shell', yml: 'yaml', yaml: 'yaml',
  xml: 'xml', svg: 'xml', sql: 'sql', toml: 'ini', txt: 'plaintext', vue: 'html', svelte: 'html',
}

export function languageFor(path: string): string {
  const name = basename(path).toLowerCase()
  if (name === 'dockerfile') return 'dockerfile'
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : ''
  return LANG[ext] ?? 'plaintext'
}

export interface TreeNode {
  name: string
  path: string
  type: 'dir' | 'file'
  children: TreeNode[]
}

export function buildTree(paths: string[]): TreeNode[] {
  const root: TreeNode = { name: '', path: '', type: 'dir', children: [] }
  for (const path of paths) {
    const parts = path.split('/')
    let node = root
    parts.forEach((part, i) => {
      const full = parts.slice(0, i + 1).join('/')
      const isFile = i === parts.length - 1
      let child = node.children.find((c) => c.name === part && c.type === (isFile ? 'file' : 'dir'))
      if (!child) {
        child = { name: part, path: full, type: isFile ? 'file' : 'dir', children: [] }
        node.children.push(child)
      }
      node = child
    })
  }
  const sort = (n: TreeNode) => {
    n.children.sort((a, b) =>
      a.type !== b.type ? (a.type === 'dir' ? -1 : 1) : a.name.localeCompare(b.name),
    )
    n.children.forEach(sort)
  }
  sort(root)
  return root.children
}

/** Lists every directory path that contains at least one file. */
export function directoriesOf(paths: string[]): string[] {
  const dirs = new Set<string>()
  for (const p of paths) {
    const parts = p.split('/')
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'))
  }
  return [...dirs].sort()
}

/** A compact tree for prompts. Folders with many files are summarised to fit the budget. */
export function compactTreeText(paths: string[], maxTokens: number): string {
  const sorted = [...paths].sort()
  let text = sorted.join('\n')
  if (estimateTokens(text) <= maxTokens) return text
  // Too big: collapse deep folders to "dir/ (N files)".
  const counts = new Map<string, number>()
  for (const p of sorted) {
    const parts = p.split('/')
    const key = parts.length > 2 ? `${parts.slice(0, 2).join('/')}/` : p
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const lines = [...counts].map(([k, n]) => (k.endsWith('/') ? `${k} (${n} files)` : k))
  text = lines.join('\n')
  const maxChars = maxTokens * 3.7
  if (text.length > maxChars) {
    const kept = text.slice(0, maxChars)
    text = `${kept.slice(0, kept.lastIndexOf('\n'))}\n... (more not shown)`
  }
  return text
}

export function listUnder(paths: string[], dir: string): string[] {
  const prefix = dir ? `${dir.replace(/\/+$/, '')}/` : ''
  return paths.filter((p) => p.startsWith(prefix)).sort()
}

export function isTextPath(files: Record<string, FileEntry>, path: string): boolean {
  const f = files[path]
  return !!f && !f.binary
}

/** Subsequence match score for quick-open and @mentions. Higher is better, -1 means no match. */
export function fuzzyScore(query: string, target: string): number {
  const q = query.toLowerCase()
  const t = target.toLowerCase()
  if (!q) return 1
  const idx = t.indexOf(q)
  if (idx >= 0) return 1000 - idx - t.length / 100 + (basename(t).startsWith(q) ? 200 : 0)
  let ti = 0
  let score = 0
  for (const ch of q) {
    const found = t.indexOf(ch, ti)
    if (found < 0) return -1
    score += found === ti ? 3 : 1
    ti = found + 1
  }
  return score
}

export function uniquePath(paths: Iterable<string>, wanted: string): string {
  const set = new Set(paths)
  if (!set.has(wanted)) return wanted
  const dot = wanted.lastIndexOf('.')
  const slash = wanted.lastIndexOf('/')
  const hasExt = dot > slash + 1
  const stem = hasExt ? wanted.slice(0, dot) : wanted
  const ext = hasExt ? wanted.slice(dot) : ''
  for (let i = 2; ; i++) {
    const candidate = `${stem}-${i}${ext}`
    if (!set.has(candidate)) return candidate
  }
}
