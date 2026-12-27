import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { Page } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import { pluginShaped } from '../hidden-view.ts'
import { cleanup, until } from './helpers.ts'
import { caretAt, doc, read, saved, settle, started, state } from './marking.ts'

// EP-19.30: Backspace at the start of a quoted line took its hidden > while the line stayed in the quote. It takes the
// line out of the quote on screen, the one time a key takes text a plugin hid

afterEach(cleanup)

const quoted = (editor: Page) => editor.locator('.editor:not([hidden]) .cm-hetu-line-quote').allInnerTexts()

async function marked(text: string) {
  const { editor, dataDir, folder, plugin } = await started(text, { marks: read })
  const marks = await plugin('marks')
  const answer = async () => {
    expect(await marks.marks(pluginShaped(await doc(editor)))).toBe(null)
    await settle(editor)
  }
  await answer()
  return { editor, dataDir, folder, answer }
}

describe('Backspace at the start of a quoted line', () => {
  it('draws the line outside the quote, is one undo step and is saved so, named for the plugin that hid the >', async () => {
    const text = '> one\n> two\n> three'
    const { editor, dataDir, folder, answer } = await marked(text)
    expect(await quoted(editor)).toEqual(['one', 'two', 'three'])
    await caretAt(editor, 8)
    await editor.keyboard.press('Backspace')
    await settle(editor)
    await answer()
    expect(await state(editor)).toEqual({ doc: '> one\n\ntwo\n> three', anchor: 7, head: 7 })
    expect(await quoted(editor)).toEqual(['one', 'three'])
    await editor.keyboard.press('ControlOrMeta+z')
    await settle(editor)
    await answer()
    expect(await state(editor)).toEqual({ doc: text, anchor: 8, head: 8 })
    expect(await quoted(editor)).toEqual(['one', 'two', 'three'])
    await editor.keyboard.press('Backspace')
    await settle(editor)
    expect(await saved(editor, dataDir, 1)).toEqual(['marks'])
    await until(async () => await readFile(path.join(folder, 'a.md'), 'utf8') === '> one\n\ntwo\n> three', 'the note on disk')
  })

  it('takes a nested quote\'s line out of both and changes nothing in a code block', async () => {
    const { editor, answer } = await marked('> > one\n> > two\n\n> ```\n> code\n> more\n> ```')
    await caretAt(editor, 12)
    await editor.keyboard.press('Backspace')
    await settle(editor)
    await answer()
    const left = '> > one\n\ntwo\n\n> ```\n> code\n> more\n> ```'
    expect(await doc(editor)).toBe(left)
    expect(await quoted(editor)).not.toContain('two')
    await caretAt(editor, left.indexOf('more'))
    await editor.keyboard.press('Backspace')
    await settle(editor)
    expect(await doc(editor)).toBe(left)
  })
})
