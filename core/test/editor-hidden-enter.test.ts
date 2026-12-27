// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { editorOn, pluginShaped } from './hidden-view.ts'

// Enter after a marker with nothing after it, as > or ##, puts the text that follows on the new line, whether the plugin's
// marks came before it, after it or only once that text was typed (EP-19.38)

const PLACES: [string, string][] = [
  ['at the top of a note', ''],
  ["on a list item's second line", '- a\n  '],
  ["on a numbered item's second line", '1. a\n   '],
  ["on a nested item's second line", '- a\n  - b\n    '],
  ['in a quote', '> '],
  ["on a quote's second line", '> a\n> '],
  ["on a quoted item's second line", '> - a\n>   '],
]
const AROUND: [string, string][] = [['', ''], ['', '\nafter'], ['before\n', '\nafter'], ['before\n\n', '\n\nafter'], ['before\n', '']]
const MARKERS = ['>', '> ', '##', '## ']

type Note = Awaited<ReturnType<Awaited<ReturnType<typeof editorOn>>['note']>>
const answer = (note: Note) => note.answer(pluginShaped(note.text()))
const PUTS: [string, (note: Note) => Promise<void>][] = [
  ['typed', async note => {
    for (const char of 'co') await note.type(char)
  }],
  ['pasted', note => note.change({ from: note.head(), insert: 'co' }, 'input.paste', note.head() + 2)],
  ['composed', async note => {
    await note.compose()
    const at = note.head()
    await note.change({ from: at, insert: 'c' }, 'input.type.compose', at + 1)
    await note.change({ from: at, to: at + 1, insert: 'co' }, 'input.type.compose', at + 2)
  }],
]

describe.each(PLACES)('text after Enter below an empty marker %s', (_place, lead) => {
  it.each(PUTS)('lands on the new line when %s', async (_how, put) => {
    const editor = await editorOn('mac')
    for (const [before, after] of AROUND) for (const marker of MARKERS) for (const emptied of [true, false]) {
      // The same acts with no plugin say where the text goes. The marks are in after the acts up to a number, or at the end
      const run = async (marks: number) => {
        const start = before + lead + (emptied ? `${marker}x` : '')
        const note = await editor.note(start + after, false)
        const acts = [
          ...emptied ? [() => note.press({ key: 'Backspace' })] : [...marker].map(char => () => note.type(char)),
          () => note.press({ key: 'Enter' }),
          () => put(note),
        ]
        // The marks of a saved line of the lead alone would hide it, so there they wait for the first act
        if (marks > 0 && emptied) await answer(note)
        await note.put(start.length)
        for (const [i, act] of acts.entries()) {
          await act()
          if (i < marks) await answer(note)
        }
        return note.text()
      }
      const plain = await run(0)
      expect(plain).toContain('co')
      for (const marks of [1, 2, 3, 9]) expect(await run(marks), JSON.stringify([before + lead + marker + after, emptied, marks])).toBe(plain)
    }
  })
})
