import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Page } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, drivenApp, until } from './helpers.ts'
import { caretAt, settle, started } from './marking.ts'

// EP-19.23: a save that lands ends the note's notice, but not one told since the save began that still holds. EP-19.42:
// two saves with no gap are both hetu's own, so neither leaves a notice

afterEach(cleanup)

type HeldPage = { hold(action: string): void, held(): string[], release(refused: boolean, action?: string): void, refuse(action: string, on: boolean): void, answered(): { action: string, text: string | null }[] }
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

  it('is none after two saves with a letter typed between them and no gap, the last text in the file', async () => {
    const { editor, file, bar } = await typed()
    await on(editor, page => page.hold('luoshu.write'))
    await editor.keyboard.type(' typed')
    await editor.keyboard.press('ControlOrMeta+s')
    await editor.keyboard.type('!')
    await editor.keyboard.press('ControlOrMeta+s')
    await editor.keyboard.press('ControlOrMeta+s')
    expect(await readFile(file, 'utf8')).toBe('hello')
    await on(editor, page => page.release(false))
    await until(async () => (await on(editor, page => page.answered())).filter(each => each.action === 'luoshu.write').length === 3)
    await until(async () => (await readFile(file, 'utf8')) === 'hello typed!')
    // Past the pause a draft of unsaved text is kept after, so the last save ended and a notice of it would be up
    await new Promise(resolve => setTimeout(resolve, 1500))
    expect(await bar.isVisible()).toBe(false)
    expect(await editor.locator('#title').innerText()).toBe('a.md')
  })

  it('goes with a save that landed after one refused stale, Keep mine pressed between them and text typed on', async () => {
    const { editor, file, bar } = await typed()
    await on(editor, page => page.hold('luoshu.write'))
    await on(editor, page => page.hold('storage.set'))
    await editor.keyboard.type(' typed')
    await editor.keyboard.press('ControlOrMeta+s')
    await writeFile(file, 'from outside')
    await until(() => bar.getByRole('button', { name: 'Keep mine' }).isVisible())
    await editor.keyboard.press('ControlOrMeta+s')
    await bar.getByRole('button', { name: 'Keep mine' }).click()
    await on(editor, page => page.release(false, 'luoshu.write'))
    // The second save is in the file and waits on the draft the first one keeps
    await until(async () => (await readFile(file, 'utf8')) === 'hello typed')
    await caretAt(editor, 11)
    await editor.keyboard.type('!')
    await on(editor, page => page.release(false))
    await until(async () => (await on(editor, page => page.answered())).some(each => each.action === 'storage.set' && each.text === 'hello typed!'))
    await settle(editor)
    expect(await bar.isVisible()).toBe(false)
  })

  // EP-19.46
  it('goes with a save that landed after one refused for another reason, text typed on', async () => {
    const { editor, file, bar } = await typed()
    await on(editor, page => page.hold('luoshu.write'))
    await editor.keyboard.type(' typed')
    await editor.keyboard.press('ControlOrMeta+s')
    await editor.keyboard.press('ControlOrMeta+s')
    await until(async () => (await on(editor, page => page.held())).length === 1)
    // The first is refused and the second held as it is sent
    await on(editor, page => {
      page.release(true, 'luoshu.write')
      page.hold('luoshu.write')
    })
    await until(async () => (await editor.locator('#note-text').innerText()).startsWith('hetu refused'))
    await until(async () => (await on(editor, page => page.held())).length === 1)
    await editor.keyboard.type('!')
    await on(editor, page => page.release(false))
    await until(async () => (await readFile(file, 'utf8')) === 'hello typed')
    await until(async () => (await on(editor, page => page.answered())).some(each => each.action === 'storage.set' && each.text === 'hello typed!'))
    await settle(editor)
    expect(await bar.isVisible()).toBe(false)
  })

  // EP-19.41
  it('of a save refused stale stops saying the text couldn\'t be kept once a draft of it is', async () => {
    const { editor, file, bar } = await typed()
    await on(editor, page => page.refuse('storage.set', true))
    await editor.keyboard.type(' typed')
    await writeFile(file, 'from outside')
    await until(() => bar.getByRole('button', { name: 'Keep mine' }).isVisible())
    await editor.keyboard.press('ControlOrMeta+s')
    const words = editor.locator('#note-text')
    await until(async () => (await words.innerText()).endsWith('so it wasn\'t saved. Your text couldn\'t be kept as a draft'))
    await on(editor, page => page.refuse('storage.set', false))
    await editor.keyboard.type('!')
    await until(async () => (await words.innerText()).endsWith('so it wasn\'t saved. Your text is kept as a draft'))
    expect(await on(editor, page => page.answered())).toContainEqual({ action: 'storage.set', text: 'hello typed!' })
    expect(await readFile(file, 'utf8')).toBe('from outside')
  })

  it('of an outside change keeps Reload and Keep mine once a draft is refused, and stops saying so once one is kept', async () => {
    const { editor, file, bar } = await typed()
    await editor.keyboard.type(' typed')
    await writeFile(file, 'from outside')
    const keepMine = bar.getByRole('button', { name: 'Keep mine' })
    await until(() => keepMine.isVisible())
    await on(editor, page => page.refuse('storage.set', true))
    await editor.keyboard.type('!')
    const words = editor.locator('#note-text')
    await until(async () => (await words.innerText()).endsWith('while it has unsaved text. Your text couldn\'t be kept as a draft'))
    expect(await bar.getByRole('button', { name: 'Reload' }).isVisible()).toBe(true)
    await on(editor, page => page.refuse('storage.set', false))
    await editor.keyboard.type('?')
    await until(async () => (await words.innerText()).endsWith('Reload keeps your text as a draft'))
    await keepMine.click()
    await editor.keyboard.press('ControlOrMeta+s')
    await until(async () => (await readFile(file, 'utf8')) === 'hello typed!?')
  })

  // EP-19.40
  it('of an outside change stays before a draft offer not answered, which comes back with Keep mine', async () => {
    const { editor, file, bar } = await typed()
    const press = (name: string) => bar.getByRole('button', { name })
    await editor.keyboard.type(' typed')
    await writeFile(file, 'theirs')
    await until(() => press('Reload').isVisible())
    await press('Reload').click()
    await until(() => press('Restore').isVisible())
    await caretAt(editor, 6)
    await on(editor, page => page.hold('storage.get'))
    await editor.keyboard.type(' one')
    await editor.keyboard.press('ControlOrMeta+s')
    // The text is in the file and the save waits on the drafts kept for the path
    await until(async () => (await readFile(file, 'utf8')) === 'theirs one' && (await on(editor, page => page.held())).length > 0)
    await editor.keyboard.type('!')
    await writeFile(file, 'theirs again')
    await until(() => press('Keep mine').isVisible())
    await on(editor, page => page.release(false))
    await until(async () => (await on(editor, page => page.answered())).some(each => each.action === 'storage.set' && each.text === 'theirs one!'))
    await settle(editor)
    expect(await press('Keep mine').isVisible()).toBe(true)
    await press('Keep mine').click()
    await until(() => press('Restore').isVisible())
    expect(await readFile(file, 'utf8')).toBe('theirs again')
  })

  // EP-19.47
  it('of an outside change stays before the next draft offered by a Discard still under way, which comes back with Keep mine', async () => {
    const { editor, file, bar } = await typed()
    const press = (name: string) => bar.getByRole('button', { name })
    // Two texts a Reload took over, the later one offered
    for (const [typedOn, theirs] of [[' typed', 'theirs'], [' one', 'theirs again']] as const) {
      await editor.keyboard.type(typedOn)
      await writeFile(file, theirs)
      await until(() => press('Reload').isVisible())
      await press('Reload').click()
      await until(() => press('Restore').isVisible())
      await caretAt(editor, theirs.length)
    }
    await on(editor, page => page.hold('storage.get'))
    await press('Discard').click()
    await until(async () => (await on(editor, page => page.held())).length > 0)
    await caretAt(editor, 'theirs again'.length)
    await editor.keyboard.type('!')
    await writeFile(file, 'theirs last')
    await until(() => press('Keep mine').isVisible())
    await on(editor, page => page.release(false))
    // The new text's draft goes after the Discard's work on the drafts, so the Discard ended by then
    await until(async () => (await on(editor, page => page.answered())).some(each => each.action === 'storage.set' && each.text === 'theirs again!'))
    await settle(editor)
    expect(await press('Keep mine').isVisible()).toBe(true)
    await press('Keep mine').click()
    await until(() => press('Restore').isVisible())
    expect(await readFile(file, 'utf8')).toBe('theirs last')
    await editor.keyboard.press('ControlOrMeta+s')
    await until(async () => (await readFile(file, 'utf8')) === 'theirs again!')
    await press('Restore').click()
    await until(async () => (await editor.locator('.cm-content').innerText()).includes('hello typed'))
  })

  // EP-19.61
  it('answered with Reload keeps what is typed until the note is read, which Restore brings back', async () => {
    const { editor, file, bar } = await typed()
    const press = (name: string) => bar.getByRole('button', { name })
    await editor.keyboard.type(' typed')
    await writeFile(file, 'theirs')
    await until(() => press('Reload').isVisible())
    await on(editor, page => page.hold('luoshu.read'))
    await press('Reload').click()
    await until(async () => (await on(editor, page => page.held())).includes('luoshu.read'))
    await caretAt(editor, 'hello typed'.length)
    await editor.keyboard.type(' on')
    await on(editor, page => page.release(false))
    await until(() => press('Restore').isVisible())
    const text = editor.locator('.cm-content')
    expect(await text.innerText()).toBe('theirs')
    await press('Restore').click()
    await until(async () => (await text.innerText()) === 'hello typed on')
    expect(await readFile(file, 'utf8')).toBe('theirs')
  })

  // EP-19.48
  it('of a save refused stale is not told once a Reload took the file\'s text, whose draft offer stays', async () => {
    const { editor, file, bar } = await typed()
    const press = (name: string) => bar.getByRole('button', { name })
    await on(editor, page => page.hold('luoshu.write'))
    await editor.keyboard.type(' typed')
    await editor.keyboard.press('ControlOrMeta+s')
    await until(async () => (await on(editor, page => page.held())).length === 1)
    await writeFile(file, 'theirs')
    await until(() => press('Reload').isVisible())
    await press('Reload').click()
    await until(() => press('Restore').isVisible())
    await on(editor, page => page.release(false))
    await until(async () => (await on(editor, page => page.answered())).some(each => each.action === 'luoshu.write'))
    await settle(editor)
    expect(await press('Restore').isVisible()).toBe(true)
    expect(await editor.locator('#title').innerText()).toBe('a.md')
    expect(await readFile(file, 'utf8')).toBe('theirs')
    await press('Restore').click()
    await until(async () => (await editor.locator('.cm-content').innerText()) === 'hello typed')
  })
})
