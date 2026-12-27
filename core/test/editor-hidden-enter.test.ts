// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Mark } from '../api/editor.ts'
import { editorOn, pluginShaped } from './hidden-view.ts'

// Enter after a marker with nothing after it, as > or ##, puts the text that follows on the new line, whether the plugin's
// marks came before it, after it or only once that text was typed (EP-19.38)

// CodeMirror parses for 20 ms after a change and its Enter goes on with a quote only where that reached the line, so a pause of
// the machine there gives another note. The clock stands still
beforeEach(() => void vi.spyOn(Date, 'now').mockReturnValue(0))
afterEach(() => void vi.restoreAllMocks())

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

// A new line above frontmatter would make it plain text (EP-19.80)
describe('below a block hidden with the line break after it', () => {
  const FRONT = '---\ntitle: x\n---\n'
  const ENTERS: KeyboardEventInit[] = [{ key: 'Enter' }, { key: 'Enter', shiftKey: true }, { key: 'o', ctrlKey: true }]
  const below = async (above: string, body: string, hidden: { from: number, to: number }[]) => {
    const editor = await editorOn('mac')
    const at = above.length + FRONT.length
    const note = await editor.note(above + FRONT + body, false)
    await note.answer(hidden.map(({ from, to }): Mark => ({ kind: 'hide', from: above.length + from, to: above.length + to })), 'front')
    await note.answer(pluginShaped(body).map(mark => ({ ...mark, from: mark.from + at, ...'to' in mark ? { to: mark.to + at } : {} }) as Mark))
    await note.put(at)
    return note
  }
  const WHOLE = [{ from: 0, to: FRONT.length }]
  const BY_LINE = [{ from: 0, to: 4 }, { from: 4, to: 13 }, { from: 13, to: FRONT.length }]

  it.each(['text\nend', '## Head', '**b** c', '> qu'])('Enter at the start of %j breaks the line there', async body => {
    for (const above of ['', 'top\n']) for (const hidden of [WHOLE, BY_LINE]) for (const key of ENTERS) {
      const note = await below(above, body, hidden)
      await note.press(key)
      expect(note.text(), JSON.stringify([above, key])).toBe(`${above}${FRONT}\n${body}`)
    }
  })

  it('a letter and a paste there go into the text', async () => {
    for (const put of ['Z', 'pasted']) {
      const note = await below('', 'text', WHOLE)
      await (put === 'Z' ? note.input(put) : note.tell('paste', { clipboardData: { getData: () => put, files: [] } }))
      expect(note.text()).toBe(`${FRONT}${put}text`)
    }
  })

  it('Enter goes between the block and a line all hidden with a widget drawn there', async () => {
    const editor = await editorOn('mac')
    const note = await editor.note('---\nab\nend', false)
    await note.answer([{ kind: 'hide', from: 0, to: 4 }, { kind: 'hide', from: 4, to: 6 }, { kind: 'widget', from: 6, to: 6, text: '•' }])
    await note.put(6)
    await note.press({ key: 'Enter' })
    expect(note.text()).toBe('---\n\nab\nend')
  })

  // One range over the block and into the text is one element, which Enter never splits
  it('Enter goes above a range that reaches into the text', async () => {
    const note = await below('', '> text', [{ from: 0, to: FRONT.length + 2 }])
    await note.press({ key: 'Enter' })
    expect(note.text()).toBe(`\n${FRONT}> text`)
  })
})
