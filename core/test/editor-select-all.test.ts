// @vitest-environment happy-dom
import { EditorState, StateEffect } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { editorOn, pluginShaped } from './hidden-view.ts'

// The Edit menu's Select All in a note, which the browser's own takes only the drawn lines of (EP-19.67). A page with no
// layout draws only the first lines of a long note and the caret's

const { note } = await editorOn('mac')
// CodeMirror reads the platform as it loads, so not before editorOn named it
const { EditorView } = await import('@codemirror/view')
type Note = Awaited<ReturnType<typeof note>>

const linesOf = (count: number) => [...Array.from({ length: count - 1 }, (_, i) => (i % 5 === 0 ? `## Title ${i}` : i % 5 === 2 ? '' : `some **bold** words ${i}`)), 'the end'].join('\n')
const span = ({ view: { state: { selection: { main } } } }: Note) => [main.from, main.to]

// What a copy or a cut of the page carries
async function carried(made: Note, type: 'copy' | 'cut'): Promise<string> {
  const data = new Map<string, string>()
  await made.tell(type, { clipboardData: { getData: (of: string) => data.get(of) ?? '', setData: (of: string, text: string) => void data.set(of, text), clearData: () => data.clear(), files: [] } })
  return data.get('text/plain') ?? ''
}

describe("the Edit menu's Select All", () => {
  it.each([20, 2000, 20_000].flatMap(lines => [[lines, 'plain'], [lines, 'marked']] as const))('takes the whole of a note of %i lines, %s, wherever the caret is, for every act after it', async (lines, how) => {
    const text = linesOf(lines)
    const marks = how === 'marked' ? pluginShaped(text.slice(0, 4000)) : []
    for (const caret of [0, Math.floor(text.length / 2), text.length]) {
      const made = await note(text, false)
      await made.answer(marks)
      await made.put(caret)
      expect(await made.pick('selectAll')).toBe(true)
      expect(span(made)).toEqual([0, text.length])
      expect(await carried(made, 'copy')).toBe(text)
      if (caret === 0) expect(await carried(made, 'cut')).toBe(text)
      else if (caret === text.length) await made.press({ key: 'Delete' })
      else await made.input('x')
      expect(made.text()).toBe(caret === 0 || caret === text.length ? '' : 'x')
    }
  })

  const TABLE = '| a | b |\n| - | - |\n| c | d |'
  it.each([['starts with', `${TABLE}\n\none`], ['ends with', `one\n\n${TABLE}`], ['is', TABLE]])('takes a note that %s a drawn table', async (_how, text) => {
    const made = await note(text, false)
    await made.pick('selectAll')
    expect(span(made)).toEqual([0, text.length])
    await made.press({ key: 'Delete' })
    expect(made.text()).toBe('')
  })

  // The composition's end puts its word in place of what is selected, so the note would go with it
  it('does nothing during a composition, and asks for none of the browser’s own', async () => {
    const made = await note('one two', false)
    await made.put(3)
    await made.compose()
    expect(await made.pick('selectAll')).toBe(true)
    expect(span(made)).toEqual([3, 3])
  })

  // The menu holds the same key and hears only one the page left
  it('is never reached by the key pressed in a note, which takes the whole of it itself', async () => {
    const made = await note(linesOf(2000), false)
    const key = new KeyboardEvent('keydown', { key: 'a', metaKey: true, bubbles: true, cancelable: true })
    made.view.contentDOM.dispatchEvent(key)
    expect(key.defaultPrevented).toBe(true)
    expect(span(made)).toEqual([0, made.text().length])
  })

  it('takes the note focus is in of two and leaves the other, and is none of theirs with focus in a box', async () => {
    const made = await note('one two', false)
    made.views.create('other', 'three')
    const views = [...document.querySelectorAll<HTMLElement>('.cm-editor')].map(each => EditorView.findFromDOM(each)!).filter(view => made.view.dom.parentElement!.parentElement!.contains(view.dom))
    const other = views.find(view => view !== made.view)!
    const spans = () => views.map(({ state: { selection: { main } } }) => [main.from, main.to])
    other.focus()
    expect(made.views.edit('selectAll')).toBe(true)
    expect(spans()).toEqual([[0, 0], [0, 5]])
    const box = document.body.appendChild(document.createElement('input'))
    other.dispatch({ selection: { anchor: 1 } })
    box.focus()
    expect(made.views.edit('selectAll')).toBe(false)
    expect(spans()).toEqual([[0, 0], [1, 1]])
    box.remove()
  })

  it('selects a note that can’t be changed', async () => {
    const made = await note('one two', false)
    made.view.dispatch({ effects: StateEffect.appendConfig.of(EditorState.readOnly.of(true)) })
    await made.pick('selectAll')
    expect(span(made)).toEqual([0, 7])
  })
})
