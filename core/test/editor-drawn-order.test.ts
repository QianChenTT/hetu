// @vitest-environment happy-dom
import { EditorSelection } from '@codemirror/state'
import { describe, expect, it, vi } from 'vitest'
import { editorOn, pluginShaped, pressOf } from './hidden-view.ts'

// The keys that go to the right and the left by a character in Hebrew and Arabic went the way of the text and not the way it is
// drawn, so ArrowRight moved the caret to the left (EP-19.112). CodeMirror's own steps say the way on a line with nothing
// hidden, and on one with hidden text those on the text that is left

const { note } = await editorOn('mac')
// After the platform is set, which CodeMirror reads as it loads
const { EditorView } = await import('@codemirror/view')

const RIGHT = ['ArrowRight', 'Ctrl-f']
const LEFT = ['ArrowLeft', 'Ctrl-b']
const isRight = (name: string) => RIGHT.includes(name)

async function marked(text: string, hidden = true) {
  const made = await note(text, false)
  if (hidden) await made.answer(pluginShaped(text))
  return made
}
type Note = Awaited<ReturnType<typeof marked>>

const putAt = async (made: Note, at: number, side: number) => {
  made.view.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(at, side)]) })
  await Promise.resolve()
}

// Where a key pressed from the edge of the note it goes in by takes the caret, until it stops
async function path(text: string, name: string): Promise<number[]> {
  const made = await marked(text)
  await made.put(isRight(name) ? 0 : text.length)
  await putAt(made, made.head(), isRight(name) ? -1 : 1)
  const heads = [made.head()]
  for (let press = 0; press < 2 * text.length; press++) {
    await made.press(pressOf(name, 'mac'))
    heads.push(made.head())
  }
  // It ends where it stops, however often it is pressed there
  while (heads.at(-1) === heads.at(-2)) heads.pop()
  return heads
}

describe('a line with nothing hidden', () => {
  const NOTES = ['שלום עולם', 'abc שלום def', 'שלום 123 עולם', 'مرحبا بالعالم', 'one\\nשלום abc\\n\\nשלום\\ntwo', 'שָׁלוֹם (a)'].map(text => text.replaceAll('\\n', '\n'))

  it.each([...RIGHT, ...LEFT].flatMap(name => [name, `Shift-${name}`]))('goes as with CodeMirror alone from every place: %s', async name => {
    const wrong: string[] = []
    for (const text of NOTES) {
      const made = await marked(text, false)
      for (let at = 0; at <= text.length; at++) {
        for (const side of [-1, 0, 1]) {
          await putAt(made, at, side)
          let theirs = made.view.state.selection.main
          for (let press = 0; press < 3; press++) {
            theirs = made.view.moveByChar(theirs, isRight(name.replace('Shift-', '')))
            await made.press(pressOf(name, 'mac'))
            if (made.head() !== theirs.head) wrong.push(`${JSON.stringify(text)} from ${at} side ${side}, press ${press + 1}: ${made.head()}, CodeMirror ${theirs.head}`)
          }
        }
      }
    }
    expect(wrong).toEqual([])
  })

  it('asks nothing of the way a line is drawn without text from right to left', async () => {
    const made = await marked('one **two** three\nfour')
    const asked = vi.spyOn(EditorView.prototype, 'moveByChar')
    for (const name of ['ArrowRight', 'Shift-ArrowRight', 'ArrowLeft', 'Shift-ArrowLeft']) {
      for (let press = 0; press < 20; press++) await made.press(pressOf(name, 'mac'))
    }
    expect(asked).not.toHaveBeenCalled()
    asked.mockRestore()
  })
})

describe('a line with hidden text', () => {
  // As Chromium draws it: a bullet between two Hebrew words goes their way, a Latin word parts them
  it.each([['•', [7, 6, 5, 3, 2, 1, 8]], ['pic', [1, 2, 3, 5, 6, 7, 8]]])('takes a widget as one place, the way its text goes: %s', async (word, path) => {
    const made = await note('גד xy הו', false)
    await made.answer([{ kind: 'widget', from: 3, to: 5, text: word }])
    await putAt(made, 0, -1)
    const heads: number[] = []
    for (let press = 0; press < 7; press++) {
      await made.press(pressOf('ArrowRight', 'mac'))
      heads.push(made.head())
    }
    expect(heads).toEqual(path)
  })

  it('leaves no view of its own behind', async () => {
    const made = await marked('ab **גד** e')
    const [added, removed] = [vi.spyOn(window, 'addEventListener'), vi.spyOn(window, 'removeEventListener')]
    for (let press = 0; press < 5; press++) await made.press(pressOf('ArrowRight', 'mac'))
    expect(added).toHaveBeenCalled()
    expect(removed.mock.calls.length).toBe(added.mock.calls.length)
    added.mockRestore()
    removed.mockRestore()
  })

  // Hebrew in Latin text, a link, whose hidden address would turn the words around it, a drawn bullet, where no caret rests
  // before the text, and a line come to from the one above
  const PATHS: [text: string, right: number[], left: number[]][] = [
    ['ab **גד** e', [0, 1, 2, 3, 6, 7, 10, 11], [11, 10, 7, 6, 7, 2, 1, 0]],
    ['[אב](u) גד', [1, 9, 8, 3, 2, 10], [10, 2, 3, 8, 9, 1]],
    ['- אב\nc', [2, 3, 4, 5, 6], [6, 5, 4, 3, 4]],
    ['c\n**אב** d', [0, 1, 4, 5, 6, 9, 10], [10, 9, 6, 5, 4, 1, 0]],
  ]

  it.each(PATHS)('is gone through as it is drawn: %s', async (text, right, left) => {
    for (const name of RIGHT) expect(await path(text, name), name).toEqual(right)
    for (const name of LEFT) expect(await path(text, name), name).toEqual(left)
  })

  it('takes a selection by the same characters, whichever end is behind', async () => {
    const text = 'ab **גד** e'
    const made = await marked(text)
    for (const anchor of [0, text.length]) {
      made.view.dispatch({ selection: EditorSelection.create([EditorSelection.range(anchor, 2)]) })
      await Promise.resolve()
      const seen: string[] = []
      for (let press = 0; press < 5; press++) {
        await made.press(pressOf('Shift-ArrowRight', 'mac'))
        const { from, to } = made.view.state.selection.main
        seen.push(text.slice(from, to).replaceAll('*', ''))
      }
      expect(seen).toEqual(anchor === 0 ? ['ab ', 'ab ג', 'ab גד', 'ab גד ', 'ab גד e'] : ['גד e', 'ד e', ' e', 'e', ''])
    }
  })
})
