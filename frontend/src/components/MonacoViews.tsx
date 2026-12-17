import Editor, { DiffEditor, type OnMount } from '@monaco-editor/react'
import { useEffect, useRef } from 'react'
import '../lib/monacoSetup'
import { Spinner } from './ui'

type MonacoEditor = Parameters<OnMount>[0]

export interface SelectionInfo {
  startLine: number
  endLine: number
  text: string
}

interface CodeEditorProps {
  path: string
  value: string
  language: string
  dark: boolean
  wordWrap: boolean
  reveal: { line: number; n: number } | null
  onChange: (value: string) => void
  onCursor: (line: number) => void
  onInlineEdit: (selection: SelectionInfo) => void
  onPalette: (mode: 'all' | 'files') => void
}

const loading = (
  <div className="flex h-full items-center justify-center text-zinc-500">
    <Spinner />
  </div>
)

export default function CodeEditor(p: CodeEditorProps) {
  const editorRef = useRef<MonacoEditor | null>(null)
  // Keep the newest callbacks reachable from the editor actions, which are created only once.
  const cb = useRef(p)
  cb.current = p

  const onMount: OnMount = (editor, monaco) => {
    editorRef.current = editor
    editor.onDidChangeCursorPosition((e) => cb.current.onCursor(e.position.lineNumber))
    editor.addAction({
      id: 'codepilot.inlineEdit',
      label: 'Edit selection with AI',
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyK],
      run: (ed) => {
        const model = ed.getModel()
        const sel = ed.getSelection()
        if (!model || !sel) return
        // With nothing selected, the current line is edited.
        const startLine = sel.startLineNumber
        const endLine = sel.isEmpty() ? startLine : sel.endColumn === 1 && sel.endLineNumber > startLine ? sel.endLineNumber - 1 : sel.endLineNumber
        const range = { startLineNumber: startLine, startColumn: 1, endLineNumber: endLine, endColumn: model.getLineMaxColumn(endLine) }
        cb.current.onInlineEdit({ startLine, endLine, text: model.getValueInRange(range) })
      },
    })
    editor.addAction({ id: 'codepilot.quickOpen', label: 'Go to file', keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyP], run: () => cb.current.onPalette('files') })
    editor.addAction({ id: 'codepilot.palette', label: 'Command palette', keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyP], run: () => cb.current.onPalette('all') })
    if (p.reveal) editor.revealLineInCenter(p.reveal.line)
  }

  useEffect(() => {
    const ed = editorRef.current
    if (!ed || !p.reveal) return
    ed.revealLineInCenter(p.reveal.line)
    ed.setPosition({ lineNumber: p.reveal.line, column: 1 })
    ed.focus()
  }, [p.reveal?.n, p.path]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Editor
      height="100%"
      path={p.path}
      language={p.language}
      value={p.value}
      theme={p.dark ? 'vs-dark' : 'vs'}
      loading={loading}
      onMount={onMount}
      onChange={(v) => p.onChange(v ?? '')}
      options={{
        automaticLayout: true,
        minimap: { enabled: false },
        fontSize: 13,
        tabSize: 2,
        wordWrap: p.wordWrap ? 'on' : 'off',
        scrollBeyondLastLine: false,
        renderWhitespace: 'selection',
        padding: { top: 8 },
        fixedOverflowWidgets: true,
        smoothScrolling: true,
      }}
    />
  )
}

interface DiffProps {
  path: string
  original: string
  modified: string
  language: string
  dark: boolean
  inline: boolean
}

export function DiffView(p: DiffProps) {
  return (
    <DiffEditor
      height="100%"
      language={p.language}
      original={p.original}
      modified={p.modified}
      originalModelPath={`original:${p.path}`}
      modifiedModelPath={`modified:${p.path}`}
      theme={p.dark ? 'vs-dark' : 'vs'}
      loading={loading}
      keepCurrentOriginalModel
      keepCurrentModifiedModel
      options={{
        readOnly: true,
        automaticLayout: true,
        renderSideBySide: !p.inline,
        minimap: { enabled: false },
        fontSize: 13,
        scrollBeyondLastLine: false,
        originalEditable: false,
        padding: { top: 8 },
      }}
    />
  )
}
