import { create } from 'zustand'
import type { Mode, Slot } from '../lib/types'
import type { SlotChoice } from '../lib/agent/router'

export type CenterView = 'code' | 'preview' | 'review'
export type MobileTab = 'chat' | 'files' | 'code' | 'preview' | 'terminal'
export type DialogId =
  | null
  | 'settings'
  | 'new-project'
  | 'projects'
  | 'github-import'
  | 'github-push'
  | 'shortcuts'

export interface Toast {
  id: number
  kind: 'info' | 'success' | 'error'
  text: string
}

export interface ConfirmRequest {
  id: number
  title: string
  body: string
  /** Shown in a code block, for commands. */
  code?: string
  confirmLabel: string
  danger?: boolean
  resolve: (ok: boolean) => void
}

interface UiState {
  centerView: CenterView
  mobileTab: MobileTab
  terminalOpen: boolean
  mode: Mode
  slotChoice: SlotChoice
  dialog: DialogId
  settingsTab: 'providers' | 'models' | 'agent' | 'appearance' | 'github' | 'data'
  paletteOpen: boolean
  paletteMode: 'all' | 'files'
  inlineEditOpen: boolean
  explorerSearch: string
  cursor: { path: string | null; line: number }
  selection: { path: string; startLine: number; endLine: number; text: string } | null
  toasts: Toast[]
  confirms: ConfirmRequest[]
  /** Which slot answered last, for the status line. */
  lastSlot: Slot | null
  /** Asks the editor to open a file and jump to a line. `n` makes repeated requests distinct. */
  reveal: { path: string; line: number; n: number } | null

  setCenterView: (v: CenterView) => void
  setMobileTab: (t: MobileTab) => void
  setTerminalOpen: (v: boolean) => void
  setMode: (m: Mode) => void
  setSlotChoice: (c: SlotChoice) => void
  openDialog: (d: DialogId, tab?: UiState['settingsTab']) => void
  closeDialog: () => void
  setPalette: (open: boolean, mode?: 'all' | 'files') => void
  setInlineEdit: (open: boolean) => void
  setExplorerSearch: (s: string) => void
  setCursor: (path: string | null, line: number) => void
  setSelection: (s: UiState['selection']) => void
  setLastSlot: (s: Slot) => void
  revealLine: (path: string, line: number) => void
  toast: (text: string, kind?: Toast['kind']) => void
  dismissToast: (id: number) => void
  confirm: (req: Omit<ConfirmRequest, 'id' | 'resolve'>) => Promise<boolean>
  resolveConfirm: (id: number, ok: boolean) => void
  /** Rejects all waiting confirmations, for example when a run is stopped. */
  cancelConfirms: () => void
}

let nextId = 1

export const useUi = create<UiState>((set, get) => ({
  centerView: 'code',
  mobileTab: 'chat',
  terminalOpen: true,
  mode: 'agent',
  slotChoice: 'auto',
  dialog: null,
  settingsTab: 'providers',
  paletteOpen: false,
  paletteMode: 'all',
  inlineEditOpen: false,
  explorerSearch: '',
  cursor: { path: null, line: 1 },
  selection: null,
  toasts: [],
  confirms: [],
  lastSlot: null,
  reveal: null,

  setCenterView: (centerView) => set({ centerView }),
  setMobileTab: (mobileTab) => set({ mobileTab }),
  setTerminalOpen: (terminalOpen) => set({ terminalOpen }),
  setMode: (mode) => set({ mode }),
  setSlotChoice: (slotChoice) => set({ slotChoice }),
  openDialog: (dialog, tab) => set({ dialog, settingsTab: tab ?? get().settingsTab }),
  closeDialog: () => set({ dialog: null }),
  setPalette: (paletteOpen, paletteMode = 'all') => set({ paletteOpen, paletteMode }),
  setInlineEdit: (inlineEditOpen) => set({ inlineEditOpen }),
  setExplorerSearch: (explorerSearch) => set({ explorerSearch }),
  setCursor: (path, line) => set({ cursor: { path, line } }),
  setSelection: (selection) => set({ selection }),
  setLastSlot: (lastSlot) => set({ lastSlot }),
  revealLine: (path, line) => set({ reveal: { path, line, n: (get().reveal?.n ?? 0) + 1 }, centerView: 'code', mobileTab: 'code' }),

  toast: (text, kind = 'info') => {
    const id = nextId++
    set({ toasts: [...get().toasts.slice(-3), { id, kind, text }] })
    setTimeout(() => get().dismissToast(id), kind === 'error' ? 8000 : 4000)
  },
  dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),

  confirm: (req) =>
    new Promise<boolean>((resolve) => {
      set({ confirms: [...get().confirms, { ...req, id: nextId++, resolve }] })
    }),
  resolveConfirm: (id, ok) => {
    const req = get().confirms.find((c) => c.id === id)
    if (!req) return
    set({ confirms: get().confirms.filter((c) => c.id !== id) })
    req.resolve(ok)
  },
  cancelConfirms: () => {
    const all = get().confirms
    set({ confirms: [] })
    for (const c of all) c.resolve(false)
  },
}))
