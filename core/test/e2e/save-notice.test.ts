import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Page } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, drivenApp, until } from './helpers.ts'
import { caretAt, settle, started } from './marking.ts'

// EP-19.23: a save that lands ends the note's notice, but not one told since the save began that still holds

afterEach(cleanup)

type HeldPage = { hold(action: string): void, held(): string[], release(refused: boolean): void, answered(): { action: string, text: string | null }[] }
const on = <T>(editor: Page, run: (page: HeldPage) => T) => editor.evaluate(`(${run.toString()})(window.heldPage)`) as Promise<T>

describe.skipIf(drivenApp !== undefined)('the notice of a note once its save landed', () => {
  async function typed() {
    const { editor, folder } = await started('hello', {}, path.join(import.meta.dirname, 'held-page.ts'))
    const file = path.join(folder, 'a.md')
    await caretAt(editor, 5)
    return { editor, file, bar: editor.locator('#note-bar') }
  }

  it('stays when an outside save was told while the save finished', async () => {
    const { editor, file, bar } = await typed()
    await on(editor, page => page.hold('storage.delete'))
    await editor.keyboard.type(' typed')
    await editor.keyboard.press('ControlOrMeta+s')
    // The text is in the file and the save waits on its draft's delete
    await until(async () => (await on(editor, page => page.held())).length === 1)
    expect(await readFile(file, 'utf8')).toBe('hello typed')
    await editor.keyboard.type('!')
    await writeFile(file, 'from outside')
    await until(() => bar.getByRole('button', { name: 'Keep mine' }).isVisible())
    await on(editor, page => page.release(false))
    // The new text's draft goes after the save's own work on the drafts, so the save ended by then
    await until(async () => (await on(editor, page => page.answered())).some(each => each.action === 'storage.set' && each.text === 'hello typed!'))
    await settle(editor)
    expect(await bar.isVisible()).toBe(true)
    expect(await editor.locator('#note-text').innerText()).toBe('This note changed outside hetu while it has unsaved text. Reload keeps your text as a draft')
  })

  it('goes when a draft was refused while the save was on its way and nothing is unsaved', async () => {
    const { editor, file, bar } = await typed()
    await on(editor, page => page.hold('storage.set'))
    await editor.keyboard.type(' typed')
    await until(async () => (await on(editor, page => page.held())).length === 1)
    await editor.keyboard.press('ControlOrMeta+s')
    await until(async () => (await readFile(file, 'utf8')) === 'hello typed')
    await on(editor, page => page.release(true))
    // The draft's delete comes after its refusal was told
    await until(async () => (await on(editor, page => page.answered())).some(each => each.action === 'storage.delete'))
    await until(async () => !(await bar.isVisible()))
  })
})
