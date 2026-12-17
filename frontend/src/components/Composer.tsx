import { AtSign, File, Folder, Send, Square } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { directoriesOf, fuzzyScore } from '../lib/paths'
import { useChat } from '../store/chat'
import { useProject } from '../store/project'
import { useIsMobile } from './ui'

const MENTION = /(?:^|\s)@([^\s@]*)$/

export function Composer({ disabled, placeholder }: { disabled?: boolean; placeholder: string }) {
  const [text, setText] = useState('')
  const [caret, setCaret] = useState(0)
  const [index, setIndex] = useState(0)
  const area = useRef<HTMLTextAreaElement>(null)
  const running = useChat((s) => s.running)
  const files = useProject((s) => s.files)
  const pending = useProject((s) => s.pending)
  const mobile = useIsMobile()

  const paths = useMemo(() => {
    const eff = useProject.getState().effective()
    const list = Object.keys(eff)
    return { files: list, dirs: directoriesOf(list) }
  }, [files, pending]) // eslint-disable-line react-hooks/exhaustive-deps

  const token = MENTION.exec(text.slice(0, caret))
  const options = useMemo(() => {
    if (!token) return []
    const q = token[1]
    const all = [...paths.dirs.map((p) => ({ p, dir: true })), ...paths.files.map((p) => ({ p, dir: false }))]
    return all
      .map((o) => ({ ...o, s: fuzzyScore(q, o.p) }))
      .filter((o) => o.s >= 0)
      .sort((a, b) => b.s - a.s || a.p.length - b.p.length)
      .slice(0, 7)
  }, [token?.[1], paths]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => setIndex(0), [token?.[1]])

  // Grow with the text, up to a limit.
  useEffect(() => {
    const el = area.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`
  }, [text])

  // Lets other parts of the app (for example the palette) put text into the composer.
  useEffect(() => {
    const on = (e: Event) => {
      const detail = (e as CustomEvent<string>).detail
      setText((t) => (t ? `${t} ${detail}` : detail))
      area.current?.focus()
    }
    window.addEventListener('codepilot:compose', on)
    return () => window.removeEventListener('codepilot:compose', on)
  }, [])

  const pick = (p: string, dir: boolean) => {
    if (!token) return
    const start = caret - token[1].length - 1
    const before = text.slice(0, start)
    const after = text.slice(caret)
    const insert = `@${p}${dir ? '/' : ''} `
    setText(before + insert + after)
    const pos = (before + insert).length
    requestAnimationFrame(() => {
      area.current?.focus()
      area.current?.setSelectionRange(pos, pos)
      setCaret(pos)
    })
  }

  const submit = () => {
    const value = text.trim()
    if (!value || running || disabled) return
    setText('')
    void useChat.getState().send(value)
  }

  return (
    <div className="relative border-t border-zinc-200 bg-white p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] dark:border-zinc-800 dark:bg-zinc-950">
      {options.length > 0 && (
        <ul className="absolute right-2 bottom-full left-2 z-20 mb-1 overflow-hidden rounded-lg border border-zinc-200 bg-white text-sm shadow-lg dark:border-zinc-700 dark:bg-zinc-900" role="listbox" aria-label="Files to mention">
          {options.map((o, i) => (
            <li key={o.p} role="option" aria-selected={i === index}>
              <button type="button" className={`flex w-full items-center gap-2 px-3 py-1.5 text-left ${i === index ? 'bg-indigo-50 dark:bg-indigo-950/60' : ''}`} onMouseDown={(e) => { e.preventDefault(); pick(o.p, o.dir) }}>
                {o.dir ? <Folder className="size-3.5 text-amber-500" /> : <File className="size-3.5 text-zinc-400" />}
                <span className="truncate">{o.p}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-end gap-2">
        <textarea
          ref={area}
          rows={1}
          value={text}
          disabled={disabled}
          placeholder={placeholder}
          aria-label="Message"
          className="max-h-40 min-h-[2.5rem] flex-1 resize-none rounded-lg border border-zinc-300 bg-white px-3 py-2 text-[14px] outline-none placeholder:text-zinc-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-900"
          onChange={(e) => {
            setText(e.target.value)
            setCaret(e.target.selectionStart)
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onKeyDown={(e) => {
            if (options.length > 0) {
              if (e.key === 'ArrowDown') { e.preventDefault(); setIndex((i) => (i + 1) % options.length); return }
              if (e.key === 'ArrowUp') { e.preventDefault(); setIndex((i) => (i - 1 + options.length) % options.length); return }
              if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pick(options[index].p, options[index].dir); return }
              if (e.key === 'Escape') { e.preventDefault(); setText((t) => t + ' '); return }
            }
            // On phones Enter adds a new line, and the Send button sends.
            if (e.key === 'Enter' && !e.shiftKey && !mobile && !e.nativeEvent.isComposing) {
              e.preventDefault()
              submit()
            }
          }}
        />
        <button type="button" className="icon-btn !size-10 shrink-0 border border-zinc-300 dark:border-zinc-700" title="Mention a file" aria-label="Mention a file" onClick={() => {
          setText((t) => `${t}${t && !t.endsWith(' ') ? ' ' : ''}@`)
          area.current?.focus()
        }}>
          <AtSign className="size-4" />
        </button>
        {running ? (
          <button type="button" className="btn btn-danger !h-10 shrink-0 !px-3" onClick={() => useChat.getState().stop()} aria-label="Stop">
            <Square className="size-3.5 fill-current" /> Stop
          </button>
        ) : (
          <button type="button" className="btn btn-primary !h-10 shrink-0 !px-3" disabled={!text.trim() || disabled} onClick={submit} aria-label="Send">
            <Send className="size-4" />
          </button>
        )}
      </div>
    </div>
  )
}

