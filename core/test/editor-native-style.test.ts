import { indentWithTab } from '@codemirror/commands'
import { ensureSyntaxTree } from '@codemirror/language'
import { EditorState, type Transaction } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { editorKeys } from '../frontend/editor/editor.ts'
import { markdownSupport } from '../frontend/editor/markdown.ts'
import { nativeMarks } from '../frontend/editor/native-style.ts'
import { taskLabel } from '../frontend/editor/task-box.ts'

// What hetu draws of a note's own Markdown with no plugin running, the names its task boxes are read by and what Tab does
// in a note

function parsed(doc: string): EditorState {
  const state = EditorState.create({ doc, extensions: [markdownSupport()] })
  ensureSyntaxTree(state, state.doc.length, 5000)
  return state
}

// Each class with the text it starts on, a line's class with the line's
function drawn(doc: string): [string, string][] {
  const state = parsed(doc)
  const found: [string, string][] = []
  nativeMarks(state, [{ from: 0, to: state.doc.length }]).between(0, state.doc.length, (from, to, value) => {
    const name = (value.spec as { class: string }).class
    found.push([name, from === to ? state.doc.lineAt(from).text : state.sliceDoc(from, to)])
  })
  return found
}

const of = (doc: string, name: string) => drawn(doc).filter(([each]) => each === name).map(([, text]) => text)

describe('a note\'s own Markdown', () => {
  it('draws each heading level on its line, both ways of writing one', () => {
    for (let level = 1; level <= 6; level++) expect(of(`${'#'.repeat(level)} Title`, `cm-hetu-line-h${level}`)).toEqual([`${'#'.repeat(level)} Title`])
    expect(of('Title\n=====', 'cm-hetu-line-h1')).toEqual(['Title'])
    // The underline keeps no heading's padding, which would leave a gap where a plugin hides it whole
    expect(of('Two\nlines\n---', 'cm-hetu-line-h2')).toEqual(['Two', 'lines'])
    expect(of('> Title\n> ==', 'cm-hetu-line-h1')).toEqual(['> Title'])
  })

  it('draws every line of a quote and of a fenced block, a rule, and code in a line', () => {
    expect(of('> a\n> b\n\nc', 'cm-hetu-line-quote')).toEqual(['> a', '> b'])
    expect(of('```\nx\n```', 'cm-hetu-line-codeblock')).toEqual(['```', 'x', '```'])
    expect(of('a\n\n---\n\nb', 'cm-hetu-line-rule')).toEqual(['---'])
    expect(of('run `npm ci` now', 'cm-native-code')).toEqual(['`npm ci`'])
  })

  it('draws strong, emphasis, a link with a destination, a note\'s own link and the marks of a list and a task', () => {
    const doc = '**bold** and *slant*, [a](b.md), [no], [[Other note]]\n\n- [ ] task'
    expect(of(doc, 'cm-hetu-strong')).toEqual(['**bold**'])
    expect(of(doc, 'cm-hetu-em')).toEqual(['*slant*'])
    expect(of(doc, 'cm-native-link')).toEqual(['[a](b.md)', '[[Other note]]'])
    // hetu's own drawing never wears the class a plugin's link mark is drawn with, so a test that looks for the mark finds it
    expect(of(doc, 'cm-hetu-link')).toEqual([])
    expect(of(doc, 'cm-hetu-muted')).toEqual(['-', '[ ]'])
  })

  it('draws frontmatter at second rank and nothing in it as Markdown', () => {
    const doc = '---\ntitle: **x**\ntags: [[y]]\n---\n\n# H'
    expect(of(doc, 'cm-hetu-line-front')).toEqual(['---', 'title: **x**', 'tags: [[y]]', '---'])
    expect(drawn(doc).map(([name]) => name).filter(name => name !== 'cm-hetu-line-front')).toEqual(['cm-hetu-line-h1'])
  })
})

describe('a task box\'s name', () => {
  it('is its task\'s own words, or Task with none', () => {
    const state = parsed('- [ ] pay the rent  \n- [x]\n')
    // A box stands where its list mark starts
    expect(taskLabel(state, state.doc.line(1).from)).toBe('pay the rent')
    expect(taskLabel(state, state.doc.line(2).from)).toBe('Task')
  })
})

describe('Tab in a note', () => {
  it('indents the line', () => {
    expect(editorKeys).toContain(indentWithTab)
    let state = EditorState.create({ doc: 'a' })
    indentWithTab.run!({ state, dispatch: (tr: Transaction) => { state = tr.state } } as never)
    expect(state.sliceDoc()).toBe('  a')
  })
})
