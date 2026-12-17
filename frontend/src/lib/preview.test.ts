import { describe, expect, it } from 'vitest'
import { buildStaticPreview, dataUrlFor, findEntryHtml, locateError } from './preview'

const f = (content: string) => ({ content })

describe('static preview', () => {
  const files = {
    'index.html': f(
      '<!doctype html><html><head><title>t</title><link rel="stylesheet" href="style.css"></head>' +
        '<body><img src="logo.svg"><script src="a.js"></script>\n<script src="./b.js" defer></script>' +
        '<script src="https://cdn.example/x.js"></script></body></html>',
    ),
    'style.css': f('body { color: red }'),
    'a.js': f('console.log("a")\nconsole.log("a2")'),
    'b.js': f('var s = "</script>"'),
    'logo.svg': f('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
  }
  const p = buildStaticPreview(files, 'index.html')

  it('inlines local css, scripts and images and leaves external links alone', () => {
    expect(p.html).toContain('<style data-file="style.css">')
    expect(p.html).toContain('console.log("a2")')
    expect(p.html).toContain('<script defer>')
    expect(p.html).toContain('src="https://cdn.example/x.js"')
    expect(p.html).toContain('src="data:image/svg+xml')
    expect(p.html).not.toContain('src="a.js"')
  })
  it('escapes a closing script tag inside inlined code', () => {
    expect(p.html).toContain('var s = "<\\/script>"')
  })
  it('puts the error reporter first in the head', () => {
    expect(p.html.indexOf('__codepilot')).toBeLessThan(p.html.indexOf('<title>'))
  })
  it('maps generated-page lines back to project files', () => {
    const lines = p.html.split('\n')
    const aLine = lines.findIndex((l) => l.includes('console.log("a2")')) + 1
    expect(locateError(p.ranges, aLine)).toBe('a.js:2')
    expect(locateError(p.ranges, 1)).toBeUndefined()
    expect(locateError(p.ranges, undefined)).toBeUndefined()
  })
  it('works on a page without a head tag', () => {
    const r = buildStaticPreview({ 'index.html': f('<p>hi</p>') }, 'index.html')
    expect(r.html.startsWith('<script>')).toBe(true)
  })
})

describe('findEntryHtml', () => {
  it('prefers the root index.html, then the shallowest html file', () => {
    expect(findEntryHtml({ 'index.html': f(''), 'a/x.html': f('') })).toBe('index.html')
    expect(findEntryHtml({ 'a/b/x.html': f(''), 'a/y.html': f('') })).toBe('a/y.html')
    expect(findEntryHtml({ 'a.js': f('') })).toBeNull()
  })
  it('makes data URLs only for images', () => {
    expect(dataUrlFor('a.png', { content: 'QUJD', binary: true })).toBe('data:image/png;base64,QUJD')
    expect(dataUrlFor('a.js', f(''))).toBeNull()
  })
})
