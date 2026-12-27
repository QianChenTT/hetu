// @vitest-environment happy-dom
import { EditorSelection } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { editorOn, pluginShaped } from './hidden-view.ts'

// Shift with ArrowUp or ArrowDown there and back came to other characters: the drawer trims each selection beside hidden text
// and made the trimmed one without the column the moves began in (EP-19.97). This page has no layout, so the move itself is
// made here as CodeMirror leaves it. The e2e tests press the keys

const { note } = await editorOn('mac')
const TEXT = 'above it\n**bold** one\n## Title\nbelow it'
const COLUMN = 40

// What the drawer left of a move up or down from one place to another
async function moved(from: number, to: number, extend: boolean) {
  const made = await note(TEXT, false)
  await made.answer(pluginShaped(TEXT))
  await made.put(from)
  const range = extend ? EditorSelection.range(from, to, COLUMN, undefined, 1) : EditorSelection.cursor(to, 1, undefined, COLUMN)
  made.view.dispatch({ selection: EditorSelection.create([range]), userEvent: 'select' })
  await Promise.resolve()
  return made.view.state.selection.main
}

describe('a move up or down whose selection or caret the drawer brings elsewhere', () => {
  it('keeps the column it began in and the side it came to with a selection trimmed', async () => {
    // From inside the hidden ** the selection starts at the word
    const main = await moved(11, 27, true)
    expect([main.anchor, main.head]).not.toEqual([11, 27])
    expect(main).toMatchObject({ goalColumn: COLUMN, assoc: 1 })
  })

  it('keeps them with a caret brought out of hidden text', async () => {
    const main = await moved(3, TEXT.indexOf('##'), false)
    expect(main).toMatchObject({ head: TEXT.indexOf('Title'), goalColumn: COLUMN, assoc: 1 })
  })

  it('has none after a key that goes sideways', async () => {
    const made = await note(TEXT, false)
    await made.answer(pluginShaped(TEXT))
    await made.put(TEXT.indexOf('Title') + 1)
    await made.press({ key: 'ArrowLeft', shiftKey: true })
    expect(made.view.state.selection.main.goalColumn).toBeUndefined()
  })
})
