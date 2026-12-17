import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate'
import { isIgnoredPath, normalizePath } from './paths'
import type { FileEntry } from './types'

export const MAX_FILE_BYTES = 2_000_000
export const MAX_FILES = 2000
export const MAX_TOTAL_BYTES = 25_000_000

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export function entryToBytes(entry: FileEntry): Uint8Array {
  return entry.binary ? base64ToBytes(entry.content) : strToU8(entry.content)
}

/** Decodes bytes as UTF-8 text, or keeps them as base64 when they are not text. */
export function bytesToEntry(bytes: Uint8Array): FileEntry {
  if (!bytes.includes(0)) {
    try {
      return { content: new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
    } catch {
      // not valid UTF-8
    }
  }
  return { content: bytesToBase64(bytes), binary: true }
}

export function exportZip(files: Record<string, FileEntry>): Uint8Array {
  const data: Zippable = {}
  for (const [path, entry] of Object.entries(files)) data[path] = entryToBytes(entry)
  return zipSync(data, { level: 6 })
}

export interface ImportResult {
  files: Record<string, FileEntry>
  skipped: string[]
}

/** Reads a ZIP (or a GitHub zipball) into project files, dropping junk and oversized files. */
export function importZip(buffer: ArrayBuffer | Uint8Array): ImportResult {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
  const raw = unzipSync(bytes, {
    filter: (f) => !f.name.endsWith('/') && f.originalSize <= MAX_FILE_BYTES,
  })
  const names = Object.keys(raw).map((n) => n.replace(/\\/g, '/'))
  const prefix = commonRoot(names)
  const files: Record<string, FileEntry> = {}
  const skipped: string[] = []
  let total = 0
  for (const [rawName, data] of Object.entries(raw)) {
    const name = rawName.replace(/\\/g, '/')
    const path = normalizePath(prefix ? name.slice(prefix.length) : name)
    if (!path || isIgnoredPath(path) || path.startsWith('__MACOSX/') || path.endsWith('.DS_Store')) continue
    if (Object.keys(files).length >= MAX_FILES || total + data.length > MAX_TOTAL_BYTES) {
      skipped.push(path)
      continue
    }
    total += data.length
    files[path] = bytesToEntry(data)
  }
  return { files, skipped }
}

function commonRoot(names: string[]): string {
  if (names.length === 0) return ''
  const first = names[0].split('/')[0]
  if (!names[0].includes('/')) return ''
  return names.every((n) => n.startsWith(`${first}/`)) ? `${first}/` : ''
}

export function downloadBlob(data: Uint8Array | string, filename: string, type: string): void {
  const part = typeof data === 'string' ? data : new Uint8Array(data)
  const blob = new Blob([part], { type })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = filename
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
}

export function textOf(bytes: Uint8Array): string {
  return strFromU8(bytes)
}
