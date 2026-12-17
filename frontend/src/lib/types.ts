export type ProviderId = 'gemini' | 'groq' | 'openrouter'
export type Slot = 'fast' | 'smart'
export type Mode = 'chat' | 'plan' | 'agent'
export type ToolMode = 'auto' | 'native' | 'text'
export type ThemePref = 'system' | 'light' | 'dark'

export const PROVIDERS: { id: ProviderId; label: string; keyUrl: string }[] = [
  { id: 'gemini', label: 'Google Gemini', keyUrl: 'https://aistudio.google.com/apikey' },
  { id: 'groq', label: 'Groq', keyUrl: 'https://console.groq.com/keys' },
  { id: 'openrouter', label: 'OpenRouter', keyUrl: 'https://openrouter.ai/keys' },
]

export function providerLabel(id: ProviderId): string {
  return PROVIDERS.find((p) => p.id === id)?.label ?? id
}

export interface ModelInfo {
  id: string
  name: string
  context: number | null
  tools: boolean | null
  vision: boolean | null
}

export interface SlotConfig {
  provider: ProviderId
  model: string
  toolMode: ToolMode
}

export interface Settings {
  keys: Partial<Record<ProviderId, string>>
  fast: SlotConfig | null
  smart: SlotConfig | null
  lastModel: Partial<Record<ProviderId, string>>
  contextBudget: number
  /** Move to another model when the chosen one is busy or rate limited. */
  autoSwitch: boolean
  autoFix: boolean
  checkCommand: string
  theme: ThemePref
  githubToken: string
}

export interface UsageDay {
  date: string
  requests: number
  tokensIn: number
  tokensOut: number
  byProvider: Record<string, number>
}

export interface GithubLink {
  owner: string
  repo: string
  branch: string
}

export interface Project {
  id: string
  name: string
  createdAt: number
  updatedAt: number
  github?: GithubLink
}

export interface FileEntry {
  content: string
  binary?: boolean
}

export interface FileRecord extends FileEntry {
  key: string
  projectId: string
  path: string
}

export interface ChatRecord {
  id: string
  projectId: string
  title: string
  createdAt: number
  updatedAt: number
  summary: string
  summarizedCount: number
}

export interface ToolCall {
  id: string
  name: string
  arguments: string
  extra?: unknown
}

export interface MsgMeta {
  slot?: Slot
  model?: string
  provider?: ProviderId
  mode?: Mode
  kind?: 'notice' | 'autofix' | 'error'
  plan?: boolean
  planState?: 'pending' | 'approved' | 'discarded'
  changedFiles?: string[]
  /** One-line result of a tool call, shown in its row. */
  summary?: string
  error?: { code: string; message: string; retryAfter?: number; provider?: ProviderId }
  tokensIn?: number
  tokensOut?: number
}

export interface Msg {
  id: string
  chatId: string
  role: 'user' | 'assistant' | 'tool'
  content: string
  createdAt: number
  toolCalls?: ToolCall[]
  toolCallId?: string
  toolName?: string
  toolStatus?: 'ok' | 'error' | 'denied'
  streaming?: boolean
  meta?: MsgMeta
}

export interface CheckpointFile extends FileEntry {
  path: string
}

export interface Checkpoint {
  id: string
  projectId: string
  label: string
  createdAt: number
  auto: boolean
  files: CheckpointFile[]
}

export interface ApiToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
  extra_content?: unknown
}

export interface ApiMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | null
  tool_calls?: ApiToolCall[]
  tool_call_id?: string
  name?: string
}

export interface ToolDef {
  type: 'function'
  function: { name: string; description: string; parameters: Record<string, unknown> }
}

export const MAX_STEPS = 15
export const MAX_AUTOFIX_TRIES = 3

export function uid(): string {
  return crypto.randomUUID()
}