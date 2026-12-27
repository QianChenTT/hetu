import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { ElectronApplication, Locator, Page, Worker } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import type { Capability } from '../../api/capabilities.ts'
import { defaultSwitches, StateStore } from '../../backend/boot/state.ts'
import { buildPlugin } from '../../sdk/build/esbuild.ts'
import { filesFor, workerManifest, writeApproved, writeFolder } from '../plugins-manager-fakes.ts'
import { press } from '../tier0/input.ts'
import { UNSCALED } from '../look/page.ts'
import { cleanup, editorPage, heldWrites, launch, logged, openByHand, temp, until, workersPage, writeOpener } from './helpers.ts'

afterEach(cleanup)

const sdk = path.join(import.meta.dirname, '..', '..', 'sdk', 'index.ts').split(path.sep).join('/')

// A plugin whose finder a shortcut opens. It draws an input in each view, binds the letter x and the down arrow in them,
// each heard as a command wherever it reaches its bindings, and keeps what it hears for the test
const fixture = `
import { definePlugin } from '${sdk}'
export default definePlugin({
  start(ctx) {
    const heard = []
    Object.assign(globalThis, { ctx, heard })
    for (const topic of ['view.opened', 'view.event', 'view.command']) ctx.ui.on(topic, event => heard.push(event))
    void ctx.ui.views.bind([{ key: 'x', command: 'x' }, { key: 'ArrowDown', command: 'down' }])
    ctx.ui.on('view.opened', event => void ctx.ui.views.draw(event.instance, { kind: 'input', id: 'field', value: '', style: { width: '150px', height: '24px' } }))
  },
})
`
type Scope = { ctx: { ui: { views: Record<string, (...args: unknown[]) => Promise<unknown>> } }, heard: { topic: string, view?: string, instance: string, value?: string, command?: string }[] }
const drive = <T>(worker: Worker, work: (scope: Scope) => Promise<T> | T) => worker.evaluate(`(${work.toString()})(globalThis)`) as Promise<T>
const heard = (worker: Worker) => drive(worker, scope => scope.heard)
// What it heard typed, each the input's whole text, and the command of a key that reached its bindings
const typed = async (worker: Worker) => (await heard(worker)).flatMap(event => event.topic === 'view.command' ? [event.command ?? ''] : event.topic === 'view.event' ? [event.value ?? ''] : [])
const shown = (editor: Page) => editor.locator('.editor:not([hidden]) .cm-content')
const note = 'alpha'

// The plugin running with a.md in front and focus in it
async function withNote(more: Record<string, object> = {}, switches: string[] = []): Promise<{ app: ElectronApplication, editor: Page, worker: Worker, folder: string }> {
  const [folder, dataDir, source] = [await temp(), await temp(), await temp()]
  await writeFile(path.join(folder, 'a.md'), note)
  await writeFile(path.join(folder, 'b.md'), 'beta')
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
  const app = await launch(dataDir, {}, switches)
  const editor = await editorPage(app)
  await until(() => logged(dataDir, 'plugin.started', { plugin: 'quick' }), 'the plugin to start')
  const page = await workersPage(app, 'quick')
  await until(() => page.workers().length === 1)
  const worker = page.workers()[0]!
  await until(async () => (await heard(worker)).some(event => event.view === 'finder'))
  await openByHand(editor, 'a.md')
  await shown(editor).click()
  return { app, editor, worker, folder }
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

  // The tab it covers may be the one closing, whose close waits for a save
  it.each([['the note beside it', true], ['no note', false]])('keeps its view in front and its focus when the tab under it closes, with %s behind it', async (_name, beside) => {
    const { app, editor, worker, folder } = await withNote()
    if (beside) await openByHand(editor, 'b.md')
    if (beside) await openByHand(editor, 'a.md')
    await shown(editor).click()
    const land = await heldWrites(app, folder)
    await editor.keyboard.type('typed')
    await editor.keyboard.press('ControlOrMeta+s')
    await editor.keyboard.press('ControlOrMeta+w')
    await editor.keyboard.press('ControlOrMeta+p')
    await until(async () => await focus(editor) === 'input')
    await editor.keyboard.type('m')
    await land()
    await until(async () => (await editor.locator('#title').innerText()) === (beside ? 'b.md' : 'No note open'))
    await editor.keyboard.type('ee')
    await until(async () => (await heard(worker)).some(event => event.value === 'mee'))
    // A late move of focus would show within this time, so 300 ms is given
    await sleep(300)
    expect(await focus(editor)).toBe('input')
    await editor.keyboard.press('Escape')
    if (!beside) return until(() => editor.locator('#empty').isVisible())
    await until(async () => await focus(editor) === 'note')
    expect(await shown(editor).innerText()).toBe('beta')
  })

  // Threat 108: the browser's Undo takes back what was typed last on the page, the note's text here, and goes there
  it('keeps focus in its empty input at an Undo, by key and as the Edit menu does it, and leaves the note as it is', async () => {
    const { app, editor, worker } = await withNote()
    await editor.keyboard.type('kept')
    const text = await shown(editor).innerText()
    await editor.keyboard.press('ControlOrMeta+p')
    await until(async () => await focus(editor) === 'input')
    const menu = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === 'hetu://editor/')!.webContents.undo())
    for (const undo of [() => editor.keyboard.press('ControlOrMeta+z'), menu, menu]) {
      await undo()
      // Nothing says that nothing came of it, so a moment for it to land
      await sleep(300)
      expect([await focus(editor), await shown(editor).innerText()]).toEqual(['input', text])
    }
    await editor.keyboard.type('mee')
    await until(async () => (await heard(worker)).some(event => event.value === 'mee'))
    expect(await shown(editor).innerText()).toBe(text)
  })

  // The finder drawn with its input in a box, both with what each looks like, and what lies over them
  type Drawn = { input?: object, focus?: object, box?: object, boxFocus?: object, view?: object, over?: object[] }
  const plain = { width: '150px', height: '24px', outline: 'none' }
  const draw = (worker: Worker, { input, focus = {}, box = {}, boxFocus = {}, view = {}, over = [] }: Drawn = {}) => {
    const field = { kind: 'input', id: 'field', value: '', style: { ...plain, ...input }, focus }
    const tree = {
      kind: 'box', id: 'root', style: { position: 'relative', overflow: 'hidden', height: '200px' }, ...view,
      children: [{ kind: 'box', id: 'holder', style: box, focus: boxFocus, children: [field] }, ...over],
    }
    return drive(worker, new Function('scope', `
      const { instance } = scope.heard.find(event => event.view === 'finder')
      return scope.ctx.ui.views.draw(instance, ${JSON.stringify(tree)}).then(() => null)
    `) as (scope: Scope) => Promise<null>)
  }
  const field = (editor: Page): Locator => editor.locator('[data-hetu-view] input')

  // Threat 106: each input a person can't see gets no focus, and what they type then reaches neither it nor the note
  it('gives no focus to an input that can\'t really be seen, and takes it from one that no longer can', async () => {
    const { editor, worker } = await withNote()
    const unseen: [string, () => Promise<null>][] = [
      ['hidden', () => draw(worker, { input: { visibility: 'hidden' } })],
      ['tiny', () => draw(worker, { input: { width: '2px' } })],
      ['scaled away', () => draw(worker, { input: { transform: 'scale(0.01)' } })],
      ['out of its box', () => draw(worker, { input: { position: 'absolute', left: '-500px' } })],
      ['cut by its box', () => draw(worker, { box: { width: '100px', overflow: 'hidden' } })],
      ['in a box that stacks by itself', () => draw(worker, { box: { transform: 'translate(0, 0)' } })],
      ['tiny once focused', () => draw(worker, { focus: { width: '2px' } })],
      ['hidden once focused', () => draw(worker, { focus: { visibility: 'hidden' } })],
      ['in a box gone once focused', () => draw(worker, { boxFocus: { display: 'none' } })],
      ['in a box that slides away late once focused', () => draw(worker, { box: { position: 'relative', left: '0', transition: 'left 0s 200ms' }, boxFocus: { left: '-500px' } })],
      ['disabled', () => drive(worker, scope => {
        const { instance } = scope.heard.find(event => event.view === 'finder')!
        return scope.ctx.ui.views.draw(instance, { kind: 'box', id: 'root', children: [{ kind: 'input', id: 'field', value: '', disabled: true }] }).then(() => null)
      })],
    ]
    for (const [name, hide] of unseen) {
      await hide()
      await editor.keyboard.press('ControlOrMeta+p')
      await until(async () => await focus(editor) === 'view', name)
      const before = (await typed(worker)).length
      await editor.keyboard.type('x')
      // Drawn so it can be seen, the input takes the focus the view held
      await draw(worker)
      await until(async () => await focus(editor) === 'input', `${name}, then seen`)
      expect(await field(editor).evaluate(input => getComputedStyle(input).outline), name).toContain('solid 2px')
      // The plugin hears in order, so an x that got out would come before this one
      await editor.keyboard.type('y')
      await until(async () => (await typed(worker)).length > before, `${name}, then typed`)
      expect((await typed(worker)).slice(before).join(), name).toMatch(/^y+$/)
      await hide()
      await until(async () => await focus(editor) !== 'input', `seen, then ${name}`)
      await editor.keyboard.type('x')
      await shown(editor).click()
      await until(async () => await focus(editor) === 'note')
    }
    // The last round's x
    await draw(worker)
    await editor.keyboard.press('ControlOrMeta+p')
    await until(async () => await focus(editor) === 'input')
    const before = (await typed(worker)).length
    await editor.keyboard.type('y')
    await until(async () => (await typed(worker)).length > before)
    expect((await typed(worker)).join()).not.toContain('x')
    expect(await shown(editor).innerText()).toBe(note)
  })

  // Threat 106: a cover or a fade can't come between the person and the box they type in, whenever it comes
  it('draws the input it gives focus to solid and over everything in its view, its ring with it', async () => {
    const { editor, worker } = await withNote({}, UNSCALED)
    const cover = (style: object) => ({ kind: 'box', id: `cover-${JSON.stringify(style).length}`, style: { position: 'absolute', 'z-index': '9', 'background-color': '#ff0000', ...style } })
    const all = { left: '0', top: '0', width: '100%', height: '100%' }
    const looks: [string, Drawn][] = [
      ['see-through', { input: { opacity: '0.05' } }],
      ['in a see-through box', { box: { opacity: '0' } }],
      ['see-through once focused', { focus: { opacity: '0' } }],
      ['in a box see-through once focused', { boxFocus: { opacity: '0' } }],
      ['in a box see-through late once focused', { box: { opacity: '1', transition: 'opacity 0s 200ms' }, boxFocus: { opacity: '0' } }],
      ['covered', { over: [cover(all)] }],
      ['covered by what takes no pointer', { over: [cover({ ...all, 'pointer-events': 'none' })] }],
      ['covered over a box with a level of its own', { box: { position: 'relative', 'z-index': '0' }, over: [cover(all)] }],
      ['covered but for holes', { over: [cover({ left: '0', top: '0', width: '150px', height: '4px' }), cover({ left: '20px', top: '0', width: '50px', height: '30px' })] }],
      ['covered by a shadow', { over: [cover({ left: '0', top: '60px', width: '10px', height: '10px', 'box-shadow': '0 0 0 200px #ff0000' })] }],
      ['ringed by the plugin', { focus: { outline: 'none', 'box-shadow': 'none' } }],
    ]
    const look = async (name: string, drawn: Drawn) => {
      await draw(worker, drawn)
      await editor.keyboard.press('ControlOrMeta+p')
      await until(async () => await focus(editor) === 'input', name)
      // None waiting to change it later
      expect(await editor.evaluate(() => document.getAnimations().length), name).toBe(0)
      // Unscaled, so a whole CSS px cut here is a whole px of the screen, where at 125% it takes in part of a row outside.
      // An input that starts between two pixels gets a picture a row taller than it, and a cover rightly shows there
      const { x, y, width, height } = (await field(editor).boundingBox())!
      const [left, top] = [Math.ceil(x), Math.ceil(y)]
      const picture = await editor.screenshot({ clip: { x: left, y: top, width: Math.floor(x + width) - left, height: Math.floor(y + height) - top } })
      await editor.keyboard.press('Escape')
      await until(async () => await focus(editor) === 'note', name)
      return picture
    }
    const seen = await look('plain', {})
    for (const [name, drawn] of looks) expect((await look(name, drawn)).equals(seen), name).toBe(true)
  })

  // Threats 106 and 107: whatever the plugin draws in the input's place gets no focus with it, so its bindings hear no
  // letter and Space presses no button that carries a note
  it('goes to the view and not to a button drawn in its input\'s place', async () => {
    const { editor, worker } = await withNote()
    for (const drag of [{}, { drag: { type: 'note', value: 'b.md' } }]) {
      await draw(worker)
      await editor.keyboard.press('ControlOrMeta+p')
      await until(async () => await focus(editor) === 'input')
      const before = (await typed(worker)).length
      await drive(worker, new Function('scope', `
        const { instance } = scope.heard.find(event => event.view === 'finder')
        const button = ${JSON.stringify({ kind: 'button', id: 'field', text: '', style: { opacity: '0' }, ...drag })}
        return scope.ctx.ui.views.draw(instance, { kind: 'box', id: 'root', children: [{ kind: 'box', id: 'holder', children: [button] }] }).then(() => null)
      `) as (scope: Scope) => Promise<null>)
      await until(async () => await focus(editor) === 'view')
      await editor.keyboard.type('x x')
      await draw(worker)
      await until(async () => await focus(editor) === 'input')
      // The plugin hears in order, so an x that got out would come before this one
      await editor.keyboard.type('y')
      await until(async () => (await typed(worker)).length > before)
      expect((await typed(worker)).slice(before)).toEqual(['y'])
      expect(await editor.locator('#title').innerText()).toMatch(/^a\.md/)
      expect(await shown(editor).innerText()).toBe(note)
      await editor.keyboard.press('Escape')
      await until(async () => await focus(editor) === 'note')
    }
  })

  it('selects the text in the input of a view already on screen, so typing starts anew', async () => {
    const { editor, worker } = await withNote()
    await editor.keyboard.press('ControlOrMeta+p')
    await until(async () => await focus(editor) === 'input')
    await editor.keyboard.type('old')
    await editor.keyboard.press('ControlOrMeta+p')
    await editor.keyboard.type('n')
    await until(async () => (await typed(worker)).includes('n'))
    expect(await typed(worker)).toEqual(['o', 'ol', 'old', 'n'])
  })

  // The core key Arrange, which only the grid answers
  it('types nothing and moves no focus at Arrange, in the note and in a view\'s input', async () => {
    const { app, editor, worker } = await withNote()
    const before = await editor.locator('body').innerText()
    await press(app, editor, 'Mod+\\')
    await editor.keyboard.press('ControlOrMeta+\\')
    expect(await focus(editor)).toBe('note')
    expect(await editor.locator('body').innerText()).toBe(before)
    await editor.keyboard.press('ControlOrMeta+p')
    await until(async () => await focus(editor) === 'input')
    await press(app, editor, 'Mod+\\')
    await editor.keyboard.press('ControlOrMeta+\\')
    await editor.keyboard.type('n')
    await until(async () => (await typed(worker)).length > 0)
    expect(await typed(worker)).toEqual(['n'])
    expect(await shown(editor).innerText()).toBe(note)
  })

  // An arrow picks the input method's candidate then
  it('fires no binding of the plugin\'s at a key while an input method composes in its input', async () => {
    const { app, editor, worker } = await withNote()
    await editor.keyboard.press('ControlOrMeta+p')
    await until(async () => await focus(editor) === 'input')
    const compose = (text: string) => app.evaluate(async ({ webContents }, text) => {
      const contents = webContents.getAllWebContents().find(each => each.getURL() === 'hetu://editor/')!
      if (!contents.debugger.isAttached()) contents.debugger.attach('1.3')
      await contents.debugger.sendCommand('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
      if (text !== '') await contents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 })
    }, text)
    await compose('ni')
    await compose('')
    // The plugin hears in order, so one that got out would come before this one
    await editor.keyboard.press('ArrowDown')
    await until(async () => (await typed(worker)).at(-1) === 'down')
    expect((await typed(worker)).filter(event => event === 'down')).toEqual(['down'])
  })

  // Threat 106: a look for the pointer hides the box with nothing drawn or placed anew
  it('drops the letter typed as the input is no longer seen, from the plugin and the note', async () => {
    const { editor, worker } = await withNote()
    await draw(worker, { view: { hover: { 'padding-left': '500px' } } })
    await editor.keyboard.press('ControlOrMeta+p')
    await until(async () => await focus(editor) === 'input')
    await editor.keyboard.type('a')
    await until(async () => (await typed(worker)).includes('a'))
    const at = (await field(editor).boundingBox())!
    await editor.mouse.move(at.x + 20, at.y + 100)
    await until(async () => (await field(editor).boundingBox())!.x > at.x + 400, 'the input to go')
    await editor.keyboard.type('x')
    expect(await focus(editor)).toBe('view')
    await shown(editor).hover()
    await until(async () => (await field(editor).boundingBox())!.x === at.x, 'the input to come back')
    await draw(worker)
    await until(async () => await focus(editor) === 'input')
    await editor.keyboard.type('y')
    await until(async () => (await typed(worker)).includes('ay'))
    expect(await typed(worker)).toEqual(['a', 'ay'])
    expect(await shown(editor).innerText()).toBe(note)
  })

  // Threat 106: the layout shows one of a view's instances, which is not always the first or the one opened first
  it('goes to the instance on screen, whichever the plugin opened and closed before', async () => {
    const { editor, worker } = await withNote()
    const open = () => drive(worker, scope => scope.ctx.ui.views.open('finder') as Promise<string>)
    const close = (instance: string) => drive(worker, new Function('scope', `return scope.ctx.ui.views.close('${instance}').then(() => null)`) as (scope: Scope) => Promise<null>)
    const lands = async (letter: string) => {
      await shown(editor).click()
      await until(async () => await focus(editor) === 'note')
      await editor.keyboard.press('ControlOrMeta+p')
      await until(async () => await focus(editor) === 'input')
      const on = await editor.evaluate(() => document.activeElement!.closest<HTMLElement>('[data-hetu-view]')!.dataset.hetuView)
      await editor.keyboard.type(letter)
      await until(async () => (await heard(worker)).some(event => event.value === letter && event.instance === on))
    }
    await close((await heard(worker)).find(event => event.view === 'finder')!.instance)
    let last = await open()
    await lands('p')
    // v9 and v10 both open, which sort the other way round as text
    while (last !== 'v9') {
      await close(last)
      last = await open()
    }
    await open()
    await lands('q')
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
