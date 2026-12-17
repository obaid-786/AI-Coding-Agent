import { Check, Eye, EyeOff, ExternalLink, RefreshCw, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { ApiError, apiBase } from '../lib/api'
import { db } from '../lib/db'
import { formatTokens } from '../lib/tokens'
import { PROVIDERS, providerLabel, type ProviderId, type Slot, type SlotConfig, type ThemePref, type ToolMode } from '../lib/types'
import { useBackend } from '../store/backend'
import { useModels } from '../store/models'
import { configuredProviders, useSettings } from '../store/settings'
import { useUi } from '../store/ui'
import { useUsage } from '../store/usage'
import { Modal, Spinner } from './ui'

const TABS = [
  ['providers', 'API keys'],
  ['models', 'Models'],
  ['agent', 'Agent'],
  ['appearance', 'Appearance'],
  ['github', 'GitHub'],
  ['data', 'Data'],
] as const

export function SettingsDialog() {
  const tab = useUi((s) => s.settingsTab)
  const close = useUi((s) => s.closeDialog)
  return (
    <Modal title="Settings" onClose={close} wide>
      <div className="flex flex-col gap-4 sm:flex-row">
        <nav className="flex shrink-0 gap-1 overflow-x-auto sm:w-36 sm:flex-col" aria-label="Settings sections">
          {TABS.map(([id, label]) => (
            <button key={id} type="button" onClick={() => useUi.getState().openDialog('settings', id)} className={`rounded-md px-3 py-1.5 text-left text-sm whitespace-nowrap ${tab === id ? 'bg-indigo-600 text-white' : 'hover:bg-zinc-100 dark:hover:bg-zinc-800'}`} aria-current={tab === id}>
              {label}
            </button>
          ))}
        </nav>
        <div className="min-w-0 flex-1">
          {tab === 'providers' && <ProvidersTab />}
          {tab === 'models' && <ModelsTab />}
          {tab === 'agent' && <AgentTab />}
          {tab === 'appearance' && <AppearanceTab />}
          {tab === 'github' && <GithubTab />}
          {tab === 'data' && <DataTab />}
        </div>
      </div>
    </Modal>
  )
}

function ProvidersTab() {
  const keys = useSettings((s) => s.settings.keys)
  const update = useSettings((s) => s.update)
  const [shown, setShown] = useState<Partial<Record<ProviderId, boolean>>>({})
  const [checking, setChecking] = useState<ProviderId | null>(null)
  const [result, setResult] = useState<Partial<Record<ProviderId, { ok: boolean; text: string }>>>({})
  const backend = useBackend((s) => s.status)

  const test = async (p: ProviderId) => {
    setChecking(p)
    try {
      const models = await useModels.getState().load(p, true)
      setResult((r) => ({ ...r, [p]: { ok: true, text: `Key works. ${models.length} models found.` } }))
    } catch (e) {
      setResult((r) => ({ ...r, [p]: { ok: false, text: e instanceof ApiError ? e.message : 'The check failed.' } }))
    } finally {
      setChecking(null)
    }
  }

  return (
    <div className="space-y-4">
      <p className="rounded-md bg-zinc-100 p-3 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">
        Keys are stored only in this browser. They are sent with each request to your own backend ({apiBase || 'not set'}), which passes them to the provider and never saves or logs them. Anyone who can use this browser profile can read them, so use keys you can revoke.
      </p>
      {PROVIDERS.map((p) => (
        <div key={p.id}>
          <label className="label" htmlFor={`key-${p.id}`}>{p.label}</label>
          <div className="flex gap-2">
            <div className="relative flex-1">
              <input id={`key-${p.id}`} className="input pr-9 font-mono" type={shown[p.id] ? 'text' : 'password'} autoComplete="off" spellCheck={false} placeholder="Paste API key" value={keys[p.id] ?? ''} onChange={(e) => void update({ keys: { ...keys, [p.id]: e.target.value.trim() } })} />
              <button type="button" className="icon-btn absolute top-0 right-0" onClick={() => setShown((s) => ({ ...s, [p.id]: !s[p.id] }))} aria-label={shown[p.id] ? 'Hide key' : 'Show key'}>
                {shown[p.id] ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
            </div>
            <button type="button" className="btn" disabled={!keys[p.id] || checking !== null || backend === 'unconfigured'} onClick={() => void test(p.id)}>
              {checking === p.id ? <Spinner className="size-3.5" /> : <Check className="size-3.5" />} Test
            </button>
          </div>
          <div className="mt-1 flex items-center justify-between gap-2 text-xs">
            <span className={result[p.id]?.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}>{result[p.id]?.text}</span>
            <a className="inline-flex items-center gap-1 text-indigo-600 hover:underline dark:text-indigo-400" href={p.keyUrl} target="_blank" rel="noopener noreferrer">Get a key <ExternalLink className="size-3" /></a>
          </div>
        </div>
      ))}
    </div>
  )
}

function SlotEditor({ slot, title, desc }: { slot: Slot; title: string; desc: string }) {
  const settings = useSettings((s) => s.settings)
  const update = useSettings((s) => s.update)
  const config = settings[slot]
  const providers = configuredProviders(settings)
  const provider = config?.provider ?? providers[0] ?? 'gemini'
  const state = useModels((s) => s.byProvider[provider])
  const info = useModels((s) => s.info(provider, config?.model ?? ''))
  const hasKey = !!settings.keys[provider]?.trim()

  useEffect(() => {
    if (hasKey && !state && config?.provider) void useModels.getState().load(provider).catch(() => undefined)
  }, [hasKey, provider]) // eslint-disable-line react-hooks/exhaustive-deps

  const save = (patch: Partial<SlotConfig>) => {
    const next: SlotConfig = { provider, model: '', toolMode: 'auto', ...config, ...patch }
    const lastModel = { ...settings.lastModel, ...(next.model ? { [next.provider]: next.model } : {}) }
    void update({ [slot]: next, lastModel })
  }

  const listId = `models-${slot}`
  return (
    <fieldset className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
      <legend className="px-1 text-sm font-semibold">{title}</legend>
      <p className="mb-3 text-xs text-zinc-500">{desc}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor={`prov-${slot}`}>Provider</label>
          <select id={`prov-${slot}`} className="input" value={provider} onChange={(e) => {
            const p = e.target.value as ProviderId
            save({ provider: p, model: settings.lastModel[p] ?? '' })
            if (settings.keys[p]?.trim()) void useModels.getState().load(p).catch(() => undefined)
          }}>
            {PROVIDERS.map((p) => (
              <option key={p.id} value={p.id}>{p.label}{settings.keys[p.id]?.trim() ? '' : ' (no key)'}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="label" htmlFor={`model-${slot}`}>Model</label>
          <div className="flex gap-1">
            <input id={`model-${slot}`} className="input font-mono" list={listId} placeholder="Choose or type a model id" value={config?.model ?? ''} onChange={(e) => save({ model: e.target.value.trim() })} spellCheck={false} />
            <button type="button" className="icon-btn border border-zinc-300 dark:border-zinc-700" disabled={!hasKey || state?.loading} onClick={() => void useModels.getState().load(provider, true).catch(() => undefined)} title="Reload the model list" aria-label="Reload the model list">
              {state?.loading ? <Spinner className="size-4" /> : <RefreshCw className="size-4" />}
            </button>
          </div>
          <datalist id={listId}>
            <option value="auto">Auto: best available model</option>
            {state?.models.map((m) => (
              <option key={m.id} value={m.id}>{m.name !== m.id ? m.name : ''}</option>
            ))}
          </datalist>
        </div>
      </div>
      {config?.model === 'auto' && <p className="mt-2 text-xs text-indigo-700 dark:text-indigo-300">Auto uses the best {provider === 'gemini' ? (slot === 'smart' ? 'Pro' : 'Flash') : 'largest'} model in this provider's list. If it is busy or rate limited, the next best is used, and the best is tried again after a short pause.</p>}
      {state?.error && <p className="mt-2 text-xs text-red-600 dark:text-red-400">{state.error}</p>}
      {!hasKey && <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">Add a {providerLabel(provider)} key in the API keys tab to see its models.</p>}
      {provider === 'groq' && <p className="mt-2 text-xs text-zinc-500">Groq's free plan has a low tokens-per-minute limit. Keep the context budget small (Agent tab), or use Gemini for long tasks.</p>}
      <div className="mt-3 grid items-end gap-3 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor={`tm-${slot}`}>Tool calling</label>
          <select id={`tm-${slot}`} className="input" value={config?.toolMode ?? 'auto'} onChange={(e) => save({ toolMode: e.target.value as ToolMode })}>
            <option value="auto">Automatic</option>
            <option value="native">Always use native tools</option>
            <option value="text">Always use the text format</option>
          </select>
        </div>
        <div className="flex flex-wrap gap-1 pb-1 text-xs">
          {info ? (
            <>
              {info.context && <span className="chip">{formatTokens(info.context)} context</span>}
              <span className="chip">{info.tools === true ? 'native tools' : info.tools === false ? 'no native tools' : 'tools unknown'}</span>
              {info.vision && <span className="chip">images</span>}
            </>
          ) : (
            <span className="text-zinc-500">Model details appear once the list is loaded.</span>
          )}
        </div>
      </div>
    </fieldset>
  )
}

function ModelsTab() {
  const { fast, smart, autoSwitch } = useSettings((s) => s.settings)
  const update = useSettings((s) => s.update)
  return (
    <div className="space-y-4">
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-0.5 size-4 accent-indigo-600" checked={autoSwitch} onChange={(e) => void update({ autoSwitch: e.target.checked })} />
        <span>
          <b>Switch automatically when a model is busy</b>
          <span className="block text-xs text-zinc-500">If a model is overloaded or rate limited, the next best model from the same provider is used, then models from your other providers. A model that failed is skipped for a short time and then tried again, so you return to the best one by itself.</span>
        </span>
      </label>
      <p className="text-xs text-zinc-500">Pick one model for quick work and one for hard work. With <b>Auto</b>, simple rules choose per request. If you set up only one, it is used for both.</p>
      <SlotEditor slot="fast" title="FAST model" desc="Chat, summaries, small edits. Choose something quick and cheap." />
      <SlotEditor slot="smart" title="SMART model" desc="Plans, multi-file changes and debugging. Choose your strongest model." />
      {!fast?.model && !smart?.model && <p className="text-xs text-amber-700 dark:text-amber-400">No model chosen yet.</p>}
    </div>
  )
}

function AgentTab() {
  const s = useSettings((x) => x.settings)
  const update = useSettings((x) => x.update)
  return (
    <div className="space-y-5">
      <div>
        <label className="label" htmlFor="budget">Context budget: about {formatTokens(s.contextBudget)} tokens per request</label>
        <input id="budget" type="range" min={1500} max={16000} step={500} value={s.contextBudget} onChange={(e) => void update({ contextBudget: Number(e.target.value) })} className="w-full accent-indigo-600" />
        <p className="mt-1 text-xs text-zinc-500">How much project text is attached to each request (rules, file tree, open file, @mentions, search results). Smaller is cheaper and stays inside free limits. The agent can still read any file with its tools.</p>
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-0.5 size-4 accent-indigo-600" checked={s.autoFix} onChange={(e) => void update({ autoFix: e.target.checked })} />
        <span>
          <b>Automatically fix errors</b> (up to 3 tries)
          <span className="block text-xs text-zinc-500">After an agent task, the project is checked and the assistant is asked to fix what it finds. Costs extra requests.</span>
        </span>
      </label>
      <div>
        <label className="label" htmlFor="check">Check command (optional)</label>
        <input id="check" className="input font-mono" placeholder="npm run build" value={s.checkCommand} onChange={(e) => void update({ checkCommand: e.target.value })} spellCheck={false} />
        <p className="mt-1 text-xs text-zinc-500">Runs after agent tasks when the Node.js runtime is on. If empty, a build is run when packages are installed, and static pages are checked for script errors.</p>
      </div>
    </div>
  )
}

function AppearanceTab() {
  const theme = useSettings((s) => s.settings.theme)
  const update = useSettings((s) => s.update)
  return (
    <div>
      <p className="label">Theme</p>
      <div className="flex gap-2" role="radiogroup" aria-label="Theme">
        {(['system', 'light', 'dark'] as ThemePref[]).map((t) => (
          <button key={t} type="button" role="radio" aria-checked={theme === t} className={`btn capitalize ${theme === t ? 'btn-primary' : ''}`} onClick={() => void update({ theme: t })}>{t}</button>
        ))}
      </div>
    </div>
  )
}

function GithubTab() {
  const token = useSettings((s) => s.settings.githubToken)
  const update = useSettings((s) => s.update)
  const [show, setShow] = useState(false)
  return (
    <div className="space-y-3">
      <p className="text-sm">Needed to push to GitHub and to import private repositories. Public repositories can be imported without it.</p>
      <div>
        <label className="label" htmlFor="gh">Personal access token</label>
        <div className="relative">
          <input id="gh" className="input pr-9 font-mono" type={show ? 'text' : 'password'} autoComplete="off" spellCheck={false} placeholder="github_pat_..." value={token} onChange={(e) => void update({ githubToken: e.target.value.trim() })} />
          <button type="button" className="icon-btn absolute top-0 right-0" onClick={() => setShow((v) => !v)} aria-label={show ? 'Hide token' : 'Show token'}>{show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}</button>
        </div>
      </div>
      <ul className="list-disc space-y-1 pl-5 text-xs text-zinc-500">
        <li>Create a fine-grained token limited to the repositories you need, with <b>Contents: read and write</b>.</li>
        <li>The token is stored only in this browser and sent only to api.github.com. It never goes to the CodePilot backend.</li>
      </ul>
      <a className="inline-flex items-center gap-1 text-xs text-indigo-600 hover:underline dark:text-indigo-400" href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener noreferrer">Create a token <ExternalLink className="size-3" /></a>
    </div>
  )
}

function DataTab() {
  const day = useUsage((s) => s.day)
  const session = useUsage((s) => s.session)
  const update = useSettings((s) => s.update)
  const [busy, setBusy] = useState(false)
  const providers = useMemo(() => Object.entries(day.byProvider), [day])

  const wipe = async () => {
    const ok = await useUi.getState().confirm({
      title: 'Delete all local data?',
      body: 'This removes every project, chat, checkpoint, API key and setting stored in this browser. It cannot be undone.',
      confirmLabel: 'Delete everything',
      danger: true,
    })
    if (!ok) return
    setBusy(true)
    db.close()
    await db.delete()
    try {
      localStorage.clear()
    } catch {
      // ignore
    }
    location.reload()
  }

  return (
    <div className="space-y-4 text-sm">
      <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
        <h3 className="font-semibold">Estimated usage</h3>
        <p className="mt-1 text-xs text-zinc-500">Counted in this browser. Token numbers are estimates unless the provider reports them.</p>
        <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
          <dt className="text-zinc-500">Today: requests</dt><dd>{day.requests}</dd>
          <dt className="text-zinc-500">Today: tokens in / out</dt><dd>{formatTokens(day.tokensIn)} / {formatTokens(day.tokensOut)}</dd>
          <dt className="text-zinc-500">This session: requests</dt><dd>{session.requests}</dd>
          {providers.map(([p, n]) => (<div key={p} className="contents"><dt className="text-zinc-500">Today: {providerLabel(p as ProviderId)}</dt><dd>{n} requests</dd></div>))}
        </dl>
      </div>
      <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void wipe()}>
        <Trash2 className="size-3.5" /> Delete all local data
      </button>
      <button type="button" className="btn ml-2" onClick={() => void update({ keys: {}, githubToken: '' })}>Forget all keys</button>
    </div>
  )
}