import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { Page, Worker } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import { addPlugin, builtWorker, cleanup, dataWithNotes, drivenApp, exited, noteTab, noteTabTexts, openByHand, pluginWorker, ready, repo, until, visibleWindows, writeOpener } from './helpers.ts'
import { caretAt, compose, started as withPage } from './marking.ts'

afterEach(cleanup)

const sdk = path.join(repo, 'core', 'sdk', 'index.ts').split(path.sep).join('/')
// Records each note it hears opened and closed
const listener = `
import { definePlugin } from '${sdk}'
export default definePlugin({
  start(ctx) {
    const heard: { topic: string, instance: string }[] = []
    Object.assign(globalThis, { heard })
    ctx.editor.on('opened', event => heard.push(event))
    ctx.editor.on('closed', event => heard.push(event))
  },
})
`
// A port to the editor comes with a ui item
const reads = [{ type: 'luoshu.read' as const, paths: ['**'] }, { type: 'ui.command' as const }]

async function started(notes: Record<string, string>) {
  const { dataDir, folder } = await dataWithNotes(notes)
  await writeOpener(dataDir)
  await addPlugin(dataDir, 'listener', { capabilities: reads }, { 'worker.js': await builtWorker(listener) }, { granted: reads })
  const { app, editor } = await ready(dataDir, ['listener'])
  return { app, editor, dataDir, folder }
}

const heard = (worker: Worker) => worker.evaluate(() => (globalThis as unknown as { heard: { topic: string, instance: string }[] }).heard)
const title = (editor: Page) => editor.locator('#title').innerText()
const shown = (editor: Page) => editor.locator('.editor:not([hidden]) .cm-content')
const row = (editor: Page) => editor.locator('#note-bar')
const closeOf = (editor: Page, name: string) => noteTab(editor, name).locator('.tab-close')
const focusedNote = (editor: Page) => editor.evaluate(() => document.activeElement?.closest('.editor')?.hasAttribute('data-hetu-current') ?? false)

describe('a note\'s tab', () => {
  it('closes at a click on its close, the note beside it shown with focus and a plugin told once', async () => {
    const { app, editor } = await started({ 'a.md': 'alpha', 'b.md': 'beta' })
    const worker = await pluginWorker(app, 'listener')
    await openByHand(editor, 'a.md')
    await openByHand(editor, 'b.md')
    await until(async () => (await heard(worker)).length === 2)
    const b = await noteTab(editor, 'b.md').getAttribute('data-hetu-tab')
    // A click a script makes closes nothing
    await closeOf(editor, 'b.md').evaluate(close => (close as HTMLElement).click())
    await closeOf(editor, 'b.md').click()
    await until(async () => (await title(editor)) === 'a.md')
    await until(async () => (await noteTabTexts(editor)).join() === 'a.md')
    expect(await shown(editor).innerText()).toBe('alpha')
    expect(await focusedNote(editor)).toBe(true)
    expect(await row(editor).isVisible()).toBe(false)
    await until(async () => (await heard(worker)).some(event => event.topic === 'editor.closed'))
    expect((await heard(worker)).filter(event => event.topic === 'editor.closed')).toEqual([expect.objectContaining({ instance: b })])
    // It opens again as another instance
    await openByHand(editor, 'b.md')
    expect(await shown(editor).innerText()).toBe('beta')
  })

  it('that isn\'t the current one closes under the pointer or by Delete, the note in front left as it is', async () => {
    const { editor } = await started({ 'a.md': 'alpha', 'b.md': 'beta', 'c.md': 'gamma' })
    for (const name of ['a.md', 'b.md', 'c.md']) await openByHand(editor, name)
    expect(await closeOf(editor, 'a.md').isVisible()).toBe(false)
    await noteTab(editor, 'a.md').hover()
    await closeOf(editor, 'a.md').click()
    await until(async () => (await noteTabTexts(editor)).join() === 'b.md,c.md')
    expect(await title(editor)).toBe('c.md')
    expect(await focusedNote(editor)).toBe(true)
    await noteTab(editor, 'b.md').focus()
    await editor.keyboard.press('Delete')
    await until(async () => (await noteTabTexts(editor)).join() === 'c.md')
    expect(await title(editor)).toBe('c.md')
  })

  it('closes with its unsaved text a draft at Ctrl+W, which Reopen gives back and a save then writes', async () => {
    const { editor, folder } = await started({ 'a.md': 'alpha', 'b.md': 'beta' })
    await openByHand(editor, 'a.md')
    await openByHand(editor, 'b.md')
    await editor.keyboard.type('typed ')
    await editor.keyboard.press('ControlOrMeta+w')
    await until(async () => (await title(editor)) === 'a.md')
    expect(await row(editor).innerText()).toMatch(/^Reopen\s*b closed, its text is a draft$/)
    expect(await readFile(path.join(folder, 'b.md'), 'utf8')).toBe('beta')
    // The next key is the note's now in front
    expect(await focusedNote(editor)).toBe(true)
    await row(editor).getByRole('button', { name: 'Reopen' }).click()
    await until(async () => (await title(editor)) === 'b.md (unsaved)')
    expect(await shown(editor).innerText()).toBe('typed beta')
    await until(async () => !await row(editor).isVisible())
    await editor.keyboard.press('ControlOrMeta+s')
    await until(async () => (await readFile(path.join(folder, 'b.md'), 'utf8')) === 'typed beta')
  })

  it('is the last to close and the window stays, at one more Ctrl+W too', async () => {
    const { app, editor } = await started({ 'a.md': 'alpha' })
    await openByHand(editor, 'a.md')
    await editor.keyboard.type('typed ')
    await editor.keyboard.press('ControlOrMeta+w')
    await until(async () => (await title(editor)) === 'No note open')
    // Laid with the next frame, after the title
    await until(() => editor.locator('#empty').isVisible())
    expect(await row(editor).innerText()).toContain('a closed, its text is a draft')
    await editor.keyboard.press('ControlOrMeta+w')
    await openByHand(editor, 'a.md')
    expect(await visibleWindows(app)).toContain('hetu://editor/')
    // No item of the app's menu closes a window, which macOS would otherwise do at Cmd+W
    const closes = await app.evaluate(({ Menu }) => {
      const all = (items: Electron.MenuItem[]): Electron.MenuItem[] => items.flatMap(item => [item, ...all(item.submenu?.items ?? [])])
      return all(Menu.getApplicationMenu()?.items ?? []).filter(item => item.role?.toLowerCase() === 'close' || /\+W$/i.test(item.accelerator ?? '')).length
    })
    expect(closes).toBe(0)
  })

  it('closed as hetu quits leaves its text to the next start', async () => {
    const { app, editor, dataDir, folder } = await started({ 'a.md': 'alpha' })
    await openByHand(editor, 'a.md')
    await editor.keyboard.type('typed ')
    const done = exited(app)
    await editor.keyboard.press('ControlOrMeta+w')
    await editor.keyboard.press('ControlOrMeta+q')
    expect(await done).toBe(0)
    if (await readFile(path.join(folder, 'a.md'), 'utf8') === 'typed alpha') return
    const { editor: next } = await ready(dataDir, ['listener'])
    await until(async () => (await row(next).innerText()).includes('A draft of this note'))
    await row(next).getByRole('button', { name: 'Restore' }).click()
    await until(async () => (await shown(next).innerText()) === 'typed alpha')
  })
})

describe('a composition open as its tab closes', () => {
  it('leaves its letters so far in the draft, given back by Reopen, and nothing in the note shown after', async () => {
    const { app, editor } = await started({ 'a.md': 'alpha', 'b.md': 'beta' })
    await openByHand(editor, 'a.md')
    await openByHand(editor, 'b.md')
    await caretAt(editor, 0)
    await compose(app, 'ni')
    await until(async () => (await shown(editor).innerText()) === 'nibeta')
    await closeOf(editor, 'b.md').click()
    await until(async () => (await title(editor)) === 'a.md')
    expect(await shown(editor).innerText()).toBe('alpha')
    await row(editor).getByRole('button', { name: 'Reopen' }).click()
    await until(async () => (await title(editor)) === 'b.md (unsaved)')
    expect(await shown(editor).innerText()).toBe('nibeta')
  })
})

describe('a key still held as it closes a tab', () => {
  it.each(['ControlOrMeta+w', 'Delete', ...process.platform === 'darwin' ? ['Backspace'] : []])('%s closes that one alone and nothing of it reaches the note shown after', async key => {
    const { editor } = await started({ 'a.md': 'alpha', 'b.md': 'beta', 'c.md': 'gamma' })
    for (const name of ['a.md', 'b.md', 'c.md']) await openByHand(editor, name)
    const [mod, letter] = key.includes('+') ? key.split('+') as [string, string] : [null, key]
    if (mod === null) await noteTab(editor, 'c.md').focus()
    else await editor.keyboard.down(mod)
    await editor.keyboard.down(letter)
    await until(async () => (await noteTabTexts(editor)).join() === 'a.md,b.md')
    // Each down while the key is down repeats, with the modifier let go of first too
    await editor.keyboard.down(letter)
    if (mod !== null) await editor.keyboard.up(mod)
    // Where each would take a letter out: Delete before the text, Backspace after it
    if (mod === null) await shown(editor).locator('.cm-line').click(key === 'Delete' ? { position: { x: 1, y: 8 } } : {})
    for (let repeat = 0; repeat < 3; repeat++) await editor.keyboard.down(letter)
    await editor.keyboard.up(letter)
    await shown(editor).click()
    await editor.keyboard.press('Home')
    await editor.keyboard.type('x')
    await until(async () => (await shown(editor).innerText()).startsWith('x'))
    expect(await shown(editor).innerText()).toBe('xbeta')
    // The tabs are drawn a frame after the note, so they are waited for. A tab a repeat closed never comes back, so with a
    // second one gone they never read so
    await until(async () => (await noteTabTexts(editor)).join() === 'a.md,b.md (unsaved)', 'the tabs a.md and b.md (unsaved)')
  })
})

// The page's own calls held or refused, which the shipped page has no way for
type HeldPage = { hold(action: string): void, held(): string[], release(refused: boolean, action?: string): void, refuse(action: string, on: boolean): void }
const on = <T>(editor: Page, run: (page: HeldPage) => T) => editor.evaluate(`(${run.toString()})(window.heldPage)`) as Promise<T>
const heldPage = path.join(import.meta.dirname, 'held-page.ts')

describe.skipIf(drivenApp !== undefined)('a tab closed while its text is on its way', () => {
  it('waits for a slow save, stays when its note is asked for meanwhile and goes at the next close', async () => {
    const { editor, folder } = await withPage('alpha', {}, heldPage)
    await caretAt(editor, 0)
    await on(editor, page => page.hold('luoshu.write'))
    await editor.keyboard.type('typed ')
    await editor.keyboard.press('ControlOrMeta+s')
    await until(async () => (await on(editor, page => page.held())).includes('luoshu.write'))
    await editor.keyboard.press('ControlOrMeta+w')
    await openByHand(editor, 'a.md')
    await on(editor, page => page.release(false))
    await until(async () => (await title(editor)) === 'a.md')
    expect(await readFile(path.join(folder, 'a.md'), 'utf8')).toBe('typed alpha')
    expect(await shown(editor).innerText()).toBe('typed alpha')
    await editor.keyboard.press('ControlOrMeta+w')
    await until(async () => (await title(editor)) === 'No note open')
    expect(await row(editor).isVisible()).toBe(false)
  })

  it('stays with its text and says why when the draft is refused, and closes once it can be kept', async () => {
    const { editor } = await withPage('alpha', {}, heldPage)
    await caretAt(editor, 0)
    await on(editor, page => page.refuse('storage.set', true))
    await editor.keyboard.type('typed ')
    await editor.keyboard.press('ControlOrMeta+w')
    await until(async () => (await row(editor).isVisible()))
    expect(await row(editor).innerText()).not.toContain('closed')
    expect([await title(editor), await shown(editor).innerText()]).toEqual(['a.md (unsaved)', 'typed alpha'])
    await on(editor, page => page.refuse('storage.set', false))
    await editor.keyboard.press('ControlOrMeta+w')
    await until(async () => (await title(editor)) === 'No note open')
    expect(await row(editor).innerText()).toContain('a closed, its text is a draft')
  })
})
