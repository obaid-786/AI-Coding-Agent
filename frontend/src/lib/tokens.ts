/** Rough token estimate. Good enough for budgeting; providers report real usage when they can. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.7)
}

export function formatTokens(n: number): string {
  if (n < 1000) return String(n)
  if (n < 10_000) return `${(n / 1000).toFixed(1)}K`
  if (n < 1_000_000) return `${Math.round(n / 1000)}K`
  return `${(n / 1_000_000).toFixed(1)}M`
}

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007/g

export function stripAnsi(text: string): string {
  return text.replace(ANSI, '').replace(/\r(?!\n)/g, '\n')
}

/** Keeps the start and the end of long output, where commands usually print the important parts. */
export function truncateOutput(text: string, maxChars = 3000): string {
  const clean = stripAnsi(text).trim()
  if (clean.length <= maxChars) return clean
  const head = Math.floor(maxChars * 0.25)
  const tail = maxChars - head
  const cut = clean.length - head - tail
  return `${clean.slice(0, head)}\n... [${cut} characters omitted] ...\n${clean.slice(-tail)}`
}

export function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}
