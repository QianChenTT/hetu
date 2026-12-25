import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Page, Worker } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import type { Capability } from '../../api/capabilities.ts'
import { defaultSwitches, StateStore } from '../../backend/boot/state.ts'
import { buildPlugin } from '../../sdk/build/esbuild.ts'
import { filesFor, workerManifest, writeApproved, writeFolder } from '../plugins-manager-fakes.ts'
import { cleanup, editorPage, launch, logged, openByHand, temp, until, workersPage, writeOpener } from './helpers.ts'

afterEach(cleanup)

const sdk = path.join(import.meta.dirname, '..', '..', 'sdk', 'index.ts').split(path.sep).join('/')

// A plugin whose finder a shortcut opens. It draws an input in each view and keeps what it hears for the test
const fixture = `
import { definePlugin } from '${sdk}'
export default definePlugin({
  start(ctx) {
    const heard = []
    Object.assign(globalThis, { ctx, heard })
    for (const topic of ['view.opened', 'view.event']) ctx.ui.on(topic, event => heard.push(event))
    ctx.ui.on('view.opened', event => void ctx.ui.views.draw(event.instance, { kind: 'input', id: 'field', value: '', style: { width: '150px', height: '24px' } }))
  },
})
`
type Scope = { ctx: { ui: { views: Record<string, (...args: unknown[]) => Promise<unknown>> } }, heard: { topic: string, view?: string, instance: string, value?: string }[] }
const drive = <T>(worker: Worker, work: (scope: Scope) => Promise<T> | T) => worker.evaluate(`(${work.toString()})(globalThis)`) as Promise<T>
const heard = (worker: Worker) => drive(worker, scope => scope.heard)
const shown = (editor: Page) => editor.locator('.editor:not([hidden]) .cm-content')
const note = 'alpha'

// The plugin running with a.md in front and focus in it
async function withNote(more: Record<string, object> = {}): Promise<{ editor: Page, worker: Worker }> {
  const [folder, dataDir, source] = [await temp(), await temp(), await temp()]
  await writeFile(path.join(folder, 'a.md'), note)
  const store = new StateStore(dataDir)
  await store.writeSwitches(defaultSwitches())
  await store.writeLuoshu({ folder })
  await writeOpener(dataDir)
  await writeFolder(source, { 'src/worker.ts': fixture })
  const [built] = await buildPlugin(source, { entries: { 'worker.js': 'src/worker.ts' }, workers: ['worker.js'], write: false })
  const granted: Capability[] = [{ type: 'ui.view' }, { type: 'ui.command' }]
  const views = { finder: { title: 'Finder', kind: 'view', opens: { key: 'Mod-p', focus: 'field' } }, ...more }
  const root = path.join(dataDir, 'plugins', 'quick')
  await writeFolder(root, filesFor(workerManifest('quick', { capabilities: granted, views }), { 'worker.js': built.text }))
  await writeApproved(store, 'quick', root, { granted })
  const app = await launch(dataDir)
  const editor = await editorPage(app)
  await until(() => logged(dataDir, 'plugin.started', { plugin: 'quick' }), 'the plugin to start')
  const page = await workersPage(app, 'quick')
  await until(() => page.workers().length === 1)
  const worker = page.workers()[0]!
  await until(async () => (await heard(worker)).some(event => event.view === 'finder'))
  await openByHand(editor, 'a.md')
  await shown(editor).click()
  return { editor, worker }
}

// D-930: hetu opens a view by the shortcut its manifest declares and moves the focus itself
describe('a view\'s shortcut', () => {
  const focus = (editor: Page) => editor.evaluate(() => {
    const active = document.activeElement
    return active?.closest('.cm-editor') != null ? 'note' : active?.closest('[data-hetu-view]') != null ? active.localName === 'input' ? 'input' : 'view' : null
  })
  it('shows the view only at its key, focus in its input, and Escape gives the note its focus', async () => {
    const { editor, worker } = await withNote({ cards: { title: 'Cards', kind: 'view' } })
    const title = editor.locator('#editors .hetu-title', { hasText: 'quick · Finder' })
    await until(async () => (await editor.locator('#editors .hetu-title', { hasText: 'quick · Cards' }).count()) === 1)
    expect(await title.count()).toBe(0)
    await editor.keyboard.press('ControlOrMeta+p')
    await until(async () => await focus(editor) === 'input')
    expect(await title.count()).toBe(1)
    await editor.keyboard.type('mee')
    await until(async () => (await heard(worker)).some(event => event.value === 'mee'))
    await editor.keyboard.press('Escape')
    await until(async () => await focus(editor) === 'note')
    expect(await title.count()).toBe(0)
    expect(await shown(editor).innerText()).toBe(note)
    // The menu lists it, to be shown by hand too
    await editor.locator('#views').click()
    await until(async () => (await editor.locator('#menu li[data-view="quick/finder"] button', { hasText: 'Show' }).count()) === 1)
  })

  // Threat 106: each input a person can't see gets no focus, and what they type then reaches neither it nor the note
  it('gives no focus to an input that can\'t really be seen, and takes it from one that no longer can', async () => {
    const { editor, worker } = await withNote()
    const draw = (input: object, box: object = {}, over: object[] = []) => drive(worker, new Function('scope', `
      const { instance } = scope.heard.find(event => event.view === 'finder')
      return scope.ctx.ui.views.draw(instance, { kind: 'box', id: 'root', style: { position: 'relative', overflow: 'hidden', height: '200px' }, children: [
        { kind: 'box', id: 'holder', style: ${JSON.stringify(box)}, children: [{ kind: 'input', id: 'field', value: '', style: ${JSON.stringify(input)} }] },
        ...${JSON.stringify(over)},
      ] }).then(() => null)
    `) as (scope: Scope) => Promise<null>)
    const cover = (style: object) => [{ kind: 'box', id: 'cover', style: { position: 'absolute', left: '0', top: '0', width: '100%', height: '100%', 'background-color': '#ffffff', ...style } }]
    const plain = { width: '150px', height: '24px', outline: 'none' }
    const unseen: [string, () => Promise<null>][] = [
      ['see-through', () => draw({ ...plain, opacity: '0.05' })],
      ['in a see-through box', () => draw(plain, { opacity: '0' })],
      ['hidden', () => draw({ ...plain, visibility: 'hidden' })],
      ['tiny', () => draw({ ...plain, width: '2px' })],
      ['scaled away', () => draw({ ...plain, transform: 'scale(0.01)' })],
      ['out of its box', () => draw({ ...plain, position: 'absolute', left: '-500px' })],
      ['covered', () => draw(plain, {}, cover({}))],
      ['covered by what takes no pointer', () => draw(plain, {}, cover({ 'pointer-events': 'none' }))],
      ['disabled', () => draw(plain).then(() => drive(worker, scope => {
        const { instance } = scope.heard.find(event => event.view === 'finder')!
        return scope.ctx.ui.views.draw(instance, { kind: 'box', id: 'root', children: [{ kind: 'input', id: 'field', value: '', disabled: true }] }).then(() => null)
      }))],
    ]
    const typed = async () => (await heard(worker)).filter(event => event.topic === 'view.event').length
    for (const [name, hide] of unseen) {
      await hide()
      await editor.keyboard.press('ControlOrMeta+p')
      await until(async () => await focus(editor) === 'view', name)
      const before = await typed()
      await editor.keyboard.type('x')
      expect(await typed(), name).toBe(before)
      // Drawn so it can be seen, the input takes the focus the view held
      await draw(plain)
      await until(async () => await focus(editor) === 'input', `${name}, then seen`)
      expect(await editor.evaluate(() => getComputedStyle(document.activeElement!).outline), name).toContain('solid 2px')
      if (name !== 'disabled') {
        await hide()
        await until(async () => await focus(editor) !== 'input', `seen, then ${name}`)
      }
      await editor.keyboard.press('Escape')
      await draw(plain)
      await shown(editor).click()
      await until(async () => await focus(editor) === 'note')
    }
    expect(await shown(editor).innerText()).toBe(note)
  })

  // Threat 108: the rest of a word goes nowhere when the plugin closes its view under it
  it('leaves the note without focus when the plugin closes the view itself', async () => {
    const { editor, worker } = await withNote()
    await editor.keyboard.press('ControlOrMeta+p')
    await until(async () => await focus(editor) === 'input')
    await editor.keyboard.type('hel')
    await drive(worker, scope => {
      const { instance } = scope.heard.find(event => event.view === 'finder')!
      return scope.ctx.ui.views.close(instance).then(() => null)
    })
    await until(async () => await focus(editor) === null)
    await editor.keyboard.type('lo')
    expect(await focus(editor)).toBeNull()
    expect(await shown(editor).innerText()).toBe(note)
  })
})
