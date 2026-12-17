import { memo, isValidElement, type ReactNode } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import rehypeHighlight from 'rehype-highlight'
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize'
import remarkGfm from 'remark-gfm'
import { CopyButton } from './ui'

// Raw HTML in a reply is never rendered (react-markdown ignores it), and the output is sanitized as well.
// Only the class names that syntax highlighting needs are allowed on top of the default rules.
const schema = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    code: [...(defaultSchema.attributes?.code ?? []), ['className', /^language-[\w-]+$/, /^hljs$/]],
    span: [...(defaultSchema.attributes?.span ?? []), ['className', /^hljs-[\w-]+$/]],
  },
}

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children)
  return ''
}

const components: Components = {
  pre({ children }) {
    const code = textOf(children).replace(/\n$/, '')
    return (
      <div className="group relative my-2">
        <pre className="!my-0">{children}</pre>
        <CopyButton text={code} className="absolute top-1.5 right-1.5 bg-zinc-100/80 opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100 dark:bg-zinc-800/80" label="Copy code" />
      </div>
    )
  },
  a({ href, children }) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer nofollow">
        {children}
      </a>
    )
  },
}

/** Tool blocks written by models that use the text tool format are hidden while the answer streams. */
export function hideToolBlocks(text: string): string {
  return text.replace(/<tool\s[\s\S]*?<\/tool>/g, '').replace(/<tool\s[\s\S]*$/, '').trim()
}

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[[rehypeHighlight, { detect: false, ignoreMissing: true }], [rehypeSanitize, schema]]} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  )
})
