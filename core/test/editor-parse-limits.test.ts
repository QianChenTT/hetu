import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import type { Tree } from '@lezer/common'
import { describe, expect, it } from 'vitest'
import { markdownLinkAt, markdownSupport, noteParser, taskAt } from '../frontend/editor/markdown.ts'
import { MAX_BLOCKS } from '../frontend/editor/parse-limits.ts'

// The most a crafted note may take to parse. Far over what each takes, under 1 s, and under what the slowest took before
// the limits, 7 to 21 s, so a slow runner passes and a limit taken out fails
const CRAFTED_MS = 5000
const LENGTH = 100_000
// Long enough that a limit taken out fails on the time it took and not on vitest's own
const CASE_MS = 60_000

const QUOTES = '>'.repeat(MAX_BLOCKS - 1)
const filled = (unit: string, length = LENGTH) => unit.repeat(Math.floor(length / unit.length))

function count(tree: Tree, name: string): number {
  let found = 0
  tree.iterate({ enter: node => void (node.name === name && found++) })
  return found
}

// Opened as the editor opens a note, then parsed to its end
function opened(text: string): EditorState {
  const state = EditorState.create({ doc: text, extensions: [markdownSupport()] })
  expect(ensureSyntaxTree(state, text.length, CRAFTED_MS)?.length).toBe(text.length)
  expect(state.doc.toString()).toBe(text)
  return state
}

describe('a crafted note', () => {
  it.each([
    ['quotes and lists nested on a line', `${filled('> - ', 3 * LENGTH)}a`],
    ['quotes and lists nested on three lines', `${filled('> - ', LENGTH)}a\n`.repeat(3)],
    ['lists nested on a line', `${filled('- ')}a`],
    ['brackets that close nothing', filled('*]')],
    ['links never closed', filled('[a](')],
    ['titles never closed', filled('[a](b (')],
    ['stars in underscores', `${'*_'.repeat(LENGTH / 4)}a${'_*'.repeat(LENGTH / 4)}`],
    ['spaces ending a paragraph', `a${' '.repeat(LENGTH)}`],
    ['a definition whose title never closes', `[a]: b "${filled('a\n')}`],
    ['a definition over two lines whose title never closes', `[a\n]: b "${filled('a\n')}`],
    ['a definition with an escape whose title never closes', `[a\\]b]: c "${filled('a\n')}`],
    ['an address ending in brackets', `https://a.b/${filled(')')}`],
    ['an address of one long word', `www.${filled('a', 2 * LENGTH)}.b.c`],
    ['addresses run together', `${filled('www.')}a_`],
    ['spaces before what may be a table', `a\na|\n${filled(' ', 2 * LENGTH)}x`],
    ['quotes on each line inside emphasis', `${QUOTES}*a\n${`${QUOTES}a\n`.repeat(LENGTH / 100)}${QUOTES}a*`],
    ['links never closed in the cells of a table', `|a|\n|-|\n${`|${filled('[a](', 20_000)}|\n`.repeat(40)}`],
    ['titles never closed with an escape', `${'[a](b (\\)'.repeat(6000)}${filled('a', 9 * LENGTH)}`],
    ['addresses run on over a no-break space', `${'[a](x\u00a0y'.repeat(8000)}${filled('a', 9 * LENGTH)}`],
    ['quotes on lines of escapes inside emphasis', `> *a\n${`> ${'\\!'.repeat(250)}\n`.repeat(1900)}> a*`],
    ['quotes on lines inside emphasis nested deep', `> ${'*a '.repeat(1500)}\n${'> a\n'.repeat(1900)}> ${'a* '.repeat(1500)}`],
    ['marks each left with one star, then many escapes', `${'*a** '.repeat(13_900)}${'\\!'.repeat(460_000)}`],
    ['a table of quotes with no words', `> |a|\n> |-|\n${'>|\n'.repeat(330_000)}`],
    ['a table of quotes, then many rows with none', `> |a|\n> |-|\n${'>|\n'.repeat(20_000)}${'|\n'.repeat(450_000)}`],
    ['a blank line of spaces after what may be a table', `a\na|\n${filled(' ')}`],
    ['lines of no-break spaces after what may be a table', `a\n${`a|\n${'\u00a0'.repeat(4990)}\n`.repeat(199)}`],
    ['spaces and dashes before what may be a table', `a\na|\n${' '.repeat(998)}${'-'.repeat(990_000)}x`],
    ['lines of spaces and dashes before what may be a table', `a\n${`a|\n${' '.repeat(998)}${'-'.repeat(9000)}x\n`.repeat(90)}`],
    ['paragraphs of definitions whose titles never close', `[a]: b "${'a\n'.repeat(4990)}\n\n`.repeat(20)],
    ['a definition whose title never closes on indented lines', `[a]: b "a\n${filled('    a\n', 4 * LENGTH)}`],
  ])('of %s opens in time, its text as it was', (_name, text) => {
    const start = performance.now()
    opened(text)
    expect(performance.now() - start).toBeLessThan(CRAFTED_MS)
  }, CASE_MS)

  // Each ran the parser out of stack, so the note had no editor at all
  it.each([
    ['stars', `${'*'.repeat(50_000)}a${'*'.repeat(50_000)}`],
    ['emphasis', `${'*a '.repeat(20_000)}${'a* '.repeat(20_000)}`],
    ['images', `${'!['.repeat(20_000)}a${'](b)'.repeat(20_000)}`],
    ['HTML', `<div>\n${'<div>'.repeat(20_000)}`],
  ])('of %s nested deep opens and takes an edit', (_name, text) => {
    const state = opened(text)
    const edited = state.update({ changes: { from: 0, insert: '- [ ] b\n\n' } }).state
    expect(edited.doc.toString()).toBe(`- [ ] b\n\n${text}`)
    expect(ensureSyntaxTree(edited, edited.doc.length, CRAFTED_MS)?.length).toBe(edited.doc.length)
  }, CASE_MS)

  it('takes a key in time', () => {
    const state = opened(`${filled('[a](')}\n\nb`)
    const start = performance.now()
    const typed = state.update({ changes: { from: 4, insert: 'x' } }).state
    expect(ensureSyntaxTree(typed, typed.doc.length, CRAFTED_MS)?.length).toBe(typed.doc.length)
    expect(performance.now() - start).toBeLessThan(CRAFTED_MS)
  }, CASE_MS)

  it('is parsed again once what was too deep is taken out', () => {
    const deep = `${'<div>'.repeat(20_000)}\n\n`
    const state = opened(`${deep}- [ ] b`).update({ changes: { from: 0, to: deep.length } }).state
    expect(ensureSyntaxTree(state, state.doc.length, CRAFTED_MS)).not.toBeNull()
    expect(taskAt(syntaxTree(state), state.doc, 0)).not.toBeNull()
  })
})

describe('what is past a limit is text', () => {
  it(`nests ${MAX_BLOCKS} quotes and leaves the rest of the line as text, the next block read as before`, () => {
    const tree = noteParser.parse(`${'> '.repeat(MAX_BLOCKS + 50)}*a*\n\n- [ ] b`)
    expect(count(tree, 'Blockquote')).toBe(MAX_BLOCKS)
    expect(count(tree, 'Emphasis')).toBe(0)
    expect(count(tree, 'Task')).toBe(1)
  })

  it('reads the paragraph after one with too many marks', () => {
    const text = `${'*a* '.repeat(20_000)}[x](y)\n\n[a](b)`
    const tree = noteParser.parse(text)
    expect(count(tree, 'Emphasis')).toBeGreaterThan(4000)
    expect(count(tree, 'Link')).toBe(1)
    expect(markdownLinkAt(tree, text.length - 5)).toEqual({ from: text.length - 6, to: text.length })
  })

  it('reads a link after a bracket that closes nothing, after many never closed and a line break after spaces', () => {
    expect(count(noteParser.parse('a] b]   [a](b) [[c](d)]'), 'Link')).toBe(2)
    const text = `${'[0, 1) '.repeat(300)}[a](b)`
    expect(markdownLinkAt(noteParser.parse(text), text.length - 5)).toEqual({ from: text.length - 6, to: text.length })
    expect(count(noteParser.parse('a   \nb'), 'HardBreak')).toBe(1)
  })
})

// The nodes of a name a text of long content keeps, each counted from what the text writes
describe('a long note no one crafted keeps', () => {
  it.each([
    ['every link of a list with no blank line', 2000, 'Link', Array.from({ length: 2000 }, (_, at) => `[Title of page ${at}](https://example.com/articles/2026/${at}) a note`).join('\n')],
    ['every bold word of a paragraph', 3000, 'StrongEmphasis', '**b**\n'.repeat(3000)],
    ['every bold name of a chat with no blank line', 6000, 'StrongEmphasis', '**[10:01] Ann**: hi\n'.repeat(6000)],
    ['every bold name of a longer chat', 11_000, 'StrongEmphasis', '**[10:01] Ann**: hi there\n'.repeat(11_000)],
    ['every bold word between Chinese text', 5000, 'StrongEmphasis', '这是一段没有空格的中文文字**重点**继续写下去\n'.repeat(5000)],
    ['every link of a table', 3000, 'Link', `|a|b|\n|-|-|\n${'|[a](b) c|**d**|\n'.repeat(3000)}`],
    ['a table whose first cell reads as the start of a definition', 800, 'TableRow', `[Key]: | Value\n---|---\n${'row of text | more text\n'.repeat(800)}`],
    ['every row of a table in a quote', 2100, 'TableRow', `> |a|b|\n> |-|-|\n${'> |[a](b)|c|\n'.repeat(2100)}`],
    ['a task over many lines of a quote', 1, 'Task', `> - [ ] a\n${'>   b\n'.repeat(1500)}`],
    ['the lines of a long quote', 5000, 'Emphasis', '> *a*\n'.repeat(5000)],
    ['the link after a long address', 1, 'Link', `https://example.com/draw#${'aB3'.repeat(5000)} [a](b)`],
    ['the link after many names with a _', 1, 'Link', `${'MY_VAR_NAME = v\n'.repeat(3700)}[a](b)`],
    ['the link after many comments', 1, 'Link', `x ${'<!-- c -->\n'.repeat(1500)}[a](b)`],
    ['bold beside addresses in a table', 120, 'StrongEmphasis', `|a|b|\n|-|-|\n${`|**n**|https://s.example.com/f?sig=${'a1%2B'.repeat(300)}|\n`.repeat(120)}`],
    ['a definition with a long address and the next one', 2, 'LinkReference', `[a]: https://example.com/${'a'.repeat(5000)}\n[b]: c`],
    ['the last row of a table before a line of spaces', 2, 'TableRow', `|a|\n|-|\n|b|\n|c|\n${' '.repeat(110)}\nd`],
    ['a table of its header alone before a line of spaces', 1, 'Table', `|a|\n|-|\n${' '.repeat(110)}\nd`],
    ['a heading under a line before a line of spaces', 1, 'SetextHeading1', `Title\n===\n${' '.repeat(110)}\nd`],
    ['bold over two lines before a line far in', 1, 'StrongEmphasis', `**a\nb**\n${' '.repeat(110)}d`],
  ])('%s', (_name, times, node, text) => {
    expect(count(noteParser.parse(text), node)).toBe(times)
  })
})

// A key typed in a note parses to what the whole note parses to
it('parses an edited note as one opened with its text', () => {
  const text = `${'> '.repeat(MAX_BLOCKS + 5)}a\n> b\n\n- [ ] c\n\n[a]: b "${'c\n'.repeat(8000)}\n\n[d](e)`
  const state = opened(text).update({ changes: { from: text.indexOf('b\n'), insert: '*x* ' } }).state
  const whole = state.doc.toString()
  expect(ensureSyntaxTree(state, whole.length, CRAFTED_MS)?.toString()).toBe(noteParser.parse(whole).toString())
})
