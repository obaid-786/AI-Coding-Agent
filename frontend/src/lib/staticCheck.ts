import { buildStaticPreview, findEntryHtml, locateError } from './preview'
import type { FileEntry } from './types'

/** JSON files must parse. This catches broken package.json files before a runtime does. */
export function checkJsonFiles(files: Record<string, FileEntry>): string[] {
  const problems: string[] = []
  for (const [path, f] of Object.entries(files)) {
    if (f.binary || !/\.json$/i.test(path) || /(^|\/)(tsconfig|jsconfig)[^/]*\.json$/i.test(path)) continue
    if (f.content.trim() === '') continue
    try {
      JSON.parse(f.content)
    } catch (e) {
      problems.push(`${path}: invalid JSON (${e instanceof Error ? e.message : 'parse error'})`)
    }
  }
  return problems
}

/**
 * Loads the static page in a hidden sandboxed iframe for a moment and collects its errors.
 * Resolves with an empty list when the project has no HTML entry page.
 */
export function checkStaticPage(files: Record<string, FileEntry>, waitMs = 1800): Promise<string[]> {
  const entry = findEntryHtml(files)
  if (!entry || typeof document === 'undefined') return Promise.resolve([])
  const built = buildStaticPreview(files, entry)
  return new Promise((resolve) => {
    const problems: string[] = []
    const frame = document.createElement('iframe')
    frame.setAttribute('sandbox', 'allow-scripts')
    frame.style.cssText = 'position:fixed;width:0;height:0;border:0;visibility:hidden'
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frame.contentWindow) return
      const d = e.data as { __codepilot?: boolean; type?: string; message?: string; line?: number }
      if (!d?.__codepilot || !d.message) return
      const where = locateError(built.ranges, d.line)
      const text = `${where ? `${where}: ` : ''}${d.message}`
      if (!problems.includes(text)) problems.push(text)
    }
    window.addEventListener('message', onMessage)
    frame.srcdoc = built.html
    document.body.append(frame)
    setTimeout(() => {
      window.removeEventListener('message', onMessage)
      frame.remove()
      resolve(problems.slice(0, 8))
    }, waitMs)
  })
}
