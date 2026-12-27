// @vitest-environment happy-dom
import { EditorSelection } from '@codemirror/state'
import { describe, expect, it, vi } from 'vitest'
import type { Mark } from '../api/editor.ts'
import { editorOn, pressOf } from './hidden-view.ts'

// The Mac's Cmd+Backspace and Cmd+Delete in a line that wraps take the row the caret is on, and Ctrl+K the rest of the line
// (EP-19.104). This page has no rows, so the view is told where each starts

const { note } = await editorOn('mac')
const TEXT = 'top\none two three four five\nend'
// The rows of the line in the middle: "one two ", "three " and "four five"
const STARTS = [4, 12, 18]
const LINE_END = 27

async function at(text: string, marks: readonly Mark[], anchor: number, head = anchor, side = 1) {
  const it = await note(text, false)
  if (marks.length > 0) await it.answer([...marks])
  vi.spyOn(it.view, 'moveToLineBoundary').mockImplementation(({ head: from, assoc }, forward) => {
    const row = STARTS.findLastIndex(start => (assoc < 0 ? start < from : start <= from))
    const place = forward ? STARTS[row + 1] ?? LINE_END : STARTS[Math.max(row, 0)]
    return EditorSelection.cursor(place, forward ? -1 : 1)
  })
  it.view.dispatch({ selection: EditorSelection.create([anchor === head ? EditorSelection.cursor(head, side) : EditorSelection.range(anchor, head)]) })
  return it
}
const pressed = async (name: string, ...where: Parameters<typeof at>) => {
  const it = await at(...where)
  await it.press(pressOf(name, 'mac'))
  return it.text()
}

describe('a delete to the end of a row', () => {
  it.each([
    ['inside a row', 'Mod-Backspace', 15, 1, 'top\none two ee four five\nend'],
    ['inside a row', 'Mod-Delete', 15, 1, 'top\none two thrfour five\nend'],
    ['at the start of a row, one character', 'Mod-Backspace', 12, 1, 'top\none twothree four five\nend'],
    ['at the start of a row', 'Mod-Delete', 12, 1, 'top\none two four five\nend'],
    ['at the end of the row above', 'Mod-Backspace', 12, -1, 'top\nthree four five\nend'],
    ['at the end of a row, one character', 'Mod-Delete', 12, -1, 'top\none two hree four five\nend'],
    ["at the line's start, its break", 'Mod-Backspace', 4, 1, 'topone two three four five\nend'],
    ["at the line's end, its break", 'Mod-Delete', 27, -1, 'top\none two three four fiveend'],
  ] as const)('%s: %s', async (_where, name, caret, side, after) => {
    expect(await pressed(name, TEXT, [], caret, caret, side)).toBe(after)
  })

  it('goes on to the row above when pressed again', async () => {
    const it = await at(TEXT, [], 22)
    const texts: string[] = []
    for (let press = 0; press < 3; press++) {
      await it.press(pressOf('Mod-Backspace', 'mac'))
      texts.push(it.text())
    }
    expect(texts).toEqual(['top\none two three  five\nend', 'top\none two  five\nend', 'top\n five\nend'])
  })

  it('takes a selection and no more', async () => {
    for (const name of ['Mod-Backspace', 'Mod-Delete']) {
      expect(await pressed(name, TEXT, [], 14, 20)).toBe('top\none two thur five\nend')
      expect(await pressed(name, TEXT, [], 20, 14)).toBe('top\none two thur five\nend')
    }
  })

  it('leaves the hidden text in the row', async () => {
    const marks: Mark[] = [{ kind: 'hide', from: 13, to: 15, group: 'g1' }]
    expect(await pressed('Mod-Backspace', TEXT, marks, 17)).toBe('top\none two hr four five\nend')
    expect(await pressed('Mod-Delete', TEXT, marks, 12)).toBe('top\none two hrfour five\nend')
  })

  // Hidden text has no place on the page, and CodeMirror then answers with the whole line. The browser draws the caret on the
  // row of what is seen after it, or before it at the line's end
  it.each([
    ['before a hidden marker', [12, 14], 12, -1, [14, 1]],
    ['before a hidden marker, come from its far side', [12, 14], 12, 1, [14, 1]],
    ["after one at the line's start", [4, 6], 6, -1, [6, 1]],
    ["before one at the line's end", [25, 27], 25, 1, [25, -1]],
    ['before one that goes on into the line below', [25, 29], 25, 1, [25, -1]],
    ['beside none', [12, 14], 20, -1, [20, -1]],
  ] as const)('asks for the row the caret is drawn on: %s', async (_where, [from, to], caret, side, asked) => {
    const it = await at(TEXT, [{ kind: 'hide', from, to, group: 'g1' }], caret, caret, side)
    expect(it.head()).toBe(caret)
    await it.press(pressOf('Mod-Delete', 'mac'))
    const [start] = vi.mocked(it.view.moveToLineBoundary).mock.calls[0]
    expect([start.head, start.assoc]).toEqual(asked)
  })

  // The row goes on past the break then. The widget stays, with the text it is drawn over
  it('stays in its line when a widget is drawn over the break', async () => {
    const it = await at(TEXT, [{ kind: 'widget', from: 26, to: 28, text: '•' }], 20)
    vi.spyOn(it.view, 'moveToLineBoundary').mockReturnValue(EditorSelection.cursor(31))
    await it.press(pressOf('Mod-Delete', 'mac'))
    expect(it.text()).toBe('top\none two three foe\nend')
  })
})

it("deletes to the line's end with Ctrl+K, as CodeMirror does", async () => {
  expect(await pressed('Ctrl-k', TEXT, [], 15)).toBe('top\none two thr\nend')
})

// Where a character or a widget is drawn is all this page is told here. That the browser wraps such text this way is the e2e
// test's in hidden-line.test.ts
describe('a delete to the end of a row in right-to-left text', () => {
  // The rows: "אחת שתיים ", "שלוש " and "ארבע 25"
  const HEBREW = 'top\nאחת שתיים שלוש ארבע 25\nend'
  const ROWS = [4, 14, 19]
  const END = 26

  // Rows of 20 with boxes of 24, as a font higher than the row has. In hidden text there is no box
  async function drawn(text: string, starts: readonly number[], caret: number, side: number, hidden?: readonly [number, number]) {
    const it = await note(text, false)
    if (hidden !== undefined) await it.answer([{ kind: 'hide', from: hidden[0], to: hidden[1], group: 'g1' }])
    vi.spyOn(it.view, 'coordsAtPos').mockImplementation((pos, side = 1) => {
      const at = side < 0 ? pos - 1 : pos
      if (hidden !== undefined && at >= hidden[0] && at < hidden[1]) return null
      const top = 20 * starts.findLastIndex(start => start <= at)
      return { left: 0, right: 0, top, bottom: top + 24 }
    })
    it.view.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(caret, side)]) })
    return it
  }
  const without = (text: string, from: number, to: number) => text.slice(0, from) + text.slice(to)

  it.each([
    ['inside a row', 'Mod-Backspace', 16, 1, 14, 16],
    ['inside a row', 'Mod-Delete', 16, 1, 16, 19],
    ["at the line's end, after a number", 'Mod-Backspace', END, -1, 19, END],
    ["at the line's start", 'Mod-Delete', 4, 1, 4, 14],
    ['at the start of a row, one character', 'Mod-Backspace', 14, 1, 13, 14],
    ['at the end of the row above', 'Mod-Backspace', 14, -1, 4, 14],
    ['at the start of a row', 'Mod-Delete', 14, 1, 14, 19],
    ['at the end of a row, one character', 'Mod-Delete', 14, -1, 14, 15],
  ] as const)('%s: %s', async (_where, name, caret, side, from, to) => {
    const it = await drawn(HEBREW, ROWS, caret, side)
    await it.press(pressOf(name, 'mac'))
    expect(it.text()).toBe(without(HEBREW, from, to))
  })

  it('goes on past hidden text in the row and leaves it', async () => {
    const it = await drawn(HEBREW, ROWS, 18, 1, [15, 17])
    await it.press(pressOf('Mod-Backspace', 'mac'))
    expect(it.text()).toBe(HEBREW.slice(0, 14) + HEBREW.slice(15, 17) + HEBREW.slice(18))
  })

  // Its first place can be drawn at the end of the row above
  it.each([
    ['is left whole on the next row', 'Mod-Delete', 6, [13, 17], 6, 13],
    ['is taken whole when it is next to the caret', 'Mod-Delete', 13, [13, 17], 13, 17],
    ['is left whole on the row above', 'Mod-Backspace', 18, [12, 16], 16, 18],
  ] as const)('a widget %s: %s', async (_what, name, caret, [start, stop], from, to) => {
    const it = await drawn(HEBREW, ROWS, caret, 1)
    await it.answer([{ kind: 'widget', from: start, to: stop, text: '•' }])
    await it.press(pressOf(name, 'mac'))
    expect(it.text()).toBe(without(HEBREW, from, to))
  })

  // As a widget's, though no plugin's mark draws it
  it.each([
    ['on the next row', 'Mod-Delete', 6, [4, 15], 6, 14],
    ['on the row above', 'Mod-Backspace', 28, [4, 24], 25, 28],
  ] as const)('leaves a drawn picture whole %s: %s', async (_what, name, caret, starts, from, to) => {
    const text = 'top\nאחת שתיים ![a](x.png) ארבע\nend'
    const it = await drawn(text, starts, caret, 1)
    await it.answer([{ kind: 'image', from: 14, to: 25 }])
    expect(it.view.contentDOM.querySelectorAll('.cm-hetu-image')).toHaveLength(1)
    await it.press(pressOf(name, 'mac'))
    expect(it.text()).toBe(without(text, from, to))
  })

  // Whatever row a place inside a character is said to be on
  it('takes an accent with its letter at the end of the row', async () => {
    const text = 'שלוe\u0301ם'
    const it = await drawn(text, [0, 4], 0, 1)
    await it.press(pressOf('Mod-Delete', 'mac'))
    expect(it.text()).toBe('ם')
  })

  // CodeMirror takes such a line for left to right
  it('holds in a line of more than 4,096 characters', async () => {
    const text = 'שלום '.repeat(1000)
    const it = await drawn(text, Array.from({ length: 250 }, (_, i) => i * 20), 2010, 1)
    await it.press(pressOf('Mod-Backspace', 'mac'))
    expect(it.text().length).toBe(text.length - 10)
  })

  it("goes to the line's end when the caret isn't on the page", async () => {
    const it = await drawn(HEBREW, ROWS, 16, 1)
    vi.mocked(it.view.coordsAtPos).mockReturnValue(null)
    await it.press(pressOf('Mod-Delete', 'mac'))
    expect(it.text()).toBe(without(HEBREW, 16, END))
  })

  it('asks CodeMirror in a line with no such text', async () => {
    const it = await at(TEXT, [], 15)
    await it.press(pressOf('Mod-Delete', 'mac'))
    expect(it.view.moveToLineBoundary).toHaveBeenCalledOnce()
  })
})
