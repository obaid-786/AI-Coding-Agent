import { create } from 'zustand'
import { db, fileKey } from '../lib/db'
import { basename, dirname, isIgnoredPath, normalizePath, uniquePath } from '../lib/paths'
import { templateFiles } from '../lib/templates'
import {
  uid,
  type Checkpoint,
  type FileEntry,
  type GithubLink,
  type Project,
} from '../lib/types'

export interface Pending {
  /** What the file was before the AI touched it. Null for a new file. */
  original: FileEntry | null
  /** What the AI wants it to be. Null means delete. */
  proposed: FileEntry | null
}

const MAX_AUTO_CHECKPOINTS = 10
const LAST_PROJECT_KEY = 'codepilot-last-project'

interface ProjectState {
  ready: boolean
  projects: Project[]
  projectId: string | null
  /** Accepted files. This is what is saved. */
  files: Record<string, FileEntry>
  /** Changes proposed by the AI and not yet accepted or rejected. */
  pending: Record<string, Pending>
  openTabs: string[]
  activePath: string | null
  checkpoints: Checkpoint[]

  init: () => Promise<void>
  createProject: (name: string, files: Record<string, FileEntry>, github?: GithubLink) => Promise<string>
  createFromTemplate: (name: string, templateId: string) => Promise<string>
  openProject: (id: string) => Promise<void>
  renameProject: (id: string, name: string) => Promise<void>
  deleteProject: (id: string) => Promise<void>
  setGithub: (link: GithubLink | undefined) => Promise<void>

  /** Files as the user sees them: accepted files with pending AI changes applied. */
  effective: () => Record<string, FileEntry>
  getText: (path: string) => string | null

  openFile: (path: string) => void
  closeFile: (path: string) => void
  setActive: (path: string | null) => void

  userWrite: (path: string, content: string) => void
  createFile: (path: string, content?: string) => string | null
  renamePath: (from: string, to: string) => boolean
  deletePath: (path: string) => void
  importFiles: (files: Record<string, FileEntry>) => void

  stage: (path: string, entry: FileEntry | null) => void
  acceptChange: (path: string) => void
  rejectChange: (path: string) => void
  acceptAll: () => void
  rejectAll: () => void

  createCheckpoint: (label: string, auto?: boolean) => Promise<Checkpoint | null>
  restoreCheckpoint: (id: string) => Promise<void>
  deleteCheckpoint: (id: string) => Promise<void>
}

// ---- persistence helpers ------------------------------------------------------------------

const dirty = new Map<string, ReturnType<typeof setTimeout>>()

function persistFile(projectId: string, path: string): void {
  const k = fileKey(projectId, path)
  clearTimeout(dirty.get(k))
  dirty.set(
    k,
    setTimeout(() => {
      dirty.delete(k)
      void writeFileNow(projectId, path)
    }, 400),
  )
}

async function writeFileNow(projectId: string, path: string): Promise<void> {
  const s = useProject.getState()
  if (s.projectId !== projectId) return
  const entry = s.files[path]
  if (entry) await db.files.put({ key: fileKey(projectId, path), projectId, path, ...entry })
  else await db.files.delete(fileKey(projectId, path))
  await db.projects.update(projectId, { updatedAt: Date.now() })
}

/** Writes any file saves that are still waiting for their timer. */
export async function flushSaves(): Promise<void> {
  const keys = [...dirty.keys()]
  for (const k of keys) clearTimeout(dirty.get(k))
  dirty.clear()
  const s = useProject.getState()
  if (!s.projectId) return
  await Promise.all(keys.map((k) => writeFileNow(s.projectId as string, k.slice(s.projectId!.length + 1))))
}

const sameEntry = (a: FileEntry | null, b: FileEntry | null) =>
  a === b || (!!a && !!b && a.content === b.content && !!a.binary === !!b.binary)

function sortedProjects(list: Project[]): Project[] {
  return [...list].sort((a, b) => b.updatedAt - a.updatedAt)
}

export const useProject = create<ProjectState>((set, get) => ({
  ready: false,
  projects: [],
  projectId: null,
  files: {},
  pending: {},
  openTabs: [],
  activePath: null,
  checkpoints: [],

  init: async () => {
    let projects = await db.projects.toArray()
    if (projects.length === 0) {
      const id = await get().createFromTemplate('My first project', 'static')
      projects = await db.projects.toArray()
      set({ projects: sortedProjects(projects), ready: true })
      await get().openProject(id)
      return
    }
    projects = sortedProjects(projects)
    set({ projects })
    let last: string | null = null
    try {
      last = localStorage.getItem(LAST_PROJECT_KEY)
    } catch {
      // storage may be blocked
    }
    const target = projects.find((p) => p.id === last) ?? projects[0]
    await get().openProject(target.id)
    set({ ready: true })
  },

  createProject: async (name, files, github) => {
    const now = Date.now()
    const project: Project = { id: uid(), name: name.trim() || 'Untitled', createdAt: now, updatedAt: now, github }
    await db.transaction('rw', db.projects, db.files, async () => {
      await db.projects.add(project)
      await db.files.bulkPut(
        Object.entries(files).map(([path, entry]) => ({ key: fileKey(project.id, path), projectId: project.id, path, ...entry })),
      )
    })
    set({ projects: sortedProjects([...get().projects, project]) })
    return project.id
  },

  createFromTemplate: async (name, templateId) => get().createProject(name, templateFiles(templateId)),

  openProject: async (id) => {
    await flushSaves()
    const project = await db.projects.get(id)
    if (!project) return
    const rows = await db.files.where('projectId').equals(id).toArray()
    const files: Record<string, FileEntry> = {}
    for (const r of rows) files[r.path] = { content: r.content, ...(r.binary ? { binary: true } : {}) }
    const checkpoints = (await db.checkpoints.where('projectId').equals(id).toArray()).sort((a, b) => b.createdAt - a.createdAt)
    const first = ['index.html', 'README.md', 'src/App.jsx', 'src/main.jsx', 'index.js'].find((p) => files[p] && !files[p].binary) ?? Object.keys(files).sort().find((p) => !files[p].binary) ?? null
    set({
      projectId: id,
      files,
      pending: {},
      openTabs: first ? [first] : [],
      activePath: first,
      checkpoints,
    })
    try {
      localStorage.setItem(LAST_PROJECT_KEY, id)
    } catch {
      // ignore
    }
  },

  renameProject: async (id, name) => {
    const clean = name.trim()
    if (!clean) return
    await db.projects.update(id, { name: clean, updatedAt: Date.now() })
    set({ projects: sortedProjects(get().projects.map((p) => (p.id === id ? { ...p, name: clean, updatedAt: Date.now() } : p))) })
  },

  deleteProject: async (id) => {
    await db.transaction('rw', [db.projects, db.files, db.chats, db.messages, db.checkpoints], async () => {
      const chats = await db.chats.where('projectId').equals(id).primaryKeys()
      await db.messages.where('chatId').anyOf(chats).delete()
      await db.chats.where('projectId').equals(id).delete()
      await db.files.where('projectId').equals(id).delete()
      await db.checkpoints.where('projectId').equals(id).delete()
      await db.projects.delete(id)
    })
    const rest = get().projects.filter((p) => p.id !== id)
    set({ projects: rest })
    if (get().projectId === id) {
      if (rest.length) await get().openProject(rest[0].id)
      else {
        const newId = await get().createFromTemplate('My first project', 'static')
        await get().openProject(newId)
      }
    }
  },

  setGithub: async (link) => {
    const id = get().projectId
    if (!id) return
    await db.projects.update(id, { github: link })
    set({ projects: get().projects.map((p) => (p.id === id ? { ...p, github: link } : p)) })
  },

  effective: () => {
    const { files, pending } = get()
    if (Object.keys(pending).length === 0) return files
    const out = { ...files }
    for (const [path, p] of Object.entries(pending)) {
      if (p.proposed) out[path] = p.proposed
      else delete out[path]
    }
    return out
  },

  getText: (path) => {
    const e = get().effective()[path]
    return e && !e.binary ? e.content : null
  },

  openFile: (path) => {
    const { openTabs } = get()
    set({ openTabs: openTabs.includes(path) ? openTabs : [...openTabs, path], activePath: path })
  },

  closeFile: (path) => {
    const { openTabs, activePath } = get()
    const i = openTabs.indexOf(path)
    if (i < 0) return
    const tabs = openTabs.filter((p) => p !== path)
    set({ openTabs: tabs, activePath: activePath === path ? (tabs[Math.min(i, tabs.length - 1)] ?? null) : activePath })
  },

  setActive: (path) => set({ activePath: path }),

  userWrite: (path, content) => {
    const { projectId, files, pending } = get()
    if (!projectId) return
    const p = pending[path]
    if (p?.proposed && !p.proposed.binary) {
      // Editing a file that has a pending AI change edits the proposed version.
      set({ pending: { ...pending, [path]: { ...p, proposed: { content } } } })
      return
    }
    if (files[path]?.content === content) return
    set({ files: { ...files, [path]: { content } } })
    persistFile(projectId, path)
  },

  createFile: (path, content = '') => {
    const { projectId, files } = get()
    const clean = normalizePath(path)
    if (!projectId || !clean) return null
    const eff = get().effective()
    const final = eff[clean] ? uniquePath(Object.keys(eff), clean) : clean
    set({ files: { ...files, [final]: { content } } })
    persistFile(projectId, final)
    get().openFile(final)
    return final
  },

  renamePath: (from, to) => {
    const { projectId, files, pending, openTabs, activePath } = get()
    const target = normalizePath(to)
    if (!projectId || !target || target === from) return false
    const all = get().effective()
    const moves = Object.keys(all).filter((p) => p === from || p.startsWith(`${from}/`))
    if (moves.length === 0) return false
    const rename = (p: string) => (p === from ? target : target + p.slice(from.length))
    if (moves.some((p) => rename(p) in all && !moves.includes(rename(p)))) return false
    // Pending changes are accepted first so a rename never loses them.
    const nextFiles = { ...files }
    for (const p of moves) {
      const entry = all[p]
      delete nextFiles[p]
      nextFiles[rename(p)] = entry
    }
    const nextPending = { ...pending }
    for (const p of moves) delete nextPending[p]
    set({
      files: nextFiles,
      pending: nextPending,
      openTabs: openTabs.map((p) => (moves.includes(p) ? rename(p) : p)),
      activePath: activePath && moves.includes(activePath) ? rename(activePath) : activePath,
    })
    for (const p of moves) {
      persistFile(projectId, p)
      persistFile(projectId, rename(p))
    }
    return true
  },

  deletePath: (path) => {
    const { projectId, files, pending, openTabs } = get()
    if (!projectId) return
    const hit = (p: string) => p === path || p.startsWith(`${path}/`)
    const nextFiles = { ...files }
    const nextPending = { ...pending }
    for (const p of Object.keys(files)) if (hit(p)) delete nextFiles[p]
    for (const p of Object.keys(pending)) if (hit(p)) delete nextPending[p]
    const removed = Object.keys(files).filter(hit)
    const tabs = openTabs.filter((p) => !hit(p))
    set({
      files: nextFiles,
      pending: nextPending,
      openTabs: tabs,
      activePath: get().activePath && hit(get().activePath as string) ? (tabs[0] ?? null) : get().activePath,
    })
    for (const p of removed) persistFile(projectId, p)
  },

  importFiles: (incoming) => {
    const { projectId, files } = get()
    if (!projectId) return
    const next = { ...files }
    for (const [p, e] of Object.entries(incoming)) {
      if (isIgnoredPath(p)) continue
      next[p] = e
      persistFile(projectId, p)
    }
    set({ files: next })
  },

  stage: (path, entry) => {
    const { files, pending } = get()
    const original = pending[path] ? pending[path].original : (files[path] ?? null)
    if (sameEntry(original, entry)) {
      const rest = { ...pending }
      delete rest[path]
      set({ pending: rest })
      return
    }
    set({ pending: { ...pending, [path]: { original, proposed: entry } } })
  },

  acceptChange: (path) => {
    const { projectId, files, pending } = get()
    const p = pending[path]
    if (!projectId || !p) return
    const nextFiles = { ...files }
    if (p.proposed) nextFiles[path] = p.proposed
    else delete nextFiles[path]
    const rest = { ...pending }
    delete rest[path]
    set({ files: nextFiles, pending: rest })
    persistFile(projectId, path)
  },

  rejectChange: (path) => {
    const { pending, openTabs, activePath, files } = get()
    if (!pending[path]) return
    const rest = { ...pending }
    delete rest[path]
    // A rejected new file disappears, so its tab goes too.
    const gone = !files[path]
    const tabs = gone ? openTabs.filter((p) => p !== path) : openTabs
    set({
      pending: rest,
      openTabs: tabs,
      activePath: gone && activePath === path ? (tabs[0] ?? null) : activePath,
    })
  },

  acceptAll: () => {
    for (const p of Object.keys(get().pending)) get().acceptChange(p)
  },
  rejectAll: () => {
    for (const p of Object.keys(get().pending)) get().rejectChange(p)
  },

  createCheckpoint: async (label, auto = false) => {
    const { projectId, files, checkpoints } = get()
    if (!projectId) return null
    const cp: Checkpoint = {
      id: uid(),
      projectId,
      label,
      createdAt: Date.now(),
      auto,
      files: Object.entries(files).map(([path, e]) => ({ path, ...e })),
    }
    await db.checkpoints.put(cp)
    let list = [cp, ...checkpoints]
    const autos = list.filter((c) => c.auto)
    if (autos.length > MAX_AUTO_CHECKPOINTS) {
      const drop = new Set(autos.slice(MAX_AUTO_CHECKPOINTS).map((c) => c.id))
      await db.checkpoints.bulkDelete([...drop])
      list = list.filter((c) => !drop.has(c.id))
    }
    set({ checkpoints: list })
    return cp
  },

  restoreCheckpoint: async (id) => {
    const { projectId, checkpoints } = get()
    const cp = checkpoints.find((c) => c.id === id)
    if (!projectId || !cp) return
    // Keep a way back: save the current state before replacing it.
    await get().createCheckpoint(`Before restoring "${cp.label}"`, true)
    await flushSaves()
    const files: Record<string, FileEntry> = {}
    for (const f of cp.files) files[f.path] = { content: f.content, ...(f.binary ? { binary: true } : {}) }
    await db.transaction('rw', db.files, async () => {
      await db.files.where('projectId').equals(projectId).delete()
      await db.files.bulkPut(Object.entries(files).map(([path, e]) => ({ key: fileKey(projectId, path), projectId, path, ...e })))
    })
    const tabs = get().openTabs.filter((p) => files[p])
    set({ files, pending: {}, openTabs: tabs, activePath: tabs.includes(get().activePath ?? '') ? get().activePath : (tabs[0] ?? null) })
    await db.projects.update(projectId, { updatedAt: Date.now() })
  },

  deleteCheckpoint: async (id) => {
    await db.checkpoints.delete(id)
    set({ checkpoints: get().checkpoints.filter((c) => c.id !== id) })
  },
}))

export { basename, dirname }
