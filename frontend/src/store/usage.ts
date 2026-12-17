import { create } from 'zustand'
import { kvGet, kvSet } from '../lib/db'
import type { ProviderId, UsageDay } from '../lib/types'

const today = () => new Date().toISOString().slice(0, 10)
const empty = (): UsageDay => ({ date: today(), requests: 0, tokensIn: 0, tokensOut: 0, byProvider: {} })

interface UsageState {
  day: UsageDay
  session: { requests: number; tokensIn: number; tokensOut: number }
  load: () => Promise<void>
  record: (provider: ProviderId, tokensIn: number, tokensOut: number) => void
}

export const useUsage = create<UsageState>((set, get) => ({
  day: empty(),
  session: { requests: 0, tokensIn: 0, tokensOut: 0 },
  load: async () => {
    const saved = await kvGet<UsageDay>('usage')
    if (saved && saved.date === today()) set({ day: saved })
  },
  record: (provider, tokensIn, tokensOut) => {
    let day = get().day
    if (day.date !== today()) day = empty()
    day = {
      ...day,
      requests: day.requests + 1,
      tokensIn: day.tokensIn + tokensIn,
      tokensOut: day.tokensOut + tokensOut,
      byProvider: { ...day.byProvider, [provider]: (day.byProvider[provider] ?? 0) + 1 },
    }
    const s = get().session
    set({
      day,
      session: {
        requests: s.requests + 1,
        tokensIn: s.tokensIn + tokensIn,
        tokensOut: s.tokensOut + tokensOut,
      },
    })
    void kvSet('usage', day)
  },
}))
