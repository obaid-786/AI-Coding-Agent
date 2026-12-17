import { create } from 'zustand'
import { ApiError, fetchModels } from '../lib/api'
import type { ModelInfo, ProviderId } from '../lib/types'
import { useBackend } from './backend'
import { useSettings } from './settings'

interface ProviderModels {
  models: ModelInfo[]
  loading: boolean
  error?: string
  loadedAt?: number
}

interface ModelsState {
  byProvider: Partial<Record<ProviderId, ProviderModels>>
  load: (provider: ProviderId, force?: boolean) => Promise<ModelInfo[]>
  info: (provider: ProviderId, model: string) => ModelInfo | undefined
}

export const useModels = create<ModelsState>((set, get) => ({
  byProvider: {},
  load: async (provider, force = false) => {
    const cached = get().byProvider[provider]
    if (!force && cached?.models.length && Date.now() - (cached.loadedAt ?? 0) < 10 * 60_000) {
      return cached.models
    }
    const key = useSettings.getState().settings.keys[provider]?.trim()
    if (!key) throw new ApiError('auth', 'Add an API key first.')
    set((s) => ({
      byProvider: { ...s.byProvider, [provider]: { models: cached?.models ?? [], loading: true } },
    }))
    try {
      await useBackend.getState().ensureReady()
      const models = await fetchModels(provider, key)
      set((s) => ({
        byProvider: { ...s.byProvider, [provider]: { models, loading: false, loadedAt: Date.now() } },
      }))
      return models
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Could not load models.'
      set((s) => ({
        byProvider: { ...s.byProvider, [provider]: { models: [], loading: false, error: message } },
      }))
      throw e
    }
  },
  info: (provider, model) => get().byProvider[provider]?.models.find((m) => m.id === model),
}))
