import { create } from 'zustand'
import { kvGet, kvSet } from '../lib/db'
import type { Settings, ThemePref } from '../lib/types'

export const DEFAULT_SETTINGS: Settings = {
  keys: {},
  fast: null,
  smart: null,
  lastModel: {},
  contextBudget: 6000,
  autoSwitch: true,
  autoFix: true,
  checkCommand: '',
  theme: 'system',
  githubToken: '',
}

interface SettingsState {
  settings: Settings
  loaded: boolean
  dark: boolean
  load: () => Promise<void>
  update: (patch: Partial<Settings>) => Promise<void>
}

const media = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null

function resolveDark(pref: ThemePref): boolean {
  return pref === 'dark' || (pref === 'system' && !!media?.matches)
}

function applyTheme(pref: ThemePref): boolean {
  const dark = resolveDark(pref)
  document.documentElement.classList.toggle('dark', dark)
  try {
    localStorage.setItem('codepilot-theme', pref)
  } catch {
    // storage may be blocked; the theme still applies for this session
  }
  return dark
}

export const useSettings = create<SettingsState>((set, get) => ({
  settings: DEFAULT_SETTINGS,
  loaded: false,
  dark: resolveDark('system'),
  load: async () => {
    const saved = await kvGet<Partial<Settings>>('settings')
    const settings: Settings = { ...DEFAULT_SETTINGS, ...saved }
    set({ settings, loaded: true, dark: applyTheme(settings.theme) })
  },
  update: async (patch) => {
    const settings = { ...get().settings, ...patch }
    set({ settings })
    if (patch.theme) set({ dark: applyTheme(settings.theme) })
    await kvSet('settings', settings)
  },
}))

media?.addEventListener('change', () => {
  const { settings } = useSettings.getState()
  if (settings.theme === 'system') useSettings.setState({ dark: applyTheme('system') })
})

export function configuredProviders(settings: Settings) {
  return (['gemini', 'groq', 'openrouter'] as const).filter((p) => !!settings.keys[p]?.trim())
}