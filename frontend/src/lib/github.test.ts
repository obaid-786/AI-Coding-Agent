import { describe, expect, it } from 'vitest'
import { gitBlobSha, importRepo, parseRepo, planPush, pushChanges, type RemoteTree } from './github'

describe('parseRepo', () => {
  it('reads the common forms', () => {
    expect(parseRepo('octocat/Hello-World')).toEqual({ owner: 'octocat', repo: 'Hello-World', branch: undefined })
    expect(parseRepo('https://github.com/octocat/Hello-World.git')).toMatchObject({ owner: 'octocat', repo: 'Hello-World' })
    expect(parseRepo('https://github.com/a/b/tree/feature/x')).toEqual({ owner: 'a', repo: 'b', branch: 'feature/x' })
    expect(parseRepo('a/b#dev')).toEqual({ owner: 'a', repo: 'b', branch: 'dev' })
    expect(parseRepo('not a repo')).toBeNull()
  })
})

describe('gitBlobSha', () => {
  it('matches the value Git computes', async () => {
    // `printf 'hello world' | git hash-object --stdin`
    expect(await gitBlobSha(new TextEncoder().encode('hello world'))).toBe('95d09f2b10159347eece71399a7e2e907ea3df4f')
    // The empty blob.
    expect(await gitBlobSha(new Uint8Array())).toBe('e69de29bb2d1d6434b8b29ae775ad8c2e48c5391')
  })
})

type Handler = (url: string, init?: RequestInit) => Response | Promise<Response>
function fakeFetch(handler: Handler): typeof fetch & { calls: { url: string; init?: RequestInit }[] } {
  const calls: { url: string; init?: RequestInit }[] = []
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, init })
    return handler(url, init)
  }) as typeof fetch & { calls: typeof calls }
  fn.calls = calls
  return fn
}
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })

const tree = {
  tree: [
    { path: 'README.md', type: 'blob', sha: 's1', size: 5 },
    { path: 'src', type: 'tree', sha: 's2' },
    { path: 'src/app.js', type: 'blob', sha: 's3', size: 9 },
    { path: 'logo.png', type: 'blob', sha: 's4', size: 100 },
    { path: 'node_modules/x/index.js', type: 'blob', sha: 's5', size: 3 },
  ],
  truncated: false,
}

describe('importRepo', () => {
  const handler: Handler = (url) => {
    if (url.endsWith('/repos/o/r')) return json({ default_branch: 'main' })
    if (url.includes('/commits/main')) return json({ sha: 'c1', commit: { tree: { sha: 't1' } } })
    if (url.includes('/git/trees/t1')) return json(tree)
    if (url === 'https://raw.githubusercontent.com/o/r/c1/README.md') return new Response('hello')
    if (url === 'https://raw.githubusercontent.com/o/r/c1/src/app.js') return new Response('let a = 1')
    return new Response('nope', { status: 404 })
  }
  it('imports public files from raw.githubusercontent.com and skips binaries and dependencies', async () => {
    const f = fakeFetch(handler)
    const out = await importRepo({ owner: 'o', repo: 'r' }, { fetcher: f })
    expect(out.branch).toBe('main')
    expect(Object.keys(out.files).sort()).toEqual(['README.md', 'src/app.js'])
    expect(out.files['src/app.js'].content).toBe('let a = 1')
    expect(out.skipped).toEqual([{ path: 'logo.png', reason: 'binary file' }])
    expect(f.calls.every((c) => !(c.init?.headers as Record<string, string> | undefined)?.Authorization || c.url.startsWith('https://api.github.com'))).toBe(true)
  })
  it('uses the blobs API when a token is given', async () => {
    const f = fakeFetch((url, init) => {
      expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer tok')
      if (url.includes('/git/blobs/')) return json({ content: btoa('from blob'), encoding: 'base64' })
      return handler(url, init)
    })
    const out = await importRepo({ owner: 'o', repo: 'r' }, { token: 'tok', fetcher: f })
    expect(out.files['README.md'].content).toBe('from blob')
  })
  it('explains a missing repository', async () => {
    const f = fakeFetch(() => json({ message: 'Not Found' }, 404))
    await expect(importRepo({ owner: 'o', repo: 'zzz' }, { fetcher: f })).rejects.toThrow(/not found/i)
  })
})

describe('planPush', () => {
  it('finds added, modified and deleted files and leaves binaries alone', async () => {
    const sha = await gitBlobSha(new TextEncoder().encode('same'))
    const remote: RemoteTree = {
      branch: 'main',
      commitSha: 'c1',
      truncated: false,
      items: [
        { path: 'same.txt', type: 'blob', sha },
        { path: 'old.txt', type: 'blob', sha: 'x' },
        { path: 'changed.txt', type: 'blob', sha: 'y' },
        { path: 'logo.png', type: 'blob', sha: 'z' },
        { path: 'dir', type: 'tree', sha: 't' },
      ],
    }
    const plan = await planPush({ 'same.txt': { content: 'same' }, 'changed.txt': { content: 'new' }, 'fresh.txt': { content: 'f' } }, remote)
    expect(plan.added).toEqual(['fresh.txt'])
    expect(plan.modified).toEqual(['changed.txt'])
    expect(plan.deleted).toEqual(['old.txt'])
  })
})

describe('pushChanges', () => {
  it('creates blobs, a tree, a commit and moves the branch without force', async () => {
    const f = fakeFetch((url, init) => {
      const method = init?.method ?? 'GET'
      if (url.includes('/commits/main')) return json({ sha: 'c1', commit: { tree: { sha: 't1' } } })
      if (url.includes('/git/trees/t1')) return json({ tree: [{ path: 'a.txt', type: 'blob', sha: 'old' }], truncated: false })
      if (url.endsWith('/git/blobs') && method === 'POST') return json({ sha: 'blob1' })
      if (url.endsWith('/git/commits/c1')) return json({ tree: { sha: 't1' } })
      if (url.endsWith('/git/trees') && method === 'POST') return json({ sha: 't2' })
      if (url.endsWith('/git/commits') && method === 'POST') return json({ sha: 'c2', html_url: 'https://github.com/o/r/commit/c2' })
      if (url.endsWith('/git/refs/heads/main') && method === 'PATCH') return json({})
      return json({ message: `unexpected ${method} ${url}` }, 500)
    })
    const res = await pushChanges({ owner: 'o', repo: 'r', baseBranch: 'main', targetBranch: 'main', message: 'msg', token: 'tok', local: { 'a.txt': { content: 'new' } }, fetcher: f })
    expect(res).toMatchObject({ commitSha: 'c2', branch: 'main' })
    const patch = f.calls.find((c) => c.init?.method === 'PATCH')
    expect(JSON.parse(String(patch?.init?.body))).toEqual({ sha: 'c2', force: false })
    const treeCall = f.calls.find((c) => c.url.endsWith('/git/trees') && c.init?.method === 'POST')
    expect(JSON.parse(String(treeCall?.init?.body)).tree).toEqual([{ path: 'a.txt', mode: '100644', type: 'blob', sha: 'blob1' }])
  })
  it('refuses to push when nothing changed', async () => {
    const sha = await gitBlobSha(new TextEncoder().encode('x'))
    const f = fakeFetch((url) => {
      if (url.includes('/commits/main')) return json({ sha: 'c1', commit: { tree: { sha: 't1' } } })
      return json({ tree: [{ path: 'a.txt', type: 'blob', sha }], truncated: false })
    })
    await expect(
      pushChanges({ owner: 'o', repo: 'r', baseBranch: 'main', targetBranch: 'main', message: 'm', token: 't', local: { 'a.txt': { content: 'x' } }, fetcher: f }),
    ).rejects.toThrow(/Nothing to push/)
  })
})
