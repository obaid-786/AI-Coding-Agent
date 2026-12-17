import { Download, GitBranch, Pencil, Plus, Trash2, Upload } from 'lucide-react'
import { useRef, useState } from 'react'
import { fetchTree, GithubError, importRepo, parseRepo, planPush, pushChanges, type PushPlan } from '../lib/github'
import { TEMPLATES } from '../lib/templates'
import { downloadBlob, exportZip, importZip } from '../lib/zip'
import { flushSaves, useProject } from '../store/project'
import { useSettings } from '../store/settings'
import { useUi } from '../store/ui'
import { Kbd, Modal, Spinner, modKey } from './ui'

const safeName = (s: string) => s.trim().replace(/[^\p{L}\p{N} ._-]+/gu, '').slice(0, 60) || 'project'

export function NewProjectDialog() {
  const close = useUi((s) => s.closeDialog)
  const [name, setName] = useState('')
  const [template, setTemplate] = useState(TEMPLATES[0].id)
  const [busy, setBusy] = useState(false)
  const create = async () => {
    setBusy(true)
    try {
      await useProject.getState().createFromTemplate(name.trim() || 'Untitled project', template)
      close()
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title="New project" onClose={close} footer={<><button type="button" className="btn" onClick={close}>Cancel</button><button type="button" className="btn btn-primary" disabled={busy} onClick={() => void create()}>{busy ? <Spinner className="size-3.5" /> : <Plus className="size-3.5" />} Create</button></>}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void create() }}>
        <div>
          <label className="label" htmlFor="pname">Name</label>
          <input id="pname" className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="My app" maxLength={80} />
        </div>
        <fieldset>
          <legend className="label">Starting point</legend>
          <div className="space-y-2">
            {TEMPLATES.map((t) => (
              <label key={t.id} className={`flex cursor-pointer items-start gap-2 rounded-lg border p-3 text-sm ${template === t.id ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/40' : 'border-zinc-200 dark:border-zinc-800'}`}>
                <input type="radio" name="template" className="mt-1 accent-indigo-600" checked={template === t.id} onChange={() => setTemplate(t.id)} />
                <span><b>{t.name}</b><span className="block text-xs text-zinc-500">{t.description}</span></span>
              </label>
            ))}
          </div>
        </fieldset>
      </form>
    </Modal>
  )
}

export function ProjectsDialog() {
  const close = useUi((s) => s.closeDialog)
  const projects = useProject((s) => s.projects)
  const current = useProject((s) => s.projectId)
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')

  const remove = async (id: string, name: string) => {
    const ok = await useUi.getState().confirm({ title: `Delete "${name}"?`, body: 'The project, its chats and its checkpoints are removed from this browser. This cannot be undone.', confirmLabel: 'Delete', danger: true })
    if (ok) await useProject.getState().deleteProject(id)
  }
  const sorted = [...projects].sort((a, b) => b.updatedAt - a.updatedAt)
  return (
    <Modal title="Projects" onClose={close} footer={<button type="button" className="btn btn-primary" onClick={() => useUi.getState().openDialog('new-project')}><Plus className="size-3.5" /> New project</button>}>
      {sorted.length === 0 && <p className="text-sm text-zinc-500">No projects yet.</p>}
      <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
        {sorted.map((p) => (
          <li key={p.id} className="flex items-center gap-2 py-2">
            {editing === p.id ? (
              <form className="flex flex-1 gap-2" onSubmit={(e) => { e.preventDefault(); void useProject.getState().renameProject(p.id, draft.trim() || p.name); setEditing(null) }}>
                <input className="input" autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="Project name" onKeyDown={(e) => e.key === 'Escape' && setEditing(null)} />
                <button className="btn btn-primary" type="submit">Save</button>
              </form>
            ) : (
              <>
                <button type="button" className="min-w-0 flex-1 text-left" onClick={() => { void useProject.getState().openProject(p.id); close() }}>
                  <span className="block truncate text-sm font-medium">{p.name}{p.id === current && <span className="chip ml-2">open</span>}</span>
                  <span className="block truncate text-xs text-zinc-500">{p.github ? `${p.github.owner}/${p.github.repo} · ` : ''}edited {new Date(p.updatedAt).toLocaleString()}</span>
                </button>
                <button type="button" className="icon-btn" onClick={() => { setEditing(p.id); setDraft(p.name) }} aria-label={`Rename ${p.name}`}><Pencil className="size-4" /></button>
                <button type="button" className="icon-btn" onClick={() => void remove(p.id, p.name)} aria-label={`Delete ${p.name}`}><Trash2 className="size-4" /></button>
              </>
            )}
          </li>
        ))}
      </ul>
    </Modal>
  )
}

/** ZIP import and export, used by the header menu and the palette. */
export function exportCurrentZip() {
  const st = useProject.getState()
  const project = st.projects.find((p) => p.id === st.projectId)
  if (!project) return
  const files = st.effective()
  if (Object.keys(files).length === 0) {
    useUi.getState().toast('The project has no files to export.', 'error')
    return
  }
  downloadBlob(exportZip(files), `${safeName(project.name)}.zip`, 'application/zip')
  if (Object.keys(st.pending).length > 0) useUi.getState().toast('The ZIP includes changes you have not accepted yet.', 'info')
}

export async function importZipFile(file: File) {
  const ui = useUi.getState()
  try {
    const { files, skipped } = importZip(await file.arrayBuffer())
    if (Object.keys(files).length === 0) {
      ui.toast('That ZIP has no usable files.', 'error')
      return
    }
    await useProject.getState().createProject(safeName(file.name.replace(/\.zip$/i, '')), files)
    ui.toast(`Imported ${Object.keys(files).length} files${skipped.length ? `, skipped ${skipped.length}` : ''}.`, 'success')
  } catch {
    ui.toast('That file could not be read as a ZIP.', 'error')
  }
}

export function ZipButtons() {
  const input = useRef<HTMLInputElement>(null)
  return (
    <div className="flex flex-wrap gap-2">
      <button type="button" className="btn" onClick={() => input.current?.click()}><Upload className="size-3.5" /> Import ZIP</button>
      <button type="button" className="btn" onClick={exportCurrentZip}><Download className="size-3.5" /> Export ZIP</button>
      <input ref={input} type="file" accept=".zip,application/zip" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) { void importZipFile(f); useUi.getState().closeDialog() } }} />
    </div>
  )
}

function errorText(e: unknown): string {
  if (e instanceof GithubError) return e.message
  if (e instanceof TypeError) return 'Could not reach GitHub. Check your connection.'
  return e instanceof Error ? e.message : 'Something went wrong.'
}

export function GithubImportDialog() {
  const close = useUi((s) => s.closeDialog)
  const token = useSettings((s) => s.settings.githubToken)
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<[number, number] | null>(null)
  const [error, setError] = useState('')

  const run = async () => {
    const ref = parseRepo(input)
    if (!ref) { setError('Use the form owner/repo or a github.com link.'); return }
    setBusy(true); setError('')
    try {
      const out = await importRepo(ref, { token: token || undefined, onProgress: (d, t) => setProgress([d, t]) })
      if (Object.keys(out.files).length === 0) throw new GithubError('The repository has no files that can be imported.')
      await useProject.getState().createProject(ref.repo, out.files, { owner: ref.owner, repo: ref.repo, branch: out.branch })
      useUi.getState().toast(`Imported ${Object.keys(out.files).length} files from ${ref.owner}/${ref.repo}${out.skipped.length ? ` (${out.skipped.length} skipped)` : ''}.`, 'success')
      close()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title="Import from GitHub" onClose={close} footer={<><button type="button" className="btn" onClick={close}>Cancel</button><button type="button" className="btn btn-primary" disabled={busy || !input.trim()} onClick={() => void run()}>{busy ? <Spinner className="size-3.5" /> : <GitBranch className="size-3.5" />} Import</button></>}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void run() }}>
        <div>
          <label className="label" htmlFor="repo">Repository</label>
          <input id="repo" className="input font-mono" autoFocus placeholder="owner/repo or https://github.com/owner/repo/tree/branch" value={input} onChange={(e) => setInput(e.target.value)} spellCheck={false} />
        </div>
        <p className="text-xs text-zinc-500">Imports up to 300 text files up to 2 MB each. Binary and generated files such as node_modules are skipped. {token ? 'Your token is used, so private repositories work.' : 'Public repositories only. Add a token in Settings for private ones.'}</p>
        {progress && busy && <p className="text-xs text-zinc-500" role="status">Downloaded {progress[0]} of {progress[1]} files…</p>}
        {error && <p className="text-sm text-red-600 dark:text-red-400" role="alert">{error}</p>}
      </form>
    </Modal>
  )
}

export function GithubPushDialog() {
  const close = useUi((s) => s.closeDialog)
  const token = useSettings((s) => s.settings.githubToken)
  const project = useProject((s) => s.projects.find((p) => p.id === s.projectId))
  const link = project?.github
  const [repoText, setRepoText] = useState(link ? `${link.owner}/${link.repo}` : '')
  const [base, setBase] = useState(link?.branch ?? '')
  const [target, setTarget] = useState(link ? `codepilot/${new Date().toISOString().slice(0, 10)}` : '')
  const [message, setMessage] = useState('Update from CodePilot')
  const [plan, setPlan] = useState<PushPlan | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState<{ url: string; branch: string } | null>(null)

  const ref = parseRepo(repoText)

  const preview = async () => {
    if (!ref || !project) return
    setBusy(true); setError(''); setPlan(null)
    try {
      const remote = await fetchTree({ owner: ref.owner, repo: ref.repo, branch: base || undefined }, token)
      if (!base) setBase(remote.branch)
      if (!target) setTarget(`codepilot/${new Date().toISOString().slice(0, 10)}`)
      if (remote.truncated) throw new GithubError('This repository is too large to compare here.')
      setPlan(await planPush(useProject.getState().effective(), remote))
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const push = async () => {
    if (!ref || !project || !plan) return
    const branch = base || link?.branch || 'main'
    const tgt = target.trim() || branch
    const ok = await useUi.getState().confirm({
      title: 'Push to GitHub?',
      body: `This creates a commit on ${ref.owner}/${ref.repo}, branch "${tgt}": ${plan.added.length} added, ${plan.modified.length} changed, ${plan.deleted.length} deleted.${tgt === branch ? ' This is the branch you imported from.' : ''}`,
      confirmLabel: 'Push',
      danger: plan.deleted.length > 0 || tgt === branch,
    })
    if (!ok) return
    setBusy(true); setError('')
    try {
      await flushSaves()
      const res = await pushChanges({ owner: ref.owner, repo: ref.repo, baseBranch: branch, targetBranch: tgt, message: message.trim() || 'Update from CodePilot', token, local: useProject.getState().effective() })
      await useProject.getState().setGithub({ owner: ref.owner, repo: ref.repo, branch: res.branch })
      setDone({ url: res.url, branch: res.branch })
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  if (!project) return <Modal title="Push to GitHub" onClose={close}><p className="text-sm">Open a project first.</p></Modal>
  if (!token) return (
    <Modal title="Push to GitHub" onClose={close} footer={<button type="button" className="btn btn-primary" onClick={() => useUi.getState().openDialog('settings', 'github')}>Open settings</button>}>
      <p className="text-sm">Pushing needs a GitHub token with write access to the repository. Add one in Settings. It stays in this browser.</p>
    </Modal>
  )
  if (done) return (
    <Modal title="Pushed" onClose={close} footer={<button type="button" className="btn btn-primary" onClick={close}>Done</button>}>
      <p className="text-sm">Committed to branch <code>{done.branch}</code>.</p>
      <a className="mt-2 inline-block text-sm text-indigo-600 hover:underline dark:text-indigo-400" href={done.url} target="_blank" rel="noopener noreferrer">View the commit on GitHub</a>
    </Modal>
  )
  return (
    <Modal title="Push to GitHub" onClose={close} footer={<><button type="button" className="btn" onClick={close}>Cancel</button><button type="button" className="btn" disabled={busy || !ref} onClick={() => void preview()}>{busy && !plan ? <Spinner className="size-3.5" /> : null} Compare</button><button type="button" className="btn btn-primary" disabled={busy || !plan || plan.entries.length === 0} onClick={() => void push()}>{busy && plan ? <Spinner className="size-3.5" /> : <GitBranch className="size-3.5" />} Push</button></>}>
      <div className="space-y-3">
        <div>
          <label className="label" htmlFor="prepo">Repository</label>
          <input id="prepo" className="input font-mono" value={repoText} onChange={(e) => { setRepoText(e.target.value); setPlan(null) }} placeholder="owner/repo" spellCheck={false} />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="pbase">Base branch</label>
            <input id="pbase" className="input font-mono" value={base} onChange={(e) => { setBase(e.target.value.trim()); setPlan(null) }} placeholder="default branch" spellCheck={false} />
          </div>
          <div>
            <label className="label" htmlFor="ptarget">Push to branch</label>
            <input id="ptarget" className="input font-mono" value={target} onChange={(e) => setTarget(e.target.value.trim())} placeholder="codepilot/changes" spellCheck={false} />
          </div>
        </div>
        <div>
          <label className="label" htmlFor="pmsg">Commit message</label>
          <input id="pmsg" className="input" value={message} onChange={(e) => setMessage(e.target.value)} />
        </div>
        <p className="text-xs text-zinc-500">A new branch is safest: you can review it on GitHub and open a pull request. Pushes never overwrite a branch that changed in the meantime.</p>
        {plan && (
          <div className="rounded-lg border border-zinc-200 p-3 text-sm dark:border-zinc-800" role="status">
            {plan.entries.length === 0 ? 'The files already match the repository.' : (
              <>
                <p><b>{plan.added.length}</b> added, <b>{plan.modified.length}</b> changed, <b>{plan.deleted.length}</b> deleted</p>
                <ul className="mt-2 max-h-40 space-y-0.5 overflow-auto font-mono text-xs">
                  {plan.added.map((p) => <li key={`a${p}`} className="text-emerald-600 dark:text-emerald-400">+ {p}</li>)}
                  {plan.modified.map((p) => <li key={`m${p}`} className="text-amber-600 dark:text-amber-400">~ {p}</li>)}
                  {plan.deleted.map((p) => <li key={`d${p}`} className="text-red-600 dark:text-red-400">- {p}</li>)}
                </ul>
              </>
            )}
          </div>
        )}
        {error && <p className="text-sm text-red-600 dark:text-red-400" role="alert">{error}</p>}
      </div>
    </Modal>
  )
}

export function ShortcutsDialog() {
  const close = useUi((s) => s.closeDialog)
  const rows: [string, string][] = [
    [`${modKey}+Shift+P`, 'Command palette'],
    [`${modKey}+P`, 'Open a file'],
    [`${modKey}+K`, 'Edit the selected code with AI (in the editor)'],
    [`${modKey}+S`, 'Save (files also save automatically)'],
    [`${modKey}+,`, 'Settings'],
    [`${modKey}+J`, 'Show or hide the terminal'],
    ['Enter / Shift+Enter', 'Send / new line in chat'],
    ['@', 'Mention a file in chat'],
    ['Esc', 'Close a dialog'],
  ]
  return (
    <Modal title="Keyboard shortcuts" onClose={close}>
      <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 text-sm">
        {rows.map(([k, d]) => (<div key={k} className="contents"><dt><Kbd>{k}</Kbd></dt><dd>{d}</dd></div>))}
      </dl>
    </Modal>
  )
}

