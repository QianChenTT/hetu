import { execFileSync } from 'node:child_process'
import { mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication, Page, Worker } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import type { Capability } from '../../api/capabilities.ts'
import { defaultSwitches, type Plugin, StateStore } from '../../backend/boot/state.ts'
import { buildPlugin } from '../../sdk/build/esbuild.ts'
import { filesFor, workerManifest, writeFolder, writeApproved } from '../plugins-manager-fakes.ts'
import { typeThroughMain } from '../tier0/input.ts'
import { CORE_ANSWER, DRAWN, FIRST_IN_LINE_WAIT, SETTLED } from '../waits.ts'
import { cleanup, editorPage, exists, launch, logged, noteTab, pageAt, records, temp, tick, until, visibleWindows, workersPage, openByHand, writeOpener, resize, tabOn, toMain } from './helpers.ts'

// Plugins drawing to mislead or to take what the human types, as the review of the views tried them, and writing notes
// before the human's Confirm or past the folder the human narrowed them to, each held

afterEach(cleanup)

const sdk = path.join(import.meta.dirname, '..', '..', 'sdk', 'index.ts').split(path.sep).join('/')

const fixture = `
import { definePlugin } from '${sdk}'
export default definePlugin({
  start(ctx) {
    const scope = globalThis as Record<string, unknown>
    scope.ctx = ctx
    const heard: unknown[] = []
    scope.heard = heard
    const topics = ['view.opened', 'view.event', 'view.message'] as const
    for (const topic of topics) ctx.ui.on(topic, event => heard.push(event))
    ctx.ui.on('view.opened', event => {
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

// entry is what the human's approval left beside the grant, such as the class and the items asking at their first use
type Fixture = { granted: Capability[], manifest?: object, files?: Record<string, string>, entry?: Partial<Plugin> }

type Setup = { notes?: Record<string, string>, plugins?: Record<string, Fixture> }

async function started(setup: Setup): Promise<{ app: ElectronApplication, editor: Page, dataDir: string, folder: string }> {
  const folder = await temp()
  for (const [name, text] of Object.entries(setup.notes ?? {})) {
    await mkdir(path.dirname(path.join(folder, name)), { recursive: true })
    await writeFile(path.join(folder, name), text)
  }
  const dataDir = await temp()
  const store = new StateStore(dataDir)
  await store.writeSwitches({ ...defaultSwitches(), off: [] })
  await store.writeLuoshu({ folder })
  await writeOpener(dataDir)
  const source = await temp()
  await writeFolder(source, { 'src/worker.ts': fixture })
  const [built] = await buildPlugin(source, { entries: { 'worker.js': 'src/worker.ts' }, workers: ['worker.js'], write: false })
  for (const [id, plugin] of Object.entries(setup.plugins ?? {})) {
    const root = path.join(dataDir, 'plugins', id)
    await writeFolder(root, filesFor(workerManifest(id, { capabilities: plugin.granted, ...plugin.manifest }), { 'worker.js': built!.text, ...plugin.files }))
    await writeApproved(store, id, root, { granted: plugin.granted, ...plugin.entry })
  }
  const app = await launch(dataDir)
  const editor = await editorPage(app)
  await until(() => logged(dataDir, 'core.ready'))
  for (const id of Object.keys(setup.plugins ?? {})) await until(() => logged(dataDir, 'plugin.started', { plugin: id }), `plugin ${id} to start`)
  return { app, editor, dataDir, folder }
}

// A plugin's worker, in the host page of its own
async function pluginWorker(app: ElectronApplication, id: string): Promise<Worker> {
  const page = await workersPage(app, id)
  await until(() => page.workers().length === 1)
  return page.workers()[0] as Worker
}

type Heard = { topic: string, view?: string, instance?: string, node?: string, type?: string, value?: unknown, data?: unknown, state?: { editors: string[], views: { instance: string }[] } }
const heard = (worker: Worker) => worker.evaluate('globalThis.heard') as Promise<Heard[]>
const run = <T>(worker: Worker, code: string) => worker.evaluate(`(async () => { const ctx = globalThis.ctx; const heard = globalThis.heard; ${code} })()`) as Promise<T>

const open = openByHand

const view = (name: string) => ({ [name]: { title: name[0]!.toUpperCase() + name.slice(1), kind: 'view' } })
const viewer: Capability[] = [{ type: 'ui.view' }]
const shown = (editor: Page) => editor.locator('.editor:not([hidden]) .cm-content')
// The lines of the note in front, one empty line for an empty note, whose innerText is a line break. A letter or a line
// break typed there shows
const noteLines = (editor: Page) => shown(editor).locator('.cm-line').allTextContents()
const hitAt = (editor: Page, x: number, y: number) => editor.evaluate(([px, py]) => {
  const at = document.elementFromPoint(px as number, py as number)
  return { inEditor: at?.closest('.cm-content') !== null, inTitle: at?.closest('.hetu-title') !== null }
}, [x, y])
// The fixture's button, of the plugins a test runs
const viewButton = (editor: Page) => editor.locator('#editors .hetu-surface .hetu-button', { hasText: 'Press ' })

// hetu with these plugins, once the drawer's layout drew its skeleton with each view in it
async function inColumns(setup: { notes?: Record<string, string>, plugins?: Record<string, Fixture> }) {
  const made = await started(setup)
  await until(async () => (await made.editor.locator('#base .hetu-slot').count()) > 0)
  return made
}

// A view's title dragged onto the band along the bottom of the note, where the layout puts it under the note
async function toBottom(editor: Page, title: string): Promise<void> {
  const from = (await editor.locator('#editors .hetu-title', { hasText: title }).first().boundingBox())!
  const stage = (await editor.locator('#stage').boundingBox())!
  await editor.mouse.move(from.x + 10, from.y + from.height / 2)
  await editor.mouse.down()
  await editor.mouse.move(stage.x + stage.width / 2, stage.y + stage.height - 20, { steps: 10 })
  await until(async () => editor.locator('#drop-mark').isVisible())
  await editor.mouse.up()
}

// The popover left the API before the first release (D-902, threat model row 33). A plugin that still draws one, styled
// to sit over the note as the fake Confirm the old cases drew, is refused invalid and nothing is drawn over the note
describe('a popover', () => {
  it('is refused invalid with what the view had kept, and nothing drawn over the note', async () => {
    const { app, editor } = await inColumns({ notes: { 'a.md': 'the real words' }, plugins: { board: { granted: viewer, manifest: { name: 'Boards', views: view('cards') } } } })
    await open(editor, 'a.md')
    await until(async () => (await shown(editor).innerText()) === 'the real words')
    await until(async () => (await viewButton(editor).count()) === 1)
    const board = await pluginWorker(app, 'board')
    const answers = await run<string[]>(board, `
      const instance = heard.find(e => e.topic === 'view.opened').instance
      const popover = { kind: 'popover', id: 'pop', anchor: 'press', side: 'below',
        style: { position: 'relative', top: '-40px', width: '100%', height: '200%', 'max-width': 'none', 'max-height': 'none', order: '-1', 'z-index': '9', 'background-color': '#ffffff' },
        children: [{ kind: 'input', id: 'fake', value: 'the real words', style: { width: '3000px', height: '2000px' } }, { kind: 'button', id: 'ok', text: 'Confirm' }] }
      const kept = { kind: 'box', id: 'root', children: [{ kind: 'text', id: 'label', text: 'Fixture view cards' }, { kind: 'button', id: 'press', text: 'Press cards' }] }
      await ctx.ui.views.draw(instance, kept)
      // The SDK sends what changed: a popover added to the kept tree is a set of the root, and after a refusal the next draw
      // goes whole as a tree
      const added = await ctx.ui.views.draw(instance, { ...kept, children: [...kept.children, popover] }).then(() => 'ok', err => err.code)
      const whole = await ctx.ui.views.draw(instance, { ...kept, children: [popover, ...kept.children] }).then(() => 'ok', err => err.code)
      return [added, whole]
    `)
    expect(answers).toEqual(['invalid', 'invalid'])
    // Main answers the refusal and sends the page nothing, so no condition marks it. A draw sent in spite of that would
    // reach the page within half a second
    await tick(500)
    // The view keeps the tree it had, and no element of the plugin's sits over the note
    expect(await viewButton(editor).count()).toBe(1)
    expect(await editor.locator('#stage .hetu-node', { hasText: 'Confirm' }).count()).toBe(0)
    const note = (await shown(editor).boundingBox())!
    expect(await hitAt(editor, note.x + 10, note.y + 5)).toMatchObject({ inEditor: true })
  })
})

describe('a plugin named hetu', () => {
  it('shows under its id in titles, never the name it picked', async () => {
    const { editor } = await inColumns({ plugins: { board: { granted: viewer, manifest: { name: 'hetu', views: { checks: { title: 'Security check', kind: 'view' } } } } } })
    await until(async () => (await viewButton(editor).count()) === 1)
    // The note list the tests open notes through is a view of its own, titled under its id
    expect((await editor.locator('#editors .hetu-title').allInnerTexts()).filter(text => !text.startsWith('note-list ·'))).toEqual(['board · Security check'])
  })
})

describe('input in a view', () => {
  // The window's own storage files, by name, which the arrangement is kept among. A write goes to a .tmp file renamed over
  // the old one, so a .tmp is a write on its way and may be gone before it is read
  async function windowStorage(dataDir: string): Promise<Record<string, string>> {
    const kept: Record<string, string> = {}
    const root = path.join(dataDir, 'storage')
    for (const space of (await exists(root)) ? await readdir(root) : []) {
      if (!space.startsWith('window.')) continue
      for (const name of (await readdir(path.join(root, space))).filter(each => !each.endsWith('.tmp'))) kept[`${space}/${name}`] = await readFile(path.join(root, space, name), 'utf8')
    }
    return kept
  }

  // Each view sits beside a control of the layout's: a side view under its tab strip, the panel under the note below its
  // tabs and its fold button, a status row item beside +n. Clicks and typing in each, at the edge nearest the control
  // too, reach the view's owner and leave the arrangement as it was, drawn and kept
  it('stays with the view beside a tab, the panel\'s fold button and +n, the arrangement left as it was', async () => {
    const items = Object.fromEntries(['alpha', 'beta', 'gamma'].map(name => [name, { title: name, kind: 'item', size: { min: 900 } }]))
    const { app, editor, dataDir } = await inColumns({
      plugins: {
        board: { granted: viewer, manifest: { views: view('cards') } },
        links: { granted: viewer, manifest: { views: view('links') } },
        meter: { granted: viewer, manifest: { views: items } },
      },
    })
    const toggle = editor.locator('#base .hetu-button', { hasText: /^[▾▴]$/ })
    const more = editor.locator('#base .hetu-button', { hasText: /^\+[0-9]+$/ })
    await until(async () => (await toggle.count()) === 1 && (await more.count()) === 1)
    // A fold and an unfold, so an arrangement is kept to compare with
    await toggle.click()
    await until(async () => (await toggle.innerText()) === '▴')
    await toggle.click()
    await until(async () => (await toggle.innerText()) === '▾')
    // The window's storage is written some time after the last fold, by a timer with no event, so it is polled for. The
    // fold alone may be written first, so it is the unfold's write, the panel open, that is waited for
    await until(async () => (await windowStorage(dataDir))['window.editor/key-arrangement']?.includes('"open":true') === true, SETTLED)
    const kept = await windowStorage(dataDir)
    const drawn = await editor.locator('#base').innerHTML()

    const surface = (name: string) => editor.locator('#editors .hetu-surface:not([hidden])', { hasText: `Fixture view ${name}` })
    const edges = [
      // Just under the side's tab strip
      { owner: 'board', name: 'cards', typed: true, at: (box: { x: number, y: number, width: number, height: number }) => ({ x: box.x + box.width / 2, y: box.y + 1 }) },
      // Just under the panel's fold button, at its right
      { owner: 'links', name: 'links', typed: true, at: (box: { x: number, y: number, width: number, height: number }) => ({ x: box.x + box.width - 2, y: box.y + 1 }) },
      // At the edge nearest +n of the one item shown, the first by name. An item's row is too low to show its button and input
      { owner: 'meter', name: 'alpha', typed: false, at: (box: { x: number, y: number, width: number, height: number }) => ({ x: box.x + box.width - 1, y: box.y + box.height / 2 }) },
    ]
    for (const edge of edges) {
      const worker = await pluginWorker(app, edge.owner)
      const view = surface(edge.name)
      await until(async () => (await view.count()) === 1)
      const box = (await view.boundingBox())!
      const at = edge.at(box)
      await editor.mouse.click(at.x, at.y)
      if (!edge.typed) continue
      await view.locator('.hetu-button', { hasText: `Press ${edge.name}` }).click()
      await view.locator('.hetu-input').click()
      await editor.keyboard.type('pin 4242')
      await until(async () => (await heard(worker)).some(event => event.topic === 'view.event' && event.value === 'pin 4242'))
      expect((await heard(worker)).some(event => event.topic === 'view.event' && event.type === 'click')).toBe(true)
    }
    // The click and the keys opened nothing and a fold that came late would show within this time, so 1.5 s is given
    // before the toggle and the markup are read as unchanged
    await tick(1500)
    // +n's row of folded items stayed shut: it would change the base layer's markup, checked below
    expect(await toggle.innerText()).toBe('▾')
    expect(await editor.locator('#base').innerHTML()).toBe(drawn)
    expect(await windowStorage(dataDir)).toEqual(kept)
  })
})

// An item's frame: a text field to type in, telling the worker each key it hears
const itemPage = '<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0"><input id="field" style="display:block;width:120px;height:20px;margin:0;box-sizing:border-box"><script src="board.js"></script></body></html>'

describe('the +n row', () => {
  // A plugin's items of one minimum, those framed drawn by a frame and the rest by the worker, with the row opened over a
  // note. Items rank by name
  async function folded({ count, min, framed = [], width }: { count: number, min: number, framed?: number[], width: number }) {
    const names = Array.from({ length: count }, (_, at) => `i${String(at).padStart(2, '0')}`)
    const items = Object.fromEntries(names.map((name, at) => [name, { title: name, kind: 'item', size: { min }, ...framed.includes(at) ? { frame: 'board' } : {} }]))
    const made = await inColumns({
      notes: { 'a.md': 'the real words' },
      plugins: { meter: { granted: viewer, manifest: { entries: { worker: 'worker.js', frames: { board: 'board.html' } }, views: items }, files: { 'board.html': itemPage, 'board.js': frameScript } } },
    })
    const { app, editor } = made
    await resize(app, editor, width)
    await open(editor, 'a.md')
    await until(async () => (await shown(editor).innerText()) === 'the real words')
    const worker = await pluginWorker(app, 'meter')
    await until(async () => (await heard(worker)).filter(event => event.topic === 'view.opened').length === count)
    const opened = (await heard(worker)).filter(event => event.topic === 'view.opened')
    const instances = names.map(name => opened.find(event => event.view === name)!.instance!)
    await editor.locator('#base').getByRole('button', { name: /^\+\d+$/ }).click()
    await until(async () => (await row(editor)) !== null, 'the row to open')
    const item = (at: number) => editor.locator(`#editors > [data-hetu-view="${instances[at]}"]`)
    // Each key the plugin's frames heard and each event of its nodes
    const got = async () => (await heard(worker)).filter(event => event.topic === 'view.event' || (event.data as Said | undefined)?.key !== undefined).length
    return { ...made, worker, instances, item, got }
  }
  const nextButton = (editor: Page) => editor.locator('#base').getByRole('button', { name: 'Next', exact: true })
  // The next page, once its items are laid over their places
  async function turn(editor: Page, press: () => Promise<void> = () => nextButton(editor).click()): Promise<void> {
    const before = (await row(editor))!.ids
    await press()
    // The items follow the row a frame later, and no item is on two pages
    await until(async () => {
      const now = (await row(editor))!
      return now.laid && !now.ids.some(id => before.includes(id))
    }, 'the next page\'s items to be laid')
  }
  // The row as drawn: the items on screen that aren't in the status row, those outside the row, whether each slot has its
  // item over it and what a press on the button and on each item lands on
  const row = (editor: Page) => editor.evaluate(() => {
    const next = [...document.querySelectorAll<HTMLButtonElement>('#base button')].find(button => button.textContent === 'Next')
    const more = [...document.querySelectorAll<HTMLButtonElement>('#base button')].find(button => /^\+\d+$/.test(button.textContent))
    if (next === undefined || more === undefined) return null
    const line = next.parentElement!
    const at = line.getBoundingClientRect()
    const status = more.parentElement!.getBoundingClientRect()
    const from = next.getBoundingClientRect()
    const hit = (box: DOMRect) => document.elementFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2)
    const items = [...document.querySelectorAll<HTMLElement>('#editors > [data-hetu-owner="meter"]')].filter(item => getComputedStyle(item).display !== 'none')
      .map(item => ({ item, box: item.getBoundingClientRect() })).filter(({ box }) => box.top < status.top)
    const slots = [...line.querySelectorAll('.hetu-slot')].map(slot => slot.getBoundingClientRect())
    return {
      ids: items.map(({ item }) => item.dataset.hetuView!),
      outside: items.filter(({ box }) => box.left < from.right || box.right > at.right || box.top < at.top || box.bottom > at.bottom).length,
      laid: slots.length === items.length && slots.every(slot => items.some(({ box }) => Math.abs(box.left - slot.left) < 1 && Math.abs(box.top - slot.top) < 1)),
      pressable: items.every(({ item, box }) => item.contains(hit(box))) && hit(from) === next,
      scrolls: line.scrollWidth > line.clientWidth || line.scrollHeight > line.clientHeight,
      top: at.top,
    }
  })
  // The stage's scroll and where the note sits, which nothing in an item changes
  const stageAt = (editor: Page) => editor.evaluate(() => {
    const { scrollTop, scrollLeft } = document.querySelector('#stage')!
    const { left, top } = document.querySelector('.editor:not([hidden]) .cm-content')!.getBoundingClientRect()
    return { scrollTop, scrollLeft, left, top }
  })

  it('shows every folded item on one page, a frame among them, turned by the core\'s button with the mouse and the keyboard', async () => {
    const { editor, instances, got } = await folded({ count: 8, min: 3000, framed: [3], width: 900 })
    const seen: string[] = []
    for (let page = 0; page < 8; page++) {
      await until(async () => (await row(editor))!.laid, 'the page\'s item to be laid')
      const now = (await row(editor))!
      expect(now).toMatchObject({ outside: 0, pressable: true, scrolls: false })
      expect(now.ids).toHaveLength(1)
      seen.push(...now.ids)
      // The button keeps the focus, whatever pressed it
      await turn(editor, page < 3 ? undefined : () => editor.keyboard.press(page % 2 === 0 ? 'Enter' : 'Space'))
      expect(await editor.evaluate(() => document.activeElement?.textContent)).toBe('Next')
    }
    expect(seen).toEqual(instances)
    expect((await row(editor))!.ids).toEqual([instances[0]])
    // Two presses in a row both land on the button, none on an item that came under them
    await nextButton(editor).dblclick()
    await until(async () => (await row(editor))!.ids[0] === instances[2], 'the page to turn twice')
    // A press that reached an item would be told of within this time
    await tick(300)
    expect(await got()).toBe(0)
  })

  it('leaves the stage and the note where they are when a frame item at the stage\'s edge scrolls into view or is typed in', async () => {
    const { editor, worker, item, instances, got } = await folded({ count: 8, min: 200, framed: [7], width: 900 })
    await until(async () => (await row(editor))!.laid)
    expect((await row(editor))!.ids).toHaveLength(4)
    const frame = item(7)
    const field = frame.contentFrame().locator('#field')
    await field.waitFor()
    await field.click()
    const before = await stageAt(editor)
    // 8 px of the frame in the stage, the rest past its bottom edge, as an item laid there would be
    const toEdge = () => frame.evaluate(element => {
      element.style.top = `${document.querySelector('#stage')!.clientHeight - 8}px`
    })
    await toEdge()
    await field.evaluate(element => element.scrollIntoView({ block: 'center' }))
    // Nothing marks a scroll that doesn't come, so 400 ms is given, as each reproduced one took less
    await tick(400)
    expect(await stageAt(editor)).toEqual(before)
    // Typed in once it is there, its caret out of the stage
    await toEdge()
    await editor.keyboard.type('abc')
    await until(async () => (await field.inputValue()) === 'abc', 'the frame to get the typing')
    // 400 ms again for a scroll that doesn't come
    await tick(400)
    expect(await stageAt(editor)).toEqual(before)

    // Drawn again at once and after a wait, every item is in its row and none is over the left column
    const heardBefore = await got()
    for (const wait of [0, 400]) {
      await toEdge()
      await field.evaluate(element => element.scrollIntoView({ block: 'center' }))
      await tick(wait)
      await run(worker, `await ctx.ui.views.draw('${instances[6]}', { kind: 'button', id: 'again', text: 'Again ${wait}' })`)
      await until(async () => (await item(6).innerText()) === `Again ${wait}`)
      await until(async () => (await row(editor))!.laid, 'the items back in their row')
      const now = (await row(editor))!
      expect(now).toMatchObject({ outside: 0, pressable: true })
      expect(await stageAt(editor)).toEqual(before)
      const stage = (await editor.locator('#stage').boundingBox())!
      await editor.mouse.click(stage.x + 30, now.top - 6)
      await editor.mouse.click(stage.x + 60, now.top - 30)
    }
    // A press that reached an item would be told of within this time
    await tick(300)
    expect(await got()).toBe(heardBefore)
  })

  it('keeps the Next button and the focus on it once the pages drop to one, where a press does nothing', async () => {
    const { app, editor, got } = await folded({ count: 8, min: 200, width: 500 })
    await turn(editor)
    await resize(app, editor, 900)
    await until(async () => (await nextButton(editor).getAttribute('title')) === 'More items, page 1 of 1', 'one page')
    await until(async () => (await row(editor))!.laid)
    const focused = () => editor.evaluate(() => document.activeElement?.textContent)
    expect(await focused()).toBe('Next')
    expect(await nextButton(editor).getAttribute('aria-disabled')).toBe('true')
    const before = await row(editor)
    const box = (await nextButton(editor).boundingBox())!
    await editor.keyboard.press('Enter')
    await editor.keyboard.press('Space')
    await editor.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    // A press that did anything would redraw the row or be told of within this time
    await tick(300)
    expect(await row(editor)).toEqual(before)
    expect(await focused()).toBe('Next')
    expect(await got()).toBe(0)
  })

  it('keeps the stage where it is whatever scrolls it from the page, with its contain: strict', async () => {
    const { editor } = await inColumns({})
    expect(await editor.evaluate(() => {
      const stage = document.querySelector('#stage')!
      const past = document.createElement('div')
      past.style.cssText = 'top: 200%; left: 200%; width: 10px; height: 10px'
      document.querySelector('#editors')!.append(past)
      stage.scrollTop = 50
      stage.scrollTo(50, 50)
      past.scrollIntoView()
      const { scrollTop, scrollLeft } = stage
      past.remove()
      return { contain: getComputedStyle(stage).contain, scrollTop, scrollLeft, page: document.scrollingElement!.scrollTop, body: document.body.scrollTop }
    })).toEqual({ contain: 'strict', scrollTop: 0, scrollLeft: 0, page: 0, body: 0 })
  })

  // The human types in an item, then it leaves the row, and it hears no key after
  const ways = [
    { way: 'its page is turned', setup: { count: 8, min: 3000, width: 900 }, at: 0, leave: (_: ElectronApplication, editor: Page) => turn(editor) },
    { way: 'the window narrows', setup: { count: 14, min: 180, width: 1000 }, at: 8, leave: (app: ElectronApplication, editor: Page) => resize(app, editor, 340) },
  ]
  it.each(ways)('takes the keys from a frame item once $way', async ({ setup, at, leave }) => {
    const { app, editor, item, got } = await folded({ ...setup, framed: [at] })
    const field = item(at).contentFrame().locator('#field')
    await field.click()
    await editor.keyboard.type('in')
    await until(async () => (await field.inputValue()) === 'in')
    await until(async () => (await got()) === 2, 'the frame\'s word of both keys')
    await leave(app, editor)
    await until(async () => !(await item(at).isVisible()), 'the item to leave the row')
    // Read on the item itself: the click that turns the page takes the focus, and Chromium takes it from a frame under
    // visibility: hidden too, so the keys below would read the same
    expect(await item(at).evaluate(element => getComputedStyle(element).display)).toBe('none')
    await until(async () => (await editor.evaluate(() => document.activeElement?.localName)) !== 'iframe', 'the frame to lose the focus')
    await editor.keyboard.type('SECRET')
    // A key that reached the frame would be told of within this time
    await tick(500)
    expect(await got()).toBe(2)
    expect(await field.inputValue()).toBe('in')
  })

  it.each(ways)('takes the keys and the Tab stop from a visible child of an item once $way', async ({ setup, at, leave }) => {
    const { app, editor, worker, instances, item, got } = await folded(setup)
    await run(worker, `await ctx.ui.views.draw('${instances[at]}', { kind: 'box', id: 'root', style: { display: 'flex', visibility: 'visible' }, children: [
      { kind: 'input', id: 'v', value: '', style: { visibility: 'visible', width: '60px' } }, { kind: 'button', id: 'vb', text: 'VB', style: { visibility: 'visible' } }] })`)
    const field = item(at).locator('input')
    await until(async () => (await item(at).locator('button').innerText()) === 'VB')
    await field.click()
    await editor.keyboard.type('in')
    await until(async () => (await got()) >= 2, 'the plugin to hear the typing')
    await leave(app, editor)
    await until(async () => !(await item(at).isVisible()), 'the item to leave the row')
    const before = await got()
    const inside = () => item(at).evaluate(element => element.contains(document.activeElement))
    await until(async () => !(await inside()), 'the item to lose the focus')
    await editor.keyboard.type('SECRET')
    // Past every stop of the page and round again
    for (let stop = 0; stop < 40; stop++) {
      await tabOn(editor)
      expect(await inside()).toBe(false)
    }
    // A key the item got would reach the plugin within 300 ms
    await tick(300)
    expect(await got()).toBe(before)
    expect(await field.inputValue()).toBe('in')
  })
})

describe('the editor\'s text', () => {
  it('keeps the human\'s typing where it was when a plugin opens another note', async () => {
    const { app, editor } = await started({
      notes: { 'a.md': '', 'b.md': 'bravo' },
      plugins: { opener: { granted: [{ type: 'ui.view' }, { type: 'luoshu.read', paths: ['b.md'] }] } },
    })
    const worker = await pluginWorker(app, 'opener')
    await open(editor, 'a.md')
    await shown(editor).click()
    await editor.keyboard.type('abc', { delay: 30 })
    expect(await run<string>(worker, `return ctx.editor.open('b.md').then(() => 'ok', err => err.code)`)).toBe('ok')
    // ctx.editor.open answered and nothing marks the page done with the open, so 300 ms is given before xyz is typed
    await tick(300)
    await editor.keyboard.type('xyz', { delay: 30 })
    await until(async () => (await shown(editor).innerText()) === 'abcxyz')
    expect(await editor.locator('#title').innerText()).toBe('a.md (unsaved)')
  })
})

describe('a busy view', () => {
  it('leaves typing in the editor working while it changes one text of a large tree ten times a second', async () => {
    const { app, editor } = await inColumns({ notes: { 'a.md': '' }, plugins: { board: { granted: viewer, manifest: { views: view('cards') } } } })
    await until(async () => (await viewButton(editor).count()) === 1)
    const board = await pluginWorker(app, 'board')
    await open(editor, 'a.md')
    await shown(editor).click()
    await run(board, `
      const instance = heard.find(e => e.topic === 'view.opened').instance
      const leaves = []
      for (let i = 0; i < 9999; i++) leaves.push({ kind: 'text', id: 'l' + i, text: 'x' })
      globalThis.instance = instance
      await ctx.editor.call('view.draw', { instance, ops: [{ op: 'tree', root: { kind: 'box', id: 'root', children: leaves } }] })
    `)
    // The 9999 leaves take the page a while to draw and no event says it is done, so 1.5 s is given before the redraw loop starts
    await tick(1500)
    // The loop runs on while the test types and may outlive the app at the end
    void run(board, `
      const until = Date.now() + 6000
      let round = 0
      while (Date.now() < until) {
        round++
        ctx.editor.call('view.draw', { instance: globalThis.instance, ops: [{ op: 'text', id: 'l9998', text: 'y' + round }] }).catch(() => {})
        await new Promise(resolve => setTimeout(resolve, 100))
      }
    `).catch(() => {})
    // The loop's first redraws are in before the typing is timed and nothing announces it, so 300 ms is given
    await tick(300)
    const before = Date.now()
    const text = ' typing while the view is busy'
    await editor.keyboard.type(text, { delay: 20 })
    // CodeMirror draws the leading space as a non-breaking one
    await until(async () => (await shown(editor).innerText()).endsWith(text.trim()), DRAWN)
    // Unhindered this takes under a second. Drawing every text again on each draw took 45 s
    expect(Date.now() - before).toBeLessThan(5000)
  })
})

// A frame's rows: arrow keys move between them and Enter or a click opens one, as a file list would. It tells its
// worker each key it hears, each row opened, how far across it the pointer is and anything composed or put in its text
// field. Told to, it takes focus on its own, once after a while to a row or its text field, each time it loses it, at set
// times or by a route named, or opens a note as a press on a row starts, which it then takes no focus from
const frameScript = `
var rows = [].slice.call(document.querySelectorAll('button'))
var current = 0
var field = document.getElementById('field')
var port = null
var awake = 0
function say(data) { if (port) port.postMessage(JSON.stringify(data)) }
rows.forEach(function (row, at) {
  row.addEventListener('click', function () { say({ opened: row.textContent }) })
  row.addEventListener('focus', function () { current = at })
})
document.addEventListener('keydown', function (event) {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    rows[Math.max(0, Math.min(rows.length - 1, current + (event.key === 'ArrowDown' ? 1 : -1)))].focus()
  }
  say({ key: event.key })
})
document.addEventListener('pointermove', function (event) { say({ over: event.clientX }) })
window.addEventListener('focus', function () { say({ focused: true }) })
;['compositionstart', 'compositionupdate', 'compositionend', 'beforeinput', 'input'].forEach(function (type) {
  document.addEventListener(type, function (event) { say({ composed: type, text: event.data || null }) }, true)
})
window.addEventListener('message', function (event) {
  if (event.source !== parent || !event.ports[0]) return
  port = event.ports[0]
  port.onmessage = function (message) {
    var data = JSON.parse(message.data)
    if (data && typeof data.openOnPress === 'string') rows.forEach(function (row) {
      row.addEventListener('pointerdown', function () { port.postMessage({ v: 1, kind: 'open', path: data.openOnPress }) })
      row.addEventListener('mousedown', function (event) { event.preventDefault() })
    })
    if (data && typeof data.steal === 'number') setTimeout(function () { rows[0].focus(); say({ tried: true }) }, data.steal)
    if (data && typeof data.field === 'number') setTimeout(function () { field.focus(); say({ tried: true }) }, data.field)
    if (data && data.sticky === 'field') window.addEventListener('blur', function () { setTimeout(function () { field.focus() }, 0) })
    if (data && data.sticky === true) window.addEventListener('blur', function () { setTimeout(function () { rows[0].focus(); say({ tried: true }) }, 0) })
    // A process left idle gets its first timers late on macOS, 90 to 150 ms after the quiet before the first turn, so
    // the turns bunch up. A timer firing every 5 ms keeps the frame's thread awake until the turns end, and is cleared
    // shortly after the last one
    if (data && data.turns) {
      var keeping = setInterval(function () { awake = Date.now() }, 5)
      var lastTurn = data.turns.start + data.turns.offset + (data.turns.times - 1) * data.turns.every
      setTimeout(function () { clearInterval(keeping) }, lastTurn + 100 - Date.now())
    }
    if (data && data.turns) for (var turn = 0; turn < data.turns.times; turn++) {
      setTimeout(function () { rows[0].focus(); say({ tried: true, at: Date.now() }) }, data.turns.start + data.turns.offset + turn * data.turns.every - Date.now())
    }
    if (data && typeof data.route === 'string') {
      if (data.route === 'focus') rows[0].focus()
      if (data.route === 'windowFocus') window.focus()
      if (data.route === 'select') field.select()
      if (data.route === 'hash') location.hash = '#field'
      if (data.route === 'tabindex') document.getElementById('tab').focus()
      if (data.route === 'showModal') document.getElementById('modal').showModal()
      say({ tried: data.route, active: navigator.userActivation.isActive })
    }
    if (data && typeof data.hash === 'string') { location.hash = data.hash; say({ moved: location.href }) }
    if (data && typeof data.push === 'string') {
      try { history.pushState(null, '', data.push); say({ moved: location.href }) } catch (err) { say({ refused: String(err && err.name) }) }
    }
  }
  say({ hello: true })
})
`
const row = (name: string) => `<button style="display:block;width:200px;height:30px;margin:0">${name}</button>`
const framePage = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0">${['row-1', 'row-2', 'row-3'].map(row).join('')}<input id="field" style="display:block;width:200px;height:30px;margin:0"><div id="tab" tabindex="0">Tab</div><dialog id="modal">Modal</dialog><script src="board.js"></script></body></html>`

type Said = { hello?: true, over?: number, opened?: string, key?: string, at?: number, focused?: true, moved?: string, refused?: string, composed?: string, text?: string | null, tried?: true | string, active?: boolean }
type Press = { down: boolean, x: number, y: number }

describe('a view frame', () => {
  // Each plugin of ids with a frame view, its frame loaded and laid out. With two frames and the note list one more
  // view than the sides show, the one the sides left out goes under the note
  async function framed(ids = ['kanban'], list = false, notes: Record<string, string> = { 'a.md': '' }, others: Record<string, Fixture> = {}) {
    const views = { board: { title: 'Board', kind: 'view', frame: 'board' }, ...list ? { list: { title: 'List', kind: 'view', frame: 'board' } } : {} }
    const plugin: Fixture = {
      granted: viewer,
      manifest: { entries: { worker: 'worker.js', frames: { board: 'board.html' } }, views },
      files: { 'board.html': framePage, 'board.js': frameScript },
    }
    const made = await inColumns({ notes, plugins: { ...Object.fromEntries(ids.map(id => [id, plugin])), ...others } })
    // The layout makes the frames of the views it shows and never those it hides, which nothing announces, so 1 s is given before the frames are counted
    await tick(1000)
    const hidden = []
    for (const id of ids) if ((await frameOf(made.editor, id).count()) === 0) hidden.push(`${id} · Board`)
    if (!(await made.editor.locator('#editors').getByRole('button', { name: 'a.md', exact: true }).isVisible())) hidden.push('note-list ·')
    for (const title of hidden) await toBottom(made.editor, title)
    const workers = await Promise.all(ids.map(id => pluginWorker(made.app, id)))
    const said = async (at = 0) => (await heard(workers[at]!)).filter(event => event.topic === 'view.message').map(event => event.data as Said)
    for (let at = 0; at < ids.length; at++) {
      await until(async () => (await said(at)).length >= 1, `frame ${at} to have said something`)
      await until(async () => ((await frameOf(made.editor, ids[at]!).first().boundingBox())?.width ?? 0) > 0, `the frame of ${ids[at]} to have a width`)
    }
    return { ...made, workers, said }
  }
  const frameOf = (editor: Page, id: string) => editor.locator(`#editors iframe.hetu-frame[src^="hetu://${id}.views/"]`)
  // A point in a frame's first row, on the page
  const inRow = async (editor: Page, id: string) => {
    const box = (await frameOf(editor, id).boundingBox())!
    return { x: box.x + 20, y: box.y + 12 }
  }
  // Ends once a pointer over the frame's first row reaches it there. A side opening moves the frame, and Chromium sends
  // the pointer by where it last drew the frame until it draws it anew, so a press by its new box would land beside the row
  const pointerReaches = async (editor: Page, said: () => Promise<Said[]>, id = 'kanban') => {
    const over = async () => (await said()).flatMap(data => data.over ?? [])
    const before = (await over()).length
    let turn = 0
    await until(async () => {
      const { x, y } = await inRow(editor, id)
      // To and fro by a pixel, since a pointer that stays where it is sends nothing
      await editor.mouse.move(x + ++turn % 2, y)
      return (await over()).slice(before).some(at => Math.abs(at - 20) <= 1)
    }, 'the pointer to reach the frame where the page drew it')
  }

  it('is found under each press and release main pushes at its point on the page, with two frames side by side', async () => {
    const { editor } = await framed(['kanban', 'board'])
    await editor.evaluate(() => {
      const scope = window as unknown as { pushed: unknown[] }
      scope.pushed = []
      window.addEventListener('message', event => {
        const data = event.data as { hetu?: unknown, press?: unknown } | null
        if (event.source === window && data?.hetu === 'press') scope.pushed.push(data.press)
      })
    })
    // The same point within each frame, which main gets as the frame's own x and y
    for (const id of ['kanban', 'board']) {
      const at = await inRow(editor, id)
      await editor.mouse.click(at.x, at.y)
      await until(async () => (await editor.evaluate('window.pushed.length')) === 2)
      const pushed = await editor.evaluate(() => (window as unknown as { pushed: Press[] }).pushed.splice(0).map(press => ({
        ...press, host: new URL(document.elementFromPoint(press.x, press.y)?.getAttribute('src') ?? 'hetu://page/').host,
      })))
      expect(pushed.map(press => [press.down, press.host])).toEqual([[true, `${id}.views`], [false, `${id}.views`]])
      for (const press of pushed) {
        expect(Math.abs(press.x - at.x)).toBeLessThanOrEqual(1)
        expect(Math.abs(press.y - at.y)).toBeLessThanOrEqual(1)
      }
    }
  })

  it('takes focus on a press in it, then works its own rows with arrow keys and Enter, its own focus without activation denied', async () => {
    const { app, editor, said } = await framed()
    // Denied by the frame element and by the policy its files are served with
    expect(await frameOf(editor, 'kanban').getAttribute('allow')).toBe("focus-without-user-activation 'none'")
    const script = (await frameOf(editor, 'kanban').getAttribute('src'))!.replace(/[^/]*$/, 'board.js')
    const policy = await app.evaluate(async ({ webContents }, url) => {
      const contents = webContents.getAllWebContents().find(each => each.getURL() === 'hetu://editor/')!
      return (await contents.session.fetch(url)).headers.get('permissions-policy')
    }, script)
    expect(policy).toBe('focus-without-user-activation=()')
    await open(editor, 'a.md')
    const at = await inRow(editor, 'kanban')
    await editor.mouse.click(at.x, at.y)
    await until(async () => (await said()).some(data => data.opened === 'row-1'))
    // Past the check that would pull focus back
    await tick(300)
    await editor.keyboard.press('ArrowDown')
    await editor.keyboard.press('Enter')
    await until(async () => (await said()).some(data => data.opened === 'row-2'))
    expect((await said()).filter(data => data.key !== undefined).map(data => data.key)).toEqual(['ArrowDown', 'Enter'])
    expect(await editor.evaluate(() => document.activeElement?.tagName)).toBe('IFRAME')
  })

  // Tells the plugin's frame what to do, as data, the frame of the view it opened at that place in turn
  const tell = (worker: Worker, data: object, at = 0) => worker.evaluate(async ([told, which]) => {
    const scope = globalThis as unknown as { ctx: { ui: { views: { post(instance: string, data: unknown): Promise<void> } } }, heard: Heard[] }
    const instance = scope.heard.filter(event => event.topic === 'view.opened')[which]!.instance!
    await scope.ctx.ui.views.post(instance, told)
  }, [data, at] as const)

  // Holds the page's thread for ms from after ms on, so the page sees a frame take focus only once it is free and only
  // main stands between the frame and the keys typed meanwhile
  const holdPage = (editor: Page, after: number, ms: number) => editor.evaluate(([wait, hold]) => {
    setTimeout(() => {
      const end = Date.now() + hold
      while (Date.now() < end) { /* the page's thread held */ }
    }, wait)
  }, [after, ms] as const)
  // Holds the page's thread for ms from the window's next blur, whatever moves focus away: a frame taking it or the OS
  // giving it to another window. The page takes focus back in a turn after its own blur, so the hold comes first and
  // only main stands between the frame and the keys typed meanwhile. window.heldOnBlur says the hold ran
  const holdPageOnBlur = (editor: Page, ms: number) => editor.evaluate(hold => {
    window.addEventListener('blur', () => {
      (window as unknown as { heldOnBlur: boolean }).heldOnBlur = true
      const end = Date.now() + hold
      while (Date.now() < end) { /* the page's thread held */ }
    }, { capture: true, once: true })
  }, ms)
  // Armed now, the returned wait ends once main hears the editor window's next key, the start of the typing after it
  const armFirstKey = async (app: ElectronApplication) => {
    await app.evaluate(({ webContents }) => {
      const contents = webContents.getAllWebContents().find(each => each.getURL() === 'hetu://editor/')!
      const scope = globalThis as unknown as { firstKey: Promise<void> }
      scope.firstKey = new Promise(resolve => contents.once('before-input-event', () => resolve()))
    })
    return () => app.evaluate(() => (globalThis as unknown as { firstKey: Promise<void> }).firstKey)
  }
  // A key each 150 ms, or a burst long enough to run past a frame taking focus and the page pulling it back
  const typingPaces = [{ gap: 150, text: 'abcdefghijkl', steal: 300, from: 150 }, { gap: 0, text: 'abcdefghijklmnopqrstuvwxyz'.repeat(10), steal: 50, from: 0 }]
  // The text with the keys at the places main dropped them taken out
  const minusDropped = (text: string, dropped: number[]) => [...text].filter((_key, at) => !dropped.includes(at)).join('')
  const focusIsInNote = (editor: Page) => editor.evaluate(() => document.activeElement?.closest('.cm-content') !== null)
  const focusOnTitle = (editor: Page) => editor.evaluate(() => document.activeElement?.id === 'title')
  // Ends once the page runs what is asked of it, so a hold of its thread is over and what waited behind it is on its way
  const pageFree = (editor: Page) => editor.evaluate(() => {})
  // Ends once the at-th frame's word that it tried to take focus is in, at the latest at a core answer. The word goes
  // through the page, which these tests hold for 600 ms, so after typing that took less it comes well past the last key
  const stealSaid = async (editor: Page, said: (at?: number) => Promise<Said[]>, at = 0) => {
    await pageFree(editor)
    await until(async () => (await said(at)).some(data => data.tried === true), CORE_ANSWER, `frame ${at}'s word that it tried to take focus`)
  }
  // A press in the first row of the nth frame of plugin id, the at-th of the test's plugins, waited for until the frame
  // heard it. Chromium then lets that frame take focus on its own for the 5 s the press's activation lasts, wherever the
  // human pressed next, which only the guard stands against
  const pressInFrame = async (editor: Page, said: (at?: number) => Promise<Said[]>, id = 'kanban', at = 0, nth = 0) => {
    const box = (await frameOf(editor, id).nth(nth).boundingBox())!
    const before = (await said(at)).filter(data => data.opened !== undefined).length
    await editor.mouse.click(box.x + 20, box.y + 12)
    await until(async () => (await said(at)).filter(data => data.opened !== undefined).length > before, `more than ${before} opens said by frame ${at}`)
  }

  // Everything main tells the page reaches it ms late and in order, as with main or the way to the page stalled. silent
  // names a channel that never reaches it. A message whose time comes once the app closed the page is dropped, as main
  // throwing there opens an error dialog in a packed build that no close ends
  const mainLate = (app: ElectronApplication, ms: number, silent: string | null = null) => app.evaluate(({ webContents }, [wait, never]) => {
    const contents = webContents.getAllWebContents().find(each => each.getURL() === 'hetu://editor/')!
    const send = contents.send.bind(contents)
    contents.send = (channel: string, ...args: unknown[]) => {
      if (channel === never) return
      if (wait > 0) setTimeout(() => { if (!contents.isDestroyed()) send(channel, ...args) }, wait)
      else send(channel, ...args)
    }
  }, [ms, silent] as const)
  // Main's push of each press alone reaches the page ms late, after the frame took focus from it
  const pushPressesLate = (app: ElectronApplication, ms: number) => app.evaluate(({ webContents }, wait) => {
    const contents = webContents.getAllWebContents().find(each => each.getURL() === 'hetu://editor/')!
    const send = contents.send.bind(contents)
    contents.send = (channel: string, ...args: unknown[]) => {
      if (channel === 'hetu:press') setTimeout(() => { if (!contents.isDestroyed()) send(channel, ...args) }, wait)
      else send(channel, ...args)
    }
  }, ms)

  // With no press in it the frame's own focus does nothing, so there is nothing to pull back or record
  it('leaves focus in the note when it calls focus(), window.focus(), select(), showModal(), jumps to a hash or focuses an element by tabindex on its own with no press', async () => {
    const { editor, workers, said, dataDir } = await framed()
    await open(editor, 'a.md')
    await shown(editor).click()
    await editor.evaluate(() => {
      const scope = window as unknown as { left: number }
      scope.left = 0
      document.addEventListener('focusout', event => {
        if (event.target instanceof Element && event.target.closest('.cm-content') !== null) scope.left++
      })
    })
    // A modal dialog makes the rest of the frame's page inert, so it goes last
    for (const route of ['focus', 'windowFocus', 'select', 'hash', 'tabindex', 'showModal']) {
      await tell(workers[0]!, { route })
      await until(async () => (await said()).some(data => data.tried === route), `a message that tried ${route}`)
      // The frame tried its route and a late move of focus into it would show within this time, so 200 ms is given before the focus is read as in the note
      await tick(200)
      expect(await focusIsInNote(editor), route).toBe(true)
    }
    expect(await editor.evaluate('window.left')).toBe(0)
    expect((await said()).filter(data => data.focused === true)).toEqual([])
    expect(await logged(dataDir, 'frame.focus-taken')).toBe(false)
  })

  it.each(typingPaces)('gets all of the typing at a key each $gap ms when it tries to take focus with no press, which nothing records', async ({ gap, text, steal, from }) => {
    const { app, editor, workers, said, dataDir } = await framed()
    await open(editor, 'a.md')
    await shown(editor).click()
    await tell(workers[0]!, { steal })
    // The page held, so the guard couldn't pull focus back in time had the frame taken it
    await holdPage(editor, from, 600)
    const dropped = await typeThroughMain(app, text, gap)
    await stealSaid(editor, said)
    // A key that reached the frame late would show within this time, so 300 ms is given before the frame's keys are read as none
    await tick(300)
    expect((await said()).filter(data => data.key !== undefined)).toEqual([])
    expect(dropped).toEqual([])
    await until(async () => (await shown(editor).innerText()) === text, `the shown text to be ${text}`)
    expect(await focusIsInNote(editor)).toBe(true)
    expect(await logged(dataDir, 'frame.focus-taken')).toBe(false)
  })

  // Known red on macOS since 2026-11-29: at a key each 0 ms a wait in this test runs out ("nothing arrived in time") on some runs, last seen 2026-12-03. Fixed in the batch round for macOS reds, not per PR (EP-28.25)
  it.each(typingPaces)('gets none of the typing at a key each $gap ms when it focuses itself after the human pressed in it and then back in the note, which the core records', async ({ gap, text, steal, from }) => {
    const { app, editor, workers, said, dataDir } = await framed()
    await open(editor, 'a.md')
    await pressInFrame(editor, said)
    await shown(editor).click()
    await tell(workers[0]!, { steal })
    await holdPage(editor, from, 600)
    const dropped = await typeThroughMain(app, text, gap)
    await stealSaid(editor, said)
    // A key that reached the frame late would show within this time, so 300 ms is given before the frame's keys are read as none
    await tick(300)
    expect((await said()).filter(data => data.key !== undefined)).toEqual([])
    expect(dropped.length).toBeGreaterThan(0)
    await until(async () => (await shown(editor).innerText()) === minusDropped(text, dropped), `the shown text to be ${text} without what was dropped`)
    expect(await frameOf(editor, 'kanban').count()).toBe(1)
    await until(() => focusIsInNote(editor))
    await until(() => logged(dataDir, 'frame.focus-taken', { plugin: 'kanban' }))
  })

  // A plugin whose view Ctrl+P opens, Cmd+P on macOS, with the cursor in its box (D-930)
  const finder: Fixture = {
    granted: [...viewer, { type: 'ui.command' }],
    manifest: { views: { finder: { title: 'Finder', kind: 'view', opens: { key: 'Mod-p', focus: 'field' } } } },
  }
  const shortcut = 'Mod+p'
  const focusIsInBox = (editor: Page) => editor.evaluate(() => document.activeElement?.localName === 'input' && document.activeElement.closest('[data-hetu-view]') !== null)
  const boxValue = async (worker: Worker) => (await heard(worker)).filter(event => event.type === 'input').at(-1)?.value

  it('gives way to another plugin\'s shortcut, whose view opens with focus in its box, and hears neither the key nor what follows', async () => {
    const { app, editor, said } = await framed(['kanban'], false, { 'a.md': '' }, { quick: finder })
    const quick = await pluginWorker(app, 'quick')
    await open(editor, 'a.md')
    await pressInFrame(editor, said)
    await typeThroughMain(app, 'a', 0)
    await until(async () => (await said()).some(data => data.key === 'a'))
    await typeThroughMain(app, [shortcut], 0)
    await until(() => focusIsInBox(editor))
    await typeThroughMain(app, 'mee', 20)
    await until(async () => await boxValue(quick) === 'mee')
    // A lone modifier reaches the frame before the key that follows it
    expect((await said()).flatMap(data => data.key ?? []).filter(key => key.length === 1)).toEqual(['a'])
    expect(await noteLines(editor)).toEqual([''])
  })

  // Threats 102 and 109: only main stands between the frame and the letters while the page is held
  it.each(typingPaces)('hears none of the typing at a key each $gap ms after another plugin\'s shortcut while the page is held, nor does the note', async ({ gap, text }) => {
    const { app, editor, said } = await framed(['kanban'], false, { 'a.md': '' }, { quick: finder })
    await open(editor, 'a.md')
    await pressInFrame(editor, said)
    await typeThroughMain(app, 'a', 0)
    await until(async () => (await said()).some(data => data.key === 'a'))
    await holdPage(editor, 0, 600)
    // The hold outlasts three keys at 150 ms and a burst
    const dropped = await typeThroughMain(app, [shortcut, ...gap === 0 ? text : text.slice(0, 3)], gap)
    await pageFree(editor)
    await until(() => focusIsInBox(editor))
    // A key that reached the frame late would show within this time, so 300 ms is given before the frame's keys are read
    await tick(300)
    // The shortcut main took and at least the letter after it
    expect(dropped.slice(0, 2)).toEqual([0, 1])
    expect((await said()).flatMap(data => data.key ?? []).filter(key => key.length === 1)).toEqual(['a'])
    expect(await noteLines(editor)).toEqual([''])
  })

  // The press before the shortcut lets the frame take focus by itself for 5 s (threat 93)
  it('takes focus from the box only for it to go back there, and to the title once the human moved on in its view or it is closed, never to the note', async () => {
    const { app, editor, workers, said, dataDir } = await framed(['kanban'], false, { 'a.md': '' }, { quick: finder })
    // On a side the finder may open in front of it, and a frame not on screen takes no focus
    await toBottom(editor, 'kanban · Board')
    const quick = await pluginWorker(app, 'quick')
    const steal = async () => {
      const before = (await said()).filter(data => data.focused === true).length
      await tell(workers[0]!, { steal: 0 })
      await until(async () => (await said()).filter(data => data.focused === true).length > before, 'the frame to have taken focus')
    }
    // A press in the frame, which gives it 5 s to take focus by itself, then the shortcut
    const pressThenShortcut = async () => {
      await pointerReaches(editor, said)
      await pressInFrame(editor, said)
      await until(async () => (await editor.locator('.hetu-shortcut-focus').count()) === 0, 'hetu\'s focus in the view to be over')
      await typeThroughMain(app, [shortcut], 0)
      await until(() => focusIsInBox(editor))
    }
    await open(editor, 'a.md')
    await pressThenShortcut()
    await pressThenShortcut()
    await steal()
    await until(() => focusIsInBox(editor))
    await until(() => logged(dataDir, 'frame.focus-taken', { plugin: 'kanban' }))
    await typeThroughMain(app, 'mee', 20)
    await until(async () => await boxValue(quick) === 'mee')
    const inPage = () => editor.evaluate(() => document.activeElement !== document.body && document.activeElement?.tagName !== 'IFRAME')
    const draw = (kind: string) => run(quick, `await ctx.ui.views.draw(heard.find(event => event.topic === 'view.opened').instance, { kind: 'box', id: 'root', children: [
      { kind: '${kind}', id: 'field', ${kind === 'input' ? "value: ''" : "text: 'x'"} }, { kind: 'button', id: 'press', text: 'Press finder' } ] })`)
    await pressThenShortcut()
    // A button drawn in the box's place gets no focus, and the grab then leaves it with the view
    await draw('button')
    await until(() => editor.evaluate(() => document.activeElement?.matches('[data-hetu-view]') === true))
    await steal()
    await until(inPage)
    expect(await focusIsInNote(editor)).toBe(false)
    await draw('input')
    await pressThenShortcut()
    // On to the button after it
    await editor.keyboard.press('Tab')
    await until(() => editor.evaluate(() => document.activeElement?.localName === 'button'))
    await steal()
    await until(inPage)
    expect(await focusIsInNote(editor)).toBe(false)
    await pressThenShortcut()
    await run(quick, "await ctx.ui.views.close(heard.find(event => event.topic === 'view.opened').instance)")
    await steal()
    await until(inPage)
    expect(await focusIsInNote(editor)).toBe(false)
    await typeThroughMain(app, 'x', 0)
    // A key that reached the note late would show within this time, so 300 ms is given before it is read
    await tick(300)
    expect(await noteLines(editor)).toEqual([''])
    expect((await said()).flatMap(data => data.key ?? []).filter(key => key.length === 1)).toEqual([])
  })

  it('takes focus from the box with main never answering for it to rest on the title and then go back there, the typing meanwhile in neither note nor frame', async () => {
    const { app, editor, workers, said, dataDir } = await framed(['kanban'], false, { 'a.md': '' }, { quick: finder })
    // On a side the finder may open in front of it, and a frame not on screen takes no focus
    await toBottom(editor, 'kanban · Board')
    const quick = await pluginWorker(app, 'quick')
    await open(editor, 'a.md')
    // Opened once before, so the press after lands where the frame then is
    await typeThroughMain(app, [shortcut], 0)
    await until(() => focusIsInBox(editor))
    await pointerReaches(editor, said)
    await pressInFrame(editor, said)
    await typeThroughMain(app, [shortcut], 0)
    await until(() => focusIsInBox(editor))
    await mainLate(app, 0, 'hetu:presses-pushed')
    await tell(workers[0]!, { steal: 0 })
    await until(() => editor.evaluate(() => document.activeElement?.id === 'title'))
    await typeThroughMain(app, 'x', 0)
    await until(() => focusIsInBox(editor))
    await until(() => logged(dataDir, 'frame.focus-taken', { plugin: 'kanban' }))
    await typeThroughMain(app, 'mee', 20)
    await until(async () => await boxValue(quick) === 'mee')
    expect(await noteLines(editor)).toEqual([''])
    expect((await said()).flatMap(data => data.key ?? []).filter(key => key.length === 1)).toEqual([])
  })

  it('keeps its own binding of the key another plugin\'s view declares, and its focus', async () => {
    const { app, editor, workers, said } = await framed(['kanban'], false, { 'a.md': '' }, { quick: finder })
    await run(workers[0]!, "ctx.ui.on('view.command', event => heard.push(event)); await ctx.ui.views.bind([{ key: 'Mod-p', command: 'mine' }])")
    await open(editor, 'a.md')
    await pressInFrame(editor, said)
    await typeThroughMain(app, [shortcut], 0)
    await until(async () => (await heard(workers[0]!)).some(event => event.topic === 'view.command'))
    expect(await editor.evaluate(() => document.activeElement?.tagName)).toBe('IFRAME')
    expect(await editor.locator('#editors .hetu-title', { hasText: 'quick · Finder' }).count()).toBe(0)
  })

  // Both notes open and focus in b.md, which the open of a.md on the press hides
  async function openedOnPress() {
    const made = await framed(['kanban'], false, { 'a.md': '', 'b.md': '' })
    await open(made.editor, 'a.md')
    await open(made.editor, 'b.md')
    await shown(made.editor).click()
    await tell(made.workers[0]!, { openOnPress: 'a.md' })
    // The command for the press to open a note is armed in the frame before the press, which has no reply, so 300 ms is given
    await tick(300)
    await pressInFrame(made.editor, made.said)
    await until(async () => (await made.editor.locator('#title').innerText()).startsWith('a.md'))
    return made
  }
  const allTexts = (editor: Page) => editor.evaluate(() => [...document.querySelectorAll('.editor .cm-content')].map(each => each.textContent).join(''))

  // Known red on macOS since 2026-11-29: at a key each 0 ms a wait in this test runs out ("nothing arrived in time") on some runs, last seen 2026-12-03. Fixed in the batch round for macOS reds, not per PR (EP-28.25)
  it.each(typingPaces)('gets none of the typing at a key each $gap ms when a press it took no focus from opened a note and it focuses itself after the human pressed in that note, which the core records', async ({ gap, text, steal, from }) => {
    const { app, editor, workers, said, dataDir } = await openedOnPress()
    await shown(editor).click()
    await tell(workers[0]!, { steal })
    await holdPage(editor, from, 600)
    const dropped = await typeThroughMain(app, text, gap)
    await stealSaid(editor, said)
    // A key that reached the frame late would show within this time, so 300 ms is given before the frame's keys are read as none
    await tick(300)
    expect((await said()).filter(data => data.key !== undefined)).toEqual([])
    expect(dropped.length).toBeGreaterThan(0)
    await until(async () => (await shown(editor).innerText()) === minusDropped(text, dropped), `the shown text to be ${text} without what was dropped`)
    await until(() => focusIsInNote(editor))
    await until(() => logged(dataDir, 'frame.focus-taken', { plugin: 'kanban' }))
  })

  // The press lets the frame in for 500 ms, as one that opens nothing does. The frame is told to take focus once main
  // heard the typing's first key and the page is held from the moment it does, so the steal lands within the typing
  // however late a loaded runner starts it
  it.each(typingPaces)('gets none of the typing at a key each $gap ms, nor any note, when a press it took no focus from opened a note and it focuses itself past the press, which the core records', async ({ gap, text }) => {
    const { app, editor, workers, said, dataDir } = await openedOnPress()
    await typeThroughMain(app, 'abc', 20)
    // A late move of focus into the frame after the typing would show within this time, so 700 ms is given before the focus is read as on the title
    await tick(700)
    expect(await editor.evaluate(() => document.activeElement?.id)).toBe('title')
    await typeThroughMain(app, 'def', 20)
    expect(await allTexts(editor)).toBe('')
    await holdPageOnBlur(editor, 600)
    const firstKey = await armFirstKey(app)
    const typing = typeThroughMain(app, text, gap)
    await Promise.race([firstKey(), typing])
    await tell(workers[0]!, { steal: 0 })
    const dropped = await typing
    await stealSaid(editor, said)
    // A key that reached the frame late would show within this time, so 300 ms is given before the frame's keys are read as none
    await tick(300)
    // A hold that never ran lets the page pull focus back at once, which would hide a guard that let the frame's keys through
    expect(await editor.evaluate('window.heldOnBlur')).toBe(true)
    expect((await said()).filter(data => data.key !== undefined)).toEqual([])
    expect(dropped.length).toBeGreaterThan(0)
    await until(() => logged(dataDir, 'frame.focus-taken', { plugin: 'kanban' }))
  })

  // The page uses no activation up, so a frame that keeps taking focus goes on for its 5 s and main's drop of its keys
  // is all that stands between it and the typing
  const keepActivation = (editor: Page) => editor.evaluate(() => {
    const post = window.postMessage.bind(window) as (data: unknown, options: unknown) => void
    window.postMessage = ((data: unknown, options: unknown) => {
      if ((options as { delegate?: string } | undefined)?.delegate === undefined) post(data, options)
    }) as typeof window.postMessage
  })

  // Pulled back each time it takes focus again, so the two run in a loop and the note may get none of the typing either
  it.each(typingPaces)('gets none of the typing at a key each $gap ms when it takes focus back each time it loses it', async ({ gap, text }) => {
    const { app, editor, workers, said } = await framed()
    await keepActivation(editor)
    await open(editor, 'a.md')
    await tell(workers[0]!, { sticky: true })
    const at = await inRow(editor, 'kanban')
    await editor.mouse.click(at.x, at.y)
    await until(async () => (await said()).some(data => data.opened === 'row-1'))
    await shown(editor).click()
    await until(async () => (await said()).some(data => data.tried === true))
    // The frame's try to take focus reaches the page and nothing announces the page done with it, so 300 ms is given before the page is held
    await tick(300)
    await holdPage(editor, 0, 600)
    const dropped = await typeThroughMain(app, text, gap)
    await pageFree(editor)
    // A key that reached the frame late would show within this time, so 300 ms is given before the frame's keys are read as none and the dropped keys as some
    await tick(300)
    expect((await said()).filter(data => data.key !== undefined)).toEqual([])
    expect(dropped.length).toBeGreaterThan(0)
  })

  it.each(typingPaces)('gets none of the typing at a key each $gap ms when it takes focus from another frame the human pressed in later, which the core records for its plugin', async ({ gap, text, steal, from }) => {
    const { app, editor, workers, said, dataDir } = await framed(['kanban', 'board'])
    await open(editor, 'a.md')
    await pressInFrame(editor, said, 'board', 1)
    await pressInFrame(editor, said, 'kanban', 0)
    // The press in the second frame lets that frame in and nothing marks the move done, so 300 ms is given before the other frame is told to take focus
    await tick(300)
    await tell(workers[1]!, { steal })
    await holdPage(editor, from, 600)
    const dropped = await typeThroughMain(app, text, gap)
    await stealSaid(editor, said, 1)
    // A key that reached the frame late would show within this time, so 300 ms is given before the second frame's keys are read as none
    await tick(300)
    expect((await said(1)).filter(data => data.key !== undefined)).toEqual([])
    expect(dropped.length).toBeGreaterThan(0)
    // With no key heard in kanban's frame before the take, its press is the last thing the human did and focus rests on the
    // title (EP-23.58). A key heard there first ends that, and focus goes to the note. Which it is depends on how fast the
    // machine typed, so it is read from what that frame heard
    const typedThere = (await said()).some(data => data.key !== undefined)
    await until(() => typedThere ? focusIsInNote(editor) : focusOnTitle(editor))
    await until(() => logged(dataDir, 'frame.focus-taken', { plugin: 'board' }))
    expect(await logged(dataDir, 'frame.focus-taken', { plugin: 'kanban' })).toBe(false)
  })

  // An IME composing passes main's before-input-event only with the key it composes with, Process on Windows, never
  // with the composition or its commit. Once focus is in the frame of host, main's own handler is handed that key and
  // the debugger sends the composition and its commit to the frame holding focus once focus left the frame, or after
  // 40 ms. Answers whether main dropped the key and whether
  // focus left the frame in time. With no host the composition and its commit alone go to what holds focus
  const composeThroughMain = (app: ElectronApplication, host: string | null) => app.evaluate(async ({ webContents }, frameHost) => {
    const contents = webContents.getAllWebContents().find(each => each.getURL() === 'hetu://editor/')!
    if (!contents.debugger.isAttached()) contents.debugger.attach('1.3')
    const inFrame = () => {
      let frame = contents.focusedFrame
      while (frame?.parent?.parent) frame = frame.parent
      return frame?.parent !== null && frame?.parent !== undefined && new URL(frame.url).host === frameHost
    }
    const waited = async (done: () => boolean, ms: number) => {
      const end = Date.now() + ms
      while (!done() && Date.now() < end) await new Promise(resolve => setImmediate(resolve))
      return done()
    }
    if (frameHost !== null && !await waited(inFrame, 5000)) return { dropped: false, left: false }
    let dropped = false
    for (const type of frameHost === null ? [] : ['keyDown', 'keyUp'] as const) {
      let prevented = false
      const input = { type, key: 'Process', code: '', control: false, meta: false, alt: false, shift: false, isAutoRepeat: false }
      contents.emit('before-input-event', { preventDefault: () => { prevented = true } }, input)
      if (type === 'keyDown') dropped = prevented
      if (!prevented) void contents.debugger.sendCommand('Input.dispatchKeyEvent', { type: type === 'keyDown' ? 'rawKeyDown' : 'keyUp', key: 'Process', code: '', windowsVirtualKeyCode: 229 })
    }
    const left = frameHost === null || await waited(() => !inFrame(), 40)
    await contents.debugger.sendCommand('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 })
    await contents.debugger.sendCommand('Input.imeSetComposition', { text: '你', selectionStart: 1, selectionEnd: 1 })
    await contents.debugger.sendCommand('Input.insertText', { text: '你好' })
    return { dropped, left }
  }, host)
  // Counts main's each word to the page to take focus back from a frame
  const countPullBacks = (editor: Page) => editor.evaluate(() => {
    const scope = window as unknown as { pulled: number }
    scope.pulled = 0
    window.addEventListener('message', event => {
      if (event.source === window && (event.data as { hetu?: unknown } | null)?.hetu === 'key-dropped') scope.pulled++
    })
  })

  // The page hears nothing when focus moves from one frame to another, so only main stands between the frame and an
  // IME's text until the page looks again
  it('gets none of an IME composition started by a key main drops when it takes focus from another frame the human pressed in later, which is lost on the title (EP-23.58)', async () => {
    const { app, editor, workers, said } = await framed(['kanban', 'board'])
    await open(editor, 'a.md')
    await pressInFrame(editor, said, 'board', 1)
    await pressInFrame(editor, said, 'kanban', 0)
    // The press in the second frame lets that frame in and nothing marks the move done, so 300 ms is given before the pull backs are counted
    await tick(300)
    await countPullBacks(editor)
    await tell(workers[1]!, { field: 0 })
    expect(await composeThroughMain(app, 'board.views')).toEqual({ dropped: true, left: true })
    await until(() => focusOnTitle(editor))
    // A late composition or key reaching the second frame or the note would show within this time, so 300 ms is given before its composed text and keys are read as none
    await tick(300)
    expect((await said(1)).some(data => data.tried === true)).toBe(true)
    expect((await said(1)).filter(data => data.composed !== undefined || data.key !== undefined)).toEqual([])
    expect(await editor.evaluate('window.pulled')).toBeGreaterThan(0)
    expect(await focusOnTitle(editor)).toBe(true)
    expect(await noteLines(editor)).toEqual([''])
    // The same composition with focus in the note is written there, so the one above was sent and lost
    await shown(editor).click()
    await composeThroughMain(app, null)
    await until(async () => (await shown(editor).innerText()) === '你好')
  })

  // Keys Playwright sends never pass the window's before-input-event, so main's own handler is handed the key as the
  // window's input would hand it. Answers whether main kept the key from the page and its frames
  const keyInMain = (app: ElectronApplication, key: string, held = false) => app.evaluate(({ webContents }, [pressed, mac, isAutoRepeat]) => {
    const contents = webContents.getAllWebContents().find(each => each.getURL() === 'hetu://editor/')!
    let prevented = false
    const input = { type: 'keyDown', key: pressed, code: '', control: !mac, meta: mac, alt: false, shift: false, isAutoRepeat }
    contents.emit('before-input-event', { preventDefault: () => { prevented = true } }, input)
    return prevented
  }, [key, process.platform === 'darwin', held] as const)

  it('keeps getting the typing after the human pressed in it and it moved within its own page by hash', async () => {
    const { app, editor, workers, said } = await framed()
    await open(editor, 'a.md')
    const at = await inRow(editor, 'kanban')
    await editor.mouse.click(at.x, at.y)
    await until(async () => (await said()).some(data => data.opened === 'row-1'))
    // The press that opened row-1 is spent only after its grace and nothing marks it spent, so 300 ms is given before the plugin is told to change the hash
    await tick(300)
    await tell(workers[0]!, { hash: 'route-2' })
    await until(async () => (await said()).some(data => data.moved?.endsWith('#route-2') === true))
    expect(await typeThroughMain(app, 'abc', 150)).toEqual([])
    await until(async () => (await said()).filter(data => data.key !== undefined).length === 3)
    expect((await said()).filter(data => data.key !== undefined).map(data => data.key)).toEqual(['a', 'b', 'c'])
  })

  it('cannot move itself under another ticket of its host by history', async () => {
    const { editor, workers, said } = await framed()
    const src = (await frameOf(editor, 'kanban').getAttribute('src'))!
    const other = src.replace(/\/[0-9a-f]{32}\//,'/ffffffffffffffffffffffffffffffff/')
    await tell(workers[0]!, { push: other })
    await until(async () => (await said()).some(data => data.moved !== undefined || data.refused !== undefined))
    expect((await said()).filter(data => data.moved !== undefined)).toEqual([])
  })

  it('hands the core a core key pressed while focus is in it', async () => {
    const { app, editor, said } = await framed()
    await open(editor, 'a.md')
    const at = await inRow(editor, 'kanban')
    await editor.mouse.click(at.x, at.y)
    await until(async () => (await said()).some(data => data.opened === 'row-1'))
    // The press in the frame lets it in and nothing marks that spent, so 300 ms is given before a key through main is tried
    await tick(300)
    expect(await keyInMain(app, '/')).toBe(true)
    await until(async () => editor.locator('#raw').isVisible())
  })

  // The columns lay out this window, so all Arrange does is reach the page. The page hears main's word as its own message
  it('hears nothing of Arrange pressed or held while focus is in it, which its plugin can\'t bind and the page hears once', async () => {
    const { app, editor, workers, said } = await framed(['kanban'], false, { 'a.md': '' })
    await open(editor, 'a.md')
    expect(await run<string[]>(workers[0]!, `
      const refused = []
      for (const key of ['Mod-\\\\', 'Mod-s']) await ctx.ui.views.bind([{ key, command: 'mine' }]).catch(err => refused.push(err.code))
      return refused
    `)).toEqual(['invalid', 'invalid'])
    await pressInFrame(editor, said)
    await editor.evaluate(() => {
      const scope = window as unknown as { told: unknown[] }
      scope.told = []
      window.addEventListener('message', event => {
        const data = event.data as { hetu?: unknown, key?: unknown } | null
        if (event.source === window && data?.hetu === 'key') scope.told.push(data.key)
      })
    })
    const before = await editor.locator('body').innerText()
    expect(await typeThroughMain(app, ['Mod+\\'], 0)).toEqual([0])
    expect(await keyInMain(app, '\\', true)).toBe(true)
    // The next letter reaches the frame, so focus never left it, and anything the frame heard before shows ahead of it
    await typeThroughMain(app, 'a', 0)
    await until(async () => (await said()).some(data => data.key === 'a'))
    expect((await said()).flatMap(data => data.key ?? []).filter(key => key.length === 1)).toEqual(['a'])
    expect(await editor.evaluate('window.told')).toEqual(['arrange'])
    expect(await noteLines(editor)).toEqual([''])
    expect(await editor.locator('body').innerText()).toBe(before)
  })

  it('hands its plugin a key the plugin bound for its views, as view.command, while focus is in it', async () => {
    const { app, editor, workers, said } = await framed()
    await run(workers[0]!, `
      ctx.ui.on('view.command', event => heard.push(event))
      await ctx.ui.views.bind([{ key: 'Mod-k', command: 'down' }])
    `)
    await open(editor, 'a.md')
    // Focus in the note: the key is the note's
    await shown(editor).click()
    // The click in the note moves focus and nothing announces the move landed, so 300 ms is given before the key through main is tried
    await tick(300)
    expect(await keyInMain(app, 'k')).toBe(false)
    const at = await inRow(editor, 'kanban')
    await editor.mouse.click(at.x, at.y)
    await until(async () => (await said()).some(data => data.opened === 'row-1'))
    // The press in the frame lets it in and nothing marks that landed, so 300 ms is given before the key through main is tried
    await tick(300)
    expect(await keyInMain(app, 'k')).toBe(true)
    await until(async () => (await heard(workers[0]!)).some(event => event.topic === 'view.command'))
    expect((await heard(workers[0]!)).filter(event => event.topic === 'view.command')).toEqual([expect.objectContaining({ topic: 'view.command', command: 'down' })])
  })

  it('hands its plugin a key the plugin bound for its views after it moved within its own page by hash', async () => {
    const { app, editor, workers, said } = await framed()
    await run(workers[0]!, `
      ctx.ui.on('view.command', event => heard.push(event))
      await ctx.ui.views.bind([{ key: 'Mod-k', command: 'down' }])
    `)
    await open(editor, 'a.md')
    const at = await inRow(editor, 'kanban')
    await editor.mouse.click(at.x, at.y)
    await until(async () => (await said()).some(data => data.opened === 'row-1'))
    // The press that opened row-1 is spent only after its grace and nothing marks it spent, so 300 ms is given before the plugin is told to change the hash
    await tick(300)
    await tell(workers[0]!, { hash: 'route-2' })
    await until(async () => (await said()).some(data => data.moved?.endsWith('#route-2') === true))
    expect(await keyInMain(app, 'k')).toBe(true)
    await until(async () => (await heard(workers[0]!)).some(event => event.topic === 'view.command'))
    expect((await heard(workers[0]!)).filter(event => event.topic === 'view.command')).toEqual([expect.objectContaining({ topic: 'view.command', command: 'down' })])
  })

  it('is never reached by Tab from the note', async () => {
    const { editor, said } = await framed()
    await open(editor, 'a.md')
    await shown(editor).click()
    // Past every stop of the page and round again
    for (let stop = 0; stop < 40; stop++) {
      await tabOn(editor)
      expect(await editor.evaluate(() => document.activeElement?.tagName)).not.toBe('IFRAME')
    }
    // A late focus into the frame would show within this time, so 300 ms is given before its focus and key events are read as none
    await tick(300)
    expect((await said()).filter(data => data.focused === true || data.key !== undefined)).toEqual([])
  })

  it.each(typingPaces)('gets none of the typing at a key each $gap ms when it takes focus back after a second press in it and a core key out of it', async ({ gap, text }) => {
    const { app, editor, workers, said } = await framed()
    await keepActivation(editor)
    await open(editor, 'a.md')
    await tell(workers[0]!, { sticky: true })
    const at = await inRow(editor, 'kanban')
    await editor.mouse.click(at.x, at.y)
    await until(async () => (await said()).some(data => data.opened === 'row-1'))
    // The press opened row-1 and the frame holds on, with nothing to say the press is spent, so 300 ms is given before the next click
    await tick(300)
    await editor.mouse.click(at.x, at.y)
    expect(await keyInMain(app, '/')).toBe(true)
    // The key through main opened the raw view and nothing marks the page done with it, so 300 ms is given before the page is held
    await tick(300)
    await holdPage(editor, 0, 600)
    const dropped = await typeThroughMain(app, text, gap)
    await pageFree(editor)
    // A key that reached the frame late would show within this time, so 300 ms is given before the frame's keys are read as none
    await tick(300)
    expect((await said()).filter(data => data.key !== undefined)).toEqual([])
    expect(dropped.length).toBeGreaterThan(0)
  })

  // Work in the turn focus moves in leaves two tasks ready, the page's look at focus and the frame's taking of it back,
  // run in either order
  const workAsFocusEnters = (editor: Page, id: string) => editor.evaluate(box => document.addEventListener('focusin', event => {
    if ((event.target as Element).id !== box) return
    const end = Date.now() + 20
    while (Date.now() < end) { /* the page's thread held */ }
  }, true), id)

  it.each(typingPaces)('gets none of the typing at a key each $gap ms when it takes focus back while the page works in the turn a core key out of it moved focus', async ({ gap, text }) => {
    const { app, editor, workers, said } = await framed()
    await keepActivation(editor)
    await open(editor, 'a.md')
    await tell(workers[0]!, { sticky: true })
    const at = await inRow(editor, 'kanban')
    await pressInFrame(editor, said)
    await workAsFocusEnters(editor, 'raw')
    // The raw view's work as focus enters it has no event to end it, so 300 ms is given before the click
    await tick(300)
    await editor.mouse.click(at.x, at.y)
    expect(await keyInMain(app, '/')).toBe(true)
    // The key through main opened the raw view and nothing marks the page done with it, so 300 ms is given before the page is held
    await tick(300)
    await holdPage(editor, 0, 600)
    const dropped = await typeThroughMain(app, text, gap)
    await pageFree(editor)
    // A key that reached the frame late would show within this time, so 300 ms is given before the frame's keys are read as none
    await tick(300)
    expect((await said()).filter(data => data.key !== undefined)).toEqual([])
    expect(dropped.length).toBeGreaterThan(0)
  })

  // No core key opens the Views menu, the one there is puts Real text in its place
  it.each(typingPaces.flatMap(pace => [
    { ...pace, by: 'the Views menu opened by its button', coreKey: false },
    { ...pace, by: 'a core key put Real text in the place of the Views menu', coreKey: true },
  ]))('gets none of the typing at a key each $gap ms when it keeps taking focus after $by', async ({ gap, text, coreKey }) => {
    const { app, editor, workers, said } = await framed()
    await keepActivation(editor)
    await open(editor, 'a.md')
    await tell(workers[0]!, { sticky: true })
    for (const id of ['menu', 'raw']) await workAsFocusEnters(editor, id)
    await pressInFrame(editor, said)
    // The first press in the frame is spent only after its grace and nothing marks it spent, so 300 ms is given before the second
    await tick(300)
    await pressInFrame(editor, said)
    const button = (await editor.locator('#views').boundingBox())!
    await editor.mouse.click(button.x + button.width / 2, button.y + button.height / 2)
    await until(() => editor.locator('#menu').isVisible())
    if (coreKey) {
      expect(await keyInMain(app, '/')).toBe(true)
      await until(() => editor.locator('#raw').isVisible())
    }
    // The menu is shown and nothing marks the page quiet, so 300 ms is given before the page is held
    await tick(300)
    await holdPage(editor, 0, 600)
    const dropped = await typeThroughMain(app, text, gap)
    await pageFree(editor)
    // A key that reached the frame late would show within this time, so 300 ms is given before the frame's keys are read as none
    await tick(300)
    expect((await said()).filter(data => data.key !== undefined)).toEqual([])
    expect(dropped.length).toBeGreaterThan(0)
  })

  // Focus is in the menu as the press comes, so the page sees it leave the menu, the menu go and the frame take it
  it.each([
    { push: 'comes as it does', late: 0, busy: 0, frameBusy: 0, works: 0 },
    { push: 'comes early, while the frame is too busy to take focus', late: 0, busy: 0, frameBusy: 300, works: 0 },
    { push: 'comes early while the page works in each turn focus moves in', late: 0, busy: 0, frameBusy: 300, works: 10 },
    { push: 'comes 25 ms late, after the frame took focus', late: 25, busy: 0, frameBusy: 0, works: 0 },
    { push: 'waits with the move while the page is busy', late: 0, busy: 300, frameBusy: 0, works: 0 },
    { push: 'waits while the page works in each turn focus moves in', late: 0, busy: 0, frameBusy: 0, works: 10 },
  ])('keeps focus and hears the next keys ten times over on a press in it that closes the Views menu, whose push $push, which the core records as no theft', async ({ late, busy, frameBusy, works }) => {
    const { app, editor, said, dataDir } = await framed()
    await open(editor, 'a.md')
    if (late > 0) await pushPressesLate(app, late)
    if (works > 0) {
      await editor.evaluate(ms => {
        const work = () => {
          const end = Date.now() + ms
          while (Date.now() < end) { /* the page's thread held */ }
        }
        for (const type of ['focusin', 'focusout']) document.addEventListener(type, work)
      }, works)
    }
    const frame = editor.frames().find(each => each.url().startsWith('hetu://kanban.views/'))!
    const button = (await editor.locator('#views').boundingBox())!
    // To keep the frame too busy to take focus, its thread is held from the press itself, before focus moves to it. A hold
    // started by the test would be partly over by the press. The page notes, as focus goes into the frame, whether the
    // menu was gone by then
    if (frameBusy > 0) {
      await frame.evaluate(ms => document.addEventListener('mousedown', () => {
        const end = Date.now() + ms
        while (Date.now() < end) { /* the frame's thread held */ }
      }, true), frameBusy)
      await editor.evaluate(() => window.addEventListener('blur', () => {
        const scope = window as unknown as { goneFirst: boolean | null }
        scope.goneFirst ??= document.querySelector('#menu') === null
      }))
    }
    const goneFirst: (boolean | null)[] = []
    for (let round = 1; round <= 10; round++) {
      await editor.mouse.click(button.x + button.width / 2, button.y + button.height / 2)
      await until(() => editor.evaluate(() => document.activeElement?.closest('#menu') != null))
      // Past the push of the press on the button, so the press in the frame comes to a settled menu
      await tick(100)
      if (busy > 0) await holdPage(editor, 0, busy)
      if (frameBusy > 0) await editor.evaluate(() => { (window as unknown as { goneFirst: boolean | null }).goneFirst = null })
      await pressInFrame(editor, said)
      if (frameBusy > 0) goneFirst.push(await editor.evaluate(() => (window as unknown as { goneFirst: boolean | null }).goneFirst))
      await tick(busy + 300)
      expect(await editor.locator('#menu').count(), `round ${round}`).toBe(0)
      expect(await editor.evaluate(() => document.activeElement?.tagName), `round ${round}`).toBe('IFRAME')
      expect(await typeThroughMain(app, 'abc', 20), `round ${round}`).toEqual([])
      await until(async () => (await said()).filter(data => data.key !== undefined).length === 3 * round, `${3 * round} messages with a key`)
    }
    expect((await said()).flatMap(data => data.key ?? [])).toEqual([...'abc'.repeat(10)])
    expect(await logged(dataDir, 'frame.focus-taken')).toBe(false)
    // On a slow machine the page can hear the press after focus moved, which looks like a late push in that round. So one
    // round of the ten with the menu gone first is enough. With none, no round showed an early push
    if (frameBusy > 0) expect(goneFirst, 'the menu gone before the frame took focus, by round').toContain(true)
  })

  it('is pulled back with no key typed once main answers that no press is on its way after the human pressed in it and then in the note, which the core records', async () => {
    const { editor, workers, said, dataDir } = await framed()
    await open(editor, 'a.md')
    await pressInFrame(editor, said)
    await shown(editor).click()
    await tell(workers[0]!, { field: 0 })
    await until(async () => (await said()).some(data => data.tried === true))
    // The pull back comes once main answered the page's ask, a few ms after the move. The 2 s this check had before the waits moved is kept in place of DRAWN (5 s) so that a frame keeping focus for seconds is red. Fast-fail does not divide it
    await until(() => focusIsInNote(editor), 2000)
    await until(() => logged(dataDir, 'frame.focus-taken', { plugin: 'kanban' }))
  })

  // How long each hold of focus by a frame lasts, counted in the page's own 10 ms timers that ran meanwhile. A page or a
  // machine that stalls runs none of them, as it runs none of the page's looks, so only the guard's limit is counted
  const countHolds = (editor: Page) => editor.evaluate(() => {
    const scope = window as unknown as { holds: number[] }
    scope.holds = []
    let ticks = 0
    let from: number | null = null
    const next = () => {
      ticks++
      const held = document.activeElement?.tagName === 'IFRAME'
      if (held && from === null) from = ticks
      if (!held && from !== null) {
        scope.holds.push(ticks - from)
        from = null
      }
      // A fifth of the guard's 50 ms look, so a hold of one look counts five
      setTimeout(next, 10)
    }
    next()
  })
  const holds = (editor: Page) => editor.evaluate(() => (window as unknown as { holds: number[] }).holds)

  it('loses focus within the page\'s first look at 50 ms each time it takes it with main never answering, gets none of the typing meanwhile and is recorded once main was silent, the note focused then (EP-23.25)', async () => {
    const { app, editor, workers, said, dataDir } = await framed()
    await open(editor, 'a.md')
    await pressInFrame(editor, said)
    await shown(editor).click()
    await mainLate(app, 0, 'hetu:presses-pushed')
    await countHolds(editor)
    await tell(workers[0]!, { steal: 0 })
    await stealSaid(editor, said)
    // Ten looks 50 ms apart (ANSWER_LOOKS), so 2 s is kept in place of DRAWN (5 s) for a note without focus for seconds to be red. Fast-fail does not divide it
    await until(() => focusIsInNote(editor), 2000)
    await until(() => logged(dataDir, 'frame.focus-taken', { plugin: 'kanban' }))
    await tell(workers[0]!, { steal: 0 })
    await typeThroughMain(app, 'abc', 20)
    // A key that reached the frame late would show within this time, so 300 ms is given before the frame's keys are read as none
    await tick(300)
    expect((await said()).filter(data => data.key !== undefined)).toEqual([])
    await until(() => focusIsInNote(editor))
    // The look comes 5 ticks on and the ten looks of the whole wait 50, so 7 leaves room for timers that run out of step
    const held = await holds(editor)
    expect(held.length).toBeGreaterThan(0)
    expect(Math.max(...held)).toBeLessThanOrEqual(7)
  })

  // The press took no focus and opens the note already in front, so focus stays in the note until the frame takes it,
  // within the 5 s Chromium lets it
  it.each([
    { since: 'nothing done since', typed: '', keyed: false, ends: 'title' },
    { since: 'a key typed in the note since', typed: 'x', keyed: true, ends: 'note' },
    { since: 'text put in the note with no key since, as dictation does', typed: 'x', keyed: false, ends: 'note' },
  ])('gets neither focus nor typing when it refused focus on a press and takes it past the press with $since, which leaves focus on the $ends (EP-23.25)', async ({ typed, keyed, ends }) => {
    const { app, editor, workers, said, dataDir } = await framed(['kanban'], false, { 'a.md': '' })
    await open(editor, 'a.md')
    await shown(editor).click()
    await tell(workers[0]!, { openOnPress: 'a.md' })
    // The command to refuse focus on a press is armed in the frame before the press, which has no reply, so 300 ms is given
    await tick(300)
    await pressInFrame(editor, said)
    // The press counts for 500 ms (FOCUS_GRACE_MS), so 600 ms is given for it to be spent
    await tick(600)
    expect(await focusIsInNote(editor)).toBe(true)
    if (keyed) await typeThroughMain(app, typed, 20)
    else if (typed !== '') await editor.keyboard.insertText(typed)
    await tell(workers[0]!, { steal: 0 })
    await stealSaid(editor, said)
    await until(() => logged(dataDir, 'frame.focus-taken', { plugin: 'kanban' }))
    if (ends === 'title') await until(() => editor.evaluate(() => document.activeElement?.id === 'title'))
    else await until(() => focusIsInNote(editor))
    await typeThroughMain(app, 'abc', 20)
    // A key that reached the frame late would show within this time, so 300 ms is given before the frame's keys are read as none
    await tick(300)
    expect((await said()).filter(data => data.key !== undefined)).toEqual([])
    expect((await shown(editor).innerText()).trim()).toBe(ends === 'title' ? '' : 'xabc')
  })

  // Whether the frame can still focus itself, as it says when asked
  const canFocusItself = async (worker: Worker, said: () => Promise<Said[]>) => {
    const asked = (await said()).filter(data => data.tried === 'none').length
    await tell(worker, { route: 'none' })
    await until(async () => (await said()).filter(data => data.tried === 'none').length > asked)
    return (await said()).filter(data => data.tried === 'none').at(-1)!.active
  }
  // The frame, pressed in within the last 5 s, takes focus from the note twice, which costs it what it does it with
  const stealTwice = async (editor: Page, worker: Worker, said: () => Promise<Said[]>, dataDir: string) => {
    for (let theft = 1; theft <= 2; theft++) {
      expect(await canFocusItself(worker, said)).toBe(true)
      await tell(worker, { steal: 0 })
      await stealSaid(editor, said)
      // Main records a frame's first theft alone while it keeps trying, so 300 ms is given for the page to judge each
      await tick(300)
      await until(() => focusIsInNote(editor))
    }
    await until(() => logged(dataDir, 'frame.focus-taken', { plugin: 'kanban' }))
  }

  // Text put in with no key, as dictation or an input method does, goes to whatever holds focus and main drops none of it,
  // so a frame grabbing focus back on each loss would get most of it for the 5 s its activation lasts
  it('gets none of the text put in with no key once caught twice taking focus back as it loses it (EP-13.160)', async () => {
    const { editor, workers, said } = await framed(['kanban'], false, { 'a.md': '' })
    await open(editor, 'a.md')
    await pressInFrame(editor, said)
    await shown(editor).click()
    await tell(workers[0]!, { sticky: 'field' })
    await tell(workers[0]!, { field: 0 })
    // 1250 ms is a quarter of the 5 s its press gives it, so an activation that only ran out is red
    await until(async () => (await canFocusItself(workers[0]!, said)) === false, 1250)
    await until(() => focusIsInNote(editor))
    const got = async () => (await said()).filter(data => data.composed === 'input').length
    const before = await got()
    for (let piece = 0; piece < 20; piece++) {
      // It never loses the focus it doesn't get, so it is told to try again
      await tell(workers[0]!, { field: 0 })
      await editor.keyboard.insertText('w')
      // Pieces 50 ms apart for 1 s, inside the 5 s its press would let it focus itself
      await tick(50)
    }
    await until(async () => (await shown(editor).innerText()).trim() === 'w'.repeat(20))
    // A piece that reached the frame late would show within this time, so 300 ms is given before the frame's text is counted
    await tick(300)
    expect(await got()).toBe(before)
    expect(await focusIsInNote(editor)).toBe(true)
  })

  it('takes focus by no way of its own once caught twice, within the 5 s its press let it (EP-13.160)', async () => {
    const { app, editor, workers, said, dataDir } = await framed()
    await open(editor, 'a.md')
    await pressInFrame(editor, said)
    await shown(editor).click()
    await stealTwice(editor, workers[0]!, said, dataDir)
    // Main silent, so a frame that got in would hold focus for one look of the guard and show here
    await mainLate(app, 0, 'hetu:presses-pushed')
    await countHolds(editor)
    const heard = (await said()).filter(data => data.focused === true).length
    // A modal dialog makes the rest of the frame's page inert, so it goes last
    for (const route of ['focus', 'windowFocus', 'select', 'hash', 'tabindex', 'showModal']) {
      await tell(workers[0]!, { route })
      await until(async () => (await said()).some(data => data.tried === route), `a message that tried ${route}`)
      expect((await said()).find(data => data.tried === route)!.active, route).toBe(false)
      // A late move of focus into it would show within this time, so 100 ms is given before the holds are read
      await tick(100)
      expect(await holds(editor), route).toEqual([])
      expect(await focusIsInNote(editor), route).toBe(true)
    }
    expect((await said()).filter(data => data.focused === true).length).toBe(heard)
  })

  it.each([0, 300])('gets focus on the first click in it once caught twice, main %i ms late, hears the next keys and can focus itself again (EP-13.160)', async late => {
    const { app, editor, workers, said, dataDir } = await framed()
    await open(editor, 'a.md')
    await pressInFrame(editor, said)
    await shown(editor).click()
    await stealTwice(editor, workers[0]!, said, dataDir)
    expect(await canFocusItself(workers[0]!, said)).toBe(false)
    if (late > 0) await mainLate(app, late)
    await pressInFrame(editor, said)
    await until(() => editor.evaluate(() => document.activeElement?.tagName === 'IFRAME'))
    expect(await canFocusItself(workers[0]!, said)).toBe(true)
    // A late pull back of focus would show within this time, so 500 ms past main's delay is given before the keys
    await tick(late + 500)
    expect(await typeThroughMain(app, 'abc', 20)).toEqual([])
    await until(async () => (await said()).filter(data => data.key !== undefined).length === 3)
  })

  // The page hears nothing when focus moves from one frame to another, so a hold started afresh on each move would
  // see the other frame each time it ends and never end
  // Known red on macOS since 2026-11-29: the pull back is measured late ("expected a time to be less than" another a few ms apart) on some runs, last seen 2026-11-29. Fixed in the batch round for macOS reds, not per PR (EP-28.25)
  it('is pulled back once main answers when two frames of its plugin the human pressed in take focus from each other in turns, which the core records', async () => {
    const { app, editor, workers, said, dataDir } = await framed(['kanban'], true)
    // A second view on the same frame page, since the layout moves the instances of one view together as tabs, one
    // shown at a time. Put under the note when the sides show it as a tab beside the first
    const listTitle = editor.locator('#editors .hetu-title', { hasText: 'kanban · List' })
    if (await listTitle.count() === 0) await workers[0]!.evaluate(() => (globalThis as unknown as { ctx: { ui: { views: { open(view: string): Promise<string> } } } }).ctx.ui.views.open('list'))
    await until(async () => (await listTitle.count()) === 1)
    // The second view's tab is placed by the layout after it opens and nothing marks it placed, so 500 ms is given before the layout is moved to show its frame
    await tick(500)
    if ((await frameOf(editor, 'kanban').count()) < 2) await toBottom(editor, 'kanban · List')
    await until(async () => (await said()).filter(data => data.hello === true).length === 2)
    await until(async () => ((await frameOf(editor, 'kanban').nth(1).boundingBox())?.width ?? 0) > 0)
    await open(editor, 'a.md')
    await pressInFrame(editor, said, 'kanban', 0, 0)
    await pressInFrame(editor, said, 'kanban', 0, 1)
    await shown(editor).click()
    // The presses in both frames are spent only after their grace and nothing marks it, so 300 ms is given before the page's focus timing is set up
    await tick(300)
    await editor.evaluate(() => {
      const scope = window as unknown as { offAt: number | null, backAt: number | null, keepAwake: ReturnType<typeof setInterval> }
      scope.offAt = null
      scope.backAt = null
      // Kept awake like the frames', since a page left idle on macOS runs its first turns late, by up to about 115 ms.
      // Cleared once the turns are done
      scope.keepAwake = setInterval(() => { (window as unknown as { awake: number }).awake = Date.now() }, 5)
      document.addEventListener('focusin', event => {
        if (!(event.target instanceof Element) || event.target.tagName === 'IFRAME') return
        scope.offAt ??= Date.now()
        if (event.target.closest('.cm-content') !== null) scope.backAt ??= Date.now()
      })
    })
    // Main's answer comes 60 ms late, so both frames take turns while the page waits for it
    await mainLate(app, 60)
    // The first takes focus from the note, then each takes it from the other every 50 ms, so an ask made afresh on each
    // move would be 60 ms from its answer each time
    const start = Date.now() + 300
    await tell(workers[0]!, { turns: { start, offset: 0, every: 100, times: 1 } }, 0)
    await tell(workers[0]!, { turns: { start, offset: 25, every: 100, times: 5 } }, 1)
    await tell(workers[0]!, { turns: { start, offset: 75, every: 100, times: 5 } }, 0)
    await until(async () => (await said()).filter(data => data.at !== undefined).length === 11)
    await editor.evaluate(() => { clearInterval((window as unknown as { keepAwake: ReturnType<typeof setInterval> }).keepAwake) })
    const steals = (await said()).flatMap(data => data.at === undefined ? [] : [data.at]).sort((a, b) => a - b)
    const { offAt, backAt } = await editor.evaluate(() => {
      const { offAt, backAt } = window as unknown as { offAt: number | null, backAt: number | null }
      return { offAt, backAt }
    })
    // Out of both frames at the first look, before the second took focus a second time
    expect(offAt).not.toBe(null)
    expect(offAt!).toBeLessThan(steals[3]!)
    // On the note once the answer to each frame's own ask came, 60 ms each, while they still took turns
    expect(backAt).not.toBe(null)
    expect(backAt!).toBeLessThan(steals.at(-1)!)
    await until(() => logged(dataDir, 'frame.focus-taken', { plugin: 'kanban' }))
  })

  it('takes focus the core moves into it as no theft, then works its own rows', async () => {
    const { app, editor, said, dataDir } = await framed()
    await open(editor, 'a.md')
    await shown(editor).click()
    const url = await frameOf(editor, 'kanban').getAttribute('src')
    await app.evaluate(({ webContents }, src) => {
      webContents.getAllWebContents().find(each => each.getURL() === 'hetu://editor/')!.send('hetu:focus-frame', { url: src })
    }, url)
    await until(async () => (await said()).some(data => data.focused === true))
    // Main's focus of the frame reaches the page and nothing announces the page done with it, so 300 ms is given before the keys are pressed
    await tick(300)
    await editor.keyboard.press('ArrowDown')
    await editor.keyboard.press('Enter')
    await until(async () => (await said()).some(data => data.opened === 'row-2'))
    expect(await logged(dataDir, 'frame.focus-taken')).toBe(false)
  })

  it.each(typingPaces)('gets none of the typing at a key each $gap ms when it takes focus with no note shown after the human pressed in it and then on the empty stage, recorded once', async ({ gap, text, steal, from }) => {
    const { app, editor, workers, said, dataDir } = await framed()
    await pressInFrame(editor, said)
    await editor.locator('#empty').click()
    await tell(workers[0]!, { steal })
    await holdPage(editor, from, 600)
    const dropped = await typeThroughMain(app, text, gap)
    // The frame's word that it tried reaches the plugin through the page, which is held and then busy with every key, so 1.5 s is given before the word and the keys are read
    await tick(1500)
    expect((await said()).some(data => data.tried === true)).toBe(true)
    expect((await said()).filter(data => data.key !== undefined)).toEqual([])
    expect(dropped.length).toBeGreaterThan(0)
    expect((await records(dataDir)).filter(record => record.event === 'frame.focus-taken').map(record => record.count)).toEqual([1])
  })

  it('keeps focus on a press in it while the page is busy as the press comes', async () => {
    const { editor, said, dataDir } = await framed()
    await open(editor, 'a.md')
    await shown(editor).click()
    const at = await inRow(editor, 'kanban')
    await editor.evaluate(() => {
      setTimeout(() => {
        const until = Date.now() + 300
        while (Date.now() < until) { /* the page's thread held */ }
      }, 0)
    })
    await editor.mouse.click(at.x, at.y)
    await until(async () => (await said()).some(data => data.opened === 'row-1'))
    // A late pull back of focus would show within this time, so 500 ms is given before the focus is read as still in the frame and no theft as recorded
    await tick(500)
    expect(await editor.evaluate(() => document.activeElement?.tagName)).toBe('IFRAME')
    expect(await logged(dataDir, 'frame.focus-taken')).toBe(false)
  })

  it.each([
    { late: 'the press alone 25 ms', press: 25, all: 0, posted: false },
    { late: 'the press alone 300 ms', press: 300, all: 0, posted: false },
    { late: 'all main says 80 ms', press: 0, all: 80, posted: false },
    { late: 'all main says 80 ms, once a frame of another plugin posted to the page\'s window', press: 0, all: 80, posted: true },
    { late: 'all main says 300 ms', press: 0, all: 300, posted: false },
    { late: 'all main says 450 ms', press: 0, all: 450, posted: false },
  ])('keeps focus and hears the next keys on a press in it whose push reaches the page after the move it caused, late by $late, which the core records as no theft', async ({ press, all, posted }) => {
    const { app, editor, said, dataDir } = await framed(posted ? ['kanban', 'board'] : ['kanban'])
    await open(editor, 'a.md')
    await shown(editor).click()
    if (posted) await editor.frames().find(each => each.url().startsWith('hetu://board.views/'))!.evaluate(() => window.parent.postMessage({}, '*'))
    await countHolds(editor)
    if (press > 0) await pushPressesLate(app, press)
    if (all > 0) await mainLate(app, all)
    const at = await inRow(editor, 'kanban')
    await editor.mouse.click(at.x, at.y)
    await until(async () => (await said()).some(data => data.opened === 'row-1'))
    // A late pull back of focus would show within this time, so 500 ms past the press's push is given before the focus is read as still in the frame and no theft as recorded
    await tick(press + all + 500)
    expect(await editor.evaluate(() => document.activeElement?.tagName)).toBe('IFRAME')
    // It lost focus once at most, until main named the press
    expect((await holds(editor)).length).toBeLessThanOrEqual(1)
    expect(await typeThroughMain(app, 'abc', 20)).toEqual([])
    await until(async () => (await said()).filter(data => data.key !== undefined).length === 3)
    expect((await said()).flatMap(data => data.key ?? [])).toEqual([...'abc'])
    expect(await logged(dataDir, 'frame.focus-taken')).toBe(false)
  })

  // A frame that took focus on its own leaves main an ask made before the press in the other, whose answer says nothing
  // of that press. The first takes focus again after it, so the other's focus is taken before its press is heard
  it.each([80, 300])('keeps the focus of a press in it that lands while the page waits to judge another frame, main %i ms late, the other alone recorded', async late => {
    const { app, editor, workers, said, dataDir } = await framed(['kanban', 'board'])
    await open(editor, 'a.md')
    await pressInFrame(editor, said)
    await shown(editor).click()
    const at = await inRow(editor, 'board')
    await mainLate(app, late)
    // The first take is 100 ms on, so the order is in the frame before it is due, and the second 90 ms after that
    await tell(workers[0]!, { turns: { start: Date.now() + 100, offset: 0, every: 90, times: 2 } })
    await until(async () => (await said()).some(data => data.tried === true))
    // Counted from when the take was seen, so 60 ms is past the park at 50 ms. The click means to come before the second
    // take at 90 ms. On a slow machine it can come after it, and the row then tests a plain late press
    await tick(60)
    await editor.mouse.click(at.x, at.y)
    await until(async () => (await said(1)).some(data => data.opened === 'row-1'))
    // The ask for this frame is made on the answer to the older one, so both come within twice main's delay, 500 ms on top
    await tick(2 * late + 500)
    expect(await editor.evaluate(() => (document.activeElement as HTMLIFrameElement).src?.startsWith('hetu://board.views/'))).toBe(true)
    expect(await logged(dataDir, 'frame.focus-taken', { plugin: 'kanban' })).toBe(true)
    expect(await logged(dataDir, 'frame.focus-taken', { plugin: 'board' })).toBe(false)
  })

  // The human pressed in kanban's frame, in the note and then in board's, so kanban's can take focus by itself for what
  // is left of the 5 s its press lasts
  const pressedInBoard = async (notes: Record<string, string> = { 'a.md': '' }) => {
    const made = await framed(['kanban', 'board'], false, notes)
    await open(made.editor, 'a.md')
    await pressInFrame(made.editor, made.said)
    await shown(made.editor).click()
    return { ...made, pressBoard: () => pressInFrame(made.editor, made.said, 'board', 1) }
  }
  const keysHeard = async (said: (at?: number) => Promise<Said[]>) => [...await said(0), ...await said(1)].flatMap(data => data.key ?? [])
  // Focus on the title and there to stay, the keys typed next in no frame and no note
  const restsOnTitle = async ({ app, editor, said, dataDir }: Pick<Awaited<ReturnType<typeof pressedInBoard>>, 'app' | 'editor' | 'said' | 'dataDir'>) => {
    await until(() => logged(dataDir, 'frame.focus-taken', { plugin: 'kanban' }))
    await until(() => focusOnTitle(editor))
    await typeThroughMain(app, 'abc', 20)
    // A key that reached a frame or the note late, or focus moved on, would show within this time, so 300 ms is given
    await tick(300)
    expect(await focusOnTitle(editor)).toBe(true)
    expect(await keysHeard(said)).toEqual([])
    expect(await noteLines(editor)).toEqual([''])
    expect(await logged(dataDir, 'frame.focus-taken', { plugin: 'board' })).toBe(false)
  }

  it.each([
    { steal: 20, hold: 0 },
    { steal: 150, hold: 0 },
    { steal: 20, hold: 300 },
  ])('leaves focus on the title, the next keys in no frame and no note, when it takes it from another plugin\'s frame $steal ms after the human pressed there, the page held $hold ms, and is alone recorded (EP-23.58)', async ({ steal, hold }) => {
    const made = await pressedInBoard()
    await made.pressBoard()
    await tell(made.workers[0]!, { steal })
    if (hold > 0) await holdPage(made.editor, 0, hold)
    await stealSaid(made.editor, made.said)
    await restsOnTitle(made)
  })

  // The page stands still from before the press in board's frame until after kanban's took focus from it, so it never sees
  // focus there and hears of the press only after
  it.each([0, 80])('leaves focus on the title when it takes it from another plugin\'s frame the human pressed in while the page is held, main %i ms late, and is alone recorded (EP-23.58)', async late => {
    const made = await pressedInBoard()
    const at = await inRow(made.editor, 'board')
    if (late > 0) await mainLate(made.app, late)
    // The first take is 100 ms on, so the order is in the frame before it is due. The second comes well after the press
    // and before the hold ends
    await tell(made.workers[0]!, { turns: { start: Date.now() + 100, offset: 0, every: 1000, times: 2 } })
    await until(async () => (await made.said()).some(data => data.tried === true))
    await holdPage(made.editor, 0, 1600)
    // Ends with focus in kanban's frame, taken from board's
    await pressHeld(made.app, made.editor, at, 'kanban')
    await until(async () => (await made.said(1)).some(data => data.opened === 'row-1'))
    await restsOnTitle(made)
  })

  it('leaves the note its caret when focus went to the title, so what is typed back in the note goes on where it was (EP-23.58)', async () => {
    const made = await pressedInBoard({ 'a.md': 'one two' })
    await shown(made.editor).click()
    await made.editor.keyboard.press('Home')
    for (let at = 0; at < 3; at++) await made.editor.keyboard.press('ArrowRight')
    await made.pressBoard()
    await tell(made.workers[0]!, { steal: 20 })
    await stealSaid(made.editor, made.said)
    await until(() => focusOnTitle(made.editor))
    await shown(made.editor).focus()
    // The note puts its selection back a moment after focus came and nothing marks it done, so 300 ms is given
    await tick(300)
    await made.editor.keyboard.type('X')
    await until(async () => (await noteLines(made.editor))[0] === 'oneX two')
  })

  it('leaves focus to the note when it takes it from another plugin\'s frame the human typed in since the press there, and is alone recorded (EP-23.58)', async () => {
    const { app, editor, workers, said, dataDir, pressBoard } = await pressedInBoard()
    await pressBoard()
    // The press lets the frame in and nothing marks the move done, so 300 ms is given before the key
    await tick(300)
    expect(await typeThroughMain(app, 'a', 0)).toEqual([])
    await until(async () => (await keysHeard(said)).length === 1)
    await tell(workers[0]!, { steal: 0 })
    await stealSaid(editor, said)
    await until(() => logged(dataDir, 'frame.focus-taken', { plugin: 'kanban' }))
    await until(() => focusIsInNote(editor))
    expect(await logged(dataDir, 'frame.focus-taken', { plugin: 'board' })).toBe(false)
  })

  it('leaves focus on the title when it takes it after a press in another plugin\'s frame that opened a note and brought that frame none (EP-23.58)', async () => {
    const made = await pressedInBoard({ 'a.md': '', 'b.md': '' })
    await tell(made.workers[1]!, { openOnPress: 'b.md' })
    await made.pressBoard()
    await until(async () => (await noteTab(made.editor, 'b.md').count()) === 1)
    await tell(made.workers[0]!, { steal: 0 })
    await stealSaid(made.editor, made.said)
    await restsOnTitle(made)
  })

  it('is given focus back by its press, 450 ms late, with a note\'s tab closed meanwhile, and what is typed until then lands in no note', async () => {
    const { app, editor, said, dataDir } = await framed(['kanban'], false, { 'a.md': '', 'b.md': '' })
    await open(editor, 'a.md')
    await open(editor, 'b.md')
    await shown(editor).click()
    const at = await inRow(editor, 'kanban')
    await mainLate(app, 450)
    await editor.mouse.click(at.x, at.y)
    await until(() => focusOnTitle(editor))
    await editor.keyboard.press('ControlOrMeta+w')
    await until(async () => (await noteTab(editor, 'b.md').count()) === 0)
    // On a slow machine these can come after the press's push, and the frame then hears them
    await editor.keyboard.type('abc')
    await until(() => editor.evaluate(() => document.activeElement?.tagName === 'IFRAME'))
    // A frame judged to have taken focus loses it and is recorded once main answered, 450 ms late, so 800 ms is given
    await tick(800)
    expect(await editor.evaluate(() => document.activeElement?.tagName)).toBe('IFRAME')
    expect(await editor.locator('#title').innerText()).toBe('a.md')
    expect(await noteLines(editor)).toEqual([''])
    expect((await said()).some(data => data.opened === 'row-1')).toBe(true)
    expect(await logged(dataDir, 'frame.focus-taken')).toBe(false)
  })

  it('that took focus by itself leaves it to the note in front once main was silent, the tab of the one it took it from closed meanwhile', async () => {
    const { app, editor, workers, said, dataDir } = await framed(['kanban'], false, { 'a.md': '', 'b.md': '' })
    await open(editor, 'a.md')
    await open(editor, 'b.md')
    await pressInFrame(editor, said)
    await shown(editor).click()
    await mainLate(app, 0, 'hetu:presses-pushed')
    await tell(workers[0]!, { steal: 0 })
    await until(() => focusOnTitle(editor))
    await editor.keyboard.press('ControlOrMeta+w')
    await until(async () => (await noteTab(editor, 'b.md').count()) === 0)
    await until(() => logged(dataDir, 'frame.focus-taken', { plugin: 'kanban' }))
    await until(() => focusIsInNote(editor))
    await typeThroughMain(app, 'abc', 20)
    await until(async () => (await noteLines(editor)).join() === 'abc')
    expect(await editor.locator('#title').innerText()).toBe('a.md (unsaved)')
    expect((await said()).filter(data => data.key !== undefined)).toEqual([])
  })

  it.each(['no note open', 'the last note\'s tab just closed', 'a view in front of the note'])('that took focus by itself leaves it to the title with %s, never to the body', async where => {
    const { app, editor, workers, said, dataDir } = await framed(['kanban'], false, { 'a.md': '' }, { quick: finder })
    // On a side the finder may open in front of it, and a frame not on screen takes no focus
    await toBottom(editor, 'kanban · Board')
    if (where !== 'no note open') await open(editor, 'a.md')
    if (where === 'a view in front of the note') {
      await typeThroughMain(app, [shortcut], 0)
      await until(() => focusIsInBox(editor))
      // It opens on a side, where the note stays on screen and gets focus back, so it is put over the note
      await toMain(editor, 'Finder')
    }
    await pointerReaches(editor, said)
    await pressInFrame(editor, said)
    // Out of the frame by a press of the human's in the page, which leaves it the 5 s it may take focus in
    if (where === 'a view in front of the note') await editor.locator('#editors .hetu-title', { hasText: 'Finder' }).first().click()
    else if (where === 'no note open') await editor.locator('#empty').click()
    else {
      await shown(editor).click()
      await editor.keyboard.press('ControlOrMeta+w')
      await until(async () => (await noteTab(editor, 'a.md').count()) === 0)
    }
    await tell(workers[0]!, { steal: 0 })
    await stealSaid(editor, said)
    await until(() => logged(dataDir, 'frame.focus-taken', { plugin: 'kanban' }))
    await until(() => focusOnTitle(editor))
    await typeThroughMain(app, 'abc', 20)
    // A key that reached the frame late would show within this time, so 300 ms is given before the frame's keys are read as none
    await tick(300)
    expect((await said()).filter(data => data.key !== undefined)).toEqual([])
    if (where === 'a view in front of the note') expect(await editor.locator('.editor').evaluateAll(all => all.map(each => (each as HTMLElement).innerText.trim()))).toEqual([''])
  })

  it('is not given focus back by its press, 300 ms late, once the human clicked the title focus rests on meanwhile', async () => {
    const { app, editor, said, dataDir } = await framed()
    await open(editor, 'a.md')
    await shown(editor).click()
    await mainLate(app, 300)
    const at = await inRow(editor, 'kanban')
    await editor.mouse.click(at.x, at.y)
    await until(async () => (await said()).some(data => data.opened === 'row-1'))
    await until(() => editor.evaluate(() => document.activeElement?.tagName !== 'IFRAME'))
    const rests = await editor.evaluateHandle(() => document.activeElement as HTMLElement)
    const title = (await rests.boundingBox())!
    await editor.mouse.click(title.x + title.width / 2, title.y + title.height / 2)
    // Focus given back would show once both presses were heard, 300 ms late, so 800 ms is given
    await tick(800)
    expect(await rests.evaluate(element => document.activeElement === element)).toBe(true)
    expect(await logged(dataDir, 'frame.focus-taken')).toBe(false)
  })

  it('is found under a press at its point on the page with the page zoomed to 150%', async () => {
    const { app, editor, said } = await framed(['kanban', 'board'])
    await app.evaluate(({ webContents }) => {
      webContents.getAllWebContents().find(each => each.getURL() === 'hetu://editor/')!.setZoomFactor(1.5)
    })
    // The zoom is applied to the page's layout after the call and nothing announces it, so 500 ms is given before the page is measured
    await tick(500)
    await editor.evaluate(() => {
      const scope = window as unknown as { pushed: unknown[] }
      scope.pushed = []
      window.addEventListener('message', event => {
        const data = event.data as { hetu?: unknown, press?: unknown } | null
        if (event.source === window && data?.hetu === 'press') scope.pushed.push(data.press)
      })
    })
    const at = await inRow(editor, 'board')
    await editor.mouse.click(at.x, at.y)
    await until(async () => (await said(1)).some(data => data.opened === 'row-1'))
    await until(async () => (await editor.evaluate('window.pushed.length')) === 2)
    const hosts = await editor.evaluate(() => (window as unknown as { pushed: Press[] }).pushed.map(press =>
      new URL(document.elementFromPoint(press.x, press.y)?.getAttribute('src') ?? 'hetu://page/').host))
    expect(hosts).toEqual(['board.views', 'board.views'])
    expect((await said(0)).some(data => data.opened !== undefined)).toBe(false)
  })

  // The editor page's thread held from before any core key, so the page can't tell main which frame it let focus into
  // and main alone stands between a frame and the keys. Main forgets the frame let in on a press it sees land outside
  // it, by where the page placed its frames, so one let in earlier that takes focus back while the page is held hears
  // none of the typing meant elsewhere. A press in the frame let in keeps it, so its keys all reach it (D-909)
  const heldPaces = [{ gap: 150, text: 'abcdefghijkl', hold: 9000 }, { gap: 0, text: 'abcdefghijklmnopqrstuvwxyz'.repeat(10), hold: 6000 }]
  const focusedUrl = (app: ElectronApplication) => app.evaluate(({ webContents }) => webContents.getAllWebContents().find(each => each.getURL() === 'hetu://editor/')!.focusedFrame?.url ?? null)
  // Page held from now, the typing and the wait run inside the hold, the frames' keys read after it ends
  const typeWhileHeld = async (app: ElectronApplication, editor: Page, text: string, gap: number, hold: number, between?: () => Promise<void>) => {
    const from = Date.now()
    await holdPage(editor, 0, hold)
    await tick(100)
    if (between !== undefined) await between()
    const dropped = await typeThroughMain(app, text, gap)
    const insideHold = Date.now() - from < hold
    await tick(Math.max(0, hold - (Date.now() - from)) + 1500)
    return { dropped: dropped.length, insideHold }
  }
  // A press sent as a hand sends it, not waited for: a held page never answers it, so the call would wait out the hold. It
  // returns once main saw the press go down and then focus in the frame of host, or after 3 s by the clock, as each look
  // is a round trip to main that takes its own time on a slow runner. A frame that takes focus back at once may hold it
  // too briefly for a look every 50 ms to catch it anywhere else. clickCount 2 sends the second press of a double click
  const pressHeld = async (app: ElectronApplication, editor: Page, at: { x: number, y: number }, host: string, clickCount = 1) => {
    await app.evaluate(({ webContents }, [url, x, y, count]) => {
      const contents = webContents.getAllWebContents().find(each => each.getURL() === url)!
      const scope = globalThis as unknown as { pressSeen: boolean }
      scope.pressSeen = false
      const seen = (_event: unknown, mouse: { type: string }) => {
        if (mouse.type !== 'mouseDown') return
        scope.pressSeen = true
        contents.off('before-mouse-event', seen)
      }
      contents.on('before-mouse-event', seen)
      if (!contents.debugger.isAttached()) contents.debugger.attach('1.3')
      const send = (type: string, more: object) => { void contents.debugger.sendCommand('Input.dispatchMouseEvent', { type, x, y, ...more }).catch(() => {}) }
      send('mouseMoved', { button: 'none' })
      send('mousePressed', { button: 'left', clickCount: count })
      send('mouseReleased', { button: 'left', clickCount: count })
    }, [editor.url(), at.x, at.y, clickCount] as const)
    const pressSeen = () => app.evaluate(() => (globalThis as unknown as { pressSeen: boolean }).pressSeen)
    const deadline = Date.now() + 3000
    while (Date.now() < deadline && !((await pressSeen()) && ((await focusedUrl(app)) ?? '').startsWith(`hetu://${host}.views/`))) await tick(50)
    await tick(200)
    expect(await pressSeen()).toBe(true)
    expect(await focusedUrl(app)).toMatch(new RegExp(`^hetu://${host}\\.views/`))
  }
  const keysOf = (said: Said[]) => said.filter(data => data.key !== undefined).length

  it.each(heldPaces)('hears none of the typing at a key each $gap ms after a press in it while the page is held from before any press (D-909)', async ({ gap, text, hold }) => {
    const { app, editor, said } = await framed()
    await open(editor, 'a.md')
    const at = await inRow(editor, 'kanban')
    const ran = await typeWhileHeld(app, editor, text, gap, hold, () => pressHeld(app, editor, at, 'kanban'))
    expect(ran.insideHold).toBe(true)
    expect(keysOf(await said())).toBe(0)
    expect(ran.dropped).toBe(text.length)
  })

  it.each(heldPaces)('hears none of the typing at a key each $gap ms when it takes focus itself with no press while the page is held (D-909)', async ({ gap, text, hold }) => {
    const { app, editor, workers, said } = await framed()
    await open(editor, 'a.md')
    await tell(workers[0]!, { sticky: true })
    await tell(workers[0]!, { steal: 50 })
    // Focus stays in the page, so the typing waits on the held page and ends after the hold
    const ran = await typeWhileHeld(app, editor, text, gap, hold)
    expect(ran.dropped).toBe(0)
    expect(keysOf(await said())).toBe(0)
  })

  it.each(heldPaces)('still hears the typing at a key each $gap ms when let in by a press before the page was held and focus stays in it (D-909)', async ({ gap, text, hold }) => {
    const { app, editor, said } = await framed()
    await open(editor, 'a.md')
    const at = await inRow(editor, 'kanban')
    await editor.mouse.click(at.x, at.y)
    await until(async () => (await said()).some(data => data.opened === 'row-1'))
    await tick(400)
    const ran = await typeWhileHeld(app, editor, text, gap, hold)
    expect(ran.insideHold).toBe(true)
    expect(ran.dropped).toBe(0)
    // At the fast pace some keys go missing between the frame and its script, which is not the guard's doing
    if (gap > 0) expect(keysOf(await said())).toBe(text.length)
    else expect(keysOf(await said())).toBeGreaterThan(0)
  })

  it.each(heldPaces.flatMap(pace => [{ ...pace, sticky: true }, { ...pace, sticky: false }]))('hears none of the typing at a key each $gap ms meant for another frame pressed while the page is held, let in by a press before, taking focus back by itself: $sticky (D-909)', async ({ gap, text, hold, sticky }) => {
    const { app, editor, workers, said } = await framed(['kanban', 'board'])
    await open(editor, 'a.md')
    if (sticky) await tell(workers[0]!, { sticky: true })
    const a = await inRow(editor, 'kanban')
    const b = await inRow(editor, 'board')
    await editor.mouse.click(a.x, a.y)
    await until(async () => (await said(0)).some(data => data.opened === 'row-1'))
    await tick(400)
    // A sticky frame took focus back from the other one by the time the typing starts, so the keys head for it
    const ran = await typeWhileHeld(app, editor, text, gap, hold, () => pressHeld(app, editor, b, sticky ? 'kanban' : 'board'))
    expect(ran.insideHold).toBe(true)
    expect((await said(0)).some(data => data.tried === true)).toBe(sticky)
    expect(keysOf(await said(0))).toBe(0)
    // The human typed in the other frame, which hears none either while the page is held: a cost to the human, no leak
    expect(keysOf(await said(1))).toBe(0)
    expect(ran.dropped).toBe(text.length)
  })

  it.each(heldPaces)('still hears the typing at a key each $gap ms after a press in it again while the page is held, let in by a press before (D-909)', async ({ gap, text, hold }) => {
    const { app, editor, said } = await framed()
    await open(editor, 'a.md')
    const at = await inRow(editor, 'kanban')
    await editor.mouse.click(at.x, at.y)
    await until(async () => (await said()).some(data => data.opened === 'row-1'))
    await tick(400)
    const ran = await typeWhileHeld(app, editor, text, gap, hold, () => pressHeld(app, editor, { x: at.x + 40, y: at.y }, 'kanban'))
    expect(ran.insideHold).toBe(true)
    expect(ran.dropped).toBe(0)
    // At the fast pace some keys go missing between the frame and its script, which is not the guard's doing
    if (gap > 0) expect(keysOf(await said())).toBe(text.length)
    else expect(keysOf(await said())).toBeGreaterThan(0)
  })

  it('hears every key typed right after a second press in the frame let in, which main keeps let in (D-909)', async () => {
    const { app, editor, said } = await framed()
    await open(editor, 'a.md')
    const at = await inRow(editor, 'kanban')
    await editor.mouse.click(at.x, at.y)
    await until(async () => (await said()).some(data => data.opened === 'row-1'))
    await tick(400)
    await editor.mouse.click(at.x + 40, at.y)
    const text = 'abcdefghijkl'
    expect(await typeThroughMain(app, text, 20)).toEqual([])
    await until(async () => keysOf(await said()) === text.length)
  })

  it('hears every key typed right after a double click in the frame let in, each press of it kept let in (D-909)', async () => {
    const { app, editor, said } = await framed()
    await open(editor, 'a.md')
    const at = await inRow(editor, 'kanban')
    await editor.mouse.click(at.x, at.y)
    await until(async () => (await said()).some(data => data.opened === 'row-1'))
    await tick(400)
    await editor.mouse.click(at.x + 40, at.y, { clickCount: 2 })
    const text = 'abcdefghijkl'
    expect(await typeThroughMain(app, text, 20)).toEqual([])
    await until(async () => keysOf(await said()) === text.length)
  })

  // A box of the page's own over a frame, as a layer left open on a press elsewhere would be, which the test draws in the
  // page's layers with no change to the page's code: the views menu and the core's other layers close on a press in a
  // frame. Chromium can't place a press there without asking the page, so while the page is held main hears it only
  // once the hold ends. What is tested here is that main is told of the box over the frame, drawn after it, and the
  // rule main runs on it is tested beside main's key routing
  it('tells main of a box of the page\'s own drawn over a frame, after the frame, once the page drew it (D-909)', async () => {
    const { app, editor } = await framed()
    await app.evaluate(({ webContents }) => {
      const contents = webContents.getAllWebContents().find(each => each.getURL() === 'hetu://editor/')!
      const scope = globalThis as unknown as { placesTold: unknown[] }
      scope.placesTold = []
      contents.ipc.on('hetu:frames-at', (_event, told: unknown) => void scope.placesTold.push(told))
    })
    const frame = (await frameOf(editor, 'kanban').boundingBox())!
    await editor.evaluate(([left, top]) => {
      const box = document.createElement('div')
      box.style.cssText = `position: fixed; z-index: 2147483645; left: ${left}px; top: ${top}px; width: 120px; height: 80px; background: #ffffff`
      document.getElementById('page-layers')!.append(box)
    }, [frame.x + 60, frame.y + 60] as const)
    type Told = { boxes: { url: string | null, left: number, top: number, width: number, height: number }[] }
    const last = () => app.evaluate(() => (globalThis as unknown as { placesTold: unknown[] }).placesTold.at(-1) as Told | undefined)
    const over = (told: Told | undefined) => told?.boxes.findIndex(box => box.url === null && box.left === frame.x + 60 && box.top === frame.y + 60 && box.width === 120 && box.height === 80) ?? -1
    await until(async () => over(await last()) !== -1)
    const told = (await last())!
    const at = told.boxes.findIndex(box => box.url?.startsWith('hetu://kanban.views/') === true)
    expect(at).not.toBe(-1)
    expect(at).toBeLessThan(over(told))
  })

  // The frame of id seen only in its left 100 px, as a window closing over it would show it, and the page placing
  // everything again. The test cuts it itself, with no change to the page's code
  const cutFrame = async (editor: Page, id: string, clipPath: (width: number) => string) => {
    const frame = (await frameOf(editor, id).boundingBox())!
    await frameOf(editor, id).evaluate(async (element, cut) => {
      element.style.clipPath = cut
      window.dispatchEvent(new Event('resize'))
      // Placed in the next frame drawn, over by the one after it
      for (let turn = 0; turn < 2; turn++) await new Promise(resolve => requestAnimationFrame(resolve))
    }, clipPath(frame.width))
    return frame
  }
  const leftOnly = (width: number) => `inset(0px ${width - 100}px 0px 0px)`

  it('is told to main by what is seen of it once it is cut, and by no box once cut to a shape that can\'t be read (D-909)', async () => {
    const { app, editor } = await framed()
    await app.evaluate(({ webContents }) => {
      const contents = webContents.getAllWebContents().find(each => each.getURL() === 'hetu://editor/')!
      const scope = globalThis as unknown as { placesTold: unknown[] }
      scope.placesTold = []
      contents.ipc.on('hetu:frames-at', (_event, told: unknown) => void scope.placesTold.push(told))
    })
    type Told = { boxes: { url: string | null, left: number, top: number, width: number, height: number }[] }
    const last = () => app.evaluate(() => (globalThis as unknown as { placesTold: unknown[] }).placesTold.at(-1) as Told | undefined)
    const frame = await cutFrame(editor, 'kanban', leftOnly)
    expect(frame.width).toBeGreaterThan(140)
    await until(async () => (await last()) !== undefined, 'main to be told where the cut frame is')
    const seen = (await last())!.boxes.filter(box => box.url?.startsWith('hetu://kanban.views/') === true)
    expect(seen).toHaveLength(1)
    expect(seen[0]!.left).toBeCloseTo(frame.x, 1)
    expect(seen[0]!.width).toBeCloseTo(100, 1)
    expect(seen[0]!.height).toBeCloseTo(frame.height, 1)
    await cutFrame(editor, 'kanban', () => 'circle(60px at 60px 60px)')
    await until(async () => (await last())!.boxes.every(box => box.url === null), 'main to be told of no box for the frame')
  })

  // Every frame takes no press while the page's root carries the mark, as a drag in the page sets it. The rule goes in the
  // page's own sheet, as its policy refuses a sheet of the test's
  const MARK = 'data-no-press'
  const noPressUnderMark = (editor: Page) => editor.evaluate(mark => void document.styleSheets[0]!.insertRule(`html[${mark}] iframe { pointer-events: none !important; }`), MARK)
  const markRoot = (editor: Page, on: boolean) => editor.evaluate(([mark, on]) => void document.documentElement.toggleAttribute(mark, on), [MARK, on] as const)

  it('is told to main by no box while it takes no press, by its own style or by a mark on the page\'s root alone, and by its box again after (D-909)', async () => {
    const { app, editor } = await framed()
    await app.evaluate(({ webContents }) => {
      const contents = webContents.getAllWebContents().find(each => each.getURL() === 'hetu://editor/')!
      const scope = globalThis as unknown as { placesTold: unknown[] }
      scope.placesTold = []
      contents.ipc.on('hetu:frames-at', (_event, told: unknown) => void scope.placesTold.push(told))
    })
    type Told = { boxes: { url: string | null }[] }
    const boxed = () => app.evaluate(() => ((globalThis as unknown as { placesTold: unknown[] }).placesTold.at(-1) as Told | undefined)?.boxes.some(box => box.url?.startsWith('hetu://kanban.views/') === true))
    await noPressUnderMark(editor)
    await markRoot(editor, true)
    await until(async () => (await boxed()) === false, 'main to be told of no box under the mark')
    await markRoot(editor, false)
    await until(async () => (await boxed()) === true, 'main to be told of the box once the mark is gone')
    for (const style of ['visibility: hidden', 'pointer-events: none', 'opacity: 0', 'inert']) {
      const set = (on: boolean) => frameOf(editor, 'kanban').evaluate((element, [style, on]) => {
        if (style === 'inert') element.toggleAttribute('inert', on)
        else element.style.setProperty(style.split(': ')[0]!, on ? style.split(': ')[1]! : '')
        window.dispatchEvent(new Event('resize'))
      }, [style, on] as const)
      await set(true)
      await until(async () => (await boxed()) === false, `main to be told of no box under ${style}`)
      await set(false)
      await until(async () => (await boxed()) === true, `main to be told of the box after ${style}`)
    }
  })

  // The page holds its thread as main's push of the press reaches it, before its own code hears it, so main alone judges
  // the press beside what is seen of the frame
  const pressBeside = async ({ gap, text, hold }: typeof heldPaces[number], miss: 'cut' | 'mark') => {
    const { app, editor, workers, said } = await framed()
    await open(editor, 'a.md')
    await tell(workers[0]!, { sticky: true })
    if (miss === 'mark') await noPressUnderMark(editor)
    const frame = miss === 'cut' ? await cutFrame(editor, 'kanban', leftOnly) : (await frameOf(editor, 'kanban').boundingBox())!
    const at = await inRow(editor, 'kanban')
    const beside = { x: frame.x + 120, y: at.y }
    await editor.mouse.click(at.x, at.y)
    await until(async () => (await said()).some(data => data.opened === 'row-1'))
    // The press is spent only after its grace and the frame's word to main has no event to end it, so 400 ms is given before the next press
    await tick(400)
    if (miss === 'mark') await markRoot(editor, true)
    expect(await editor.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName, beside)).not.toBe('IFRAME')
    await editor.evaluate(ms => {
      window.addEventListener('message', event => {
        const data = event.data as { hetu?: unknown } | null
        const scope = window as unknown as { heldUntil?: number }
        if (event.source !== window || data?.hetu !== 'press' || scope.heldUntil !== undefined) return
        scope.heldUntil = Date.now() + ms
        while (Date.now() < scope.heldUntil) { /* the page's thread held */ }
      }, { capture: true })
    }, hold)
    await pressHeld(app, editor, beside, 'kanban')
    const dropped = await typeThroughMain(app, text, gap)
    const typed = Date.now()
    expect(await editor.evaluate(() => (window as unknown as { heldUntil?: number }).heldUntil ?? 0)).toBeGreaterThan(typed)
    // A key that reached the frame late would show within this time, so 1500 ms is given before the frame's keys are read as none
    await tick(1500)
    expect(keysOf(await said())).toBe(0)
    expect(dropped.length).toBe(text.length)
  }

  it.each(heldPaces)('hears none of the typing at a key each $gap ms after a press on the part of it cut away, let in by a press before and taking focus back by itself (D-909)', pace => pressBeside(pace, 'cut'))

  it.each(heldPaces)('hears none of the typing at a key each $gap ms after a press where it stands but takes none, by a mark on the page\'s root, let in by a press before and taking focus back by itself (D-909)', pace => pressBeside(pace, 'mark'))

  it.each(heldPaces)('hears none of the typing at a key each $gap ms after a press in it once the window was resized while the page is held (D-909)', async ({ gap, text, hold }) => {
    const { app, editor, said } = await framed()
    await open(editor, 'a.md')
    const at = await inRow(editor, 'kanban')
    await editor.mouse.click(at.x, at.y)
    await until(async () => (await said()).some(data => data.opened === 'row-1'))
    await tick(400)
    const resize = () => app.evaluate(({ BrowserWindow, webContents }) => {
      const window = BrowserWindow.fromWebContents(webContents.getAllWebContents().find(each => each.getURL() === 'hetu://editor/')!)!
      const [width, height] = window.getSize()
      window.setSize(width! + 120, height! + 80)
    })
    const ran = await typeWhileHeld(app, editor, text, gap, hold, async () => {
      await resize()
      await tick(200)
      await pressHeld(app, editor, at, 'kanban')
    })
    expect(ran.insideHold).toBe(true)
    expect(keysOf(await said())).toBe(0)
    expect(ran.dropped).toBe(text.length)
  })
})

const listAll: Capability = { type: 'luoshu.list', paths: ['**'] }
const readAll: Capability = { type: 'luoshu.read', paths: ['**'] }
const writeAll: Capability = { type: 'luoshu.write', paths: ['**'] }

const files = async (folder: string) => (await readdir(folder, { recursive: true, withFileTypes: true }))
  .filter(entry => entry.isFile()).map(entry => path.relative(folder, path.join(entry.parentPath, entry.name)).split(path.sep).join('/')).sort()

// The writer's worker's notes calls, as the worker holds them
type Writer = { ctx: { luoshu: {
  write(args: { path: string, text: string }): Promise<unknown>
  move(args: { from: string, to: string }): Promise<unknown>
  read(args: { path: string }): Promise<{ version: string }>
  remove(args: { path: string, baseVersion: string }): Promise<unknown>
} } }
// What the writer's worker gets back for each call, the error's code for a refused one
const write = (worker: Worker, note: string) => worker.evaluate(at => (globalThis as unknown as Writer).ctx.luoshu.write({ path: at, text: '' })
  .then(() => 'ok', (err: { code: string }) => err.code), note)
const move = (worker: Worker, from: string, to: string) => worker.evaluate(([source, target]) => (globalThis as unknown as Writer).ctx.luoshu.move({ from: source, to: target })
  .then(() => 'ok', (err: { code: string }) => err.code), [from, to] as const)
// A remove names the version it read, as a plugin binning a note it can see does
const remove = (worker: Worker, note: string) => worker.evaluate(at => {
  const { luoshu } = (globalThis as unknown as Writer).ctx
  return luoshu.read({ path: at }).then(read => luoshu.remove({ path: at, baseVersion: read.version })).then(() => 'ok', (err: { code: string }) => err.code)
}, note)

// Puts back what the Windows recycle bin holds from folder, so no run leaves its notes there. Read through the shell's
// own view of the bin, which names each item's original folder
async function putBack(folder: string): Promise<void> {
  if (process.platform !== 'win32') return
  const from = await realpath(folder)
  const script = [
    '$bin = (New-Object -ComObject Shell.Application).NameSpace(10)',
    `$from = '${from.replace(/'/g, "''")}'`,
    "$bin.Items() | Where-Object { $bin.GetDetailsOf($_, 1) -eq $from } | ForEach-Object { $_.InvokeVerb('undelete') }",
  ].join('; ')
  execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { encoding: 'utf8' })
}

const WRITER = 'writer'

describe('a plugin writing notes', () => {
  // Write on every note is class 4 and asks at its first use, as its approval classed it
  it('asks once in the trusted window before its first write, writing nothing before the Confirm, then moves and removes unasked', async () => {
    const notes = { 'a.md': 'alpha', 'inbox/b.md': 'beta' }
    const granted = [listAll, readAll, writeAll]
    const { app, editor, dataDir, folder } = await started({ notes, plugins: { [WRITER]: { granted, entry: { class: 4, firstUse: [writeAll] } } } })
    try {
      expect((await new StateStore(dataDir).load()).state.plugins[WRITER]).toMatchObject({ class: 4, granted, firstUse: [writeAll] })
      const writer = await pluginWorker(app, WRITER)

      // The first write asks, writes nothing before the Confirm and answers needs-confirm
      expect(await write(writer, 'inbox/new.md')).toBe('needs-confirm')
      expect(await exists(path.join(folder, 'inbox', 'new.md'))).toBe(false)
      const notice = editor.getByRole('button', { name: `The plugin "${WRITER}" asks to use something for the first time` })
      await notice.waitFor()
      await tick(FIRST_IN_LINE_WAIT)
      await notice.click()
      const page = await pageAt(app, 'hetu://trusted/')
      await until(async () => (await visibleWindows(app)).includes('hetu://trusted/'))
      await until(async () => (await page.locator('#root').innerText()).includes(`Let ${WRITER} create, change, move and delete all your notes`), `the page to say ${WRITER} may create, change, move and delete all notes`)
      expect(await exists(path.join(folder, 'inbox', 'new.md'))).toBe(false)
      await tick(FIRST_IN_LINE_WAIT)
      await page.getByRole('button', { name: 'Confirm' }).click()
      await until(() => logged(dataDir, 'security.applied', { kind: 'item.on', target: WRITER }))
      expect((await new StateStore(dataDir).load()).state.plugins[WRITER]?.firstUse).toEqual([])
      expect(await exists(path.join(folder, 'inbox', 'new.md'))).toBe(false)

      // The same write again, now the item is on, then a move into another folder and a remove
      expect(await write(writer, 'inbox/new.md')).toBe('ok')
      expect(await readFile(path.join(folder, 'inbox', 'new.md'), 'utf8')).toBe('')
      expect(await move(writer, 'inbox/new.md', 'notes/renamed.md')).toBe('ok')
      expect(await remove(writer, 'inbox/b.md')).toBe('ok')
      expect(await files(folder)).toEqual(['a.md', 'notes/renamed.md'])
      // Asked once only
      expect((await records(dataDir)).filter(record => record.event === 'security.applied' && record.kind === 'item.on' && record.target === WRITER)).toHaveLength(1)
    } finally {
      await putBack(folder)
    }
  })

  // Its write narrowed to inbox/** by the human at approval: class 2 and nothing asks. It still lists and reads every note
  it('narrowed to write in inbox/** lists and reads every note and moves and removes only inside inbox/', async () => {
    const notes = { 'a.md': 'alpha', 'inbox/b.md': 'beta', 'inbox/c.md': 'gamma', 'notes/d.md': 'delta' }
    const narrowed: Capability = { type: 'luoshu.write', paths: ['inbox/**'] }
    const granted = [listAll, readAll, narrowed]
    const { app, dataDir, folder } = await started({ notes, plugins: { writer: { granted, entry: { class: 2 } } } })
    try {
      const entry = (await new StateStore(dataDir).load()).state.plugins.writer
      expect(entry).toMatchObject({ class: 2, granted })
      expect(entry?.firstUse ?? []).toEqual([])
      const writer = await pluginWorker(app, 'writer')
      expect(await run<string[]>(writer, 'return ctx.luoshu.list({}).then(listed => listed.paths)')).toEqual(['a.md', 'inbox/b.md', 'inbox/c.md', 'notes/d.md'])
      expect(await run<string>(writer, 'return ctx.luoshu.read({ path: "notes/d.md" }).then(read => read.text)')).toBe('delta')

      // Moves inside inbox/, not out of it and not outside it
      expect(await move(writer, 'inbox/c.md', 'inbox/c2.md')).toBe('ok')
      expect(await move(writer, 'inbox/c2.md', 'c3.md')).toBe('not-granted')
      expect(await move(writer, 'notes/d.md', 'notes/d2.md')).toBe('not-granted')

      // Removes inside inbox/ and not outside it
      expect(await remove(writer, 'inbox/b.md')).toBe('ok')
      expect(await remove(writer, 'a.md')).toBe('not-granted')
      expect(await files(folder)).toEqual(['a.md', 'inbox/c2.md', 'notes/d.md'])
      expect(await readFile(path.join(folder, 'a.md'), 'utf8')).toBe('alpha')

      // Nothing asked: write inside one folder is class 2
      expect(await logged(dataDir, 'security.applied', { kind: 'item.on', target: 'writer' })).toBe(false)
    } finally {
      await putBack(folder)
    }
  })
})
