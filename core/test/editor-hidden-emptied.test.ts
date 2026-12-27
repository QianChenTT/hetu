// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import type { Mark } from '../api/editor.ts'
import { editorOn, pluginShaped } from './hidden-view.ts'

// A letter typed on a line just emptied beside lines a plugin hides goes on that line, whose empty row the human sees, and
// neither on another line nor into the hidden text (EP-19.73)

const DEFINITIONS = '[^1]: a\n[^2]: b'
// The footnotes plugin's one range over the definitions that end the note, with the blank line before them when there is one
const footnotes = (text: string): Mark[] => {
  const from = text.indexOf(DEFINITIONS) - 1
  return [{ kind: 'hide', from: text[from - 1] === '\n' ? from - 1 : from, to: text.length, group: 'definitions', edge: 'close' }]
}
// A front block hidden with the line break after it
const FRONT = '---\ntitle: x\n---\n'
const front = (): Mark[] => [{ kind: 'hide', from: 0, to: FRONT.length }]

type Marker = (text: string) => Mark[]
const CASES: [string, string, string, Marker[]][] = [
  ['above the footnotes and a blank line', 'top[^1]\n\n', `\n\n${DEFINITIONS}`, [footnotes]],
  ['above the footnotes and two blank lines', 'top[^1]\n\n', `\n\n\n${DEFINITIONS}`, [footnotes]],
  ['right below a front block', FRONT, '\n\nend', [front]],
  ['right below a front block, the last line', FRONT, '', [front]],
  ['between a front block and the footnotes', FRONT, `\n\n${DEFINITIONS}`, [front, footnotes]],
]

it.each(CASES)('a line emptied %s keeps the next letter', async (_where, before, after, hiders) => {
  const editor = await editorOn('mac')
  for (const line of ['word', '**word**', '## word']) {
    for (const key of ['Delete', 'Backspace', 'cut']) {
      const note = await editor.note(`${before}${line}${after}`, false)
      const answer = async () => {
        for (const [i, hider] of [pluginShaped, ...hiders].entries()) await note.answer(hider(note.text()), `p${i}`)
      }
      await answer()
      const from = before.length
      await note.range(from, from + line.length)
      const { from: start, to: end } = note.view.state.selection.main
      await (key === 'cut' ? note.cut({ from: start, to: end }) : note.press({ key }))
      expect(note.text()).toBe(before + after)
      await answer()
      expect(note.head(), `${line} by ${key}`).toBe(from)
      await note.type('Z')
      await answer()
      expect(note.text(), `${line} by ${key}`).toBe(`${before}Z${after}`)
    }
  }
})

// A click right of the row lands at the far end of the lines hidden around it
it('a letter goes on the empty line between a front block and the footnotes from wherever the caret was put', async () => {
  const editor = await editorOn('mac')
  for (const above of ['', 'top\n']) {
    const text = `${above}${FRONT}\n\n${DEFINITIONS}`
    const row = above.length + FRONT.length
    for (let at = above.length; at <= text.length; at++) {
      const note = await editor.note(text, false)
      await note.answer([{ kind: 'hide', from: above.length, to: row }], 'front')
      await note.answer(footnotes(text), 'footnotes')
      await note.put(at, 'select.pointer')
      expect(note.head(), `put at ${at}`).toBe(row)
      await note.type('Z')
      expect(note.text(), `put at ${at}`).toBe(`${text.slice(0, row)}Z${text.slice(row)}`)
    }
  }
})

it('a letter goes on that empty line with a widget drawn on its row too, wherever the widget is', async () => {
  const editor = await editorOn('mac')
  const text = `${FRONT}\n\n${DEFINITIONS}`
  const row = FRONT.length
  for (const place of [0, row, text.length]) {
    for (const at of [0, row, row + 1, text.length]) {
      const note = await editor.note(text, false)
      await note.answer([...front(), { kind: 'widget', from: place, to: place, text: 'i' }], 'front')
      await note.answer(footnotes(text), 'footnotes')
      await note.put(at, 'select.pointer')
      await note.type('Z')
      expect(note.text(), `widget at ${place}, put at ${at}`).toBe(`${text.slice(0, row)}Z${text.slice(row)}`)
    }
  }
})
