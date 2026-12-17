import { normalizePath } from './paths'
import type { FileEntry } from './types'

export interface ScriptRange {
  file: string
  /** First and last line (1-based) of the inlined script body inside the final document. */
  start: number
  end: number
  /** Line of the original file that sits on the first body line. */
  fileStart: number
}

export interface StaticPreview {
  html: string
  entry: string
  ranges: ScriptRange[]
}

/** Runs inside the preview. It reports errors to the editor with postMessage; it never sees API keys. */
const REPORTER = `<script>(function(){
function send(m){try{parent.postMessage(Object.assign({__codepilot:true},m),'*')}catch(e){}}
addEventListener('error',function(e){send({type:'error',message:String(e.message),line:e.lineno,col:e.colno,source:e.filename})});
addEventListener('unhandledrejection',function(e){var r=e.reason;send({type:'error',message:'Unhandled promise rejection: '+(r&&r.message?r.message:String(r))})});
var ce=console.error;console.error=function(){send({type:'console',message:Array.prototype.map.call(arguments,function(a){try{return typeof a==='string'?a:JSON.stringify(a)}catch(x){return String(a)}}).join(' ')});ce.apply(console,arguments)};
})()</script>`

export function findEntryHtml(files: Record<string, FileEntry>): string | null {
  if (files['index.html'] && !files['index.html'].binary) return 'index.html'
  const html = Object.keys(files)
    .filter((p) => /\.html?$/i.test(p) && !files[p].binary)
    .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))
  return html[0] ?? null
}

const isExternal = (ref: string) => /^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref)

function resolveRef(entry: string, ref: string): string | null {
  if (isExternal(ref)) return null
  const clean = ref.split('#')[0].split('?')[0]
  const base = entry.includes('/') ? entry.slice(0, entry.lastIndexOf('/') + 1) : ''
  return normalizePath(clean.startsWith('/') ? clean.slice(1) : base + clean)
}

const attr = (tag: string, name: string): string | null => {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)
  return m ? (m[1] ?? m[2] ?? m[3] ?? '') : null
}

const MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  svg: 'image/svg+xml', ico: 'image/x-icon', avif: 'image/avif',
}

export function dataUrlFor(path: string, entry: FileEntry): string | null {
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase()
  const mime = MIME[ext]
  if (!mime) return null
  if (entry.binary) return `data:${mime};base64,${entry.content}`
  return `data:${mime};charset=utf-8,${encodeURIComponent(entry.content)}`
}

/** Turns a project with plain HTML, CSS and JS into one self-contained page for a sandboxed iframe. */
export function buildStaticPreview(files: Record<string, FileEntry>, entry: string): StaticPreview {
  const source = files[entry]?.content ?? ''
  const inlined: { file: string; body: string; marker: string }[] = []

  let html = source
    // Stylesheets
    .replace(/<link\b[^>]*>/gi, (tag) => {
      if (!/rel\s*=\s*["']?stylesheet/i.test(tag)) return tag
      const href = attr(tag, 'href')
      const path = href ? resolveRef(entry, href) : null
      const f = path ? files[path] : undefined
      if (!path || !f || f.binary) return tag
      return `<style data-file="${path}">\n${f.content.replace(/<\/style/gi, '<\\/style')}\n</style>`
    })
    // Scripts
    .replace(/<script\b([^>]*)>\s*<\/script>/gi, (whole, attrs: string) => {
      const src = attr(attrs, 'src')
      if (src === null) return whole
      const path = resolveRef(entry, src)
      const f = path ? files[path] : undefined
      if (!path || !f || f.binary) return whole
      const rest = attrs.replace(/\bsrc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i, '').trim()
      const marker = `__CP_SCRIPT_${inlined.length}__`
      inlined.push({ file: path, body: f.content.replace(/<\/script/gi, '<\\/script'), marker })
      return `<script${rest ? ` ${rest}` : ''}>${marker}</script>`
    })
    // Images
    .replace(/<(img|source)\b[^>]*>/gi, (tag) => {
      const src = attr(tag, 'src')
      const path = src ? resolveRef(entry, src) : null
      const f = path ? files[path] : undefined
      const url = path && f ? dataUrlFor(path, f) : null
      return url ? tag.replace(/\bsrc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i, `src="${url}"`) : tag
    })

  // Put the error reporter first so it also sees errors from later scripts.
  html = /<head[^>]*>/i.test(html)
    ? html.replace(/<head[^>]*>/i, (m) => `${m}\n${REPORTER}`)
    : `${REPORTER}\n${html}`

  // Substitute script bodies last, so line numbers can be recorded exactly.
  const ranges: ScriptRange[] = []
  for (const s of inlined) {
    const at = html.indexOf(s.marker)
    const start = html.slice(0, at).split('\n').length
    ranges.push({ file: s.file, start, end: start + s.body.split('\n').length - 1, fileStart: 1 })
    html = html.slice(0, at) + s.body + html.slice(at + s.marker.length)
    // Later markers moved, so recompute from the updated text on the next loop turn.
  }
  return { html, entry, ranges }
}

export interface PreviewIssue {
  message: string
  location?: string
}

/** Maps an error line inside the generated page back to the project file it came from. */
export function locateError(ranges: ScriptRange[], line: number | undefined): string | undefined {
  if (!line) return undefined
  const r = ranges.find((x) => line >= x.start && line <= x.end)
  return r ? `${r.file}:${line - r.start + r.fileStart}` : undefined
}
