import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication, Page, Worker } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import type { Capability } from '../../api/capabilities.ts'
import { defaultSwitches, StateStore } from '../../backend/boot/state.ts'
import { buildPlugin } from '../../sdk/build/esbuild.ts'
import { filesFor, workerManifest, writeApproved, writeFolder } from '../plugins-manager-fakes.ts'
import { cleanup, editorPage, launch, logged, openByHand, slowReads, temp, tick, until, workersPage, writeOpener } from './helpers.ts'

afterEach(cleanup)

const sdk = path.join(import.meta.dirname, '..', '..', 'sdk', 'index.ts').split(path.sep).join('/')

// A finder whose Enter opens b.md for any text, its rows drawn at once for each text unless the test holds them back
const fixture = `
import { definePlugin } from '${sdk}'
export default definePlugin({
  start(ctx) {
    const scope = Object.assign(globalThis, { ctx, heard: [], late: false, draw: null })
    scope.draw = (instance, typed) => ctx.ui.views.draw(instance, { kind: 'box', id: 'root', children: [
      { kind: 'input', id: 'field', value: '', enter: { node: 'top', typed }, style: { width: '150px', height: '24px' } },
      { kind: 'button', id: 'top', text: 'Row b.md', drag: { type: 'note', value: 'b.md' } },
    ] })
    ctx.ui.on('view.opened', event => void scope.draw(event.instance, ''))
    ctx.ui.on('view.event', event => {
      scope.heard.push(event)
      if (event.type === 'input' && !scope.late) void scope.draw(event.instance, event.value)
    })
  },
})
`
type Scope = { late: boolean, heard: { type: string, instance: string, value?: string }[], draw(instance: string, typed: string): Promise<unknown> }
const drive = <T>(worker: Worker, work: (scope: Scope) => Promise<T> | T) => worker.evaluate(`(${work.toString()})(globalThis)`) as Promise<T>
const submits = (worker: Worker) => drive(worker, scope => scope.heard.filter(event => event.type === 'submit').map(event => event.value))
const texts = (editor: Page) => editor.evaluate(() => [...document.querySelectorAll('.editor .cm-content')].map(each => each.textContent).sort())
const inFront = (editor: Page, note: string) => until(async () => (await editor.locator('#title').innerText()).startsWith(note), `${note} in front`)
const focus = (editor: Page) => editor.evaluate(() => {
  const active = document.activeElement
  return active?.closest('.editor:not([hidden]) .cm-editor') != null ? 'note' : active?.localName === 'input' ? 'input' : null
})

// a.md in front, the finder opened by its shortcut and me typed in its input
async function found(late = false): Promise<{ app: ElectronApplication, editor: Page, worker: Worker }> {
  const [folder, dataDir, source] = [await temp(), await temp(), await temp()]
  await writeFile(path.join(folder, 'a.md'), 'alpha')
  await writeFile(path.join(folder, 'b.md'), 'beta')
  const store = new StateStore(dataDir)
  await store.writeSwitches(defaultSwitches())
  await store.writeLuoshu({ folder })
  await writeOpener(dataDir)
  await writeFolder(source, { 'src/worker.ts': fixture })
  const [built] = await buildPlugin(source, { entries: { 'worker.js': 'src/worker.ts' }, workers: ['worker.js'], write: false })
  const granted: Capability[] = [{ type: 'ui.view' }, { type: 'ui.command' }, { type: 'luoshu.list', paths: ['**'] }]
  const root = path.join(dataDir, 'plugins', 'quick')
  const views = { finder: { title: 'Finder', kind: 'view', opens: { key: 'Mod-p', focus: 'field' } } }
  await writeFolder(root, filesFor(workerManifest('quick', { capabilities: granted, views }), { 'worker.js': built.text }))
  await writeApproved(store, 'quick', root, { granted })
  const app = await launch(dataDir)
  const editor = await editorPage(app)
  await until(() => logged(dataDir, 'plugin.started', { plugin: 'quick' }), 'the plugin to start')
  const page = await workersPage(app, 'quick')
  await until(() => page.workers().length === 1)
  const worker = page.workers()[0]!
  await openByHand(editor, 'a.md')
  await inFront(editor, 'a.md')
  await editor.keyboard.press('ControlOrMeta+p')
  await until(async () => await focus(editor) === 'input')
  if (late) await drive(worker, scope => void (scope.late = true))
  await editor.keyboard.type('me')
  await until(async () => (await drive(worker, scope => scope.heard.at(-1)?.value)) === 'me')
  // The draw for the last letter lands in the page unseen, so 200 ms is given before Enter
  await tick(200)
  return { app, editor, worker }
}

// D-930, threat 107
describe('Enter in an input that names a row', () => {
  it('opens the row\'s note with the cursor in it, so what is typed next goes there, submit sent once', async () => {
    const { editor, worker } = await found()
    await editor.keyboard.press('Enter')
    await inFront(editor, 'b.md')
    await until(async () => await focus(editor) === 'note')
    await editor.keyboard.type('q')
    await until(async () => (await texts(editor)).includes('qbeta'))
    expect(await texts(editor)).toEqual(['alpha', 'qbeta'])
    expect(await submits(worker)).toEqual(['me'])
  })

  it.each(['typed', 'pressed elsewhere'])('leaves focus where it is once the human %s while the note is read, nothing reaching the note', async how => {
    const { app, editor } = await found()
    await slowReads(app, 500)
    await editor.keyboard.press('Enter')
    if (how === 'typed') await editor.keyboard.type('x')
    else await editor.locator('#title').click()
    await inFront(editor, 'b.md')
    // A late move of focus into the note would show within this time, so 300 ms is given before more is typed
    await tick(300)
    expect(await focus(editor)).toBe(how === 'typed' ? 'input' : null)
    await editor.keyboard.type('yz')
    if (how === 'typed') expect(await editor.evaluate(() => (document.activeElement as HTMLInputElement).value)).toBe('mexyz')
    expect(await texts(editor)).toEqual(['alpha', 'beta'])
  })

  it('keeps a held Enter\'s repeats from the note, which still takes focus', async () => {
    const { app, editor } = await found()
    await slowReads(app, 300)
    // Each down after the first is a repeat
    await editor.keyboard.down('Enter')
    await editor.keyboard.down('Enter')
    await inFront(editor, 'b.md')
    await until(async () => await focus(editor) === 'note')
    for (let i = 0; i < 3; i++) await editor.keyboard.down('Enter')
    await editor.keyboard.up('Enter')
    expect(await texts(editor)).toEqual(['alpha', 'beta'])
    await editor.keyboard.type('q')
    await until(async () => (await texts(editor)).includes('qbeta'))
  })

  it('opens nothing at an Enter that an input method takes', async () => {
    const { app, editor } = await found()
    await app.evaluate(async ({ webContents }) => {
      const contents = webContents.getAllWebContents().find(each => each.getURL() === 'hetu://editor/')!
      if (!contents.debugger.isAttached()) contents.debugger.attach('1.3')
      await contents.debugger.sendCommand('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 })
      await contents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
    })
    // A late open would show within this time, so 700 ms is given before the note in front is read
    await tick(700)
    expect(await editor.locator('#title').innerText()).toMatch(/^a\.md/)
  })

  it('scrolls the row the plugin names into sight, and nothing for the same row drawn again', async () => {
    const { editor, worker } = await found()
    const name = (at: number) => worker.evaluate(at => {
      const scope = globalThis as unknown as Scope & { ctx: { ui: { views: { draw(instance: string, tree: object): Promise<unknown> } } } }
      return scope.ctx.ui.views.draw(scope.heard.at(-1)!.instance, { kind: 'box', id: 'root', children: [
        { kind: 'input', id: 'field', value: '', enter: { node: `row-${at}`, typed: 'me' }, style: { width: '150px', height: '24px' } },
        { kind: 'list', id: 'rows', rowHeight: 20, style: { height: '100px' }, rows: Array.from({ length: 80 }, (_, row) => ({ kind: 'text', id: `row-${row}`, text: `Row ${row}` })) },
      ] }).then(() => null)
    }, at)
    const top = () => editor.locator('.hetu-list').evaluate(list => list.scrollTop)
    await name(0)
    await until(async () => (await editor.locator('.hetu-list').count()) === 1)
    await name(60)
    await until(async () => await top() === 61 * 20 - 100)
    await until(async () => (await editor.getByText('Row 60', { exact: true }).count()) === 1)
    expect(await focus(editor)).toBe('input')
    await editor.locator('.hetu-list').evaluate(list => void (list.scrollTop = 0))
    await name(60)
    // A late scroll would show within this time, so 200 ms is given before the list is read
    await tick(200)
    expect(await top()).toBe(0)
  })

  it('waits for the rows of the text typed, and opens none once the human typed on', async () => {
    const { editor, worker } = await found(true)
    const catchUp = (typed: string) => worker.evaluate(typed => {
      const scope = globalThis as unknown as Scope
      return scope.draw(scope.heard.at(-1)!.instance, typed).then(() => null)
    }, typed)
    await editor.keyboard.press('Enter')
    await editor.keyboard.type('e')
    await catchUp('me')
    await catchUp('mee')
    // A late open would show within this time, so 300 ms is given before the note in front is read
    await tick(300)
    expect(await editor.locator('#title').innerText()).toMatch(/^a\.md/)
    // The draws above name mee already, so one for other text leaves the next Enter waiting
    await catchUp('')
    await editor.keyboard.press('Enter')
    await catchUp('mee')
    await inFront(editor, 'b.md')
    await until(async () => await focus(editor) === 'note')
  })
})
