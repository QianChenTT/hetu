// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import type { Mark } from '../api/editor.ts'
import { editorOn, everyLineKey, pluginShaped } from './hidden-view.ts'

// The editor's keys that change lines as macOS binds them, beside text a plugin hides (EP-19.32)

everyLineKey('mac', ['Shift-Ctrl-a', 'Shift-Tab', 'Tab', 'Alt-ArrowUp', 'Shift-Alt-ArrowUp', 'Alt-ArrowDown', 'Shift-Alt-ArrowDown', 'Mod-Enter', 'Mod-[', 'Mod-]', 'Shift-Mod-k', 'Mod-/', 'Ctrl-A', 'Ctrl-t'])

const { note } = await editorOn('mac')

const UP = { key: 'ArrowUp', altKey: true }
const DOWN = { key: 'ArrowDown', altKey: true }
const COPY_UP = { ...UP, shiftKey: true }
const COPY_DOWN = { ...DOWN, shiftKey: true }
const ADD = { key: 'Enter', metaKey: true }
const DELETE_LINE = { key: 'k', metaKey: true, shiftKey: true }
const INDENT = { key: ']', metaKey: true }
const OUTDENT = { key: 'Tab', shiftKey: true }
const COMMENT = { key: '/', metaKey: true }
const SWAP = { key: 't', ctrlKey: true }

// A note written with | where the caret is, or [ and ] around the selection
const written = (text: string, from: number, to: number) => (from === to ? `${text.slice(0, from)}|${text.slice(from)}` : `${text.slice(0, from)}[${text.slice(from, to)}]${text.slice(to)}`)
async function at(given: string, marks: (text: string) => Mark[] = pluginShaped) {
  const text = given.replace(/[|[\]]/g, '')
  const it = await note(text, false)
  await it.answer(marks(text))
  const from = given.search(/[|[]/)
  await it.range(from, given.includes('|') ? from : given.indexOf(']') - 1)
  const now = () => {
    const { from, to } = it.view.state.selection.main
    return written(it.text(), from, to)
  }
  return { ...it, now }
}

// Each note, the key and the note after it
const CHANGES: [string, string, KeyboardEventInit, string][] = [
  ['a title moved down goes with its underline', 'a\n\nTi|tle\n===\n\nb', DOWN, 'a\n\n\nTi|tle\n===\nb'],
  ['a title moved up goes with its underline', 'a\n\nTi|tle\n===\nb', UP, 'a\nTi|tle\n===\n\nb'],
  ['a selected title moves with its underline', 'a\n\n[Title]\n===\n\nb', DOWN, 'a\n\n\n[Title]\n===\nb'],
  ['a title is copied up with its underline', 'Ti|tle\n===\nb', COPY_UP, 'Ti|tle\n===\nTitle\n===\nb'],
  ['a title is copied down with its underline', 'Ti|tle\n===\nb', COPY_DOWN, 'Title\n===\nTi|tle\n===\nb'],
  ["a line added at a title comes below its underline", 'Ti|tle\n===\nb', ADD, 'Title\n===\n|\nb'],
  ['a line added at the last line of a longer title comes below its underline', 'long\nti|tle\n===\nb', ADD, 'long\ntitle\n===\n|\nb'],
  ["a line added with a selection that ends at a title's start comes below its underline", 'a[b\n]Title\n===\nb', ADD, 'ab\nTitle\n===\n|\nb'],
  ['a title deleted goes with its underline', 'a\n\nTi|tle\n===\nb', DELETE_LINE, 'a\n\n|b'],
  ['the last title deleted goes with its underline', 'a\n\nTi|tle\n===', DELETE_LINE, 'a\n|'],
  ['a line moved past a rule drawn there', 'a|\n***\nb', DOWN, '***\na|\nb'],
  ['a line moved up past a rule drawn there', 'a\n***\nb|', UP, 'a\nb|\n***'],
  ['a line of code moved among its own', 'a\n```\nco|\nde\n```', DOWN, 'a\n```\nde\nco|\n```'],
  ['the last line of code copied stays inside', 'a\n```\nco|\n```\nb', COPY_DOWN, 'a\n```\nco\nco|\n```\nb'],
  ['a line added at the last line of code stays inside', 'a\n```\nco|\n```\nb', ADD, 'a\n```\nco\n|\n```\nb'],
  ['the one line of a code block moves the block', 'a\n```\nc|o\n```\nb', DOWN, 'a\nb\n```\nc|o\n```'],
  ['the one line of a code block deleted takes the block', 'a\n```\nc|o\n```\nb', DELETE_LINE, 'a\n|b'],
  ["a quote's line moved among its own", '> q|u\n> rs', DOWN, '> rs\n> q|u'],
  // The page of these tests has no layout, where a step down a line goes to the note's end
  ["a quote's line deleted", '> qu\n> r|s\n\nb', DELETE_LINE, '> qu\n\nb|'],
  ['a line whose bold is its own', 'x **b|o** y\nb', DOWN, 'b\nx **b|o** y'],
  ['a line with half a bold moved', 'x **bo\nc|d** y\nb', DOWN, 'x **bo\nb\nc|d** y'],
  ['a line with half a bold copied', 'x **bo\nc|d** y\nb', COPY_DOWN, 'x **bo\ncd** y\nc|d** y\nb'],
  ['a line with half a bold deleted', 'x **bo\nc|d** y\nb', DELETE_LINE, 'x **bo\nb|'],
  ['the first line of a longer title moved past its second', 'lo|ng\ntitle\n===\nb', DOWN, 'title\nlo|ng\n===\nb'],
  ['the last line of a longer title deleted', 'long\nti|tle\n===\nb', DELETE_LINE, 'long\n===\nb|'],
  ['an indent of a title', 'Ti|tle\n===', INDENT, '  Ti|tle\n==='],
  ['an indent of a whole code block among others', '[a\n```\nco\n```\nb]', INDENT, '  [a\n  ```\n  co\n  ```\n  b]'],
  ['a comment around whole blocks', '[a\n***\nb]', COMMENT, '<!-- [a\n***\nb] -->'],
  ['two letters swapped inside a bold', 'x **ab|c** y', SWAP, 'x **acb|** y'],
]
const KEPT: [string, string, KeyboardEventInit][] = [
  ['a line above a code block moved down', 'a|\n```\nco\n```\nb', DOWN],
  ['an empty line above a title moved down', 'a\n|\nTitle\n===\nb', DOWN],
  ['a line below a title moved up', 'a\n\nTitle\n===\nb|', UP],
  ['a title at the end moved down', 'a\n\nTi|tle\n===', DOWN],
  ['the first line of code moved up', 'a\n```\nc|o\nde\n```\nb', UP],
  ['the last line of code moved down', 'a\n```\nco\nd|e\n```\nb', DOWN],
  ['a line below a code block moved up', 'a\n```\nco\n```\n|b', UP],
  ['part of a code block and a line below it copied', 'a\n```\nco\n[de\n```\nb]', COPY_DOWN],
  ['part of a code block and a line below it indented', 'a\n```\nco\n[de\n```\nb]', INDENT],
  ['part of a code block and a line below it deleted', 'a\n```\nco\n[de\n```\nb]', DELETE_LINE],
  ['letters swapped at the end of a line over a rule', 'above|\n***\nb', SWAP],
  ['letters swapped at the start of a line under a rule', 'a\n***\n|below', SWAP],
  ["letters swapped at a title's end", 'Title|\n===', SWAP],
  ['letters swapped at the end of a line over a quote', 'above|\n> q', SWAP],
  ['a letter swapped with a hidden marker', 'x **ab|** y', SWAP],
]

describe('a key that changes lines beside hidden ones', () => {
  it.each(CHANGES)('%s', async (_what, before, key, after) => {
    const it = await at(before)
    await it.press(key)
    expect(it.now()).toBe(after)
    // In one step of undo
    await it.press({ key: 'z', metaKey: true })
    expect(it.text()).toBe(before.replace(/[|[\]]/g, ''))
  })

  it.each(KEPT)('does nothing to %s', async (_what, before, key) => {
    const it = await at(before)
    await it.press(key)
    expect(it.now()).toBe(before)
  })

  it('does nothing past a line with nothing seen, whichever plugin hid it', async () => {
    const hidden = (): Mark[] => [{ kind: 'hide', from: 2, to: 8 }]
    for (const [before, key] of [['a|\nunseen\nb', DOWN], ['a\nunseen\nb|', UP]] as const) {
      const it = await at(before, hidden)
      await it.press(key)
      expect(it.now()).toBe(before)
    }
  })

  it("deletes a callout's title with its hidden markers and leaves its other lines", async () => {
    const callout: Mark[] = [
      { kind: 'hide', from: 0, to: 2, group: 'quote', edge: 'open' }, { kind: 'hide', from: 2, to: 10, group: 'callout', edge: 'open' },
      { kind: 'line', from: 0, style: 'quote', group: 'callout' }, { kind: 'hide', from: 15, to: 17, group: 'quote', edge: 'open' }, { kind: 'line', from: 15, style: 'quote', group: 'callout' },
    ]
    const it = await note('> [!note] call\n> body', false)
    await it.answer(callout)
    await it.put(12)
    await it.press(DELETE_LINE)
    expect(it.text()).toBe('> body')
  })

  it("keeps a line one hide covers together with the start of the line deleted", async () => {
    const it = await at('top\nSECRET\ndd sh|own\nend', () => [{ kind: 'hide', from: 4, to: 14 }])
    await it.press(DELETE_LINE)
    expect(it.text()).toBe('top\nSECRET\ndd shown\nend')
  })

  it('moves no part of a code block back a step where its fences are hidden with their indent', async () => {
    const before = 'a\n  ```\n  co\n[  de\n  ```\n  b]'
    const it = await at(before, () => [{ kind: 'hide', from: 2, to: 7, group: 'code', edge: 'open' }, { kind: 'hide', from: 18, to: 23, group: 'code', edge: 'close' }])
    await it.press(OUTDENT)
    expect(it.now()).toBe(before)
  })

  it("deletes the note's first line, whose line break is hidden with footnotes below it", async () => {
    const it = await note('see\n\n[^1]: def\n', false)
    await it.answer([{ kind: 'hide', from: 3, to: 15, group: 'definitions', edge: 'close' }])
    await it.put(1)
    await it.press(DELETE_LINE)
    expect(it.text()).toBe('\n[^1]: def\n')
  })

  it("takes away no comment's markers a plugin hid", async () => {
    const it = await at('<!-- a|b -->', () => [{ kind: 'hide', from: 0, to: 5 }, { kind: 'hide', from: 7, to: 11 }])
    await it.press(COMMENT)
    expect(it.now()).toBe('<!-- a|b -->')
  })

  it('copies several lines with Windows line breaks between them', async () => {
    const crlf = await note('ab\r\ncd\r\nef', false)
    await crlf.range(1, 4)
    await crlf.press(COPY_DOWN)
    expect(crlf.saved()).toBe('ab\r\ncd\r\nab\r\ncd\r\nef')
    expect(crlf.view.state.doc.lines).toBe(5)
  })

  it('cuts no widget drawn over two lines', async () => {
    const it = await at('a|\nbb\ncc\nd', () => [{ kind: 'widget', from: 2, to: 7, text: 'w' }])
    await it.press(DOWN)
    expect(it.now()).toBe('a|\nbb\ncc\nd')
  })

  it('holds from the start of an IME composition too, where CodeMirror still takes keys', async () => {
    const it = await at('Ti|tle\n===\nb')
    await it.compose()
    await it.press(DOWN)
    expect(it.text()).toBe('b\nTitle\n===')
  })

  it('is a step of undo of its own right after typing', async () => {
    const it = await at('|itle\n===\nb')
    await it.type('T')
    await it.answer(pluginShaped(it.text()))
    await it.press(DOWN)
    expect(it.text()).toBe('b\nTitle\n===')
    await it.press({ key: 'z', metaKey: true })
    expect(it.text()).toBe('Title\n===\nb')
  })

  // CodeMirror's Ctrl+T does nothing at the note's end and the browser then swaps the two characters before the caret
  it.each([
    ['a [li](http://u.v)b|', false], ['x **a**\u0301|', false], ['> **a**b|', false], ['x **ab|** y', false], ['ab|', true], ['**a** cd|', true], ['**a** c|d', true],
  ])('lets the browser swap in %s only with nothing hidden there: %s', async (given, left) => {
    const it = await note(given.replaceAll('|', ''), false)
    await it.answer(pluginShaped(it.text()))
    await it.put(given.indexOf('|'))
    expect(await it.tell('beforeinput', { inputType: 'insertTranspose' })).toBe(left)
  })

  it("leaves the line selected by Ctrl+L and deleted beside a hidden line to the delete's own rules", async () => {
    const it = await at('above|\n```\nco\n```\nb')
    await it.press({ key: 'l', ctrlKey: true })
    await it.press({ key: 'Delete' })
    expect(it.text()).toBe('```\nco\n```\nb')
  })
})
