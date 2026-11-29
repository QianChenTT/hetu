import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { shippedFiles } from './shipped-files.ts'

// What no shipped file may name of React: dangerouslySetInnerHTML, since every page shows what it is given as text, and
// StrictMode, under which effects would run twice in a development build and once in the one that ships

const repo = path.join(import.meta.dirname, '..', '..')
const refused = /dangerouslySetInnerHTML|strictmode/gi

export function reactProblems(file: string, source: string): string[] {
  return source.split('\n').flatMap((line, at) => [...line.matchAll(refused)].map(match => `${file}:${at + 1} names ${match[0]}`))
}

describe('what no shipped file names of React', () => {
  it('is in none of them', () => {
    const files = shippedFiles({ kinds: ['ts', 'js', 'html'] })
    expect(files).toContain('core/frontend/trusted/view.ts')
    expect(files.flatMap(file => reactProblems(file, readFileSync(path.join(repo, file), 'utf8')))).toEqual([])
  })

  it.each([
    ['const a = 1\nconst view = <p dangerouslySetInnerHTML={{ __html: text }} />', 'view.tsx:2 names dangerouslySetInnerHTML'],
    ["createElement('p', { 'dangerouslySetInnerHTML': { __html: text } })", 'view.tsx:1 names dangerouslySetInnerHTML'],
    ['root.render(<StrictMode><App /></StrictMode>)', 'view.tsx:1 names StrictMode', 'view.tsx:1 names StrictMode'],
    ['root.render(createElement(React.StrictMode, null, app))', 'view.tsx:1 names StrictMode'],
    ['createRoot(element, { unstable_strictMode: true })', 'view.tsx:1 names strictMode'],
  ])('fails %j', (source, ...problems) => {
    expect(reactProblems('view.tsx', source)).toEqual(problems)
  })

  it('counts nothing in a view of text', () => {
    expect(reactProblems('view.tsx', 'const view = <p title={title}>{text}</p>')).toEqual([])
  })
})

describe('the error boundary of the pages', () => {
  it('is one definition', () => {
    const files = shippedFiles({ kinds: ['ts'] })
    expect(files.filter(file => /getDerivedStateFromError|componentDidCatch/.test(readFileSync(path.join(repo, file), 'utf8')))).toEqual(['core/frontend/lib/boundary.tsx'])
  })
})
