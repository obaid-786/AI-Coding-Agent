import { bytesToEntry, entryToBytes, bytesToBase64, base64ToBytes, MAX_FILE_BYTES } from './zip'
import { isIgnoredPath, normalizePath } from './paths'
import type { FileEntry } from './types'

const API = 'https://api.github.com'
export const MAX_IMPORT_FILES = 300
const BINARY_EXT = /\.(png|jpe?g|gif|webp|ico|avif|woff2?|ttf|otf|eot|mp[34]|webm|mov|pdf|zip|gz|tgz|wasm|bin|exe|dll|so|dylib|class|jar)$/i

export class GithubError extends Error {
  status: number
  constructor(message: string, status = 0) {
    super(message)
    this.name = 'GithubError'
    this.status = status
  }
}

export interface RepoRef {
  owner: string
  repo: string
  branch?: string
}

/** Accepts "owner/repo", "https://github.com/owner/repo" or ".../tree/branch". */
export function parseRepo(input: string): RepoRef | null {
  const text = input.trim().replace(/\.git$/i, '').replace(/\/+$/, '')
  const url = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)(?:\/tree\/(.+))?$/i.exec(text)
  if (url) return { owner: url[1], repo: url[2], branch: url[3] }
  const short = /^([\w.-]+)\/([\w.-]+)(?:#(.+))?$/.exec(text)
  return short ? { owner: short[1], repo: short[2], branch: short[3] } : null
}

type Fetcher = typeof fetch

function headers(token?: string): HeadersInit {
  const h: Record<string, string> = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }
  if (token) h.Authorization = `Bearer ${token}`
  return h
}

async function gh<T>(f: Fetcher, path: string, token: string | undefined, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await f(`${API}${path}`, { ...init, headers: { ...headers(token), ...(init?.headers ?? {}) } })
  } catch {
    throw new GithubError('Could not reach GitHub. Check your connection.')
  }
  if (!res.ok) {
    let detail = ''
    try {
      detail = ((await res.json()) as { message?: string }).message ?? ''
    } catch {
      // no body
    }
    if (res.status === 401) throw new GithubError('GitHub rejected the token. Check it in Settings.', 401)
    if (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0') {
      throw new GithubError('GitHub rate limit reached. Add a token in Settings to raise it.', 403)
    }
    if (res.status === 404) {
      throw new GithubError(token ? 'Repository or branch not found, or the token cannot access it.' : 'Repository not found. For a private repository add a token in Settings.', 404)
    }
    throw new GithubError(`GitHub error ${res.status}${detail ? `: ${detail}` : ''}`, res.status)
  }
  return (await res.json()) as T
}

interface TreeItem {
  path: string
  type: 'blob' | 'tree' | 'commit'
  sha: string
  size?: number
}

export interface RemoteTree {
  branch: string
  commitSha: string
  items: TreeItem[]
  truncated: boolean
}

export async function defaultBranch(owner: string, repo: string, token?: string, f: Fetcher = fetch): Promise<string> {
  const r = await gh<{ default_branch: string }>(f, `/repos/${owner}/${repo}`, token)
  return r.default_branch
}

export async function fetchTree(ref: RepoRef, token?: string, f: Fetcher = fetch): Promise<RemoteTree> {
  const branch = ref.branch ?? (await defaultBranch(ref.owner, ref.repo, token, f))
  const commit = await gh<{ sha: string; commit: { tree: { sha: string } } }>(
    f,
    `/repos/${ref.owner}/${ref.repo}/commits/${encodeURIComponent(branch)}`,
    token,
  )
  const tree = await gh<{ tree: TreeItem[]; truncated: boolean }>(
    f,
    `/repos/${ref.owner}/${ref.repo}/git/trees/${commit.commit.tree.sha}?recursive=1`,
    token,
  )
  return { branch, commitSha: commit.sha, items: tree.tree, truncated: tree.truncated }
}

export interface ImportOutcome {
  files: Record<string, FileEntry>
  branch: string
  skipped: { path: string; reason: string }[]
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i])
    }
  })
  await Promise.all(workers)
  return out
}

/**
 * Downloads a repository's files. Public repositories are read from raw.githubusercontent.com, which
 * does not count against the API limit. With a token the Git blobs API is used, so private repositories work.
 */
export async function importRepo(
  ref: RepoRef,
  opts: { token?: string; fetcher?: Fetcher; onProgress?: (done: number, total: number) => void } = {},
): Promise<ImportOutcome> {
  const f = opts.fetcher ?? fetch
  const tree = await fetchTree(ref, opts.token, f)
  const skipped: ImportOutcome['skipped'] = []
  const wanted: TreeItem[] = []
  for (const item of tree.items) {
    if (item.type !== 'blob') continue
    const path = normalizePath(item.path)
    if (!path || isIgnoredPath(path)) continue
    if (BINARY_EXT.test(path)) {
      skipped.push({ path, reason: 'binary file' })
    } else if ((item.size ?? 0) > MAX_FILE_BYTES) {
      skipped.push({ path, reason: 'file is larger than 2 MB' })
    } else if (wanted.length >= MAX_IMPORT_FILES) {
      skipped.push({ path, reason: `only the first ${MAX_IMPORT_FILES} files are imported` })
    } else {
      wanted.push({ ...item, path })
    }
  }
  if (tree.truncated) skipped.push({ path: '(repository)', reason: 'GitHub returned a partial file list' })

  let done = 0
  const files: Record<string, FileEntry> = {}
  const rawBase = `https://raw.githubusercontent.com/${ref.owner}/${ref.repo}/${tree.commitSha}/`
  await mapLimit(wanted, 6, async (item) => {
    try {
      if (opts.token) {
        const blob = await gh<{ content: string; encoding: string }>(f, `/repos/${ref.owner}/${ref.repo}/git/blobs/${item.sha}`, opts.token)
        files[item.path] = bytesToEntry(base64ToBytes(blob.content.replace(/\n/g, '')))
      } else {
        const res = await f(rawBase + item.path.split('/').map(encodeURIComponent).join('/'))
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        files[item.path] = bytesToEntry(new Uint8Array(await res.arrayBuffer()))
      }
    } catch (e) {
      skipped.push({ path: item.path, reason: e instanceof Error ? e.message : 'download failed' })
    }
    opts.onProgress?.(++done, wanted.length)
  })
  if (Object.keys(files).length === 0) throw new GithubError('No files could be imported from this repository.')
  return { files, branch: tree.branch, skipped }
}

// ---- push ---------------------------------------------------------------------------------

/** The SHA-1 Git uses for file contents: sha1("blob <size>\0" + bytes). */
export async function gitBlobSha(bytes: Uint8Array): Promise<string> {
  const header = new TextEncoder().encode(`blob ${bytes.length}\0`)
  const all = new Uint8Array(header.length + bytes.length)
  all.set(header)
  all.set(bytes, header.length)
  const digest = await crypto.subtle.digest('SHA-1', all)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export interface PushPlan {
  added: string[]
  modified: string[]
  deleted: string[]
  entries: { path: string; mode: '100644'; type: 'blob'; sha: string | null; local?: FileEntry }[]
}

export async function planPush(local: Record<string, FileEntry>, remote: RemoteTree): Promise<PushPlan> {
  const remoteBlobs = new Map(remote.items.filter((i) => i.type === 'blob').map((i) => [i.path, i.sha]))
  const plan: PushPlan = { added: [], modified: [], deleted: [], entries: [] }
  for (const path of Object.keys(local).sort()) {
    const sha = await gitBlobSha(entryToBytes(local[path]))
    const current = remoteBlobs.get(path)
    if (current === sha) continue
    ;(current ? plan.modified : plan.added).push(path)
    plan.entries.push({ path, mode: '100644', type: 'blob', sha, local: local[path] })
  }
  for (const path of remoteBlobs.keys()) {
    if (path in local || isIgnoredPath(path)) continue
    // Files this app skipped on import (binaries, very large files) must not be deleted by a push.
    if (BINARY_EXT.test(path)) continue
    plan.deleted.push(path)
    plan.entries.push({ path, mode: '100644', type: 'blob', sha: null })
  }
  return plan
}

export interface PushResult {
  commitSha: string
  url: string
  branch: string
}

export async function pushChanges(opts: {
  owner: string
  repo: string
  baseBranch: string
  targetBranch: string
  message: string
  token: string
  local: Record<string, FileEntry>
  fetcher?: Fetcher
}): Promise<PushResult> {
  const f = opts.fetcher ?? fetch
  const { owner, repo, token } = opts
  const remote = await fetchTree({ owner, repo, branch: opts.baseBranch }, token, f)
  const plan = await planPush(opts.local, remote)
  if (plan.entries.length === 0) throw new GithubError('Nothing to push: the files match the repository.')

  const treeEntries: { path: string; mode: string; type: string; sha: string | null }[] = []
  await mapLimit(plan.entries, 4, async (e) => {
    if (e.sha === null) return
    const blob = await gh<{ sha: string }>(f, `/repos/${owner}/${repo}/git/blobs`, token, {
      method: 'POST',
      body: JSON.stringify({ content: bytesToBase64(entryToBytes(e.local as FileEntry)), encoding: 'base64' }),
    })
    e.sha = blob.sha
  })
  for (const e of plan.entries) treeEntries.push({ path: e.path, mode: e.mode, type: e.type, sha: e.sha })

  const baseCommit = await gh<{ tree: { sha: string } }>(f, `/repos/${owner}/${repo}/git/commits/${remote.commitSha}`, token)
  const newTree = await gh<{ sha: string }>(f, `/repos/${owner}/${repo}/git/trees`, token, {
    method: 'POST',
    body: JSON.stringify({ base_tree: baseCommit.tree.sha, tree: treeEntries }),
  })
  const commit = await gh<{ sha: string; html_url: string }>(f, `/repos/${owner}/${repo}/git/commits`, token, {
    method: 'POST',
    body: JSON.stringify({ message: opts.message, tree: newTree.sha, parents: [remote.commitSha] }),
  })

  const refPath = `/repos/${owner}/${repo}/git/refs`
  const exists = opts.targetBranch === opts.baseBranch ? true : await branchExists(f, owner, repo, opts.targetBranch, token)
  if (exists) {
    // Not forced: if the branch moved since we read it, GitHub refuses instead of overwriting.
    await gh(f, `${refPath}/heads/${opts.targetBranch.split('/').map(encodeURIComponent).join('/')}`, token, {
      method: 'PATCH',
      body: JSON.stringify({ sha: commit.sha, force: false }),
    })
  } else {
    await gh(f, refPath, token, { method: 'POST', body: JSON.stringify({ ref: `refs/heads/${opts.targetBranch}`, sha: commit.sha }) })
  }
  return { commitSha: commit.sha, url: commit.html_url, branch: opts.targetBranch }
}

async function branchExists(f: Fetcher, owner: string, repo: string, branch: string, token: string): Promise<boolean> {
  try {
    await gh(f, `/repos/${owner}/${repo}/git/ref/heads/${branch.split('/').map(encodeURIComponent).join('/')}`, token)
    return true
  } catch (e) {
    if (e instanceof GithubError && e.status === 404) return false
    throw e
  }
}
