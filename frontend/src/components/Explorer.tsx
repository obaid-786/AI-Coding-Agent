import { ChevronDown, ChevronRight, File, FilePlus, Folder, FolderOpen, History, Pencil, RotateCcw, Save, Search, Trash2, Upload } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { buildTree, fuzzyScore, normalizePath, type TreeNode } from '../lib/paths'
import { searchCode } from '../lib/search'
import { bytesToEntry } from '../lib/zip'
import { flushSaves, useProject } from '../store/project'
import { useUi } from '../store/ui'

export function Explorer() {
  const files = useProject((s) => s.files)
  const pending = useProject((s) => s.pending)
  const activePath = useProject((s) => s.activePath)
  const query = useUi((s) => s.explorerSearch)
  const [open, setOpen] = useState<Set<string>>(() => new Set(['src']))
  const [creating, setCreating] = useState(false)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [contentSearch, setContentSearch] = useState(false)
  const upload = useRef<HTMLInputElement>(null)

  const effective = useMemo(() => useProject.getState().effective(), [files, pending]) // eslint-disable-line react-hooks/exhaustive-deps
  // Files that the AI wants to delete still show (struck through) until the change is decided.
  const allPaths = useMemo(() => [...new Set([...Object.keys(files), ...Object.keys(effective)])], [files, effective])
  const tree = useMemo(() => buildTree(allPaths), [allPaths])

  const filtered = useMemo(() => {
    const q = query.trim()
    if (!q || contentSearch) return null
    return allPaths.map((p) => ({ p, s: fuzzyScore(q, p) })).filter((x) => x.s >= 0).sort((a, b) => b.s - a.s).slice(0, 80).map((x) => x.p)
  }, [query, allPaths, contentSearch])

  const hits = useMemo(() => (contentSearch && query.trim().length >= 2 ? searchCode(effective, query, { max: 60 }) : []), [contentSearch, query, effective])

  const toggle = (path: string) =>
    setOpen((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })

  const askDelete = async (path: string, isDir: boolean) => {
    const ok = await useUi.getState().confirm({
      title: isDir ? 'Delete this folder?' : 'Delete this file?',
      body: `${path} will be removed from the project. You can bring it back with a checkpoint.`,
      confirmLabel: 'Delete',
      danger: true,
    })
    if (ok) useProject.getState().deletePath(path)
  }

  const onUpload = async (list: FileList | null) => {
    if (!list) return
    const added: Record<string, ReturnType<typeof bytesToEntry>> = {}
    for (const f of Array.from(list)) {
      if (f.size > 2_000_000) {
        useUi.getState().toast(`${f.name} is larger than 2 MB and was skipped.`, 'error')
        continue
      }
      const path = normalizePath(f.name)
      if (path) added[path] = bytesToEntry(new Uint8Array(await f.arrayBuffer()))
    }
    useProject.getState().importFiles(added)
    if (upload.current) upload.current.value = ''
  }

  const renderNode = (node: TreeNode, depth: number) => {
    const isOpen = open.has(node.path)
    const ch = pending[node.path]
    const state = node.type === 'file' ? (ch ? (ch.original === null ? 'A' : ch.proposed === null ? 'D' : 'M') : null) : null
    const pad = { paddingLeft: 8 + depth * 12 }
    if (renaming === node.path) {
      return (
        <li key={node.path} style={pad} className="py-0.5 pr-2">
          <InlineInput initial={node.path} onCancel={() => setRenaming(null)} onSubmit={(v) => {
            if (!useProject.getState().renamePath(node.path, v)) useUi.getState().toast('Could not rename: the name is invalid or already exists.', 'error')
            setRenaming(null)
          }} />
        </li>
      )
    }
    return (
      <li key={node.path}>
        <div
          className={`group flex items-center gap-1 py-[3px] pr-1 text-[13px] ${node.type === 'file' && node.path === activePath ? 'bg-indigo-100/70 dark:bg-indigo-950/60' : 'hover:bg-zinc-200/60 dark:hover:bg-zinc-800/60'}`}
          style={pad}
        >
          <button
            type="button"
            className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
            onClick={() => (node.type === 'dir' ? toggle(node.path) : useProject.getState().openFile(node.path))}
            title={node.path}
          >
            {node.type === 'dir' ? (
              <>
                {isOpen ? <ChevronDown className="size-3.5 shrink-0" /> : <ChevronRight className="size-3.5 shrink-0" />}
                {isOpen ? <FolderOpen className="size-4 shrink-0 text-amber-500" /> : <Folder className="size-4 shrink-0 text-amber-500" />}
              </>
            ) : (
              <File className="ml-[18px] size-4 shrink-0 text-zinc-400" />
            )}
            <span className={`truncate ${ch?.proposed === null ? 'line-through opacity-60' : ''}`}>{node.name}</span>
          </button>
          {state && (
            <span className={`mr-1 font-mono text-[10px] font-semibold ${state === 'A' ? 'text-emerald-600' : state === 'D' ? 'text-red-600' : 'text-amber-600'}`} title="Pending AI change">
              {state}
            </span>
          )}
          <span className="hidden shrink-0 group-focus-within:flex group-hover:flex">
            <button type="button" className="icon-btn !size-5" onClick={() => setRenaming(node.path)} aria-label={`Rename ${node.name}`} title="Rename">
              <Pencil className="size-3" />
            </button>
            <button type="button" className="icon-btn !size-5" onClick={() => void askDelete(node.path, node.type === 'dir')} aria-label={`Delete ${node.name}`} title="Delete">
              <Trash2 className="size-3" />
            </button>
          </span>
        </div>
        {node.type === 'dir' && isOpen && <ul>{node.children.map((c) => renderNode(c, depth + 1))}</ul>}
      </li>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-zinc-50 dark:bg-zinc-900">
      <div className="flex shrink-0 items-center gap-1 border-b border-zinc-200 px-2 py-1.5 dark:border-zinc-800">
        <span className="flex-1 px-1 text-xs font-semibold tracking-wide text-zinc-500 uppercase">Files</span>
        <button type="button" className="icon-btn" onClick={() => setCreating(true)} title="New file" aria-label="New file">
          <FilePlus className="size-4" />
        </button>
        <button type="button" className="icon-btn" onClick={() => upload.current?.click()} title="Upload files" aria-label="Upload files">
          <Upload className="size-4" />
        </button>
        <input ref={upload} type="file" multiple hidden onChange={(e) => void onUpload(e.target.files)} />
      </div>
      <div className="flex shrink-0 items-center gap-1 border-b border-zinc-200 p-2 dark:border-zinc-800">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute top-2 left-2 size-3.5 text-zinc-400" />
          <input className="input !h-7 !pl-7 !text-xs" placeholder={contentSearch ? 'Search in files' : 'Find a file'} value={query} onChange={(e) => useUi.getState().setExplorerSearch(e.target.value)} aria-label="Search" />
        </div>
        <button type="button" className={`btn !h-7 !px-2 !text-xs ${contentSearch ? 'btn-primary' : ''}`} onClick={() => setContentSearch((v) => !v)} title="Search inside file contents" aria-pressed={contentSearch}>
          Text
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto py-1">
        {creating && (
          <div className="px-2 py-1">
            <InlineInput initial="" placeholder="folder/file.js" onCancel={() => setCreating(false)} onSubmit={(v) => {
              const final = useProject.getState().createFile(v)
              if (!final) useUi.getState().toast('That is not a valid file path.', 'error')
              else useUi.getState().setCenterView('code')
              setCreating(false)
            }} />
          </div>
        )}
        {contentSearch ? (
          query.trim().length < 2 ? (
            <p className="px-3 py-2 text-xs text-zinc-500">Type at least 2 characters.</p>
          ) : hits.length === 0 ? (
            <p className="px-3 py-2 text-xs text-zinc-500">No matches.</p>
          ) : (
            <ul>
              {hits.map((h, i) => (
                <li key={`${h.path}:${h.line}:${i}`}>
                  <button type="button" className="block w-full px-3 py-1 text-left text-xs hover:bg-zinc-200/60 dark:hover:bg-zinc-800/60" onClick={() => {
                    useProject.getState().openFile(h.path)
                    useUi.getState().revealLine(h.path, h.line)
                  }}>
                    <span className="font-mono text-indigo-600 dark:text-indigo-400">{h.path}:{h.line}</span>
                    <span className="block truncate font-mono text-zinc-600 dark:text-zinc-400">{h.text}</span>
                  </button>
                </li>
              ))}
            </ul>
          )
        ) : filtered ? (
          filtered.length === 0 ? (
            <p className="px-3 py-2 text-xs text-zinc-500">No files match.</p>
          ) : (
            <ul>
              {filtered.map((p) => (
                <li key={p}>
                  <button type="button" className="flex w-full items-center gap-1.5 px-3 py-1 text-left text-[13px] hover:bg-zinc-200/60 dark:hover:bg-zinc-800/60" onClick={() => useProject.getState().openFile(p)}>
                    <File className="size-3.5 shrink-0 text-zinc-400" />
                    <span className="truncate">{p}</span>
                  </button>
                </li>
              ))}
            </ul>
          )
        ) : tree.length === 0 ? (
          <p className="px-3 py-2 text-xs text-zinc-500">The project is empty. Create a file or ask the assistant.</p>
        ) : (
          <ul>{tree.map((n) => renderNode(n, 0))}</ul>
        )}
      </div>
      <Checkpoints />
    </div>
  )
}

function InlineInput({ initial, placeholder, onSubmit, onCancel }: { initial: string; placeholder?: string; onSubmit: (v: string) => void; onCancel: () => void }) {
  const [value, setValue] = useState(initial)
  return (
    <input
      autoFocus
      className="input !h-6 !px-1.5 !text-xs"
      value={value}
      placeholder={placeholder}
      aria-label={placeholder ?? 'New name'}
      onChange={(e) => setValue(e.target.value)}
      onFocus={(e) => e.target.select()}
      onBlur={onCancel}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && value.trim()) onSubmit(value.trim())
        else if (e.key === 'Escape') onCancel()
      }}
    />
  )
}

function ago(ts: number): string {
  const s = Math.round((Date.now() - ts) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return new Date(ts).toLocaleDateString()
}

function Checkpoints() {
  const checkpoints = useProject((s) => s.checkpoints)
  const [open, setOpen] = useState(false)

  const restore = async (id: string, label: string) => {
    const ok = await useUi.getState().confirm({
      title: 'Restore this checkpoint?',
      body: `The project files go back to "${label}". The current state is saved as a new checkpoint first, so you can undo this.`,
      confirmLabel: 'Restore',
    })
    if (!ok) return
    await useProject.getState().restoreCheckpoint(id)
    useUi.getState().toast('Checkpoint restored.', 'success')
  }

  return (
    <div className="shrink-0 border-t border-zinc-200 dark:border-zinc-800">
      <div className="flex items-center gap-1 px-2 py-1">
        <button type="button" className="flex flex-1 items-center gap-1 text-xs font-semibold tracking-wide text-zinc-500 uppercase" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
          <History className="size-3.5" /> Checkpoints ({checkpoints.length})
        </button>
        <button type="button" className="icon-btn !size-6" title="Save a checkpoint now" aria-label="Save a checkpoint now" onClick={async () => {
          await flushSaves()
          await useProject.getState().createCheckpoint(`Manual ${new Date().toLocaleTimeString()}`)
          useUi.getState().toast('Checkpoint saved.', 'success')
          setOpen(true)
        }}>
          <Save className="size-3.5" />
        </button>
      </div>
      {open && (
        <ul className="max-h-48 overflow-y-auto pb-1">
          {checkpoints.length === 0 && <li className="px-3 py-1 text-xs text-zinc-500">None yet. One is saved automatically before each agent task.</li>}
          {checkpoints.map((c) => (
            <li key={c.id} className="group flex items-center gap-1 px-3 py-1 text-xs hover:bg-zinc-200/60 dark:hover:bg-zinc-800/60">
              <div className="min-w-0 flex-1">
                <div className="truncate" title={c.label}>{c.label}</div>
                <div className="text-[11px] text-zinc-500">{ago(c.createdAt)} · {c.files.length} files{c.auto ? ' · auto' : ''}</div>
              </div>
              <button type="button" className="btn !h-6 !px-2 !text-xs" onClick={() => void restore(c.id, c.label)}>
                <RotateCcw className="size-3" /> Restore
              </button>
              <button type="button" className="icon-btn !size-6" aria-label="Delete checkpoint" title="Delete checkpoint" onClick={() => void useProject.getState().deleteCheckpoint(c.id)}>
                <Trash2 className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
