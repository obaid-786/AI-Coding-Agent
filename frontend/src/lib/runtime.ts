import type { FileSystemTree, WebContainer, WebContainerProcess } from '@webcontainer/api'
import { create } from 'zustand'
import { base64ToBytes } from './zip'
import type { FileEntry } from './types'
import type { CommandResult } from './agent/tools'
import type { PreviewIssue } from './preview'

export type RuntimeStatus = 'unsupported' | 'idle' | 'booting' | 'ready' | 'error'

interface RuntimeState {
  status: RuntimeStatus
  reason: string | null
  previewUrl: string | null
  /** Errors reported by the live preview (static page or dev server). */
  issues: PreviewIssue[]
  /** Command the agent is waiting on, for the status line. */
  running: string | null
  addIssue: (issue: PreviewIssue) => void
  clearIssues: () => void
}

export const useRuntime = create<RuntimeState>((set, get) => ({
  status: 'idle',
  reason: null,
  previewUrl: null,
  issues: [],
  running: null,
  addIssue: (issue) => {
    const cur = get().issues
    if (cur.some((i) => i.message === issue.message && i.location === issue.location)) return
    set({ issues: [...cur.slice(-19), issue] })
  },
  clearIssues: () => set({ issues: [] }),
}))

/** WebContainers need cross-origin isolation (the COOP/COEP headers) and a desktop browser. */
export function checkSupport(): { ok: boolean; reason?: string } {
  if (typeof window === 'undefined') return { ok: false, reason: 'Not in a browser.' }
  if (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) {
    return { ok: false, reason: 'The in-browser Node.js runtime is not available on phones and tablets. The static preview still works.' }
  }
  if (typeof SharedArrayBuffer === 'undefined' || !window.crossOriginIsolated) {
    return {
      ok: false,
      reason:
        'The page is not cross-origin isolated, so the Node.js runtime cannot start. On Cloudflare Pages this needs the public/_headers file (COOP and COEP). The static preview still works.',
    }
  }
  return { ok: true }
}

const support = typeof window === 'undefined' ? { ok: false } : checkSupport()
if (!support.ok) useRuntime.setState({ status: 'unsupported', reason: support.reason ?? null })

export const runtimeSupported = () => support.ok

// ---- module state (not reactive) ----------------------------------------------------------

let wc: WebContainer | null = null
let bootPromise: Promise<void> | null = null
let shell: WebContainerProcess | null = null
let shellWriter: WritableStreamDefaultWriter<string> | null = null
const synced = new Map<string, string>()
let syncChain: Promise<void> = Promise.resolve()
const background = new Set<WebContainerProcess>()

const TERM_BUFFER_MAX = 40_000
let termBuffer = ''
let termSink: ((data: string) => void) | null = null

export function writeTerminal(data: string): void {
  termBuffer = (termBuffer + data).slice(-TERM_BUFFER_MAX)
  termSink?.(data)
}

/** Connects the terminal view. Returns what was printed before it mounted. */
export function attachTerminalSink(sink: ((data: string) => void) | null): string {
  termSink = sink
  return termBuffer
}

const toCrlf = (s: string) => s.replace(/\r?\n/g, '\r\n')

function toTree(files: Record<string, FileEntry>): FileSystemTree {
  const root: FileSystemTree = {}
  for (const [path, entry] of Object.entries(files)) {
    const parts = path.split('/')
    let dir = root
    for (const part of parts.slice(0, -1)) {
      const node = dir[part]
      if (node && 'directory' in node) {
        dir = node.directory
      } else {
        const created = { directory: {} as FileSystemTree }
        dir[part] = created
        dir = created.directory
      }
    }
    dir[parts[parts.length - 1]] = {
      file: { contents: entry.binary ? base64ToBytes(entry.content) : entry.content },
    }
  }
  return root
}

const signature = (e: FileEntry) => `${e.binary ? 'b' : 't'}:${e.content}`

export async function bootRuntime(initial: Record<string, FileEntry>): Promise<boolean> {
  if (useRuntime.getState().status === 'unsupported') return false
  if (wc) return true
  if (!bootPromise) {
    useRuntime.setState({ status: 'booting' })
    bootPromise = (async () => {
      const { WebContainer } = await import('@webcontainer/api')
      const instance = await WebContainer.boot({ forwardPreviewErrors: true })
      instance.on('server-ready', (_port, url) => useRuntime.setState({ previewUrl: url }))
      instance.on('port', (_port, type) => {
        if (type === 'close') useRuntime.setState({ previewUrl: null })
      })
      instance.on('error', (e) => useRuntime.getState().addIssue({ message: `Runtime error: ${e.message}` }))
      instance.on('preview-message', (m) => {
        const message = 'message' in m ? m.message : m.args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')
        useRuntime.getState().addIssue({ message, location: m.pathname ? `port ${m.port}${m.pathname}` : undefined })
      })
      await instance.mount(toTree(initial))
      synced.clear()
      for (const [p, e] of Object.entries(initial)) synced.set(p, signature(e))
      wc = instance
      useRuntime.setState({ status: 'ready', reason: null })
    })().catch((e: unknown) => {
      bootPromise = null
      wc = null
      useRuntime.setState({
        status: 'error',
        reason: `The Node.js runtime could not start: ${e instanceof Error ? e.message : 'unknown error'}. A browser extension or a blocked network request to webcontainer.io can cause this.`,
      })
    })
  }
  await bootPromise
  return wc !== null
}

export const runtimeReady = () => useRuntime.getState().status === 'ready' && wc !== null

/** Makes the container's files match the project. Safe to call often: calls are queued. */
export function syncFiles(files: Record<string, FileEntry>): Promise<void> {
  syncChain = syncChain
    .then(async () => {
      const instance = wc
      if (!instance) return
      for (const [path, entry] of Object.entries(files)) {
        const sig = signature(entry)
        if (synced.get(path) === sig) continue
        const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
        if (dir) await instance.fs.mkdir(dir, { recursive: true })
        await instance.fs.writeFile(path, entry.binary ? base64ToBytes(entry.content) : entry.content)
        synced.set(path, sig)
      }
      for (const path of [...synced.keys()]) {
        if (path in files) continue
        await instance.fs.rm(path, { force: true }).catch(() => undefined)
        synced.delete(path)
      }
    })
    .catch((e: unknown) => {
      useRuntime.getState().addIssue({ message: `Could not copy files to the runtime: ${e instanceof Error ? e.message : 'unknown error'}` })
    })
  return syncChain
}

/** Empties the container and loads another project. */
export async function resetRuntime(files: Record<string, FileEntry>): Promise<void> {
  if (!wc) return
  const instance = wc
  killBackground()
  shellWriter = null
  try {
    shell?.kill()
  } catch {
    // already gone
  }
  shell = null
  syncChain = syncChain.then(async () => {
    const entries = await instance.fs.readdir('/')
    for (const name of entries) await instance.fs.rm(name, { recursive: true, force: true }).catch(() => undefined)
    synced.clear()
  })
  await syncChain
  useRuntime.setState({ previewUrl: null, issues: [] })
  await syncFiles(files)
  termBuffer = ''
}

export function killBackground(): void {
  for (const p of background) {
    try {
      p.kill()
    } catch {
      // already exited
    }
  }
  background.clear()
}

// ---- interactive terminal -----------------------------------------------------------------

export async function startShell(cols: number, rows: number): Promise<boolean> {
  if (!wc) return false
  if (shell) return true
  const proc = await wc.spawn('jsh', { terminal: { cols, rows } })
  shell = proc
  shellWriter = proc.input.getWriter()
  void proc.output.pipeTo(new WritableStream({ write: (chunk) => writeTerminal(chunk) })).catch(() => undefined)
  void proc.exit.then(() => {
    if (shell === proc) {
      shell = null
      shellWriter = null
      writeTerminal('\r\n[shell closed: press Enter to start a new one]\r\n')
    }
  })
  return true
}

export function sendInput(data: string): void {
  if (!shellWriter) {
    void startShell(80, 24).then(() => shellWriter?.write(data))
    return
  }
  void shellWriter.write(data)
}

export function resizeShell(cols: number, rows: number): void {
  try {
    shell?.resize({ cols, rows })
  } catch {
    // not ready yet
  }
}

/** Types a command into the visible terminal, as if the user had typed it. */
export async function typeCommand(command: string): Promise<void> {
  if (!wc) return
  await startShell(80, 24)
  await syncChain
  sendInput(`${command}\r`)
}

// ---- commands for the agent ---------------------------------------------------------------

const SERVER_WORDS = /\b(dev|serve|start|watch|preview)\b|vite(?!\s+build)|http-server|nodemon|live-server/i
const INSTALL = /\bnpm (i|install|ci)\b|\byarn\b|\bpnpm (i|install)\b/

export function commandBudgetMs(command: string): number {
  if (INSTALL.test(command)) return 240_000
  if (SERVER_WORDS.test(command)) return 15_000
  return 120_000
}

export async function execCommand(command: string, signal?: AbortSignal, timeoutMs?: number): Promise<CommandResult> {
  const instance = wc
  if (!instance) return { output: 'The runtime is not running.', exitCode: 1 }
  await syncChain
  const budget = timeoutMs ?? commandBudgetMs(command)
  useRuntime.setState({ running: command })
  writeTerminal(`\r\n\x1b[36m$ ${command}\x1b[0m\r\n`)
  let collected = ''
  const proc = await instance.spawn('jsh', ['-c', command])
  void proc.output
    .pipeTo(
      new WritableStream({
        write(chunk) {
          collected += chunk
          writeTerminal(toCrlf(chunk))
        },
      }),
    )
    .catch(() => undefined)

  try {
    return await new Promise<CommandResult>((resolve) => {
      let settled = false
      const done = (r: CommandResult) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        resolve(r)
      }
      const onAbort = () => {
        proc.kill()
        done({ output: collected, exitCode: null, timedOut: true })
      }
      const timer = setTimeout(() => {
        if (SERVER_WORDS.test(command)) {
          background.add(proc)
          void proc.exit.then(() => background.delete(proc))
          done({ output: collected, exitCode: null, stillRunning: true })
        } else {
          proc.kill()
          done({ output: collected, exitCode: null, timedOut: true })
        }
      }, budget)
      signal?.addEventListener('abort', onAbort, { once: true })
      void proc.exit.then((code) => done({ output: collected, exitCode: code }))
    })
  } finally {
    useRuntime.setState({ running: null })
  }
}

export async function fileExistsInRuntime(path: string): Promise<boolean> {
  if (!wc) return false
  try {
    await wc.fs.readdir(path)
    return true
  } catch {
    return false
  }
}
