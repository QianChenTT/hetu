// @vitest-environment happy-dom
import { ensureSyntaxTree } from '@codemirror/language'
import { EditorState, StateField } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView } from '@codemirror/view'
import { afterEach, describe, expect, it } from 'vitest'
import type { Mark } from '../api/editor.ts'
import { pluginMarks, setMarks } from '../frontend/editor/editor.ts'
import { hiddenRules, hiddenText } from '../frontend/editor/hidden-rules.ts'
import { markdownSupport } from '../frontend/editor/markdown.ts'

// The caret comes to rest whatever a plugin hides. The drawer moves it off hidden text once an update is done, in a
// microtask, and what is hidden may turn on where the caret is: a table drawn over its text shows the text with the caret
// at it, and every mark in it again. Marks that send the caret on from each place it is sent to would then keep the page
// from ever drawing or taking a key again

const open: EditorView[] = []
afterEach(() => {
  for (const view of open.splice(0)) view.destroy()
})
const turn = () => new Promise(resolve => setTimeout(resolve))

// A view that counts its updates and drops those past a bound, or a caret that never rests would never end the test
const BOUND = 200
function viewOf(text: string, extensions: readonly unknown[]) {
  const count = { updates: 0 }
  const state = EditorState.create({ doc: text, selection: { anchor: text.length }, extensions: [markdownSupport(), hiddenRules, ...extensions as []] })
  ensureSyntaxTree(state, text.length)
  const view: EditorView = new EditorView({ parent: document.body, state, dispatch: tr => { if (++count.updates <= BOUND) view.update([tr]) } })
  open.push(view)
  return { view, count }
}

const TABLE = '| a |\n|---|\n| b |'
const FROM = 5
const TO = FROM + TABLE.length
const TEXT = `top\n\n${TABLE}\n\nxyz words\n\nend`
// The table drawn, its whole text hidden and the line break after it with a few characters more
const LOOP: Mark[] = [{ kind: 'table', from: FROM, to: TO }, { kind: 'hide', from: FROM, to: TO }, { kind: 'hide', from: TO, to: TO + 5 }]

async function looping() {
  const made = viewOf(TEXT, [pluginMarks])
  made.view.dispatch({ effects: setMarks.of({ owner: 'marks', set: 's', marks: LOOP }) })
  await turn()
  made.count.updates = 0
  return made
}

describe('marks that send the caret on from each place it is sent to', () => {
  it('leave it where it was put after a few moves, at any place beside a drawn table', async () => {
    for (const at of [FROM, FROM + 1, TO, TO + 5]) {
      const { view, count } = await looping()
      view.dispatch({ selection: { anchor: at } })
      await turn()
      expect(count.updates, `caret put at ${at}`).toBeLessThan(20)
      expect([TO, TO + 5], `caret put at ${at}`).toContain(view.state.selection.main.head)
      if (at >= TO) expect(view.state.selection.main.head).toBe(at)
    }
  })

  it('stop it no sooner the next time, and a key still changes the note', async () => {
    const { view, count } = await looping()
    for (let i = 0; i < 3; i++) {
      count.updates = 0
      view.dispatch({ selection: { anchor: TO } })
      await turn()
      expect(count.updates).toBeGreaterThan(1)
      expect(count.updates).toBeLessThan(20)
    }
    count.updates = 0
    view.dispatch({ changes: { from: view.state.doc.length, insert: '!' }, selection: { anchor: view.state.doc.length + 1 } })
    await turn()
    expect(view.state.doc.toString()).toBe(`${TEXT}!`)
    expect(count.updates).toBeLessThan(20)
  })

  // The line the caret is at the start of is hidden with its line break, so it goes on to the next: no place is met twice
  // and only a count ends it before the note does
  it('that never come back to a place end too', async () => {
    const text = 'ab\n'.repeat(5000)
    const ahead = (head: number) => (head % 3 !== 0 || head + 3 > text.length ? Decoration.none : Decoration.set(Decoration.replace({}).range(head, head + 3)))
    const field = StateField.define<DecorationSet>({
      create: state => ahead(state.selection.main.head),
      update: (_value, tr) => ahead(tr.newSelection.main.head),
      provide: from => [EditorView.decorations.from(from), hiddenText.of(view => view.state.field(from))],
    })
    const { view, count } = viewOf(text, [field])
    await turn()
    count.updates = 0
    view.dispatch({ selection: { anchor: 0 } })
    await turn()
    expect(count.updates).toBeLessThan(20)
  })
})

describe('a caret that does come to rest', () => {
  it('is settled after every move, however many came before', async () => {
    const { view } = viewOf('a\n\nabcdef\n\nend', [pluginMarks])
    view.dispatch({ effects: setMarks.of({ owner: 'marks', set: 's', marks: [{ kind: 'hide', from: 5, to: 7 }] }) })
    await turn()
    for (let i = 0; i < 40; i++) {
      view.dispatch({ selection: { anchor: 6 } })
      await turn()
      expect(view.state.selection.main.head).toBe(5)
    }
  })
})
