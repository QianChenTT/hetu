import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication, Page, Worker } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import type { Capability } from '../../api/capabilities.ts'
import { defaultSwitches, StateStore } from '../../backend/boot/state.ts'
import { buildPlugin } from '../../sdk/build/esbuild.ts'
import { filesFor, workerManifest, writeFolder, writeApproved } from '../plugins-manager-fakes.ts'
import { DRAWN } from '../waits.ts'
import { cleanup, editorPage, launch, logged, temp, tick, until, workersPage, openByHand, writeOpener, resize, noteTab, pickTab, slowReads, heldWrites } from './helpers.ts'

afterEach(cleanup)

const sdk = path.join(import.meta.dirname, '..', '..', 'sdk', 'index.ts').split(path.sep).join('/')

// A plugin that hands its ctx to the test, records every ui event and draws each view it opens: a label, a button and
// an input
const fixture = `
import { definePlugin } from '${sdk}'
export default definePlugin({
  start(ctx) {
    const scope = globalThis as Record<string, unknown>
    scope.ctx = ctx
    const heard: unknown[] = []
    scope.heard = heard
    const topics = ['view.opened', 'view.shown', 'view.hidden', 'view.event', 'view.message', 'view.command'] as const
    for (const topic of topics) ctx.ui.on(topic, event => heard.push(event))
    ctx.ui.on('view.opened', event => {
      // A view named halves draws a split 400 px high, its first child bordered 1 px and set 200 px
      if (event.view === 'halves') {
        void ctx.ui.views.draw(event.instance, {
          kind: 'split', id: 'halves', direction: 'column', resizable: true, sizes: [200, 0], min: [50, 50], style: { height: '400px' },
          children: [
            { kind: 'box', id: 'top', style: { 'border-top': '1px solid #888888' } },
            { kind: 'box', id: 'rest' },
          ],
        }).catch(() => {})
        return
      }
      void ctx.ui.views.draw(event.instance, {
        kind: 'box', id: 'root', style: { padding: '8px', display: 'flex', 'flex-direction': 'column', gap: '6px' },
        children: [
          { kind: 'text', id: 'label', text: 'Fixture view ' + event.view },
          { kind: 'button', id: 'press', text: 'Press ' + event.view },
          { kind: 'input', id: 'field', value: '', placeholder: 'Type in ' + event.view },
        ],
      }).catch(() => {})
    })
  },
})
`

type Fixture = { granted: Capability[], manifest?: object, files?: Record<string, string> }
type Setup = { notes?: Record<string, string>, plugins?: Record<string, Fixture>, off?: string[] }

async function prepared(setup: Setup): Promise<{ dataDir: string, folder: string }> {
  const folder = await temp()
  for (const [name, text] of Object.entries(setup.notes ?? {})) await writeFile(path.join(folder, name), text)
  const dataDir = await temp()
  const store = new StateStore(dataDir)
  await store.writeSwitches({ ...defaultSwitches(), off: setup.off ?? [] })
  await store.writeLuoshu({ folder })
  await writeOpener(dataDir)
  if (setup.plugins !== undefined) {
    const source = await temp()
    await writeFolder(source, { 'src/worker.ts': fixture })
    const [built] = await buildPlugin(source, { entries: { 'worker.js': 'src/worker.ts' }, workers: ['worker.js'], write: false })
    for (const [id, plugin] of Object.entries(setup.plugins)) {
      const root = path.join(dataDir, 'plugins', id)
      await writeFolder(root, filesFor(workerManifest(id, { capabilities: plugin.granted, ...plugin.manifest }), { 'worker.js': built.text, ...plugin.files }))
      await writeApproved(store, id, root, { granted: plugin.granted })
    }
  }
  return { dataDir, folder }
}

async function running(dataDir: string, plugins: string[]): Promise<{ app: ElectronApplication, editor: Page }> {
  const app = await launch(dataDir)
  const editor = await editorPage(app)
  await until(() => logged(dataDir, 'core.ready'))
  for (const id of plugins) await until(() => logged(dataDir, 'plugin.started', { plugin: id }), `plugin ${id} to start`)
  return { app, editor }
}

async function started(setup: Setup) {
  const { dataDir, folder } = await prepared(setup)
  return { ...await running(dataDir, Object.keys(setup.plugins ?? {})), dataDir, folder }
}

async function pluginWorker(app: ElectronApplication, id: string): Promise<Worker> {
  const page = await workersPage(app, id)
  await until(() => page.workers().length === 1)
  return page.workers()[0] as Worker
}

type Scope = { ctx: { ui: Record<string, Record<string, (...args: unknown[]) => Promise<unknown>>>, editor: Record<string, (...args: unknown[]) => Promise<unknown>> }, heard: { topic: string }[] }
const drive = <T>(worker: Worker, work: (scope: Scope) => Promise<T> | T) => worker.evaluate(`(${work.toString()})(globalThis)`) as Promise<T>
const heard = (worker: Worker) => drive(worker, scope => scope.heard)

const open = openByHand

const view = (name: string, extra: object = {}) => ({ [name]: { title: name[0]!.toUpperCase() + name.slice(1), kind: 'view', ...extra } })
const viewer: Capability[] = [{ type: 'ui.view' }]
const shown = (editor: Page) => editor.locator('.editor:not([hidden]) .cm-content')
// The fixture's buttons on screen
const pressed = (editor: Page) => editor.locator('#editors .hetu-surface:not([hidden]) .hetu-button', { hasText: 'Press ' })

// Drags a view's title over the note, so main shows the view
async function toMain(editor: Page, title: string): Promise<void> {
  const from = (await editor.locator('#editors .hetu-title', { hasText: title }).boundingBox())!
  const over = (await shown(editor).boundingBox())!
  await editor.mouse.move(from.x + 10, from.y + from.height / 2)
  await editor.mouse.down()
  await editor.mouse.move(over.x + over.width / 2, over.y + 40, { steps: 8 })
  await until(async () => editor.locator('#drop-mark').isVisible())
  await editor.mouse.move(over.x + over.width / 2, over.y + 60, { steps: 2 })
  await editor.mouse.up()
  await until(async () => (await editor.locator('.editor:not([hidden])').count()) === 0)
}

describe("hetu's layout", () => {
  it("draws the editor and a plugin's view, titled under the plugin's name", async () => {
    const { editor } = await started({ notes: { 'a.md': 'alpha' }, plugins: { board: { granted: viewer, manifest: { name: 'Boards', views: view('hetu') } } } })
    await until(async () => (await pressed(editor).count()) === 1)
    expect(await pressed(editor).innerText()).toBe('Press hetu')
    // A view titled hetu shows under its plugin's name, in the drawer's own element above the layout
    await until(async () => (await editor.locator('#editors .hetu-title', { hasText: 'board · Hetu' }).count()) === 1)
    await open(editor, 'a.md')
    await until(async () => (await shown(editor).innerText()) === 'alpha')
    await until(async () => (await noteTab(editor, 'a.md').count()) === 1)
  })

  it('moves a view dragged onto another column and keeps it there after a restart', async () => {
    const { app, editor, dataDir } = await started({ notes: { 'a.md': 'alpha' }, plugins: { board: { granted: viewer, manifest: { views: view('cards') } } } })
    await open(editor, 'a.md')
    await until(async () => (await pressed(editor).count()) === 1)
    const title = editor.locator('#editors .hetu-title', { hasText: 'board · Cards' })
    const from = (await title.boundingBox())!
    const button = (await pressed(editor).boundingBox())!
    const editorBox = (await shown(editor).boundingBox())!
    // The view starts in a side column, left of the editor
    expect(button.x).toBeLessThan(editorBox.x)
    await editor.mouse.move(from.x + 10, from.y + from.height / 2)
    await editor.mouse.down()
    await editor.mouse.move(editorBox.x + editorBox.width / 2, editorBox.y + 40, { steps: 8 })
    await until(async () => editor.locator('#drop-mark').isVisible())
    await editor.mouse.move(editorBox.x + editorBox.width / 2, editorBox.y + 60, { steps: 2 })
    await editor.mouse.up()
    // Dropped on main, the view shows there in place of the note, and the side it left is gone, leaving main and the
    // note list's side
    await until(async () => (await editor.locator('.editor:not([hidden])').count()) === 0)
    expect(await pressed(editor).isVisible()).toBe(true)
    expect(await editor.locator('#base .hetu-divider').count()).toBe(1)
    await app.close()
    // Started again with no note open, main still shows the view rather than the empty editor
    const again = await running(dataDir, ['board'])
    await until(async () => (await pressed(again.editor).count()) === 1)
    expect(await again.editor.locator('#empty').isVisible()).toBe(false)
    expect(await again.editor.locator('#base .hetu-divider').count()).toBe(1)
  })

  it('keeps the width the human dragged a column to', async () => {
    const { app, editor, dataDir } = await started({ plugins: { board: { granted: viewer, manifest: { views: view('cards') } } } })
    await until(async () => (await editor.locator('#base .hetu-divider').count()) >= 1)
    const divider = (await editor.locator('#base .hetu-divider').first().boundingBox())!
    await editor.mouse.move(divider.x + 2, divider.y + 100)
    await editor.mouse.down()
    await editor.mouse.move(divider.x + 102, divider.y + 100, { steps: 6 })
    await editor.mouse.up()
    await until(async () => Math.abs((await editor.locator('#base .hetu-divider').first().boundingBox())!.x - (divider.x + 100)) < 4)
    // Closed as soon as the divider settles
    await app.close()
    const again = await running(dataDir, ['board'])
    await until(async () => (await again.editor.locator('#base .hetu-divider').count()) >= 1)
    await until(async () => Math.abs((await again.editor.locator('#base .hetu-divider').first().boundingBox())!.x - (divider.x + 100)) < 4)
  })

  it('draws the note tabs as a tablist the arrow keys walk, one tab in the Tab order, and Enter picks', async () => {
    const { editor } = await started({ notes: { 'a.md': 'alpha', 'b.md': 'beta' }, plugins: { board: { granted: viewer, manifest: { views: view('cards') } } } })
    await open(editor, 'a.md')
    await open(editor, 'b.md')
    const tabs = editor.locator('#editors .hetu-title[data-strip="tabs-main"]')
    await until(async () => (await tabs.count()) === 2)
    expect(await tabs.evaluateAll(all => all.map(each => (each as HTMLElement).title))).toEqual(['a.md', 'b.md'])
    const strip = editor.locator('#base [role="tablist"][aria-owns*="t-n1"]')
    expect(await strip.count()).toBe(1)
    const owned = (await strip.getAttribute('aria-owns'))!.split(' ')
    expect(owned).toEqual(await tabs.evaluateAll(all => all.map(each => each.id)))
    expect(await tabs.evaluateAll(all => all.map(each => each.getAttribute('aria-selected')))).toEqual(['false', 'true'])
    expect(await tabs.evaluateAll(all => all.map(each => (each as HTMLElement).tabIndex))).toEqual([-1, 0])
    await tabs.nth(1).focus()
    await editor.keyboard.press('ArrowLeft')
    const focusedTab = () => editor.evaluate(() => (document.activeElement as HTMLElement | null)?.title ?? '')
    expect(await focusedTab()).toBe('a.md')
    // Moving focus picks nothing, the roving tab stop follows it
    expect(await editor.locator('#title').innerText()).toBe('b.md')
    expect(await tabs.evaluateAll(all => all.map(each => (each as HTMLElement).tabIndex))).toEqual([0, -1])
    await editor.keyboard.press('ArrowLeft')
    expect(await focusedTab()).toBe('b.md')
    await editor.keyboard.press('Home')
    expect(await focusedTab()).toBe('a.md')
    await editor.keyboard.press('End')
    expect(await focusedTab()).toBe('b.md')
    await editor.keyboard.press('Home')
    await editor.keyboard.press('Enter')
    await until(async () => (await editor.locator('#title').innerText()) === 'a.md')
    expect(await tabs.evaluateAll(all => all.map(each => each.getAttribute('aria-selected')))).toEqual(['true', 'false'])
    // A click picks a tab and leaves focus off the title, for the note to take
    await pickTab(editor, 'b.md')
    await until(async () => (await editor.locator('#title').innerText()) === 'b.md')
    expect(await editor.evaluate(() => document.activeElement?.classList.contains('hetu-title'))).toBe(false)
    await noteTab(editor, 'b.md').focus()
    await editor.keyboard.press('Space')
    await until(async () => (await editor.locator('#title').innerText()) === 'b.md')
  })

  it('reads a down view as the selected tab of its strip', async () => {
    const { app, editor } = await started({ plugins: { board: { granted: viewer, manifest: { views: view('cards') } } } })
    const tab = editor.locator('#editors .hetu-title[role="tab"]', { hasText: 'cards' })
    await until(async () => (await tab.count()) === 1)
    await app.evaluate(({ BrowserWindow }) => {
      process.kill(BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === 'hetu://workers/?for=board')!.webContents.getOSProcessId(), 'SIGKILL')
    })
    await until(async () => (await editor.locator('.hetu-down').count()) === 1)
    expect(await tab.getAttribute('aria-selected')).toBe('true')
  })

  it('moves a divider from the keyboard by a step, announces its size and keeps it the way a drag does', async () => {
    const { app, editor, dataDir } = await started({ plugins: { board: { granted: viewer, manifest: { views: view('cards') } } } })
    const divider = editor.locator('#base .hetu-divider').first()
    await until(async () => (await divider.count()) === 1)
    expect(await divider.getAttribute('role')).toBe('separator')
    expect(await divider.getAttribute('aria-orientation')).toBe('vertical')
    expect(await divider.getAttribute('aria-label')).toMatch(/^Resize (left|right) side$/)
    await divider.focus()
    const before = (await divider.boundingBox())!
    const now = Number(await divider.getAttribute('aria-valuenow'))
    expect(now).toBeGreaterThan(0)
    expect(Number(await divider.getAttribute('aria-valuemin'))).toBeLessThanOrEqual(now)
    expect(Number(await divider.getAttribute('aria-valuemax'))).toBeGreaterThan(now)
    // Presses with no wait between them, as a held key arrives: each steps from the size the one before left
    for (let press = 0; press < 5; press++) await editor.keyboard.press('ArrowRight')
    await until(async () => Math.abs((await divider.boundingBox())!.x - (before.x + 100)) < 2)
    await until(async () => Number(await divider.getAttribute('aria-valuenow')) === now + 100)
    for (let press = 0; press < 4; press++) await editor.keyboard.press('ArrowLeft')
    await until(async () => Math.abs((await divider.boundingBox())!.x - (before.x + 20)) < 2)
    expect(await editor.evaluate(() => document.activeElement?.getAttribute('role'))).toBe('separator')
    await app.close()
    const again = await running(dataDir, ['board'])
    await until(async () => (await again.editor.locator('#base .hetu-divider').count()) >= 1)
    await until(async () => Math.abs((await again.editor.locator('#base .hetu-divider').first().boundingBox())!.x - (before.x + 20)) < 4)
  })

  it('narrows both sides together in a window too narrow for their set widths and gives the widths back', async () => {
    const { app, editor } = await started({ plugins: { board: { granted: viewer, manifest: { views: view('cards') } }, shelf: { granted: viewer, manifest: { views: view('books') } } } })
    const [left, right] = ['left', 'right'].map(side => editor.locator(`#base [role="separator"][aria-label="Resize ${side} side"]`))
    const zoom = (factor: number) => app.evaluate(({ BrowserWindow }, to) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === 'hetu://editor/')!.webContents.setZoomFactor(to), factor)
    // The widths of the left side, main and the right side as the dividers leave them, the right one to the window's edge
    const widths = async () => {
      const [a, b] = [await left!.boundingBox(), await right!.boundingBox()]
      const page = await editor.evaluate(() => innerWidth)
      return a === null || b === null ? [] : [a.x, b.x - a.x - a.width, page - b.x - b.width]
    }
    const drawn = async (...want: number[]) => {
      await until(async () => (await widths()).every((width, at) => Math.abs(width - want[at]!) <= 1.5), `columns of ${want.join(', ')}`).catch(async () => {
        throw new Error(`expected columns of ${want.join(', ')}, drawn ${(await widths()).join(', ')}`)
      })
    }
    const drag = async (divider: 'left' | 'right', by: number) => {
      const box = (await (divider === 'left' ? left! : right!).boundingBox())!
      await editor.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await editor.mouse.down()
      if (by !== 0) await editor.mouse.move(box.x + box.width / 2 + by, box.y + box.height / 2, { steps: 4 })
      await editor.mouse.up()
    }
    await resize(app, editor, 1100)
    await drawn(240, 602, 240)
    // 733 px of page: both narrow together
    await resize(app, editor, 733)
    await drawn(197.5, 320, 197.5)
    await resize(app, editor, 1100)
    await drawn(240, 602, 240)
    // A drag while both are narrowed keeps the divider under the pointer, and letting go moves nothing
    await resize(app, editor, 733)
    await drawn(197.5, 320, 197.5)
    const centre = async () => {
      const box = (await left!.boundingBox())!
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    }
    // One press that narrows, widens past the room, which pushes the other side, then lets go at by
    const press = async (...stops: number[]) => {
      const from = await centre()
      await editor.mouse.move(from.x, from.y)
      await editor.mouse.down()
      for (const by of stops) {
        await editor.mouse.move(from.x + by, from.y, { steps: 3 })
        await until(async () => Math.abs((await centre()).x - (from.x + by)) <= 1, `the divider ${by} px from where it was pressed`)
      }
      const held = await widths()
      await editor.mouse.up()
      await drawn(...held)
    }
    // A click that wobbles 3 px either way keeps both set widths
    for (const wobble of [3, -3]) {
      const from = await centre()
      await editor.mouse.move(from.x, from.y)
      await editor.mouse.down()
      await editor.mouse.move(from.x + wobble, from.y)
      await editor.mouse.up()
    }
    await resize(app, editor, 1100)
    await drawn(240, 602, 240)
    await resize(app, editor, 733)
    await drawn(197.5, 320, 197.5)
    // A cancelled pointer, as an untrusted end of the press is read, puts the widths back and keeps nothing
    const from = await centre()
    await editor.mouse.move(from.x, from.y)
    await editor.mouse.down()
    await editor.mouse.move(from.x + 30, from.y, { steps: 3 })
    await drawn(227, 320, 167)
    await editor.evaluate(() => window.dispatchEvent(new PointerEvent('pointercancel')))
    await drawn(197.5, 320, 197.5)
    await editor.mouse.up()
    await resize(app, editor, 1100)
    await drawn(240, 602, 240)
    await resize(app, editor, 733)
    await drawn(197.5, 320, 197.5)
    // Back where it was pressed, the pushed side has its set width again
    await press(-30, 30, 0)
    await resize(app, editor, 1100)
    await drawn(240, 602, 240)
    // A narrowing drag sets the dragged side alone
    await resize(app, editor, 733)
    await press(-30)
    await resize(app, editor, 1100)
    await drawn(177, 665, 240)
    await drag('left', 63)
    await drawn(240, 602, 240)
    // A widening drag past the room sets both sides to what they are drawn at
    await resize(app, editor, 733)
    await press(30)
    await resize(app, editor, 1100)
    await drawn(227, 688, 167)
    await drag('right', -73)
    await drag('left', 13)
    await drawn(240, 602, 240)
    await resize(app, editor, 733)
    await drawn(197.5, 320, 197.5)
    // A press that jitters 1 px and comes back keeps both set widths
    const still = await centre()
    await editor.mouse.move(still.x, still.y)
    await editor.mouse.down()
    await editor.mouse.move(still.x + 1, still.y)
    await editor.mouse.move(still.x, still.y)
    await editor.mouse.up()
    await resize(app, editor, 1100)
    await drawn(240, 602, 240)
    // The arrow keys move the divider by their step while narrowed, and it announces a whole number
    await resize(app, editor, 733)
    await drawn(197.5, 320, 197.5)
    await left!.focus()
    await editor.keyboard.press('ArrowLeft')
    await drawn(177.5, 320, 217.5)
    // The sides are drawn as the key is heard and the number is written with the next frame
    await until(async () => /^17[78]$/.test((await left!.getAttribute('aria-valuenow'))!), 'the left divider to announce 177 or 178')
    await editor.keyboard.press('ArrowRight')
    await drawn(197.5, 320, 197.5)
    await resize(app, editor, 1100)
    await drawn(240, 602, 240)
    // The opposite arrow gives the pushed side its set width back
    await resize(app, editor, 733)
    await drawn(197.5, 320, 197.5)
    await editor.keyboard.press('ArrowRight')
    await until(async () => Math.abs((await widths())[0]! - 217) <= 1.5 && Math.abs((await widths())[2]! - 177) <= 1.5, 'the right side pushed')
    await editor.keyboard.press('ArrowLeft')
    await drawn(197.5, 320, 197.5)
    await resize(app, editor, 1100)
    await drawn(240, 602, 240)
    // The same page at zoom 1.5
    await zoom(1.5)
    await drawn(197.5, 320, 197.5)
    await zoom(1)
    await drawn(240, 602, 240)
    // One side reaches its least width while the other goes on
    await drag('left', 60)
    await drag('right', 70)
    await drawn(300, 612, 170)
    await resize(app, editor, 733)
    await drawn(235, 320, 160)
    // A press on a divider keeps both set widths
    await drag('left', 0)
    await resize(app, editor, 1100)
    await drawn(300, 612, 170)
    // A drag while narrowed sets the side it moved and leaves the other's set width
    await resize(app, editor, 733)
    await drawn(235, 320, 160)
    await drag('left', -45)
    await drawn(190, 355, 170)
    await resize(app, editor, 1100)
    await drawn(190, 722, 170)
  })

  // The bottom panel drew its border outside the size the split set, so a step taken from the drawn size was 19 px one
  // way and 21 the other, and the error added up
  it('steps the divider above the bottom panel exactly 20 px a press, one at a time and in a burst', async () => {
    const { editor } = await started({ plugins: { footnotes: { granted: viewer, manifest: { views: view('footnotes') } } } })
    const divider = editor.locator('#base [role="separator"][aria-label="Resize bottom panel"]')
    await until(async () => (await divider.count()) === 1)
    await until(async () => divider.getAttribute('aria-valuenow').then(value => value !== null))
    await divider.focus()
    const top = async () => (await divider.boundingBox())!.y
    const size = async () => Number(await divider.getAttribute('aria-valuenow'))
    const at = async (y: number, now: number) => {
      await until(async () => Math.abs((await top()) - y) < 0.01 && (await size()) === now, `the divider at ${y} announcing ${now}`).catch(async () => {
        throw new Error(`expected the divider at ${y} announcing ${now}, drawn at ${await top()} announcing ${await size()}`)
      })
    }
    const y0 = await top()
    const now0 = await size()
    // One press, then the next once the last settled
    for (let press = 1; press <= 3; press++) {
      await editor.keyboard.press('ArrowDown')
      await at(y0 + 20 * press, now0 + 20 * press)
    }
    for (let press = 1; press <= 5; press++) {
      await editor.keyboard.press('ArrowUp')
      await at(y0 + 60 - 20 * press, now0 + 60 - 20 * press)
    }
    // Presses with no wait between them, as a held key arrives
    for (let press = 0; press < 3; press++) await editor.keyboard.press('ArrowDown')
    await at(y0 + 20, now0 + 20)
    for (let press = 0; press < 5; press++) await editor.keyboard.press('ArrowUp')
    await at(y0 - 80, now0 - 80)
    // Held to the minimums: the note keeps 120 px and the bottom panel 80
    for (let press = 0; press < 80; press++) await editor.keyboard.press('ArrowUp')
    await until(async () => (await size()) === 120)
    expect(Number(await divider.getAttribute('aria-valuemin'))).toBe(120)
    for (let press = 0; press < 300; press++) await editor.keyboard.press('ArrowDown')
    await until(async () => (await size()) === Number(await divider.getAttribute('aria-valuemax')))
    expect((await divider.evaluate(element => element.nextElementSibling!.getBoundingClientRect().height))).toBe(80)
    expect(await editor.evaluate(() => document.activeElement?.getAttribute('role'))).toBe('separator')
  })

  // A split steps and drags from the sizes it set, so a child drawn 1 px over its size by a border does not move the
  // divider 1 px more than asked each time
  it("steps and drags a plugin's split from the sizes it set when a child has a 1 px border", async () => {
    const { editor } = await started({ plugins: { board: { granted: viewer, manifest: { views: view('halves') } } } })
    const divider = editor.locator('#editors .hetu-divider-column')
    await until(async () => (await divider.count()) === 1)
    await until(async () => divider.getAttribute('aria-valuenow').then(value => value !== null))
    const size = async () => Number(await divider.getAttribute('aria-valuenow'))
    const at = async (now: number) => {
      await until(async () => (await size()) === now, `the divider to announce ${now}`).catch(async () => {
        throw new Error(`expected the divider announcing ${now}, announcing ${await size()}`)
      })
    }
    await at(200)
    expect(Number(await divider.getAttribute('aria-valuemin'))).toBe(50)
    await divider.focus()
    for (let press = 1; press <= 3; press++) {
      await editor.keyboard.press('ArrowDown')
      await at(200 + 20 * press)
    }
    for (let press = 1; press <= 3; press++) {
      await editor.keyboard.press('ArrowUp')
      await at(260 - 20 * press)
    }
    // A drag of 30 px sets 230
    const box = (await divider.boundingBox())!
    await editor.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await editor.mouse.down()
    await editor.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 30, { steps: 6 })
    await editor.mouse.up()
    await at(230)
    // Held to the minimums, 50 px each side
    for (let press = 0; press < 20; press++) await editor.keyboard.press('ArrowUp')
    await at(50)
    for (let press = 0; press < 30; press++) await editor.keyboard.press('ArrowDown')
    await until(async () => (await size()) === Number(await divider.getAttribute('aria-valuemax')))
    expect(await divider.evaluate(element => element.nextElementSibling!.getBoundingClientRect().height)).toBe(50)
  })

  it('says where a view that stopped is restarted or switched on', async () => {
    const { app, editor, dataDir } = await started({ plugins: { board: { granted: viewer, manifest: { views: view('cards') } } } })
    // The page holds the view once it is drawn, a plugin that ended before its port came leaves nothing to mark down
    await until(async () => (await pressed(editor).count()) === 1)
    await app.evaluate(({ BrowserWindow }) => {
      process.kill(BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === 'hetu://workers/?for=board')!.webContents.getOSProcessId(), 'SIGKILL')
    })
    // The core's record of the crash comes first, the note is drawn once the page has heard the plugin is down
    await until(() => logged(dataDir, 'plugin.crashed', { plugin: 'board' }))
    await until(async () => (await editor.locator('.hetu-down').count()) === 1)
    expect(await editor.locator('.hetu-down').innerText()).toBe("board isn't running. Restart it, or switch it on, in the trusted window's Plugins tab")
  })

  it('folds the side whose views rank lowest in a narrow window, and a favorite keeps its side open', async () => {
    const { app, editor } = await started({ plugins: { board: { granted: viewer, manifest: { views: { ...view('alpha'), ...view('beta') } } } } })
    await until(async () => (await pressed(editor).count()) === 2)
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(each => each.webContents.getURL() === 'hetu://editor/')
      window?.setContentSize(600, 700)
    })
    // alpha ranks above beta by name, so beta's side folds to a rail and its view goes
    await until(async () => (await pressed(editor).allInnerTexts()).join() === 'Press alpha')
    await editor.locator('#views').click()
    await editor.locator('#menu li[data-view="board/beta"] .menu-keep').click()
    await editor.locator('#menu-close').click()
    await until(async () => (await pressed(editor).allInnerTexts()).join() === 'Press beta')
  })
})

describe('input by owner', () => {
  it('sends a click and typing in a view to its owner', async () => {
    const { app, editor } = await started({ plugins: { board: { granted: viewer, manifest: { views: view('cards') } } } })
    await until(async () => (await editor.locator('#editors .hetu-surface:not([hidden]) .hetu-input').count()) === 1)
    await pressed(editor).click()
    await editor.locator('#editors .hetu-surface:not([hidden]) .hetu-input').click()
    await editor.keyboard.type('pin 4242')
    const board = await pluginWorker(app, 'board')
    await until(async () => (await heard(board)).some(event => event.topic === 'view.event' && (event as { value?: string }).value === 'pin 4242'))
    expect((await heard(board)).some(event => event.topic === 'view.event' && (event as { type?: string }).type === 'click')).toBe(true)
  })
})

describe('dragging a view', () => {
  // Only the zone under the pointer was marked, so where a view could go was a guess
  it('outlines and names every zone while the drag lasts', async () => {
    const { editor } = await started({ plugins: { board: { granted: viewer, manifest: { views: view('cards') } } } })
    // The layout's own title, not the one the plain column drew before the layout did
    const title = editor.locator('#editors .hetu-title[data-layout="hetu"]', { hasText: 'board · Cards' })
    await until(async () => (await title.count()) === 1 && (await title.boundingBox()) !== null)
    const from = (await title.boundingBox())!
    // and the plain column's went with it
    expect(await editor.locator('#editors .hetu-title', { hasText: 'board · Cards' }).count()).toBe(1)
    expect(await editor.locator('#drop-zones').isVisible()).toBe(false)
    await editor.mouse.move(from.x + 10, from.y + from.height / 2)
    await editor.mouse.down()
    await editor.mouse.move(from.x + 400, from.y + 200, { steps: 8 })
    await until(async () => editor.locator('#drop-zones').isVisible())
    expect((await editor.locator('#drop-zones .drop-zone span').allInnerTexts()).sort()).toEqual(['BOTTOM', 'LEFT', 'MAIN', 'RIGHT'])
    // A name at the stage's right edge shows to the left of it, whole and inside the window
    const name = (await editor.locator('#drop-zones .drop-zone span', { hasText: 'right' }).boundingBox())!
    const inner = await editor.evaluate(() => window.innerWidth)
    expect(name.width).toBeGreaterThan(20)
    expect(name.x + name.width).toBeLessThanOrEqual(inner)
    await editor.mouse.up()
    await until(async () => !(await editor.locator('#drop-zones').isVisible()))
    expect(await editor.locator('#drop-zones .drop-zone').count()).toBe(0)
  })
})

describe('the views menu\'s status row', () => {
  // An item sat among the views with Hide and Show, though it stays in the status row and no drag moves it
  it('lists a plugin\'s status row item under a heading of its own', async () => {
    const { editor } = await started({
      plugins: { board: { granted: viewer, manifest: { views: { ...view('cards'), ...view('count', { kind: 'item' }) } } } },
    })
    await editor.locator('#views').click()
    await until(async () => (await editor.locator('#menu li[data-view="board/count"]').count()) === 1)
    expect(await editor.locator('#menu-body h2').allInnerTexts()).toEqual(['Look', 'Views', 'Status row'])
    const lists = editor.locator('#menu-body ul.menu-views')
    // The note list every run starts with is a view too
    expect(await lists.nth(0).locator('li').evaluateAll(items => items.map(item => (item as HTMLElement).dataset.view))).toEqual(['board/cards', 'note-list/notes'])
    expect(await lists.nth(1).locator('li').evaluateAll(items => items.map(item => (item as HTMLElement).dataset.view))).toEqual(['board/count'])
  })
})

describe('the views menu', () => {
  // The layout draws its skeleton again without the view. The open menu redrew only on a views reload or a settings
  // change, so it kept Hide until it was opened again
  it('turns Hide into Show while it stays open, once the layout drew the view away', async () => {
    const { editor } = await started({ plugins: { board: { granted: viewer, manifest: { views: view('cards') } } } })
    await until(async () => (await pressed(editor).count()) === 1)
    await editor.locator('#views').click()
    const item = editor.locator('#menu li[data-view="board/cards"]')
    await until(async () => (await item.locator('button', { hasText: 'Hide' }).count()) === 1)
    await item.locator('button', { hasText: 'Hide' }).click()
    await until(async () => (await pressed(editor).count()) === 0)
    await until(async () => (await item.locator('button', { hasText: 'Show' }).count()) === 1)
    expect(await editor.locator('#menu').isVisible()).toBe(true)
    await item.locator('button', { hasText: 'Show' }).click()
    await until(async () => (await item.locator('button', { hasText: 'Hide' }).count()) === 1)
  })
})

describe('a theme whose editor colors are too close to read', () => {
  it('draws the editor in hetu\'s colors under a theme whose text matches its background, and says so', async () => {
    const theme = { tokens: { 'color-editor-fg': '#fefefe', 'color-editor-bg': '#ffffff', 'color-bg': '#202020' } }
    const { editor } = await started({ notes: { 'a.md': 'readable' }, plugins: { dusk: { granted: [], manifest: { theme } } } })
    await open(editor, 'a.md')
    await editor.locator('#views').click()
    // The first radio of the themes is hetu's own
    await editor.locator('#menu [role="radiogroup"][aria-label="Theme"] [role="radio"]').nth(1).click()
    await until(async () => (await editor.locator('#menu .menu-note').allInnerTexts()).some(text => text.includes('too close to read')))
    const colors = await shown(editor).evaluate(element => {
      const style = getComputedStyle(element.closest('.cm-editor') as Element)
      return { fg: style.color, bg: style.backgroundColor }
    })
    expect(colors).toEqual({ fg: 'rgb(255, 255, 255)', bg: 'rgb(0, 0, 0)' })
    // The rest of the theme applies to the base layer
    expect(await editor.locator('#base').evaluate(element => getComputedStyle(element).backgroundColor)).toBe('rgb(32, 32, 32)')
  })

})

describe('the real text', () => {
  // It sat over the whole window, the bar and every view included
  it('sits over the editor the layout placed, leaving the bar and the views around it in sight', async () => {
    const { editor } = await started({ notes: { 'a.md': '**hidden** markers' }, plugins: { board: { granted: viewer, manifest: { views: view('cards') } } } })
    await open(editor, 'a.md')
    await until(async () => (await pressed(editor).count()) === 1)
    const editorBox = (await editor.locator('.editor:not([hidden])').boundingBox())!
    await editor.keyboard.press('ControlOrMeta+/')
    await until(async () => editor.locator('#raw').isVisible())
    expect(await editor.locator('#raw-text').innerText()).toBe('**hidden** markers')
    expect(await editor.locator('#raw-label').innerText()).toBe('REAL TEXT')
    const rawBox = (await editor.locator('#raw').boundingBox())!
    for (const side of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(rawBox[side] - editorBox[side])).toBeLessThan(2)
    const top = (selector: string) => editor.locator(selector).evaluate(element => {
      const at = element.getBoundingClientRect()
      return element.contains(document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2))
    })
    expect(await top('#bar')).toBe(true)
    expect(await top('#editors .hetu-surface:not([hidden]) .hetu-button:has-text("Press cards")')).toBe(true)
  })
})

describe('views in the drawer\'s layout', () => {
  // Views were drawn only by a layout plugin, so with none, or one that failed, no view showed and nothing in a view
  // could open a note
  it('draws every view beside the editor, titled, with items in the status row', async () => {
    const { editor } = await started({
      notes: { 'a.md': 'alpha' },
      plugins: { board: { granted: viewer, manifest: { name: 'Boards', views: { ...view('cards'), ...view('count', { kind: 'item' }) } } } },
    })
    await until(async () => (await pressed(editor).count()) === 2)
    await until(async () => (await editor.locator('#editors .hetu-title', { hasText: 'board · Cards' }).count()) === 1)
    const card = (await pressed(editor).first().boundingBox())!
    const empty = (await editor.locator('#empty').boundingBox())!
    expect(card.x + card.width <= empty.x || card.x >= empty.x + empty.width).toBe(true)
    expect(await editor.locator('#base #status .hetu-slot').count()).toBe(0)
    // Hide and Show ask the layout, which draws
    await editor.locator('#views').click()
    await until(async () => (await editor.locator('#menu li[data-view="board/cards"]').count()) === 1)
    expect(await editor.locator('#menu li[data-view="board/cards"] button', { hasText: 'Hide' }).count()).toBe(1)
  })

  // A plugin holding luoshu.list alone opens nothing itself, the human opens the note through its row. A keyboard Enter
  // on the row counts as a click does
  it('opens a note from a row carrying it, by a click or by Enter on the row', async () => {
    const { app, editor } = await started({
      notes: { 'a.md': 'alpha', 'b.md': 'beta' },
      plugins: { opener: { granted: [{ type: 'ui.view' }, { type: 'luoshu.list', paths: ['**'] }], manifest: { views: view('rows') } } },
    })
    const worker = await pluginWorker(app, 'opener')
    await until(async () => (await heard(worker)).some(event => event.topic === 'view.opened'))
    await drive(worker, async scope => {
      const opened = scope.heard.find(event => event.topic === 'view.opened') as unknown as { instance: string }
      await scope.ctx.ui.views.draw(opened.instance, {
        kind: 'box', id: 'root', children: ['a.md', 'b.md'].map(name => ({ kind: 'button', id: name.replace('.', '-'), text: 'Open ' + name, drag: { type: 'note', value: name } })),
      })
    })
    const row = (name: string) => editor.locator('#editors .hetu-button', { hasText: 'Open ' + name })
    await until(async () => (await row('b.md').count()) === 1)
    await row('a.md').click()
    await until(async () => (await editor.locator('#title').innerText()).startsWith('a.md'))
    await row('b.md').focus()
    await editor.keyboard.press('Enter')
    await until(async () => (await editor.locator('#title').innerText()).startsWith('b.md'))
    expect(await shown(editor).innerText()).toBe('beta')
  })
})

describe('Ctrl+P', () => {
  // Quick open is a plugin's: the core takes the key no more and a plugin's global binding hears it, from the bar too
  it('reaches a plugin that binds it, with focus on the bar\'s own buttons', async () => {
    const { app, editor } = await started({ plugins: { quick: { granted: [{ type: 'ui.view' }, { type: 'ui.command' }], manifest: { views: view('list') } } } })
    const worker = await pluginWorker(app, 'quick')
    await drive(worker, async scope => {
      const on = (scope.ctx.editor.on as unknown as (topic: string, listener: (event: { topic: string }) => void) => void).bind(scope.ctx.editor)
      on('command', event => scope.heard.push(event))
      await scope.ctx.editor.bind([{ key: 'Mod-p', command: 'show' }])
    })
    await editor.locator('#views').focus()
    await editor.keyboard.press('ControlOrMeta+p')
    await until(async () => (await heard(worker)).some(event => event.topic === 'editor.command'))
    expect(await editor.locator('#palette').count()).toBe(0)
  })
})

describe('notes opened by plugins', () => {
  it('opens a note inside the plugin\'s read scope and refuses one outside', async () => {
    const { app, editor } = await started({
      notes: { 'a.md': 'open me', 'secret.md': 'not you' },
      plugins: { opener: { granted: [{ type: 'ui.view' }, { type: 'luoshu.read', paths: ['a.md'] }] } },
    })
    const worker = await pluginWorker(app, 'opener')
    const codes = await drive(worker, async scope => Promise.all([
      scope.ctx.editor.open('a.md').then(() => 'ok', (err: { code: string }) => err.code),
      scope.ctx.editor.open('secret.md').then(() => 'ok', (err: { code: string }) => err.code),
    ]))
    expect(codes).toEqual(['ok', 'not-granted'])
    await until(async () => (await editor.locator('#title').innerText()) === 'a.md')
    expect(await shown(editor).innerText()).toBe('open me')
  })
})

// A real 1x1 png
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201ab4f5e0b0000000049454e44ae426082', 'hex')

describe('images in a view', () => {
  it("shows a note's image inside the plugin's read scope from a URL the plugin never holds, and none outside it", async () => {
    const { app, editor, folder } = await started({
      plugins: {
        board: { granted: [{ type: 'ui.view' }, { type: 'luoshu.read', paths: ['pics/**'] }], manifest: { views: view('cards') } },
      },
    })
    await mkdir(path.join(folder, 'pics'))
    await writeFile(path.join(folder, 'pics', 'dot.png'), PNG)
    await writeFile(path.join(folder, 'secret.png'), PNG)
    const board = await pluginWorker(app, 'board')
    await until(async () => (await heard(board)).some(event => event.topic === 'view.opened'))
    await drive(board, async scope => {
      const opened = scope.heard.find(event => event.topic === 'view.opened') as unknown as { instance: string }
      await scope.ctx.ui.views.draw(opened.instance, {
        kind: 'box', id: 'root',
        children: [{ kind: 'image', id: 'shown', path: 'pics/dot.png', alt: 'shown' }, { kind: 'image', id: 'refused', path: 'secret.png', alt: 'refused' }],
      })
    })
    const image = (alt: string) => editor.locator(`#editors .hetu-image[alt="${alt}"]`)
    await until(async () => (await image('shown').evaluate(element => (element as HTMLImageElement).naturalWidth)) === 1)
    expect(await image('shown').getAttribute('src')).toMatch(/^hetu:\/\/images\/[0-9a-f]{32}$/)
    expect(await image('refused').getAttribute('src')).toBe(null)
    // A failed load, as a second request for a URL used once is, asks for one new URL and no more
    const first = await image('shown').getAttribute('src')
    await image('shown').evaluate(element => element.dispatchEvent(new Event('error')))
    await until(async () => (await image('shown').getAttribute('src')) !== first)
    const second = await image('shown').getAttribute('src')
    expect(second).toMatch(/^hetu:\/\/images\/[0-9a-f]{32}$/)
    await until(async () => (await image('shown').evaluate(element => (element as HTMLImageElement).naturalWidth)) === 1)
    await image('shown').evaluate(element => element.dispatchEvent(new Event('error')))
    // A late reload of the image after the error event would show as a new source within this time, so 500 ms is given before the source is read as the second one still
    await new Promise(resolve => setTimeout(resolve, 500))
    expect(await image('shown').getAttribute('src')).toBe(second)
    expect(JSON.stringify(await heard(board))).not.toContain('hetu://images')
  })
})

describe('note tabs past the room of their strip', () => {
  it('stand behind +n, which Tab reaches from the current tab and whose list the keys walk, pick from and close, as a press outside does', async () => {
    const names = Array.from({ length: 8 }, (_, at) => `a note with a long name ${at}.md`)
    const { editor } = await started({ notes: Object.fromEntries(names.map(name => [name, name])) })
    for (const name of names) await open(editor, name)
    const more = editor.locator('#editors .tab-more')
    const list = editor.locator('#tab-more-list')
    await until(async () => (await more.count()) === 1)
    // +n stands before the last note's tab is laid
    await until(async () => noteTab(editor, names[7]!).isVisible(), 'the last note\'s tab')
    expect(await noteTab(editor, names[0]!).isVisible()).toBe(false)
    await noteTab(editor, names[7]!).focus()
    await editor.keyboard.press('Tab')
    expect(await more.evaluate(element => element === document.activeElement)).toBe(true)
    await editor.keyboard.press('Enter')
    await until(async () => (await list.locator('[role="menuitem"]').count()) > 0)
    await editor.keyboard.press('Escape')
    await until(async () => (await list.count()) === 0)
    await until(async () => more.evaluate(element => element === document.activeElement))
    await editor.keyboard.press('Enter')
    await editor.keyboard.press('ArrowDown')
    await editor.keyboard.press('Home')
    await editor.keyboard.press('Enter')
    await until(async () => (await editor.locator('#title').innerText()) === names[0])
    expect(await list.count()).toBe(0)
    expect(await noteTab(editor, names[0]!).isVisible()).toBe(true)
    await more.click()
    await until(async () => (await list.count()) === 1)
    await editor.locator('.editor:not([hidden]) .cm-content').click()
    await until(async () => (await list.count()) === 0)
  })

  const eight = Array.from({ length: 8 }, (_, at) => `a note with a long name ${at}.md`)
  const inBody = (editor: Page) => editor.evaluate(() => (document.activeElement as HTMLElement).title || document.activeElement!.className || document.activeElement!.tagName)
  const rows = (editor: Page) => editor.locator('#tab-more-list [role="menuitem"]')
  const focusedRow = (editor: Page) => editor.evaluate(() => (document.activeElement as HTMLElement).dataset.of ?? null)

  // Eight notes open in a window too narrow for their tabs, the one named current
  async function crowded(current: number, setup: Setup = {}) {
    const made = await started({ ...setup, notes: { ...Object.fromEntries(eight.map(name => [name, name])), ...setup.notes } })
    await resize(made.app, made.editor, 1100)
    for (const name of eight) await open(made.editor, name)
    await open(made.editor, eight[current]!)
    const more = made.editor.locator('#editors .tab-more')
    await until(async () => (await more.count()) === 1)
    return { ...made, more, list: made.editor.locator('#tab-more-list') }
  }

  it('hands no key pressed in the list to a plugin\'s binding', async () => {
    const granted: Capability[] = [{ type: 'ui.view' }, { type: 'ui.command' }]
    const { app, editor, more, list } = await crowded(7, { plugins: { quick: { granted, manifest: { views: view('list') } } } })
    const worker = await pluginWorker(app, 'quick')
    await drive(worker, async scope => {
      const on = (scope.ctx.editor.on as unknown as (topic: string, listener: (event: { topic: string }) => void) => void).bind(scope.ctx.editor)
      on('command', event => scope.heard.push(event))
      await scope.ctx.editor.bind!([{ key: 'Mod-p', command: 'inside' }, { key: 'Mod-j', command: 'outside' }])
    })
    const commands = async () => (await heard(worker)).flatMap(event => event.topic === 'editor.command' ? [(event as unknown as { command: string }).command] : [])
    await more.click()
    await until(async () => (await focusedRow(editor)) !== null)
    await editor.keyboard.press('ControlOrMeta+p')
    // Another key on a button outside the list reaches the plugin, which hears its keys in their order
    await editor.keyboard.press('Escape')
    await until(async () => (await list.count()) === 0)
    await editor.locator('#views').focus()
    await editor.keyboard.press('ControlOrMeta+j')
    await until(async () => (await commands()).includes('outside'))
    expect(await commands()).toEqual(['outside'])
  })

  it('types nothing into a note picked by an Enter still held, from the list or on its tab', async () => {
    const { editor, more, list } = await crowded(7)
    const focused = () => editor.evaluate(() => document.activeElement?.closest('.editor:not([hidden])') != null)
    await more.focus()
    await editor.keyboard.press('ArrowDown')
    await until(async () => (await focusedRow(editor)) !== null)
    const picks = [
      async () => editor.keyboard.down('Enter'),
      async () => {
        await editor.locator('#editors [data-hetu-tab^="n"][aria-selected="false"]:not([hidden])').first().focus()
        await editor.keyboard.down('Enter')
      },
    ]
    for (const pick of picks) {
      const before = await editor.locator('#title').innerText()
      await pick()
      await until(async () => (await editor.locator('#title').innerText()) !== before)
      await until(focused, 'focus in the note picked')
      // Each down while the key is down repeats
      for (let repeat = 0; repeat < 3; repeat++) await editor.keyboard.down('Enter')
      await editor.keyboard.up('Enter')
      expect(await list.count()).toBe(0)
      const note = await editor.locator('#title').innerText()
      // The next key is the note's again
      await editor.keyboard.type('x')
      await until(async () => (await shown(editor).innerText()) === `x${note}`, 'the letter alone typed into the note')
    }
  })

  it('leave a note dropped on the editor its focus, though a tab lost its own to +n while the note was read', async () => {
    const names = eight.slice(0, 4)
    const { app, editor } = await started({ notes: Object.fromEntries([...names, 'slow.md'].map(name => [name, name])) })
    await resize(app, editor, 1600)
    for (const name of names) await open(editor, name)
    const from = (await editor.locator('#editors').getByRole('button', { name: 'slow.md', exact: true }).boundingBox())!
    const over = (await shown(editor).boundingBox())!
    await slowReads(app, 2000)
    await editor.mouse.move(from.x + 10, from.y + from.height / 2)
    await editor.mouse.down()
    await editor.mouse.move(over.x + over.width / 2, over.y + 60, { steps: 8 })
    await until(async () => editor.locator('#drop-mark').isVisible())
    await noteTab(editor, names[0]!).focus()
    await editor.mouse.up()
    await resize(app, editor, 800)
    await until(async () => (await inBody(editor)) === names[3], 'focus on the current tab, its own tab behind +n')
    await until(async () => (await editor.locator('#title').innerText()) === 'slow.md')
    await until(async () => editor.evaluate(() => document.activeElement?.closest('.editor:not([hidden])') != null), 'focus in the note dropped')
  })

  it('leave a note dropped on the editor its focus, though a note closed by Ctrl+W once its save landed, while the note was read', async () => {
    const names = eight.slice(0, 4)
    const { app, editor, folder } = await started({ notes: Object.fromEntries([...names, 'slow.md'].map(name => [name, name])) })
    await resize(app, editor, 1600)
    for (const name of names) await open(editor, name)
    const from = (await editor.locator('#editors').getByRole('button', { name: 'slow.md', exact: true }).boundingBox())!
    const over = (await shown(editor).boundingBox())!
    // The dropped note's read alone, so the save lands while it is under way
    await slowReads(app, 2000, 'slow.md')
    const land = await heldWrites(app, folder)
    await editor.mouse.move(from.x + 10, from.y + from.height / 2)
    await editor.mouse.down()
    await editor.mouse.move(over.x + over.width / 2, over.y + 60, { steps: 8 })
    await until(async () => editor.locator('#drop-mark').isVisible())
    await shown(editor).focus()
    await editor.keyboard.type('typed ')
    await editor.keyboard.press('ControlOrMeta+s')
    await editor.keyboard.press('ControlOrMeta+w')
    await editor.mouse.up()
    expect(await noteTab(editor, names[3]!).count(), 'the close waits on its save').toBe(1)
    await land()
    await until(async () => (await noteTab(editor, names[3]!).count()) === 0, 'the note closed')
    expect(await editor.locator('#title').innerText(), 'the dropped note still on its way').not.toBe('slow.md')
    await until(async () => (await editor.locator('#title').innerText()) === 'slow.md')
    await until(async () => editor.evaluate(() => document.activeElement?.closest('.editor:not([hidden])') != null), 'focus in the note dropped')
  })

  it('ends a view\'s long row in the list with …, its owner\'s id whole', async () => {
    // The longest title a view may have
    const views = { long: { title: 'about the board '.repeat(4).trim().padEnd(64, '.'), kind: 'view' } }
    const { editor } = await crowded(7, { plugins: { board: { granted: viewer, manifest: { views } } } })
    await until(async () => (await editor.locator('#editors .hetu-title', { hasText: 'board ·' }).count()) > 0)
    // Into main among the notes, where a view may go behind +n
    await toMain(editor, 'board ·')
    await noteTab(editor, eight[7]!).click()
    const row = rows(editor).filter({ hasText: 'board ·' })
    await editor.locator('#editors .tab-more').click()
    await until(async () => (await row.count()) > 0)
    const drawn = await row.first().evaluate(element => {
      const name = element.querySelector<HTMLElement>('.tab-viewname')!
      const range = document.createRange()
      range.setStart(name.firstChild!, 0)
      range.setEnd(name.firstChild!, 'board'.length)
      const [at, id] = [name.getBoundingClientRect(), range.getBoundingClientRect()]
      const list = document.getElementById('tab-more-list')!
      return { cut: name.scrollWidth > name.clientWidth, ends: getComputedStyle(name).textOverflow, whole: id.left >= at.left && id.right <= at.right, sideways: list.scrollWidth > list.clientWidth }
    })
    expect(drawn).toEqual({ cut: true, ends: 'ellipsis', whole: true, sideways: false })
  })

  it('closes the list as a slow open shows its note, so no key is typed under the list', async () => {
    const { app, editor, more, list } = await crowded(7, { notes: { 'slow.md': 'slow' } })
    await slowReads(app, 2000)
    await editor.locator('#editors').getByRole('button', { name: 'slow.md', exact: true }).click()
    await more.click()
    await until(async () => (await list.count()) === 1)
    await until(async () => (await editor.locator('#title').innerText()) === 'slow.md')
    expect(await list.count()).toBe(0)
  })

  it('doesn\'t open the list again for an Enter still held on the button', async () => {
    const { editor, more, list } = await crowded(7)
    await more.focus()
    await editor.keyboard.down('Enter')
    await until(async () => (await list.count()) === 1)
    await editor.keyboard.press('Escape')
    await until(async () => more.evaluate(element => element === document.activeElement))
    // The key is still down, so this one repeats
    await editor.keyboard.down('Enter')
    // A press opens the list at once, so 100 ms with no list is one that was never opened
    await tick(100)
    expect(await list.count()).toBe(0)
    await editor.keyboard.up('Enter')
  })

  it('moves focus to the current tab from a tab or a +n button that goes away, never to the page', async () => {
    const names = eight.slice(0, 4)
    const { app, editor } = await started({ notes: Object.fromEntries(names.map(name => [name, name])) })
    await resize(app, editor, 1600)
    for (const name of names) await open(editor, name)
    const more = editor.locator('#editors .tab-more')
    await until(async () => (await more.count()) === 0)
    await noteTab(editor, names[0]!).focus()
    await resize(app, editor, 800)
    await until(async () => (await more.count()) === 1)
    await until(async () => !(await noteTab(editor, names[0]!).isVisible()))
    await until(async () => (await inBody(editor)) === names[3], 'focus on the current tab, its own tab behind +n')
    await more.focus()
    await resize(app, editor, 1600)
    await until(async () => (await more.count()) === 0)
    await until(async () => (await inBody(editor)) === names[3], 'focus on the current tab, the button gone')
  })

  it('keeps focus on the same note\'s row as the window narrows and notes change under the open list', async () => {
    const granted: Capability[] = [...viewer, { type: 'luoshu.read', paths: ['**'] }, { type: 'ui.edit', paths: ['**'] }]
    const { app, editor, more, list } = await crowded(0, { notes: { 'later.md': 'later' }, plugins: { rows: { granted, manifest: { views: view('rows') } } } })
    const worker = await pluginWorker(app, 'rows')
    await more.click()
    await until(async () => (await focusedRow(editor)) !== null)
    const at = await focusedRow(editor)
    const count = await rows(editor).count()
    await resize(app, editor, 800)
    await until(async () => (await rows(editor).count()) > count)
    expect(await focusedRow(editor)).toBe(at)
    // A note behind +n is edited and another opens behind the current one
    await drive(worker, async scope => {
      const open = await scope.ctx.editor.instances!() as { instance: string, version: number, path: string }[]
      const last = open.find(each => each.path.endsWith('7.md'))!
      // The note's text is its file name, 28 long
      await scope.ctx.editor.edit!(last.instance, last.version, [[0, 'x'], 28])
      await scope.ctx.editor.open!('later.md')
    })
    await until(async () => (await rows(editor).filter({ hasText: 'later' }).count()) === 1)
    await until(async () => (await rows(editor).filter({ hasText: 'name 7' }).locator('.tab-unsaved').count()) === 1)
    expect(await focusedRow(editor)).toBe(at)
    expect(await list.count()).toBe(1)
  })

  it('closes the list at a press in a plugin\'s frame', async () => {
    const plugins = {
      board: {
        granted: viewer, files: { 'board.html': '<!doctype html><p>frame</p>' },
        manifest: { entries: { worker: 'worker.js', frames: { board: 'board.html' } }, views: { board: { title: 'Board', kind: 'view', frame: 'board' } } },
      },
    }
    const { editor, more, list } = await crowded(7, { plugins })
    const frame = editor.locator('#editors iframe')
    await until(async () => frame.isVisible())
    await more.click()
    await until(async () => (await list.count()) === 1)
    await frame.click()
    await until(async () => (await list.count()) === 0)
  })

  it('keeps a long name\'s status word in sight in the list', async () => {
    const long = `${'a very long name '.repeat(12)}.md`
    const { app, editor } = await started({ notes: { [long]: 'long', ...Object.fromEntries(eight.map(name => [name, name])) } })
    await resize(app, editor, 1100)
    await open(editor, long)
    await editor.keyboard.type('x')
    for (const name of eight) await open(editor, name)
    await editor.locator('#editors .tab-more').click()
    const row = rows(editor).filter({ hasText: 'a very long name' })
    const mark = (await row.locator('.tab-mark').boundingBox())!
    const box = (await editor.locator('#tab-more-list').boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(1100)
    expect(mark.x + mark.width).toBeLessThanOrEqual(box.x + box.width)
  })

  it('keeps a name whole and lets its folder give way, two notes sharing a file name', async () => {
    const paths = ['Meeting notes for the client/Plan of the quarter.md', 'Weekly review of everything/Plan of the quarter.md']
    const { app, editor, folder } = await started({})
    for (const each of paths) {
      await mkdir(path.join(folder, path.dirname(each)))
      await writeFile(path.join(folder, each), each)
    }
    await resize(app, editor, 900)
    for (const each of paths) await open(editor, each)
    const measured = () => editor.locator('[data-hetu-tab^="n"]:not([hidden])').evaluateAll(tabs => tabs.map(tab => {
      const cut = (part: string) => tab.querySelector(part)!.scrollWidth > tab.querySelector(part)!.clientWidth
      return { name: tab.querySelector('.tab-name')!.textContent, nameClipped: cut('.tab-name'), folderClipped: cut('.tab-folder') }
    }))
    await until(async () => (await measured()).some(each => each.folderClipped), 'a folder giving way')
    const picture = process.env.HETU_TAB_PICTURE
    if (picture !== undefined) await editor.screenshot({ path: picture })
    for (const each of await measured()) expect(each).toMatchObject({ name: 'Plan of the quarter', nameClipped: false })
  })

  it('draws a mark that sets the direction of text as U+FFFD in the tab, as the window\'s title does', async () => {
    const odd = 'a\u202eb.md'
    const { editor } = await started({ notes: { [odd]: 'odd' } })
    await open(editor, odd)
    await until(async () => (await noteTab(editor, odd).count()) === 1)
    expect(await noteTab(editor, odd).locator('.tab-name').textContent()).toBe('a\ufffdb')
    await until(async () => (await editor.title()) === 'a\ufffdb - hetu')
  })
})

describe('the current note', () => {
  const title = (editor: Page) => editor.locator('#title').innerText()
  const tab = noteTab
  const bar = (editor: Page) => editor.locator('#note-bar')
  const shownIsCurrent = (editor: Page) => editor.locator('.editor:not([hidden])').evaluateAll(shown => shown.length === 1 && shown[0]!.hasAttribute('data-hetu-current') && document.querySelectorAll('[data-hetu-current]').length === 1)
  const focusedIn = (editor: Page) => editor.evaluate(() => document.activeElement?.closest('.editor')?.hasAttribute('data-hetu-current') ?? false)

  it('is the one whose tab was clicked in the bar, the note bar, the editor, the keys typed next and what a save writes', async () => {
    const { editor, folder } = await started({ notes: { 'a.md': 'alpha', 'b.md': 'beta' } })
    await open(editor, 'a.md')
    await open(editor, 'b.md')
    await editor.keyboard.type('B')
    await until(async () => (await title(editor)) === 'b.md (unsaved)')
    await writeFile(path.join(folder, 'b.md'), 'changed outside')
    await until(async () => bar(editor).isVisible())

    await pickTab(editor, 'a.md')
    expect(await title(editor)).toBe('a.md')
    expect(await bar(editor).isVisible()).toBe(false)
    expect(await shown(editor).innerText()).toBe('alpha')
    expect(await shownIsCurrent(editor)).toBe(true)
    expect(await focusedIn(editor)).toBe(true)
    // The next key with no click in between
    await editor.keyboard.type('A')
    expect(await shown(editor).innerText()).toBe('Aalpha')
    await until(async () => (await title(editor)) === 'a.md (unsaved)')
    await until(async () => (await tab(editor, 'a.md').locator('.tab-unsaved').count()) === 1)
    await editor.keyboard.press('ControlOrMeta+s')
    await until(async () => (await title(editor)) === 'a.md')
    expect(await readFile(path.join(folder, 'a.md'), 'utf8')).toBe('Aalpha')
    expect(await readFile(path.join(folder, 'b.md'), 'utf8')).toBe('changed outside')

    await pickTab(editor, 'b.md')
    expect(await title(editor)).toBe('b.md (unsaved)')
    expect(await bar(editor).isVisible()).toBe(true)
    expect(await shown(editor).innerText()).toBe('Bbeta')
    expect(await shownIsCurrent(editor)).toBe(true)
    // A press of its own tab again leaves the keys in it
    await pickTab(editor, 'b.md')
    await editor.keyboard.type('C')
    expect(await shown(editor).innerText()).toBe('BCbeta')
  })

  it('comes back with focus from its own tab while main shows a view', async () => {
    const { editor } = await started({ notes: { 'a.md': 'alpha' }, plugins: { board: { granted: viewer, manifest: { views: view('cards') } } } })
    await open(editor, 'a.md')
    await until(async () => (await pressed(editor).count()) === 1)
    await toMain(editor, 'board · Cards')
    await pickTab(editor, 'a.md')
    expect(await title(editor)).toBe('a.md')
    expect(await shownIsCurrent(editor)).toBe(true)
    await editor.keyboard.type('A')
    expect(await shown(editor).innerText()).toBe('Aalpha')
  })

  it('closes the layer over it as its tab is clicked, its own tab too, so the next key is seen', async () => {
    // A tab is as wide as its name, so the names are long enough for the second tab to reach past the menu
    const [first, second] = ['a note with a long name.md', 'b note with a long name.md']
    const { editor } = await started({ notes: { [first]: 'alpha', [second]: 'beta' } })
    await open(editor, first)
    await open(editor, second)
    for (const [layer, name, key] of [['raw', first, 'A'], ['menu', second, 'B'], ['raw', second, 'C']] as const) {
      await editor.locator(layer === 'raw' ? '#raw-open' : '#views').click()
      expect(await editor.locator(`#${layer}`).isVisible()).toBe(true)
      // The menu lies under its button, over the left end of the tabs
      const { width } = (await tab(editor, name).boundingBox())!
      await tab(editor, name).click({ position: { x: width - 5, y: 5 } })
      expect(await editor.locator(`#${layer}`).isVisible()).toBe(false)
      expect(await focusedIn(editor)).toBe(true)
      await editor.keyboard.type(key)
      expect(await shown(editor).innerText()).toContain(key)
      await until(async () => (await title(editor)) === `${name} (unsaved)`, `the title to be "${name} (unsaved)"`)
    }
  })
})

describe('a note the human opens while main shows a view', () => {
  const tab = noteTab
  const row = (editor: Page, name: string) => editor.locator('#editors .hetu-button', { hasText: 'Open ' + name })
  const inNote = (editor: Page) => editor.evaluate(() => document.activeElement?.closest('.editor[data-hetu-current]:not([hidden])') !== null)

  // A list of notes in a side and a view that main can show
  async function listed(names: string[]) {
    const made = await started({
      notes: Object.fromEntries(names.map(name => [name, `text of ${name}`])),
      plugins: {
        files: { granted: [...viewer, { type: 'luoshu.list', paths: ['**'] }], manifest: { views: view('rows') } },
        board: { granted: viewer, manifest: { views: view('cards') } },
      },
    })
    const worker = await pluginWorker(made.app, 'files')
    await until(async () => (await heard(worker)).some(event => event.topic === 'view.opened'))
    await drive(worker, async scope => {
      const opened = scope.heard.find(event => event.topic === 'view.opened') as unknown as { instance: string }
      await scope.ctx.ui.views!.draw!(opened.instance, {
        kind: 'box', id: 'root', children: ['a.md', 'b.md', 'c.md'].map(name => ({ kind: 'button', id: name.replace('.', '-'), text: 'Open ' + name, drag: { type: 'note', value: name } })),
      })
    })
    await until(async () => (await row(made.editor, 'c.md').count()) === 1)
    return made
  }

  it('from a plugin\'s list is in main with focus as from its tab: the current one again, one not open yet, one open behind and by Enter', async () => {
    const { editor } = await listed(['a.md', 'b.md'])
    await row(editor, 'a.md').click()
    await until(async () => (await editor.locator('#title').innerText()) === 'a.md')
    for (const [name, how] of [['a.md', 'click'], ['b.md', 'click'], ['a.md', 'click'], ['a.md', 'Enter']] as const) {
      await toMain(editor, 'board · Cards')
      if (how === 'click') await row(editor, name).click()
      else await row(editor, name).press('Enter')
      await until(async () => (await editor.locator('#title').innerText()).startsWith(name), `the title to start with ${name}`)
      await until(() => inNote(editor))
      expect(await shown(editor).innerText()).toContain(`text of ${name}`)
      await editor.keyboard.type('T')
      await until(async () => (await tab(editor, name).locator('.tab-unsaved').count()) === 1, `the tab ${name} to read "${name} (unsaved)"`)
      await until(async () => (await shown(editor).innerText()).startsWith('T'))
      await editor.keyboard.press('ControlOrMeta+z')
    }
  })

  it('closes a layer open over it, and one that can\'t be opened leaves the view in main', async () => {
    const { editor } = await listed(['a.md'])
    // With no note to follow the window's title names none
    await row(editor, 'c.md').click()
    await until(async () => (await editor.locator('#title').innerText()).startsWith('"c.md"'))
    expect(await editor.title()).toBe('hetu')
    await row(editor, 'a.md').click()
    await until(async () => (await editor.locator('#title').innerText()) === 'a.md')
    await editor.locator('#raw-open').click()
    await row(editor, 'a.md').click()
    await until(async () => !(await editor.locator('#raw').isVisible()))
    await until(() => inNote(editor))
    await toMain(editor, 'board · Cards')
    await row(editor, 'c.md').click()
    await until(async () => (await editor.locator('#title').innerText()).startsWith('"c.md"'))
    expect(await editor.locator('.editor:not([hidden])').count()).toBe(0)
    // The window's title stays with the note worked in while the bar says the open failed
    expect(await editor.title()).toBe('a - hetu')
  })
})

describe('a press in the note bar that takes its button with it', () => {
  const bar = (editor: Page) => editor.locator('#note-bar')
  const button = (editor: Page, name: string) => bar(editor).getByRole('button', { name })
  const inNote = (editor: Page) => editor.evaluate(() => document.activeElement?.closest('.editor[data-hetu-current]') !== null)

  // The note typed in and changed outside, which the bar says
  async function offered(setup: Setup = {}) {
    const made = await started({ notes: { 'a.md': 'alpha' }, ...setup })
    const { editor, folder } = made
    await open(editor, 'a.md')
    await editor.keyboard.type('1')
    await until(async () => (await editor.locator('#title').innerText()) === 'a.md (unsaved)')
    await writeFile(path.join(folder, 'a.md'), 'outside')
    await until(async () => (await button(editor, 'Keep mine').count()) === 1)
    return made
  }

  it('gives focus to the note, whose next key lands in it and a key still held from the press doesn\'t', async () => {
    const { editor } = await offered()
    await button(editor, 'Keep mine').focus()
    await editor.keyboard.down('Enter')
    await until(async () => !(await bar(editor).isVisible()))
    await until(() => inNote(editor))
    await editor.keyboard.down('Enter')
    await editor.keyboard.down('Enter')
    await editor.keyboard.up('Enter')
    await editor.keyboard.type('2')
    expect(await shown(editor).innerText()).toBe('12alpha')
    // Held afresh it repeats
    await editor.keyboard.down('3')
    await editor.keyboard.down('3')
    await editor.keyboard.up('3')
    expect(await shown(editor).innerText()).toBe('1233alpha')
  })

  it('gives focus to the note by mouse, with the bar back for another notice or gone once the press is answered', async () => {
    const { editor } = await offered()
    await button(editor, 'Reload').click()
    await until(async () => (await button(editor, 'Restore').count()) === 1)
    await until(() => inNote(editor))
    await button(editor, 'Discard').click()
    await until(async () => !(await bar(editor).isVisible()))
    await until(() => inNote(editor))
    await editor.keyboard.type('2')
    expect(await shown(editor).innerText()).toContain('2')
  })

  it('gives focus to the layer open over the note, and to the title while main shows a view', async () => {
    const { editor, folder } = await offered({ plugins: { board: { granted: viewer, manifest: { views: view('cards') } } } })
    await editor.locator('#raw-open').click()
    await button(editor, 'Keep mine').click()
    await until(async () => !(await bar(editor).isVisible()))
    expect(await editor.evaluate(() => document.activeElement?.id)).toBe('raw')
    await editor.keyboard.press('Escape')
    await toMain(editor, 'board · Cards')
    await writeFile(path.join(folder, 'a.md'), 'outside again')
    await until(async () => (await button(editor, 'Keep mine').count()) === 1)
    await button(editor, 'Keep mine').click()
    await until(async () => !(await bar(editor).isVisible()))
    expect(await editor.evaluate(() => document.activeElement?.id)).toBe('title')
  })
})

describe('a note that can\'t be opened', () => {
  it('is named in quotes with why in the bar, until the human works in the note in front, never at a plugin\'s edit of it', async () => {
    const granted: Capability[] = [...viewer, { type: 'luoshu.read', paths: ['**'] }, { type: 'ui.edit', paths: ['**'] }]
    const { app, editor, folder } = await started({ notes: { 'a.md': 'alpha' }, plugins: { rows: { granted, manifest: { views: view('rows') } } } })
    const worker = await pluginWorker(app, 'rows')
    await until(async () => (await heard(worker)).some(event => event.topic === 'view.opened'))
    await drive(worker, async scope => {
      const opened = scope.heard.find(event => event.topic === 'view.opened') as unknown as { instance: string }
      await scope.ctx.ui.views.draw(opened.instance, { kind: 'box', id: 'root', children: [{ kind: 'button', id: 'gone', text: 'Open gone', drag: { type: 'note', value: 'gone.md' } }] })
    })
    const title = () => editor.locator('#title').innerText()
    const failed = '"gone.md" couldn\'t be opened, no note is there'
    const row = editor.locator('#editors .hetu-button', { hasText: 'Open gone' })
    await until(async () => (await row.count()) === 1)
    await row.click()
    await until(async () => (await title()) === failed)
    await open(editor, 'a.md')
    await row.click()
    await until(async () => (await title()) === failed)
    // A tab click on the note still in front is a note shown
    await pickTab(editor, 'a.md')
    await until(async () => (await title()) === 'a.md')
    await row.click()
    await until(async () => (await title()) === failed)
    await drive(worker, async scope => {
      const [open] = await scope.ctx.editor.instances!() as { instance: string, version: number }[]
      await scope.ctx.editor.edit!(open!.instance, open!.version, [[0, 'Plugin '], 5])
    })
    await until(async () => (await shown(editor).innerText()) === 'Plugin alpha')
    await until(async () => (await noteTab(editor, 'a.md').locator('.tab-unsaved').count()) === 1)
    expect(await title()).toBe(failed)
    await shown(editor).click()
    await editor.keyboard.type('A')
    await until(async () => (await title()) === 'a.md (unsaved)')
    // A note the plugin opens behind it at that path ends them too
    await row.click()
    await until(async () => (await title()) === failed)
    await writeFile(path.join(folder, 'gone.md'), 'here now')
    await drive(worker, async scope => { await scope.ctx.editor.open!('gone.md') })
    await until(async () => (await title()) === 'a.md (unsaved)')
    expect(await editor.locator('body').innerText()).not.toContain('not-found')
  })
})

describe('the page\'s own layers', () => {
  const menu = (editor: Page) => editor.locator('#menu')
  const raw = (editor: Page) => editor.locator('#raw')
  const layers = async (editor: Page) => [await menu(editor).isVisible(), await raw(editor).isVisible()]
  const inLayer = (editor: Page) => editor.evaluate(() => document.activeElement?.id)
  const inNote = (editor: Page) => editor.evaluate(() => document.activeElement?.closest('.editor[data-hetu-current]') !== null)

  it('never stack: the menu and the real text close each other and Escape closes the one open, focus back in the note', async () => {
    const { editor } = await started({ notes: { 'a.md': 'alpha' } })
    await open(editor, 'a.md')
    await editor.locator('#views').click()
    expect(await layers(editor)).toEqual([true, false])
    await editor.keyboard.press('ControlOrMeta+/')
    expect(await layers(editor)).toEqual([false, true])
    expect(await inLayer(editor)).toBe('raw')
    await until(async () => (await editor.locator('#raw-text').innerText()) === 'alpha')
    await editor.locator('#views').click()
    expect(await layers(editor)).toEqual([true, false])
    expect(await inLayer(editor)).toBe('menu')
    await editor.keyboard.press('Escape')
    expect(await layers(editor)).toEqual([false, false])
    await editor.keyboard.type('A')
    expect(await shown(editor).innerText()).toBe('Aalpha')
    await editor.keyboard.press('ControlOrMeta+/')
    await editor.keyboard.press('Escape')
    expect(await layers(editor)).toEqual([false, false])
    await editor.keyboard.type('B')
    expect(await shown(editor).innerText()).toBe('ABalpha')
    // Each button closes its own layer again, as does its Close
    await editor.locator('#raw-open').click()
    expect(await layers(editor)).toEqual([false, true])
    await editor.locator('#raw-close').click()
    await editor.locator('#views').click()
    await editor.locator('#menu-close').click()
    expect(await layers(editor)).toEqual([false, false])
  })

  it('are drawn in their element of the core layer and nowhere else in the page', async () => {
    const { editor } = await started({ notes: { 'a.md': 'alpha' } })
    await open(editor, 'a.md')
    const around = () => editor.evaluate(() => [...document.body.children].map(child => child.id || child.tagName))
    const before = await around()
    for (const [button, layer] of [['#views', menu(editor)], ['#raw-open', raw(editor)]] as const) {
      expect(await layer.count()).toBe(0)
      await editor.locator(button).click()
      await until(() => layer.isVisible(), DRAWN, `the layer of ${button} to show`)
      expect(await layer.evaluate(element => element.closest('#core-layer > #page-layers') !== null)).toBe(true)
      expect(await layer.getAttribute('role')).toBe('dialog')
      expect(await around()).toEqual(before)
      await editor.keyboard.press('Escape')
      await until(async () => (await layer.count()) === 0, DRAWN, `the layer of ${button} to be gone`)
    }
  })

  // A press goes to what is under it, and the keys after it to the note, but for a press that closed the menu
  it('close at a press outside of them, once at their own button, but for the real text, which stays', async () => {
    // A plugin named after the opener has its view on the right side, clear of the menu, which lies over the left one
    const { editor } = await started({ notes: { 'a.md': 'alpha' }, plugins: { pins: { granted: viewer, manifest: { views: view('cards') } } } })
    await open(editor, 'a.md')
    const field = editor.locator('#editors .hetu-surface:not([hidden]) .hetu-input')
    await until(async () => (await field.count()) === 1)
    // With no line over the bar the menu leaves its button in reach
    await editor.locator('#banner button').click()
    await editor.locator('#views').click()
    await until(() => menu(editor).isVisible(), DRAWN)
    await menu(editor).locator('h2').first().click()
    await field.click()
    await until(async () => (await menu(editor).count()) === 0, DRAWN)
    // A late move of focus off the field after the menu closed would show within this time, so 200 ms is given before the focus is read as still in it
    await tick(200)
    expect(await editor.evaluate(() => document.activeElement?.className)).toContain('hetu-input')
    // Held as a hand holds it, so main's word of the press comes before the click
    for (const opens of [true, false, true, false]) {
      await editor.locator('#views').click({ delay: 150 })
      await until(async () => (await menu(editor).count()) === (opens ? 1 : 0), DRAWN, `the menu to be ${opens ? 'open' : 'shut'}`)
      // A late change of the menu after the click would show within this time, so 200 ms is given before it is counted as open or closed as the click made it
      await tick(200)
      expect(await menu(editor).count()).toBe(opens ? 1 : 0)
    }
    expect(await inNote(editor)).toBe(true)
    await editor.locator('#raw-open').click()
    await until(() => raw(editor).isVisible(), DRAWN)
    await field.click()
    // The click in the field must keep the raw view open and a late close would show within this time, so 400 ms is given before it is read as visible with focus in the field
    await tick(400)
    expect(await raw(editor).isVisible()).toBe(true)
    expect(await editor.evaluate(() => document.activeElement?.className)).toContain('hetu-input')
    // By its key from wherever focus is, as the note takes it
    await editor.keyboard.press('ControlOrMeta+/')
    await until(async () => (await raw(editor).count()) === 0, DRAWN)
    await until(() => inNote(editor), DRAWN)
  })

  it('close one at a press of Escape, held or not, and none at one a handler claimed', async () => {
    const { editor } = await started({ notes: { 'a.md': 'alpha' } })
    await open(editor, 'a.md')
    for (const [button, layer] of [['#views', menu(editor)], ['#raw-open', raw(editor)]] as const) {
      await editor.locator(button).click()
      await until(() => layer.isVisible(), DRAWN, `the layer of ${button} to show`)
      await layer.evaluate(element => element.addEventListener('keydown', event => event.preventDefault(), { once: true }))
      await editor.keyboard.press('Escape')
      // A layer whose key event was prevented must stay open past the Escape and a late close would show within this time, so 200 ms is given before it is read as visible
      await tick(200)
      expect(await layer.isVisible()).toBe(true)
      await editor.keyboard.down('Escape')
      await until(async () => (await layer.count()) === 0, DRAWN, `the layer of ${button} to be gone`)
      await until(() => inNote(editor), DRAWN)
      await editor.keyboard.up('Escape')
    }
  })

  it('keep the keys pressed in them from the plugins\' bindings', async () => {
    const { app, editor } = await started({ notes: { 'a.md': 'alpha' }, plugins: { board: { granted: [{ type: 'ui.command' }] } } })
    await open(editor, 'a.md')
    const worker = await pluginWorker(app, 'board')
    await drive(worker, async scope => {
      const editor = scope.ctx.editor as unknown as { on(topic: string, hear: (event: { topic: string }) => void): void, bind(keys: object[]): Promise<void> }
      editor.on('command', event => scope.heard.push(event))
      await editor.bind([{ key: 'Mod-k', command: 'here' }])
    })
    const commands = async () => (await heard(worker)).filter(event => event.topic === 'editor.command').length
    await editor.locator('#views').click()
    await until(async () => (await inLayer(editor)) === 'menu', DRAWN)
    await editor.keyboard.press('ControlOrMeta+k')
    for (const control of ['#menu-close', '#menu [role="radio"][aria-checked="true"]']) {
      await editor.locator(control).first().focus()
      await editor.keyboard.press('ControlOrMeta+k')
    }
    // The key in a control that claims it must not reach the plugin and a late command would show within this time, so 300 ms is given before the commands are counted as none
    await tick(300)
    expect(await commands()).toBe(0)
    await editor.keyboard.press('ControlOrMeta+/')
    await until(async () => (await inLayer(editor)) === 'raw', DRAWN)
    await editor.keyboard.press('ControlOrMeta+k')
    // The key in the raw view must not reach the plugin and a late command would show within this time, so 300 ms is given before the commands are counted as none
    await tick(300)
    expect(await commands()).toBe(0)
    // The same key on the bar is the plugin's
    await editor.locator('#views').focus()
    await editor.keyboard.press('ControlOrMeta+k')
    await until(async () => (await commands()) === 1, DRAWN)
  })

  it('never give focus back to a frame, to the note instead', async () => {
    const html = '<!doctype html><html><body style="margin:0;height:100vh"></body></html>'
    const manifest = { views: view('cards', { frame: 'board' }), entries: { worker: 'worker.js', frames: { board: 'board.html' } } }
    const { editor, dataDir } = await started({ notes: { 'a.md': 'alpha' }, plugins: { board: { granted: viewer, manifest, files: { 'board.html': html } } } })
    await open(editor, 'a.md')
    const frame = editor.locator('#editors iframe.hetu-frame')
    await until(async () => ((await frame.boundingBox())?.width ?? 0) > 0)
    for (const [button, layer] of [['#views', menu(editor)], ['#raw-open', raw(editor)]] as const) {
      const box = (await frame.boundingBox())!
      await editor.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
      await until(async () => (await editor.evaluate(() => document.activeElement?.tagName)) === 'IFRAME', DRAWN)
      await editor.locator(button).click()
      await until(() => layer.isVisible(), DRAWN, `the layer of ${button} to show`)
      await editor.keyboard.press('Escape')
      await until(async () => (await layer.count()) === 0, DRAWN, `the layer of ${button} to be gone`)
      await until(() => inNote(editor), DRAWN)
      // A late move of focus out of the note after the layer closed would show within this time, so 800 ms is given before the focus is read as still in the note
      await tick(800)
      expect(await inNote(editor)).toBe(true)
    }
    expect(await logged(dataDir, 'frame.focus-taken')).toBe(false)
  })

  it('that can\'t be drawn says so and leaves the other, the note and what it holds as they were', async () => {
    const { editor } = await started({ notes: { 'a.md': 'alpha' } })
    await open(editor, 'a.md')
    await editor.keyboard.type('1')
    await editor.evaluate(() => {
      const real = document.createElement.bind(document)
      document.createElement = ((tag: string, options?: ElementCreationOptions) => {
        if (tag === 'ul') throw new Error('planted')
        return real(tag, options)
      }) as typeof document.createElement
    })
    await editor.locator('#views').click()
    const alert = editor.getByRole('alert')
    await until(async () => (await alert.count()) === 1, DRAWN)
    expect(await alert.innerText()).toBe('hetu couldn’t draw the Views menu. Your notes still work below. Save them, then quit and start hetu again')
    expect(await alert.isVisible()).toBe(true)
    expect(await menu(editor).count()).toBe(0)
    expect(await editor.locator('#bar').getByRole('button').allInnerTexts()).toEqual(['Real text', 'Views and look', 'Plugins and security…', ...(process.platform === 'darwin' ? [] : ['Minimize', 'Maximize', 'Close'])])
    await editor.locator('#raw-open').click()
    await until(async () => (await editor.locator('#raw-text').innerText()) === '1alpha', DRAWN)
    await editor.keyboard.press('Escape')
    await until(() => inNote(editor), DRAWN)
    await editor.keyboard.type('2')
    expect(await shown(editor).innerText()).toContain('2')
  })
})

describe('the real text over an editor that moves', () => {
  it('follows it', async () => {
    const { app, editor } = await started({ notes: { 'a.md': 'alpha' }, plugins: { board: { granted: viewer, manifest: { views: view('cards') } } } })
    await open(editor, 'a.md')
    await editor.keyboard.press('ControlOrMeta+/')
    await until(async () => (await editor.locator('#raw').count()) === 1, DRAWN)
    const over = async () => {
      const [text, note] = await Promise.all(['#raw', '.editor:not([hidden])'].map(async each => (await editor.locator(each).boundingBox())!))
      return (['x', 'y', 'width', 'height'] as const).every(side => Math.abs(text![side] - note![side]) < 2)
    }
    await until(over, DRAWN)
    const before = (await editor.locator('#raw').boundingBox())!
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(each => each.webContents.getURL() === 'hetu://editor/')!
      const [width, height] = window.getContentSize()
      window.setContentSize(width! - 100, height! - 60)
    })
    await until(async () => (await editor.locator('#raw').boundingBox())!.width !== before.width, DRAWN)
    await until(over, DRAWN)
  })
})

describe("the drawer's layout failing", () => {
  // The failure is made in the page: Math.min throws when the layout's sideMin calls it with the view's own minimum, as
  // each draw with a side does. The page is minified, so no function's name says who called
  it('leaves the plain layout with the notes still open and opening, logs it and draws again once the layout does', async () => {
    const own = 173
    const { app, editor } = await started({ notes: { 'a.md': 'alpha', 'b.md': 'beta' }, plugins: { board: { granted: viewer, manifest: { views: view('cards', { size: { min: own } }) } } } })
    const logged: string[] = []
    editor.on('console', message => {
      if (message.type() === 'error') logged.push(message.text())
    })
    await open(editor, 'a.md')
    await until(async () => (await shown(editor).innerText()) === 'alpha')
    await until(async () => (await editor.locator('#base .hetu-editor-place').count()) === 1)
    await editor.evaluate(least => {
      const real = Math.min
      const scope = window as unknown as { failLayout: boolean }
      scope.failLayout = true
      Math.min = (...values: number[]) => {
        if (scope.failLayout && values.length === 2 && values[0] === least) throw new Error('made to fail')
        return real(...values)
      }
    }, own)
    const resize = (by: number) => app.evaluate(({ BrowserWindow }, change) => {
      const window = BrowserWindow.getAllWindows().find(each => each.webContents.getURL() === 'hetu://editor/')!
      const [width, height] = window.getContentSize()
      window.setContentSize(width! + change, height!)
    }, by)
    await resize(-120)
    await until(async () => (await editor.locator('#base .hetu-plain').count()) === 1)
    await until(() => logged.some(text => text.includes('the layout failed')))
    expect(await shown(editor).innerText()).toBe('alpha')
    await open(editor, 'b.md')
    await until(async () => (await shown(editor).innerText()) === 'beta')
    expect(await editor.locator('#base .hetu-plain').count()).toBe(1)
    await editor.evaluate(() => {
      (window as unknown as { failLayout: boolean }).failLayout = false
    })
    await resize(120)
    await until(async () => (await editor.locator('#base .hetu-plain').count()) === 0)
    await until(async () => (await shown(editor).innerText()) === 'beta')
  })

  // The layout's answer spoiled in the page: each slot it draws is taken out of its skeleton, so it names boxes it
  // doesn't hold
  it('leaves the plain layout while the layout names a box it doesn\'t hold, logs it and draws again once it holds them', async () => {
    const { app, editor } = await started({ notes: { 'a.md': 'alpha' }, plugins: { board: { granted: viewer, manifest: { views: view('cards') } } } })
    const logged: string[] = []
    editor.on('console', message => {
      if (message.type() === 'error') logged.push(message.text())
    })
    await open(editor, 'a.md')
    await until(async () => (await shown(editor).innerText()) === 'alpha')
    await until(async () => (await editor.locator('#base .hetu-slot').count()) > 0)
    await editor.evaluate(() => {
      const scope = window as unknown as { spoilLayout: boolean }
      scope.spoilLayout = true
      const spoil = () => {
        if (scope.spoilLayout) for (const slot of document.querySelectorAll('#base .hetu-slot')) slot.remove()
      }
      new MutationObserver(spoil).observe(document.getElementById('base')!, { childList: true, subtree: true })
      spoil()
      window.dispatchEvent(new Event('resize'))
    })
    const plain = async () => (await editor.locator('#base .hetu-plain').count()) === 1
    await until(plain, 'the plain layout to be drawn')
    await until(() => logged.some(text => text.includes('the layout failed')))
    // A page drawing the two in turn would log on and on, so 500 ms is given before the lines are counted
    await tick(500)
    expect(logged.filter(text => text.includes('the layout failed')).length).toBeLessThanOrEqual(2)
    expect(await plain()).toBe(true)
    expect(await shown(editor).innerText()).toBe('alpha')
    await until(async () => (await editor.locator('#editors .hetu-surface:not([hidden])').count()) > 0)
    await editor.evaluate(() => {
      (window as unknown as { spoilLayout: boolean }).spoilLayout = false
    })
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(each => each.webContents.getURL() === 'hetu://editor/')!
      const [width, height] = window.getContentSize()
      window.setContentSize(width! + 120, height!)
    })
    await until(async () => !(await plain()) && (await editor.locator('#base .hetu-slot').count()) > 0)
    expect(await shown(editor).innerText()).toBe('alpha')
  })
})
