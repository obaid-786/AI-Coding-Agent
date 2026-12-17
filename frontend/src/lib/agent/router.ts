import type { Mode, ModelInfo, Settings, Slot, SlotConfig, ToolMode } from '../types'

export type SlotChoice = 'auto' | Slot

const SMART_WORDS =
  /\b(refactor|debug|architect\w*|implement\w*|migrat\w*|rewrite|optimi[sz]\w*|performance|several|multiple|across|everything|whole|entire|end[- ]to[- ]end|from scratch|build (me )?(a|an|the)|create (me )?(a|an|the) (app|site|website|project|page|api|game|dashboard)|why (is|does|do|isn'?t|doesn'?t)|not working|broken|fails?|failing|error|exception|stack ?trace|bug|test)\b/i

export interface RouteInput {
  mode: Mode
  text: string
  mentionCount: number
  /** Step number inside the run, starting at 1. */
  step: number
  /** Failed tool calls so far in this run. */
  failures: number
  autoFix?: boolean
  choice: SlotChoice
}

/** Picks FAST or SMART with plain rules. There is no extra model call. */
export function chooseSlot(i: RouteInput): Slot {
  if (i.choice !== 'auto') return i.choice
  if (i.mode === 'plan' || i.autoFix) return 'smart'
  if (i.failures >= 2) return 'smart'
  if (i.mode === 'chat') {
    const long = i.text.length > 600
    return long || (SMART_WORDS.test(i.text) && i.text.length > 160) ? 'smart' : 'fast'
  }
  // Agent mode: judge the task from its first message, then stay on that slot.
  if (i.text.length > 350 || i.mentionCount >= 3 || SMART_WORDS.test(i.text) || /```/.test(i.text)) return 'smart'
  return 'fast'
}

/** Uses the configured model for a slot, or the other slot when only one is set up. */
export function resolveSlot(settings: Pick<Settings, 'fast' | 'smart'>, slot: Slot): { slot: Slot; config: SlotConfig } | null {
  const primary = settings[slot]
  if (primary?.model) return { slot, config: primary }
  const other: Slot = slot === 'fast' ? 'smart' : 'fast'
  const fallback = settings[other]
  return fallback?.model ? { slot: other, config: fallback } : null
}

/** Whether to send native function definitions, or use the text format. */
export function useNativeTools(mode: ToolMode, info: Pick<ModelInfo, 'tools'> | undefined): boolean {
  if (mode === 'native') return true
  if (mode === 'text') return false
  return info?.tools === true
}
