// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { ownEditsOnly } from '../frontend/editor/own-edits.ts'

document.body.innerHTML = '<div id="note" tabindex="0"><input id="mark"></div><div id="view" tabindex="0"><input id="field"></div><input id="other">'
const at = (id: string) => document.getElementById(id)!
ownEditsOnly(window)

// Whether the edit went on to what it was aimed at, and whether the browser may do it
function sent(aimed: string, inputType: string): { heard: boolean, done: boolean } {
  let heard = false
  at(aimed).addEventListener('beforeinput', () => { heard = true }, { once: true })
  const done = at(aimed).dispatchEvent(new InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true }))
  return { heard, done }
}

it.each([
  ['the box with focus', 'other', 'other', true],
  ['the note with focus', 'note', 'note', true],
  ['the note with focus in a mark of its own', 'mark', 'note', true],
  ['the note with focus in a box', 'other', 'note', false],
  ['a box with focus in the note', 'note', 'other', false],
  ['a box in the view that holds focus itself', 'view', 'field', false],
])('an Undo or Redo of %s', (_what, focused, aimed, goes) => {
  at(focused).focus()
  expect(document.activeElement).toBe(at(focused))
  for (const type of ['historyUndo', 'historyRedo']) expect(sent(aimed, type)).toEqual({ heard: goes, done: goes })
})

it('stops an Undo with focus nowhere, and nothing but Undo and Redo', () => {
  ;(document.activeElement as HTMLElement).blur()
  expect(sent('note', 'historyUndo')).toEqual({ heard: false, done: false })
  expect(sent('note', 'insertText')).toEqual({ heard: true, done: true })
})
