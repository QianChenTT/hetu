import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { Page, Worker } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import { addPlugin, builtWorker, cleanup, dataWithNotes, exited, noteTab, noteTabTexts, openByHand, pluginWorker, ready, repo, until, visibleWindows, writeOpener } from './helpers.ts'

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
    expect(await editor.locator('#empty').isVisible()).toBe(true)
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
