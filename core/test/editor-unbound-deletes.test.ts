// @vitest-environment happy-dom
import { EditorSelection, EditorState, StateEffect } from '@codemirror/state'
import { describe, expect, it, vi } from 'vitest'
import type { Mark } from '../api/editor.ts'
import { editorOn } from './hidden-view.ts'

// The deletes of the Mac's keys that no binding has, such as Shift+Delete and Ctrl+Backspace (EP-19.98). The browser says
// what it is about to do, and beside hidden text the rules do it in its place. Marks as the hidden-marks plugin sends them

const { note } = await editorOn('mac')
// After the platform is set, which CodeMirror reads as it loads
const { linesOf } = await import('../frontend/editor/unbound-deletes.ts')

const strong = (from: number, to: number, group: string): Mark[] => [
  { kind: 'mark', from, to, style: 'strong' }, { kind: 'hide', from, to: from + 2, group, edge: 'open' }, { kind: 'hide', from: to - 2, to, group, edge: 'close' },
]
const TITLE = ['Title\n===\ncd', [{ kind: 'line', from: 0, style: 'h1', group: 'g1' }, { kind: 'hide', from: 6, to: 9, group: 'g1', edge: 'close' }]] as const
const RULE = ['ab\n***\ncd', [{ kind: 'hide', from: 3, to: 6, group: 'g1' }, { kind: 'line', from: 3, style: 'rule', group: 'g1' }]] as const
const QUOTE = ['up\n> ab', [{ kind: 'hide', from: 3, to: 5, group: 'g1', edge: 'open' }, { kind: 'line', from: 3, style: 'quote', group: 'g1' }]] as const
const BOLD = ['x **ab** cd', strong(2, 8, 'g1')] as const
const BULLET = ['up\n- ab', [{ kind: 'widget', from: 3, to: 4, text: '•', group: 'g1' }]] as const
const FAR = ['up\nab **cd**', strong(6, 12, 'g1')] as const
const TABLE = ['ab\n\n| a |\n|---|\n| 1 |\n\ncd', [{ kind: 'table', from: 4, to: 21 }]] as const
const PLAIN = ['one two\n\nthree', []] as const
type Marked = readonly [string, readonly Mark[]]

async function at([text, marks]: Marked, anchor: number, head = anchor) {
  const it = await note(text, false)
  await it.answer([...marks])
  await it.range(anchor, head)
  return it
}

// The text after the browser said so, null where it is left to do it
async function told(marked: Marked, inputType: string, anchor: number, head = anchor) {
  const it = await at(marked, anchor, head)
  return await it.tell('beforeinput', { inputType, data: null }) ? null : it.text()
}

describe('a delete of the browser at a caret beside hidden text', () => {
  it.each([
    ['deleteContentForward', TITLE, 5, TITLE[0]],
    ['deleteContentBackward', TITLE, 10, TITLE[0]],
    ['deleteWordForward', TITLE, 5, TITLE[0]],
    ['deleteWordBackward', TITLE, 10, TITLE[0]],
    ['deleteSoftLineBackward', TITLE, 10, TITLE[0]],
    ['deleteContentForward', RULE, 2, RULE[0]],
    ['deleteHardLineBackward', RULE, 7, RULE[0]],
    ['deleteContentBackward', QUOTE, 6, 'up\n> b'],
    ['deleteWordBackward', QUOTE, 7, 'up\n> '],
    ['deleteContentBackward', BOLD, 9, 'x **ab**cd'],
    ['deleteContentForward', BOLD, 1, 'x**ab** cd'],
    ['deleteWordForward', BOLD, 5, 'x **a** cd'],
    ['deleteWordBackward', BOLD, 9, 'x **ab**cd'],
    ['deleteSoftLineBackward', BOLD, 5, '**b** cd'],
    ['deleteSoftLineForward', BOLD, 5, 'x **a**'],
    ['deleteHardLineBackward', BOLD, 5, '**b** cd'],
    ['deleteHardLineForward', BOLD, 5, 'x **a**'],
  ] as const)('takes only what is seen: %s', async (inputType, marked, caret, after) => {
    expect(await told(marked, inputType, caret)).toBe(after)
  })

  // The browser makes one line of the two and loses what is hidden anywhere in it
  it.each([
    ['hidden text further on', 'deleteContentForward', FAR, 2, 'upab **cd**'],
    ['hidden text further on, from below', 'deleteContentBackward', FAR, 3, 'upab **cd**'],
    ['a bullet, whose sign would become text', 'deleteWordForward', BULLET, 2, 'up- ab'],
  ] as const)('joins a line to one with %s', async (_what, inputType, marked, caret, after) => {
    expect(await told(marked, inputType, caret)).toBe(after)
  })

  // The end of a wrapped line's row is the start of the next one's too, and the caret's side says which row it is on. This
  // page has no rows, so the view is asked in its place
  it("takes the row the caret is on, where that ends at the next one's start", async () => {
    const rowStart = async (assoc: number) => {
      const it = await at(BOLD, 9)
      it.view.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(9, assoc)]) })
      vi.spyOn(it.view, 'moveToLineBoundary').mockImplementation(range => EditorSelection.cursor(range.assoc < 0 ? 0 : 9))
      await it.tell('beforeinput', { inputType: 'deleteSoftLineBackward', data: null })
      return it.text()
    }
    expect(await rowStart(-1)).toBe('****cd')
    // At its row's start the key takes the character before, as CodeMirror's does
    expect(await rowStart(1)).toBe('x **ab**cd')
  })

  it('is told beside text selected elsewhere on the page', async () => {
    const it = await at(BOLD, 9)
    const other = document.body.appendChild(document.createElement('p'))
    other.textContent = 'elsewhere'
    getSelection()!.setBaseAndExtent(other.firstChild!, 0, other.firstChild!, 4)
    expect(await it.tell('beforeinput', { inputType: 'deleteContentBackward', data: null })).toBe(false)
    other.remove()
    getSelection()!.removeAllRanges()
  })

  it.each([
    ['deleteContentForward', 3, 'ab\n| a |\n|---|\n| 1 |\n\ncd'],
    ['deleteContentBackward', 22, 'ab\n\n| a |\n|---|\n| 1 |\ncd'],
    ['deleteWordBackward', 22, 'ab\n\n| a |\n|---|\n| 1 |\ncd'],
  ] as const)('takes no drawn table beside the caret whole: %s', async (inputType, caret, after) => {
    expect(await told(TABLE, inputType, caret)).toBe(after)
  })

  it("does nothing at the note's edge, where the browser would clear a note with nothing seen", async () => {
    const unseen = ['\n> ', [{ kind: 'hide', from: 1, to: 3, group: 'g1', edge: 'open' }]] as const
    expect(await told(unseen, 'deleteContentBackward', 0)).toBe(unseen[0])
    expect(await told(unseen, 'deleteContentForward', 3)).toBe(unseen[0])
  })

  it('takes of a selection what the Delete key does, by every kind', async () => {
    for (const [marked, from, to] of [[TITLE, 3, 6], [RULE, 1, 8], [QUOTE, 5, 7], [BOLD, 1, 5]] as const) {
      const byKey = await at(marked, from, to)
      await byKey.press({ key: 'Delete' })
      for (const inputType of ['deleteContentBackward', 'deleteWordForward', 'deleteSoftLineBackward', 'deleteHardLineForward']) {
        expect(await told(marked, inputType, from, to), inputType).toBe(byKey.text())
      }
    }
  })
})

describe('a delete left to the browser', () => {
  const KINDS = ['deleteContentBackward', 'deleteContentForward', 'deleteWordBackward', 'deleteWordForward', 'deleteSoftLineBackward', 'deleteHardLineForward']

  it.each(KINDS)('in a plain note: %s', async inputType => {
    expect(await told(PLAIN, inputType, 5)).toBeNull()
  })

  it.each(KINDS)('in a composition and in a note that is read-only: %s', async inputType => {
    const composing = await at(BOLD, 5)
    await composing.compose()
    expect(await composing.tell('beforeinput', { inputType, data: null })).toBe(true)
    const readOnly = await at(BOLD, 5)
    readOnly.view.dispatch({ effects: StateEffect.appendConfig.of(EditorState.readOnly.of(true)) })
    expect(await readOnly.tell('beforeinput', { inputType, data: null })).toBe(true)
  })

  it('of text an input method selected itself, away from the caret', async () => {
    const it = await at(BOLD, 9)
    const seen = it.view.domAtPos(0)
    getSelection()!.setBaseAndExtent(seen.node, 0, it.view.domAtPos(5).node, 1)
    expect(await it.tell('beforeinput', { inputType: 'deleteContentBackward', data: null })).toBe(true)
  })

  it('of a kind that is no delete at the caret', async () => {
    expect(await told(BOLD, 'deleteByCut', 5)).toBeNull()
    expect(await told(BOLD, 'insertText', 5)).toBeNull()
  })
})

describe('the lines a delete may change', () => {
  const lines = async (text: string, caret: number, forward: boolean, reach: 'char' | 'word') => {
    const { view } = await at([text, []], caret)
    const found = linesOf(view.state, { forward, reach })
    return found === null ? null : text.slice(found.from, found.to)
  }

  it('are its own and the next, for a word those up to the next one', async () => {
    const text = 'a\nb\n\n...\nc\nd'
    expect(await lines(text, 3, true, 'char')).toBe('b\n')
    expect(await lines(text, 3, true, 'word')).toBe('b\n\n...\nc')
    expect(await lines(text, 9, false, 'word')).toBe('b\n\n...\nc')
    expect(await lines(text, 9, true, 'word')).toBe('c')
    expect(await lines(text, 0, false, 'word')).toBeNull()
  })
})
