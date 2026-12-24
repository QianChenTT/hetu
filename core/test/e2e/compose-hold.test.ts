import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Page, Worker } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import { HELD_MS } from '../../frontend/editor/compose-hold.ts'
import { DRAWN } from '../waits.ts'
import { cleanup, drivenApp, editorPage, launch, records, setUp, temp, tick, until, workersPage } from './helpers.ts'
import { caretAt, commit, compose, doc, edits, saved, settle, started, type View } from './marking.ts'
import { appWithPage } from './test-page.ts'

// EP-19.14 (C11): a plugin's edit sent while the human composes with an input method waits for the composition to end,
// then lands beside the composed text, which stays whole

afterEach(cleanup)

// Whether the note shown composes, as CodeMirror says
const composing = (editor: Page) => editor.evaluate(() => {
  const content = document.querySelector('.editor:not([hidden]) .cm-content') as unknown as { cmTile: { root: { view: View } } }
  return content.cmTile.root.view.composing
})

type Editing = {
  ctx: { editor: Record<string, (...args: unknown[]) => Promise<unknown>> }
  sent?: Promise<unknown>
}

describe('an edit while the human composes', () => {
  it('lands after the composition, the composed text whole', async () => {
    const { app, editor } = await started('hello world', { footnotes: edits })
    const host = await workersPage(app, 'footnotes')
    await until(() => host.workers().length === 1)
    const worker = host.workers()[0] as Worker
    await until(async () => (await worker.evaluate(() => (globalThis as unknown as Editing).ctx.editor.instances!() as Promise<unknown[]>)).length === 1)
    await caretAt(editor, 5)
    await compose(app, 'ni')
    await settle(editor)
    expect(await doc(editor)).toBe('helloni world')
    // The plugin reads the note mid-composition and edits its end, the answer kept for later
    await worker.evaluate(async () => {
      const scope = globalThis as unknown as Editing
      const [note] = await scope.ctx.editor.instances!() as { instance: string }[]
      const { text, version } = await scope.ctx.editor.read!(note!.instance) as { text: string, version: number }
      scope.sent = scope.ctx.editor.edit!(note!.instance, version, [text.length, [0, '!']]).then(
        result => ({ ok: true, result }),
        (err: { code?: string }) => ({ ok: false, code: err.code ?? 'failed' }),
      )
    })
    await settle(editor)
    await settle(editor)
    expect(await doc(editor)).toBe('helloni world')
    expect(await composing(editor)).toBe(true)
    await commit(app, '你好')
    const answer = await worker.evaluate(() => (globalThis as unknown as Editing).sent)
    await settle(editor)
    expect(answer).toMatchObject({ ok: true })
    expect(await composing(editor)).toBe(false)
    expect(await doc(editor)).toBe('hello你好 world!')
  })
})

// EP-19.14.2: a save from outside a clean note waits as a plugin's edit does, through the page's hook at the composition's
// end, then the note takes the newest text
describe('a save from outside while the human composes', () => {
  it('leaves the composed text until the composition ends, then takes the saved text', async () => {
    const { app, editor, dataDir, folder } = await started('hello world', {})
    await caretAt(editor, 5)
    await compose(app, 'ni')
    await settle(editor)
    // The window's own save leaves the buffer clean mid-composition
    await saved(editor, dataDir, 1)
    expect(await composing(editor)).toBe(true)
    const reads = async () => (await records(dataDir)).filter(each => each.event === 'audit.call' && each.action === 'luoshu.read').length
    const before = await reads()
    await writeFile(path.join(folder, 'a.md'), 'from outside')
    await until(async () => (await reads()) > before)
    await settle(editor)
    await settle(editor)
    expect(await doc(editor)).toBe('helloni world')
    expect(await composing(editor)).toBe(true)
    // The same text committed changes nothing, so the buffer stays clean for the replace
    await commit(app, 'ni')
    await until(async () => (await doc(editor)) === 'from outside')
    expect(await composing(editor)).toBe(false)
  })

  // EP-19.14.3: once the notice is told the human's button decides. Its click ends the composition, which must not replace
  // the text Keep mine kept
  it('keeps the composed text when Keep mine is pressed on the notice told past the hold', async () => {
    const { app, editor, dataDir, folder } = await started('hello world', {})
    await caretAt(editor, 5)
    await compose(app, 'ni')
    await settle(editor)
    await saved(editor, dataDir, 1)
    await writeFile(path.join(folder, 'a.md'), 'from outside')
    const keepMine = editor.locator('#note-bar').getByRole('button', { name: 'Keep mine' })
    await until(() => keepMine.isVisible(), HELD_MS + DRAWN)
    const words = await editor.locator('#note-text').innerText()
    expect(await composing(editor)).toBe(true)
    await keepMine.click()
    await until(async () => !(await editor.locator('#note-bar').isVisible()))
    await settle(editor)
    // Nothing marks a replace that does not come, so 300 ms is given for a late one before the text is read again
    await tick(300)
    expect(await composing(editor)).toBe(false)
    expect(await doc(editor)).toBe('helloni world')
    expect(words).toBe('This note changed outside hetu while you were typing. Reload takes the new text, Keep mine keeps yours')
  })

  // As an editor keeps a file changed on disk: the text Keep mine kept is unsaved, so a later outside save keeps it too
  it('marks the kept text unsaved, so a later outside save keeps it and tells', async () => {
    const { app, editor, dataDir, folder } = await started('hello world', {})
    await caretAt(editor, 5)
    await compose(app, 'ni')
    await settle(editor)
    await saved(editor, dataDir, 1)
    await writeFile(path.join(folder, 'a.md'), 'from outside')
    const keepMine = editor.locator('#note-bar').getByRole('button', { name: 'Keep mine' })
    await until(() => keepMine.isVisible(), HELD_MS + DRAWN)
    await keepMine.click()
    await until(async () => (await editor.locator('#title').innerText()) === 'a.md (unsaved)')
    await writeFile(path.join(folder, 'a.md'), 'from outside, newer')
    await until(async () => (await editor.locator('#note-text').innerText()).includes('while it has unsaved text'))
    await settle(editor)
    expect(await doc(editor)).toBe('helloni world')
  })

  // The save is refused over the changed file, whose notice says the text is kept as a draft, so a Reload after it must
  // offer that draft
  it('offers the composed text as a draft after Ctrl+S and Reload on the notice told past the hold', async () => {
    const { app, editor, dataDir, folder } = await started('hello world', {})
    await caretAt(editor, 5)
    await compose(app, 'ni')
    await settle(editor)
    await saved(editor, dataDir, 1)
    await writeFile(path.join(folder, 'a.md'), 'from outside')
    const bar = editor.locator('#note-bar')
    await until(() => bar.getByRole('button', { name: 'Keep mine' }).isVisible(), HELD_MS + DRAWN)
    expect(await editor.locator('#title').innerText()).toBe('a.md (unsaved)')
    await editor.keyboard.press('ControlOrMeta+s')
    await until(async () => (await editor.locator('#note-text').innerText()).includes('Your text is kept as a draft'))
    await bar.getByRole('button', { name: 'Reload' }).click()
    await until(async () => (await doc(editor)) === 'from outside')
    await bar.getByRole('button', { name: 'Restore' }).click()
    await until(async () => (await doc(editor)) === 'helloni world')
  })
})

// EP-19.21: Keep mine is the human's choice over the version the notice told, so Ctrl+S after it replaces that version
describe('Ctrl+S after Keep mine', () => {
  it('writes the typed text over the file another program saved, and is refused once it was saved again', async () => {
    const { editor, folder } = await started('hello world', {})
    const file = path.join(folder, 'a.md')
    const bar = editor.locator('#note-bar')
    const unsaved = () => until(async () => (await editor.locator('#title').innerText()) === 'a.md (unsaved)')
    await caretAt(editor, 5)
    await editor.keyboard.type(' typed')
    await unsaved()
    await writeFile(file, 'from outside')
    await bar.getByRole('button', { name: 'Keep mine' }).click()
    await until(async () => !(await bar.isVisible()))
    await editor.keyboard.press('ControlOrMeta+s')
    await until(async () => (await readFile(file, 'utf8')) === 'hello typed world')
    await until(async () => (await editor.locator('#title').innerText()) === 'a.md')
    expect(await bar.isVisible()).toBe(false)
    // The choice was for that version alone
    await editor.keyboard.type('!')
    await unsaved()
    await writeFile(file, 'from outside, newer')
    await until(() => bar.getByRole('button', { name: 'Keep mine' }).isVisible())
    await editor.keyboard.press('ControlOrMeta+s')
    await until(async () => (await editor.locator('#note-text').innerText()).includes('Your text is kept as a draft'))
    expect(await readFile(file, 'utf8')).toBe('from outside, newer')
  })

  it('writes the text kept from the notice a composition held', async () => {
    const { app, editor, dataDir, folder } = await started('hello world', {})
    const file = path.join(folder, 'a.md')
    await caretAt(editor, 5)
    await compose(app, 'ni')
    await settle(editor)
    await saved(editor, dataDir, 1)
    await writeFile(file, 'from outside')
    const keepMine = editor.locator('#note-bar').getByRole('button', { name: 'Keep mine' })
    await until(() => keepMine.isVisible(), HELD_MS + DRAWN)
    await keepMine.click()
    await until(async () => !(await editor.locator('#note-bar').isVisible()))
    await editor.keyboard.press('ControlOrMeta+s')
    await until(async () => (await readFile(file, 'utf8')) === 'helloni world')
    expect(await doc(editor)).toBe('helloni world')
  })
})

// The views' side alone, on an editor of the test page's own whose hooks it records: whether a note composes, and the
// drawer told to let a note's held edits go at a composition's end and when its view goes
describe.skipIf(drivenApp !== undefined)('what the views tell the drawer of a composition', () => {
  type ComposePage = {
    open(id: string, text: string): void, composing(id: string): boolean | null, viewComposing(id: string): boolean | null, text(id: string): string | null, destroy(id: string): void, released: string[],
  }
  const on = <T>(editor: Page, run: (page: ComposePage) => T) => editor.evaluate(`(${run.toString()})(window.composePage)`) as Promise<T>

  async function opened() {
    const dataDir = await temp()
    await setUp(dataDir)
    const app = await launch(dataDir, {}, [], { app: await appWithPage(path.join(import.meta.dirname, 'compose-page.ts')) })
    const editor = await editorPage(app)
    await until(() => editor.evaluate(() => 'composePage' in window))
    await on(editor, page => page.open('t1', 'hello'))
    return { app, editor }
  }

  it('says a note composes from the composition\'s start and lets its held edits go once it ended', async () => {
    const { app, editor } = await opened()
    expect(await on(editor, page => page.composing('t1'))).toBe(false)
    expect(await on(editor, page => page.viewComposing('t1'))).toBe(false)
    await compose(app, 'ni')
    expect(await on(editor, page => page.composing('t1'))).toBe(true)
    expect(await on(editor, page => page.viewComposing('t1'))).toBe(true)
    expect(await on(editor, page => page.released)).toEqual([])
    await commit(app, '你')
    await until(async () => (await on(editor, page => page.released)).length === 1)
    expect(await on(editor, page => page.released)).toEqual(['t1'])
    expect(await on(editor, page => page.composing('t1'))).toBe(false)
    expect(await on(editor, page => page.text('t1'))).toBe('你hello')
  })

  it('lets the held edits go when the view goes mid-composition', async () => {
    const { app, editor } = await opened()
    await compose(app, 'ni')
    expect(await on(editor, page => page.composing('t1'))).toBe(true)
    await on(editor, page => page.destroy('t1'))
    expect(await on(editor, page => page.released)).toEqual(['t1'])
    expect(await on(editor, page => page.viewComposing('t1'))).toBeNull()
  })
})
