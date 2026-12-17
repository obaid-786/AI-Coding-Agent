/** Pulls the code out of the first fenced block, or uses the whole reply when there is none. */
export function extractCode(reply: string): string {
  const m = /```[\w+-]*\n([\s\S]*?)```/.exec(reply)
  const code = m ? m[1] : reply.replace(/^```[\w+-]*\n?|```$/g, '')
  return code.replace(/\n$/, '')
}

/** Replaces lines start..end (1-based, inclusive) of a text with new code. */
export function replaceLines(content: string, start: number, end: number, code: string): string {
  const lines = content.split('\n')
  return [...lines.slice(0, start - 1), ...code.split('\n'), ...lines.slice(end)].join('\n')
}

