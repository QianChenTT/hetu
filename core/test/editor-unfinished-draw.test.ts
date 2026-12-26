// @vitest-environment happy-dom
import { StateEffect } from '@codemirror/state'
import { EditorView, ViewUpdate } from '@codemirror/view'
import { afterEach, describe, expect, it } from 'vitest'
import { unfinishedDraw } from '../frontend/editor/unfinished-draw.ts'

// A draw CodeMirror gave up on is taken up again (EP-19.59). This page has no layout, so the viewport and
// height CodeMirror's measure leaves are given here. A real one is in the e2e test of many lines hidden one by one

let view: EditorView
afterEach(() => view.destroy())

function viewOf() {
  view = new EditorView({ parent: document.body, doc: 'one\ntwo', extensions: unfinishedDraw })
  let viewport = { from: 0, to: 1 }
  let height = 20
  Object.defineProperty(view, 'viewport', { get: () => viewport })
  Object.defineProperty(view, 'contentHeight', { get: () => height })
  // CodeMirror tells its plugins of the viewport it draws
  view.dispatch({})
  let updates = 0
  const update = view.update.bind(view)
  view.update = transactions => {
    if (transactions.length === 0) updates++
    update(transactions)
  }
  return {
    updates: () => updates,
    // A measure that ends with its viewport and height there, drawn only by an update after it
    measured(to: number, tall = 20) {
      viewport = { from: 0, to }
      height = tall
      const update = Object.assign(Object.create(ViewUpdate.prototype) as ViewUpdate, { view, transactions: [] })
      for (const listener of view.state.facet(EditorView.updateListener)) listener(update)
    },
  }
}

describe('what CodeMirror measured and left undrawn', () => {
  it('is drawn by one update each time, and one it drew brings none', () => {
    const page = viewOf()
    page.measured(1)
    expect(page.updates()).toBe(0)
    page.measured(2)
    expect(page.updates()).toBe(1)
    page.measured(2)
    expect(page.updates()).toBe(1)
    page.measured(3)
    expect(page.updates()).toBe(2)
  })

  it('is drawn when only the height differs', () => {
    const page = viewOf()
    page.measured(1, 40)
    expect(page.updates()).toBe(1)
    page.measured(1, 40)
    expect(page.updates()).toBe(1)
  })

  // A key's command reads the caret's place, which may measure, and then moves the caret from the state it had
  it('is drawn with the state left as it is, so a command that asked for the measure goes on from it', () => {
    const page = viewOf()
    const move = view.state.update({ selection: { anchor: 3 } })
    page.measured(2)
    expect(page.updates()).toBe(1)
    view.dispatch(move)
    expect(view.state.selection.main.head).toBe(3)
  })

  // Each read of the layout measures up to a further character, up to the last, which takes four updates
  function undrawn() {
    const page = viewOf()
    let to = 1
    view.lineBlockAtHeight = () => {
      if (to < 5) page.measured(++to)
      return view.lineBlockAt(0)
    }
    return page
  }

  function press(key: string, more: KeyboardEventInit = {}) {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more })
    // This page takes AltGr for Alt, Chromium tells them apart
    event.getModifierState = name => name === 'AltGraph' && more.modifierAltGraph === true
    view.contentDOM.dispatchEvent(event)
  }

  it.each<[string, string, KeyboardEventInit?]>([
    ...['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'].map((key): [string, string] => [key, key]),
    ['a shortcut with Ctrl', 'n', { ctrlKey: true }],
    ['a shortcut with Cmd', 'a', { metaKey: true }],
    ['an arrow with Shift', 'ArrowDown', { shiftKey: true }],
    ['an arrow with Option', 'ArrowRight', { altKey: true }],
    ['an arrow with AltGr', 'ArrowRight', { modifierAltGraph: true }],
  ])('is all drawn before a key that may read where lines are: %s', (_what, key, more) => {
    const page = undrawn()
    press(key, more)
    expect(page.updates()).toBe(4)
  })

  it.each<[string, string, KeyboardEventInit?]>([
    ['a letter', 'a'],
    ['a capital', 'A', { shiftKey: true }],
    ['a character typed with Option', 'ß', { altKey: true }],
    ['a character typed with AltGr', '@', { modifierAltGraph: true }],
    ['Shift alone', 'Shift', { shiftKey: true }],
    ['Ctrl alone', 'Control', { ctrlKey: true }],
    ['Alt alone', 'Alt', { altKey: true }],
    ['Cmd alone', 'Meta', { metaKey: true }],
    ['AltGr alone', 'AltGraph', { modifierAltGraph: true }],
    ['Caps Lock', 'CapsLock'],
    ['a dead key', 'Dead'],
    ['a dead key with Option', 'Dead', { altKey: true }],
    ["an IME's first key", 'Process'],
    ['a key while composing', 'ArrowLeft', { isComposing: true }],
  ])('keeps no key waiting that only types or is held for another: %s', (_what, key, more) => {
    const page = undrawn()
    press(key, more)
    expect(page.updates()).toBe(0)
  })

  it('is all drawn before a press of the mouse finds its place', () => {
    const page = undrawn()
    view.contentDOM.dispatchEvent(new MouseEvent('mousedown', { button: 2, bubbles: true, cancelable: true }))
    expect(page.updates()).toBe(4)
  })

  it.each([
    ['the note changes', { changes: { from: 0, insert: 'a' } }],
    ['new marks come', { effects: StateEffect.define<null>().of(null) }],
  ])('that goes back and forth is left there, until %s', (_what, spec) => {
    const page = viewOf()
    // Each update brings the next measure, and no update no more of them
    const swings = (first: number, other: number) => {
      const before = page.updates()
      for (let turn = 0, last = -1; turn < 100 && page.updates() !== last; turn++) {
        last = page.updates()
        page.measured(turn % 2 === 0 ? first : other)
      }
      return page.updates() - before
    }
    expect(swings(2, 3)).toBe(2)
    view.dispatch(spec)
    expect(swings(3, 2)).toBe(2)
  })

  it('is drawn again after a measure that ended with its own drawn', () => {
    const page = viewOf()
    page.measured(2)
    page.measured(2)
    page.measured(3)
    page.measured(2)
    expect(page.updates()).toBe(3)
  })
})
