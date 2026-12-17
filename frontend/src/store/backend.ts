import { create } from 'zustand'
import { ApiError, apiConfigured, checkHealth } from '../lib/api'

export type BackendStatus = 'idle' | 'checking' | 'waking' | 'ready' | 'offline' | 'unconfigured'

interface BackendState {
  status: BackendStatus
  attempts: number
  connect: () => Promise<boolean>
  ensureReady: () => Promise<void>
}

const MAX_WAIT_MS = 100_000
const RETRY_MS = 3000

let inFlight: Promise<boolean> | null = null

export const useBackend = create<BackendState>((set, get) => ({
  status: apiConfigured ? 'idle' : 'unconfigured',
  attempts: 0,
  /** Pings /api/health until it answers. Render's free plan can take about a minute to wake. */
  connect: () => {
    if (!apiConfigured) {
      set({ status: 'unconfigured' })
      return Promise.resolve(false)
    }
    if (inFlight) return inFlight
    inFlight = (async () => {
      const started = Date.now()
      set({ status: 'checking', attempts: 0 })
      for (let attempt = 1; ; attempt++) {
        if (await checkHealth(attempt === 1 ? 6000 : 15_000)) {
          set({ status: 'ready' })
          return true
        }
        if (Date.now() - started > MAX_WAIT_MS) {
          set({ status: 'offline' })
          return false
        }
        set({ status: 'waking', attempts: attempt })
        await new Promise((r) => setTimeout(r, RETRY_MS))
      }
    })().finally(() => {
      inFlight = null
    })
    return inFlight
  },
  ensureReady: async () => {
    const { status, connect } = get()
    if (status === 'unconfigured') {
      throw new ApiError('config', 'VITE_API_URL is not set. See the README for deployment steps.')
    }
    if (status === 'ready') return
    const ok = await connect()
    if (!ok) throw new ApiError('network', 'The server did not wake up in time. Try again in a moment.')
  },
}))
