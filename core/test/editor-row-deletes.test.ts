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

  // The row goes on past the break then
  it('stays in its line when a widget is drawn over the break', async () => {
    const it = await at(TEXT, [{ kind: 'widget', from: 26, to: 28, text: '•' }], 20)
    vi.spyOn(it.view, 'moveToLineBoundary').mockReturnValue(EditorSelection.cursor(31))
    await it.press(pressOf('Mod-Delete', 'mac'))
    expect(it.text()).toBe('top\none two three fo\nend')
  })
})

it("deletes to the line's end with Ctrl+K, as CodeMirror does", async () => {
  expect(await pressed('Ctrl-k', TEXT, [], 15)).toBe('top\none two thr\nend')
})
