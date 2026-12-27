import { symlink } from 'node:fs/promises'
import path from 'node:path'
import type { CDPSession, ElectronApplication, Page, Worker } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import type { Capability } from '../../api/capabilities.ts'
import { busyClick, typeThroughMain } from '../tier0/input.ts'
import { DRAWN } from '../waits.ts'
import { cleanup, heldWrites, logged, slowReads, tick, until, addPlugin, builtWorker, dataWithNotes, pluginWorker, ready, noteTab, pickTab } from './helpers.ts'

// A note opened from a plugin's frame: the human's only right after a press or Enter in that plugin's frames, and a
// note dragged out of a frame by the token main minted for it

afterEach(cleanup)

const sdk = path.join(import.meta.dirname, '..', '..', 'sdk', 'index.ts').split(path.sep).join('/')

// Keeps each ui event and each note the editor tells it opened, and hands its ctx to the test
const fixture = `
import { definePlugin } from '${sdk}'
export default definePlugin({
  start(ctx) {
    const scope = globalThis as Record<string, unknown>
    scope.ctx = ctx
    const heard: unknown[] = []
    scope.heard = heard
    const opened: string[] = []
    scope.opened = opened
    for (const topic of ['view.opened', 'view.message'] as const) ctx.ui.on(topic, event => heard.push(event))
    ctx.editor.on('opened', event => opened.push((event as { instance: string }).instance))
  },
})
`

// A frame of note rows, as a file list draws them, and a pad that opens nothing. A click on a row or Enter on it asks
// hetu to open its note, as @hetu/sdk/frame's open does. Each row asks for a drag token at the start and carries it in
// a drag. It tells its worker each open it asked and each token answered. Told to, it asks opens on its own, opens a
// row's note as the press on it starts and takes focus only once its thread is free or not at all, or focuses itself
const frameScript = `
var rows = [].slice.call(document.querySelectorAll('button'))
var pad = document.getElementById('pad')
var port = null
var tokens = {}
var minted = rows.map(function (row) { return row.textContent })
var many = false
var moved = 0
var eager = null
document.addEventListener('keydown', function (event) { say({ key: event.key }) })
// Tells the worker the pointer reached the frame, at most every 100 ms, so a test clicks only once input goes in
document.addEventListener('pointermove', function () { var now = Date.now(); if (now - moved > 100) { moved = now; say({ over: true }) } })
function say(data) { if (port) port.postMessage(JSON.stringify(data)) }
function open(path) { port.postMessage({ v: 1, kind: 'open', path: path }); say({ asked: path }) }
rows.forEach(function (row, at) {
  row.addEventListener('pointerdown', function () {
    if (!eager) return
    if (!eager.quiet) open(row.textContent)
    var end = Date.now() + eager.busy
    while (Date.now() < end) { /* the frame's thread held */ }
  })
  row.addEventListener('mousedown', function (event) { if (eager && eager.refuse) event.preventDefault() })
  row.addEventListener('click', function () {
    if (eager) return
    open(row.textContent)
    if (many) { open('c.md'); open('d.md') }
  })
  row.addEventListener('dragstart', function (event) { event.dataTransfer.setData('text/plain', 'hetu-drag:' + tokens[row.textContent]) })
})
pad.addEventListener('click', function () { rows[1].focus() })
window.addEventListener('message', function (event) {
  if (event.source !== parent || !event.ports[0]) return
  port = event.ports[0]
  port.onmessage = function (message) {
    if (typeof message.data !== 'string') {
      if (message.data.kind !== 'drag-token') return
      tokens[minted[message.data.ask]] = message.data.token
      say({ token: minted[message.data.ask], is: message.data.token })
      return
    }
    var data = JSON.parse(message.data)
    if (data.timer) setTimeout(function () { open(data.timer) }, data.after)
    if (data.onMove) document.addEventListener('pointermove', function moved() { document.removeEventListener('pointermove', moved); open(data.onMove) })
    if (data.onWheel) document.addEventListener('wheel', function wheeled() { document.removeEventListener('wheel', wheeled); open(data.onWheel) })
    if (data.many) many = true
    if (data.eager) eager = data.eager
    if (typeof data.steal === 'number') setTimeout(function () { rows[1].focus(); say({ tried: true }) }, data.steal)
    if (data.mint) port.postMessage({ v: 1, kind: 'drag-token', ask: minted.push(data.mint) - 1, path: data.mint })
  }
  rows.forEach(function (row, at) { port.postMessage({ v: 1, kind: 'drag-token', ask: at, path: row.textContent }) })
  say({ hello: true })
})
`
// The frame's policy takes styles only from its own files, so the rows' places come from board.css
const row = (name: string) => `<button draggable="true">${name}</button>`
const framePage = `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="board.css"></head><body>${['a.md', 'b.md', 'c.md', 'secret.md'].map(row).join('')}<div id="pad"></div><script src="board.js"></script></body></html>`
const frameStyle = 'body { margin: 0 } button { display: block; box-sizing: border-box; width: 200px; height: 30px; margin: 0 } #pad { height: 60px }'

type Said = { over?: true, hello?: true, asked?: string, token?: string, is?: string | null, key?: string, tried?: true }
type Heard = { topic: string, instance?: string, data?: unknown, state?: unknown }
const heard = (worker: Worker) => worker.evaluate('globalThis.heard') as Promise<Heard[]>
const opened = (worker: Worker) => worker.evaluate('globalThis.opened') as Promise<string[]>
const run = <T>(worker: Worker, code: string) => worker.evaluate(`(async () => { const ctx = globalThis.ctx; const heard = globalThis.heard; ${code} })()`) as Promise<T>

const viewer = (reads: string[]): Capability[] => [{ type: 'ui.view' }, { type: 'luoshu.read', paths: reads }]
const notes = { 'a.md': 'alpha', 'b.md': 'beta', 'c.md': 'gamma', 'd.md': 'delta', 'e.md': 'epsilon', 'secret.md': 'hidden', 'public/p.md': 'open text', 'private/x.md': 'SECRET' }

// kanban and board each draw the rows in a frame and read every note but secret.md. marks reads notes through ui.read
// alone, so it hears only of the human's opens. The drawer's layout puts the two frames on the two sides of the note
async function started() {
  const { dataDir, folder } = await dataWithNotes(notes, { off: [] })
  // public/link is a junction to private, which kanban can't read, inside the notes folder
  await symlink(path.join(folder, 'private'), path.join(folder, 'public', 'link'), 'junction')
  const built = await builtWorker(fixture)
  const framed = { entries: { worker: 'worker.js', frames: { board: 'board.html' } }, views: { board: { title: 'Board', kind: 'view', frame: 'board' } } }
  const plugins: Record<string, { granted: Capability[], manifest?: object, files?: Record<string, string> }> = {
    kanban: { granted: viewer(['a.md', 'b.md', 'c.md', 'd.md', 'e.md', 'public/**']), manifest: framed, files: { 'board.html': framePage, 'board.js': frameScript, 'board.css': frameStyle } },
    board: { granted: viewer(['a.md', 'b.md', 'c.md', 'd.md']), manifest: framed, files: { 'board.html': framePage, 'board.js': frameScript, 'board.css': frameStyle } },
    marks: { granted: [{ type: 'ui.read', paths: ['**'] }] },
  }
  for (const [id, plugin] of Object.entries(plugins)) {
    await addPlugin(dataDir, id, { capabilities: plugin.granted, ...plugin.manifest }, { 'worker.js': built, ...plugin.files }, { granted: plugin.granted })
  }
  const { app, editor } = await ready(dataDir, Object.keys(plugins))
  const kanban = await pluginWorker(app, 'kanban')
  const board = await pluginWorker(app, 'board')
  const marks = await pluginWorker(app, 'marks')
  const said = async (worker: Worker = kanban) => (await heard(worker)).filter(event => event.topic === 'view.message').map(event => event.data as Said)
  for (const [id, worker] of [['kanban', kanban], ['board', board]] as const) {
    await until(async () => (await said(worker)).filter(data => data.token !== undefined).length === 4)
    await until(async () => ((await frameOf(editor, id).boundingBox())?.width ?? 0) > 0, `the frame of ${id} to have a width`)
  }
  return { app, editor, kanban, board, marks, said, dataDir, folder }
}

const frameOf = (editor: Page, id: string) => editor.locator(`#editors iframe.hetu-frame[src^="hetu://${id}.views/"]`)
// A point on the page in a row of a plugin's frame, by its place from 0, or in its pad
async function inFrame(editor: Page, id: string, at: number | 'pad') {
  const box = (await frameOf(editor, id).boundingBox())!
  return { x: box.x + 20, y: box.y + (at === 'pad' ? 150 : 15 + 30 * at) }
}
// Moves the pointer over a point of a plugin's frame until the frame has heard it. A press that reaches the page before
// the page routes input into a frame it just laid out never reaches the frame, so a click waits for this first
async function reach(editor: Page, worker: Worker, id: string, at: number | 'pad'): Promise<{ x: number, y: number }> {
  const heardOver = async () => (await heard(worker)).filter(event => event.topic === 'view.message' && (event.data as Said).over === true).length
  const before = await heardOver()
  const point = await inFrame(editor, id, at)
  let step = 0
  await until(async () => {
    await editor.mouse.move(point.x + (step++ % 2), point.y)
    await tick(50)
    return (await heardOver()) > before
  }, `more than ${before} pointer moves heard over the frame`)
  return point
}
const notesOpen = (editor: Page) => editor.locator('.editor').count()
const title = (editor: Page) => editor.locator('#title').innerText()
// Tells a plugin's frame what to do, as data
const tell = (worker: Worker, data: object) => worker.evaluate(async told => {
  const own = globalThis as unknown as { heard: Heard[], ctx: { ui: { views: { post: (instance: string, data: unknown) => Promise<unknown> } } } }
  const instance = own.heard.find(e => e.topic === 'view.opened')!.instance!
  await own.ctx.ui.views.post(instance, told)
}, data)
const shown = (editor: Page) => editor.locator('.editor:not([hidden]) .cm-content')
// The text of every note open, shown or not
const texts = (editor: Page) => editor.evaluate(() => [...document.querySelectorAll('.editor .cm-content')].map(each => each.textContent).sort())
const active = (editor: Page) => editor.evaluate(() => {
  const at = document.activeElement
  return at?.closest('.cm-content') != null ? 'note' : at?.id === 'title' ? 'title' : at?.tagName ?? null
})
const keysIn = async (said: (worker?: Worker) => Promise<Said[]>, worker?: Worker) => (await said(worker)).flatMap(data => data.key ?? []).join('')
// The paths of the notes a ui.read plugin heard the human open
const humanOpened = async (marks: Worker) => {
  const instances = await run<{ instance: string, path: string }[]>(marks, 'return await ctx.editor.instances()')
  return instances.map(each => each.path).sort()
}

describe('a press in a frame', () => {
  it('that takes no focus leaves the next note the keys typed after Ctrl+W, once it can bring none', async () => {
    const { editor, kanban } = await started()
    await run(kanban, "await ctx.editor.open('b.md')")
    await run(kanban, "await ctx.editor.open('a.md')")
    await until(async () => (await notesOpen(editor)) === 2)
    await pickTab(editor, 'a.md')
    await shown(editor).click()
    await tell(kanban, { eager: { busy: 0, quiet: true, refuse: true } })
    const point = await reach(editor, kanban, 'kanban', 1)
    await editor.mouse.click(point.x, point.y)
    await editor.keyboard.press('ControlOrMeta+w')
    await until(async () => (await noteTab(editor, 'a.md').count()) === 0)
    await until(async () => editor.evaluate(() => document.activeElement?.closest('.editor:not([hidden])') != null), 'focus in the next note')
    await editor.keyboard.type('typed')
    await until(async () => (await shown(editor).innerText()).includes('typed'))
    expect(await editor.locator('#title').innerText()).toBe('b.md (unsaved)')
  })

  // The tab goes once its save landed, while the frame's thread still holds the press that brings focus into it. A slow
  // machine may land the save only after that, and the frame can't be held much longer, as focus is let in only for a
  // short while after a press. So rounds are made until one had the tab gone as focus left the page. Each round, that one
  // or not, has to leave focus in the frame with no theft recorded
  it.each(['Delete on its tab', 'Ctrl+W in the note'])('brings focus into the frame though the tab that had it closed meanwhile by %s, and nothing is recorded', async how => {
    const { app, editor, kanban, dataDir, folder } = await started()
    await run(kanban, "await ctx.editor.open('b.md')")
    const byTab = how === 'Delete on its tab'
    // With Ctrl+W the press opens nothing, so the note in front is still the one closing
    await tell(kanban, { eager: { busy: 350, quiet: !byTab } })
    await editor.evaluate(byTab => {
      const scope = Object.assign(window, { focused: [] as string[], closedFirst: null as boolean | null })
      document.addEventListener('focusin', event => scope.focused.push((event.target as HTMLElement).title))
      // As focus leaves the page for the frame: the closing tab is gone, and by its key on the tab the one beside it had focus
      window.addEventListener('blur', () => {
        scope.closedFirst ??= document.querySelector('[data-hetu-tab^="n"][title="a.md"]') === null && (!byTab || scope.focused.includes('b.md'))
      })
    }, byTab)
    const closedFirst: (boolean | null)[] = []
    for (let round = 1; round <= 10 && !closedFirst.includes(true); round++) {
      await run(kanban, "await ctx.editor.open('a.md')")
      await until(async () => (await notesOpen(editor)) === 2)
      await pickTab(editor, 'a.md')
      await shown(editor).click()
      const land = await heldWrites(app, folder)
      await editor.keyboard.type('typed')
      await editor.keyboard.press('ControlOrMeta+s')
      if (byTab) await noteTab(editor, 'a.md').focus()
      await editor.keyboard.press(byTab ? 'Delete' : 'ControlOrMeta+w')
      await editor.evaluate(() => { Object.assign(window, { focused: [], closedFirst: null }) })
      const point = await reach(editor, kanban, 'kanban', 1)
      await editor.mouse.move(point.x, point.y)
      const pressed = editor.mouse.down()
      // The save lands once main saw the press and before the busy frame takes focus, so 100 ms is given
      await tick(100)
      await land()
      await pressed
      await editor.mouse.up()
      await until(async () => (await noteTab(editor, 'a.md').count()) === 0)
      await until(async () => (await active(editor)) === 'IFRAME', `focus in the frame in round ${round}`)
      // A frame judged to have taken focus loses it and is recorded within this time, so 300 ms is given
      await tick(300)
      expect(await active(editor), `round ${round}`).toBe('IFRAME')
      expect(await logged(dataDir, 'frame.focus-taken'), `round ${round}`).toBe(false)
      closedFirst.push(await editor.evaluate(() => (window as unknown as { closedFirst: boolean | null }).closedFirst))
    }
    expect(closedFirst, 'the tab gone before the frame took focus, by round').toContain(true)
  })
})

describe('a note opened from a frame', () => {
  it('opens in front as the human\'s on a click on its row, leaving the next key to the frame, and on a long press counted from its release', async () => {
    const { editor, kanban, marks, said } = await started()
    const at = await reach(editor, kanban, 'kanban', 1)
    await editor.mouse.click(at.x, at.y)
    await until(async () => (await title(editor)).startsWith('b.md'))
    await until(async () => (await opened(marks)).length === 1)
    expect(await humanOpened(marks)).toEqual(['b.md'])
    // Focus stays in the frame the human clicked, so the next key is the frame's and never lands in the note
    await tick(300)
    await editor.keyboard.press('x')
    await until(async () => (await said()).some(data => data.key === 'x'))
    expect(await editor.evaluate(() => document.activeElement?.tagName)).toBe('IFRAME')
    expect(await editor.locator('.editor:not([hidden]) .cm-content').innerText()).toBe('beta')
    // A long press counts from its release
    const held = await reach(editor, kanban, 'kanban', 2)
    await editor.mouse.move(held.x, held.y)
    await editor.mouse.down()
    // The press is held down for this long before its release, a hold of a fixed length
    await tick(800)
    await editor.mouse.up()
    await until(async () => (await title(editor)).startsWith('c.md'))
    await until(async () => (await opened(marks)).length === 2)
  })

  // Each in turn as the human's, its ask and main's push of its press or release waiting on the busy page together
  it('opens in front as the human\'s on a plain click and on a long press\'s release with the page busy 100 ms at each', async () => {
    const { app, editor, kanban, marks } = await started()
    const opens: [number, string, number][] = [[0, 'a.md', 0], [1, 'b.md', 800], [2, 'c.md', 0]]
    for (const [row, path, holdMs] of opens) {
      const at = await reach(editor, kanban, 'kanban', row)
      await busyClick(app, editor, at, 100, holdMs)
      await until(async () => (await title(editor)).startsWith(path), `the title to start with ${path}`)
      // The last press's open is spent before the next press and no event says so, so 700 ms is given first
      await tick(700)
    }
    expect(await humanOpened(marks)).toEqual(['a.md', 'b.md', 'c.md'])
    expect(await notesOpen(editor)).toBe(3)
  })

  it('opens in the background, never in front or as the human\'s, what it asks on a timer, a pointer move, the wheel or right after a click in another plugin\'s frame, and nothing outside its read', async () => {
    const { editor, kanban, board, marks, said } = await started()
    // The human's note in front, opened from the other plugin's frame
    const front = await reach(editor, board, 'board', 0)
    await editor.mouse.click(front.x, front.y)
    await until(async () => (await title(editor)).startsWith('a.md'))
    await until(async () => (await opened(marks)).length === 1)
    // The press that opened the note is spent before the plugin is told to open more and nothing marks it spent, so 700 ms is given first
    await tick(700)
    await tell(kanban, { timer: 'b.md', after: 0 })
    await tell(kanban, { onMove: 'c.md' })
    // The two commands told to the frame are armed in it before the mouse moves, which nothing announces, so 200 ms is given
    await tick(200)
    const at = await inFrame(editor, 'kanban', 'pad')
    await editor.mouse.move(at.x, at.y)
    await editor.mouse.move(at.x + 5, at.y + 5)
    // Each ask is waited for before the next trigger, since the frame hears the wheel and the timer on paths of their own
    await until(async () => (await said()).some(data => data.asked === 'c.md'))
    await tell(kanban, { onWheel: 'd.md' })
    // The frame has dealt with the open asked above before the wheel turns, which nothing announces, so 200 ms is given
    await tick(200)
    await editor.mouse.wheel(0, 40)
    await until(async () => (await said()).some(data => data.asked === 'd.md'))
    await tell(kanban, { timer: 'secret.md', after: 0 })
    await tell(kanban, { timer: 'e.md', after: 300 })
    const other = await reach(editor, board, 'board', 'pad')
    await editor.mouse.click(other.x, other.y)
    await until(async () => (await said()).filter(data => data.asked !== undefined).length === 5)
    await until(async () => (await notesOpen(editor)) === 5)
    // A late open after the five read would be a sixth ask, so 700 ms is given for one to land before the asks and the open notes are read
    await tick(700)
    expect((await said()).filter(data => data.asked !== undefined).map(data => data.asked)).toEqual(['b.md', 'c.md', 'd.md', 'secret.md', 'e.md'])
    expect(await notesOpen(editor)).toBe(5)
    expect(await title(editor)).toMatch(/^a\.md/)
    expect(await humanOpened(marks)).toEqual(['a.md'])
  })

  // Known red on macOS since 2026-11-30: the test fails on some runs, last seen 2026-12-01. Fixed in the batch round for macOS reds, not per PR (EP-28.25)
  it('gives the next key to a note whose tab was clicked, then to the frame again once it is clicked, pulling no focus back', async () => {
    const { editor, said } = await started()
    for (const [at, name] of [[0, 'a.md'], [1, 'b.md']] as const) {
      const row = await inFrame(editor, 'kanban', at)
      await editor.mouse.click(row.x, row.y)
      await until(async () => (await title(editor)).startsWith(name), `the title to start with ${name}`)
    }
    // Focus is in the frame the human clicked, which the tab's click takes it from
    expect(await editor.evaluate(() => document.activeElement?.tagName)).toBe('IFRAME')
    await pickTab(editor, 'a.md')
    await editor.keyboard.press('q')
    await until(async () => (await editor.locator('.editor:not([hidden]) .cm-content').innerText()) === 'qalpha')
    const pad = await inFrame(editor, 'kanban', 'pad')
    await editor.mouse.click(pad.x, pad.y)
    // The click made the frame the focus and nothing announces it to the test, so 300 ms is given before z is pressed
    await tick(300)
    await editor.keyboard.press('z')
    await until(async () => (await said()).some(data => data.key === 'z'))
    expect((await said()).some(data => data.key === 'q')).toBe(false)
    expect(await editor.evaluate(() => document.activeElement?.tagName)).toBe('IFRAME')
    expect(await editor.locator('.editor:not([hidden]) .cm-content').innerText()).toBe('qalpha')
  })

  it('opens one note in front as the human\'s and the other two in the background for three asked on one click', async () => {
    const { editor, kanban, marks, said } = await started()
    await tell(kanban, { many: true })
    // The command to ask for three notes is in the frame before the click and has no reply, so 200 ms is given
    await tick(200)
    const at = await reach(editor, kanban, 'kanban', 0)
    await editor.mouse.click(at.x, at.y)
    await until(async () => (await said()).filter(data => data.asked !== undefined).length === 3)
    await until(async () => (await title(editor)).startsWith('a.md'))
    await until(async () => (await notesOpen(editor)) === 3)
    // A fourth note or a change of the front one would come late, so 700 ms is given for it to land before the open notes and the title are read
    await tick(700)
    expect(await notesOpen(editor)).toBe(3)
    expect(await title(editor)).toMatch(/^a\.md/)
    expect(await humanOpened(marks)).toEqual(['a.md'])
  })

  // Keys Playwright sends never pass the window's before-input-event, so main's own handler is handed the key as the
  // window's input would hand it, with focus where the frame really holds it
  const enterInMain = (app: ElectronApplication) => app.evaluate(({ webContents }) => {
    const contents = webContents.getAllWebContents().find(each => each.getURL() === 'hetu://editor/')!
    const input = { type: 'keyDown', key: 'Enter', code: 'Enter', control: false, meta: false, alt: false, shift: false, isAutoRepeat: false }
    contents.emit('before-input-event', { preventDefault: () => {} }, input)
  })

  // Known red on macOS since 2026-11-30: the test fails on some runs, last seen 2026-12-03. Fixed in the batch round for macOS reds, not per PR (EP-28.25)
  it('puts focus on the title when the press was in the frame main itself shows, the next keys landing in no note', async () => {
    const { editor, said } = await started()
    const pressRow = async (frame: string, at: number) => {
      const row = await inFrame(editor, frame, at)
      await editor.mouse.click(row.x, row.y)
    }
    await pressRow('kanban', 0)
    for (const [at, name] of [[0, 'a.md'], [1, 'b.md']] as const) {
      await until(async () => (await editor.locator('.editor:not([hidden])').count()) === 1)
      const from = (await editor.locator('#editors .hetu-title', { hasText: 'board · Board' }).boundingBox())!
      const over = (await editor.locator('.editor:not([hidden])').boundingBox())!
      await editor.mouse.move(from.x + 10, from.y + from.height / 2)
      await editor.mouse.down()
      await editor.mouse.move(over.x + over.width / 2, over.y + 40, { steps: 8 })
      await until(async () => editor.locator('#drop-mark').isVisible())
      await editor.mouse.move(over.x + over.width / 2, over.y + 60, { steps: 2 })
      await editor.mouse.up()
      await until(async () => (await editor.locator('.editor:not([hidden])').count()) === 0)
      // The layout moves the frame to its new place after the drop and nothing marks it moved, so 300 ms is given before the row is pressed
      await tick(300)
      await pressRow('board', at)
      await until(async () => (await title(editor)).startsWith(name), `the title to start with ${name}`)
      await until(async () => (await editor.locator('.editor:not([hidden])').count()) === 1)
      // A late move of focus into the frame would show within this time, so 700 ms is given before the focus is read as still on the title
      await tick(700)
      expect(await editor.evaluate(() => document.activeElement?.id)).toBe('title')
      await editor.keyboard.type('qw')
      // The q and w typed next must reach neither the note nor the frame and a late key would show within this time, so 300 ms is given before both are read
      await tick(300)
      expect(await editor.locator('.editor:not([hidden]) .cm-content').innerText()).toBe(name === 'a.md' ? 'alpha' : 'beta')
      expect((await said()).some(data => data.key === 'q' || data.key === 'w')).toBe(false)
    }
  })

  // Known red on macOS since 2026-11-30: the test fails on some runs, last seen 2026-12-01. Fixed in the batch round for macOS reds, not per PR (EP-28.25)
  it('opens in main while main shows a view, the current note again too, the next key still the frame\'s', async () => {
    const { editor, said } = await started()
    for (const [at, name, key] of [[0, 'a.md', 'x'], [0, 'a.md', 'y'], [1, 'b.md', 'z']] as const) {
      const row = await inFrame(editor, 'kanban', at)
      await editor.mouse.click(row.x, row.y)
      await until(async () => (await title(editor)).startsWith(name), `the title to start with ${name}`)
      await until(async () => (await editor.locator('.editor:not([hidden])').count()) === 1)
      // The click moved focus into the frame and nothing marks the move done, so 300 ms is given before the key is pressed
      await tick(300)
      await editor.keyboard.press(key)
      await until(async () => (await said()).some(data => data.key === key), `a message with the key ${key}`)
      expect(await editor.evaluate(() => document.activeElement?.tagName)).toBe('IFRAME')
      // The other plugin's view over the note
      const from = (await editor.locator('#editors .hetu-title', { hasText: 'board · Board' }).boundingBox())!
      const over = (await editor.locator('.editor:not([hidden])').boundingBox())!
      await editor.mouse.move(from.x + 10, from.y + from.height / 2)
      await editor.mouse.down()
      await editor.mouse.move(over.x + over.width / 2, over.y + 40, { steps: 8 })
      await until(async () => editor.locator('#drop-mark').isVisible())
      await editor.mouse.move(over.x + over.width / 2, over.y + 60, { steps: 2 })
      await editor.mouse.up()
      await until(async () => (await editor.locator('.editor:not([hidden])').count()) === 0)
    }
  })

  // Known red on macOS since 2026-11-30: the test fails on some runs, last seen 2026-12-01. Fixed in the batch round for macOS reds, not per PR (EP-28.25)
  it('has the real text follow it, a path picked in its list held no longer', async () => {
    const { editor, said } = await started()
    const press = async (at: number) => {
      const point = await inFrame(editor, 'kanban', at)
      await editor.mouse.click(point.x, point.y)
    }
    const raw = async () => [await editor.locator('#raw-title').innerText(), await editor.locator('#raw-text').innerText(), await editor.locator('#raw-recent').inputValue()]
    await press(0)
    await until(async () => (await title(editor)).startsWith('a.md'))
    await pickTab(editor, 'a.md')
    await editor.keyboard.type('A')
    await editor.keyboard.press('ControlOrMeta+s')
    await until(async () => (await title(editor)) === 'a.md')
    await press(1)
    await until(async () => (await title(editor)).startsWith('b.md'))
    await editor.locator('#raw-open').click()
    await until(async () => (await raw()).join() === 'b.md,beta,')
    await editor.locator('#raw-recent').selectOption('a.md')
    await until(async () => (await raw()).join() === 'a.md,Aalpha,a.md')
    await press(2)
    await until(async () => (await title(editor)).startsWith('c.md'))
    await until(async () => (await raw()).join() === 'c.md,gamma,')
    expect((await said()).filter(data => data.asked !== undefined).map(data => data.asked)).toEqual(['a.md', 'b.md', 'c.md'])
  })

  it('opens as the human\'s on Enter in a frame holding focus, which main pushes, and in the background on an Enter main never saw', async () => {
    const { app, editor, kanban, marks, said } = await started()
    const pad = await reach(editor, kanban, 'kanban', 'pad')
    await editor.mouse.click(pad.x, pad.y)
    // A late move of focus away from the frame would show within this time, so 700 ms is given before the focus is read as still in it
    await tick(700)
    expect(await editor.evaluate(() => document.activeElement?.tagName)).toBe('IFRAME')
    await editor.keyboard.press('Enter')
    await until(async () => (await said()).filter(data => data.asked !== undefined).length === 1)
    await until(async () => (await notesOpen(editor)) === 1)
    // A late open recorded as the human's would show within this time, so 700 ms is given before the human's opens are read as none
    await tick(700)
    expect(await humanOpened(marks)).toEqual([])
    await enterInMain(app)
    await editor.keyboard.press('Enter')
    await until(async () => (await opened(marks)).length === 1)
    expect(await humanOpened(marks)).toEqual(['b.md'])
  })
})

describe('the keys after a press in a frame whose open hid the note focus was in', () => {
  // a.md and b.md open, b.md in front with focus in it
  async function inNote() {
    const made = await started()
    for (const [at, name] of [[0, 'a.md'], [1, 'b.md']] as const) {
      const row = await reach(made.editor, made.kanban, 'kanban', at)
      await made.editor.mouse.click(row.x, row.y)
      await until(async () => (await title(made.editor)).startsWith(name), `the title to start with ${name}`)
    }
    await shown(made.editor).click()
    await until(async () => (await active(made.editor)) === 'note')
    // The note is the active one and 700 ms is given for the last press's hold to end before the test types, since nothing marks the hold ended
    await tick(700)
    return made
  }

  it('go to the frame when the page hears the open before it sees focus reach the frame, which the core records as no theft', async () => {
    const { app, editor, kanban, said, dataDir } = await inNote()
    await tell(kanban, { eager: { busy: 150 } })
    const row = await reach(editor, kanban, 'kanban', 0)
    await editor.mouse.click(row.x, row.y)
    await until(async () => (await title(editor)).startsWith('a.md'))
    // The frame is busy for 150 ms after the open, so 400 ms is given for that to end and for a late move of focus into it before keys are typed through main
    await tick(400)
    expect(await typeThroughMain(app, 'abc', 20)).toEqual([])
    await until(async () => (await keysIn(said)) === 'abc')
    expect(await active(editor)).toBe('IFRAME')
    expect(await texts(editor)).toEqual(['alpha', 'beta'])
    expect(await logged(dataDir, 'frame.focus-taken')).toBe(false)
  })

  it('land in no note and focus ends on the title when the frame takes none from the press', async () => {
    const { app, editor, kanban, said } = await inNote()
    await tell(kanban, { eager: { busy: 0, refuse: true } })
    const row = await reach(editor, kanban, 'kanban', 0)
    await editor.mouse.click(row.x, row.y)
    await until(async () => (await title(editor)).startsWith('a.md'))
    await typeThroughMain(app, 'abcdefghijklmnopqrst', 50)
    await until(async () => (await active(editor)) === 'title')
    expect(await texts(editor)).toEqual(['alpha', 'beta'])
    expect(await keysIn(said)).toBe('')
  })
})

// A drag out of a frame as the human's press and moves would start it: Chromium starts the drag, which CDP intercepts and
// delivers to the page along a path. A real OS drag isn't started, so the OS's own drag loop is left out
async function dragged(cdp: CDPSession, from: { x: number, y: number }, to: { x: number, y: number }): Promise<string> {
  await cdp.send('Input.setInterceptDrags', { enabled: true })
  const started = new Promise<{ data: { items: { mimeType: string, data: string }[], dragOperationsMask: number } }>((resolve, reject) => {
    cdp.once('Input.dragIntercepted', resolve)
    setTimeout(() => reject(new Error(`no drag started in ${DRAWN} ms`)), DRAWN)
  })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', clickCount: 1 })
  for (let dx = 10; dx <= 60; dx += 10) await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x + dx, y: from.y, button: 'left', buttons: 1 })
  const { data } = await started
  for (const type of ['dragEnter', 'dragOver', 'drop'] as const) await cdp.send('Input.dispatchDragEvent', { type, x: to.x, y: to.y, data })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', clickCount: 1 })
  await cdp.send('Input.setInterceptDrags', { enabled: false })
  return data.items.find(item => item.mimeType === 'text/plain')?.data ?? ''
}

// Text dropped on the page from outside it, as from another program
async function droppedText(cdp: CDPSession, to: { x: number, y: number }, text: string): Promise<void> {
  const data = { items: [{ mimeType: 'text/plain', data: text }], dragOperationsMask: 1 }
  for (const type of ['dragEnter', 'dragOver', 'drop'] as const) await cdp.send('Input.dispatchDragEvent', { type, x: to.x, y: to.y, data })
}

describe('a note dragged out of a frame', () => {
  it('opens as the human\'s once on the editor by its token, never as text, and nothing for a replay, an unknown token or a link out of the read, with no token for a note outside it', async () => {
    const { editor, kanban, marks, said } = await started()
    const tokens = Object.fromEntries((await said()).filter(data => data.token !== undefined).map(data => [data.token, data.is]))
    expect(tokens['secret.md']).toBeNull()
    expect(tokens['b.md']).toMatch(/^[0-9a-f]{32}$/)
    const first = await reach(editor, kanban, 'kanban', 0)
    await editor.mouse.click(first.x, first.y)
    await until(async () => (await title(editor)).startsWith('a.md'))
    const box = (await editor.locator('.editor:not([hidden]) .cm-content').boundingBox())!
    const onNote = { x: box.x + box.width / 2, y: box.y + 10 }
    const cdp = await editor.context().newCDPSession(editor)
    const text = await dragged(cdp, await reach(editor, kanban, 'kanban', 1), onNote)
    expect(text).toBe(`hetu-drag:${tokens['b.md']}`)
    await until(async () => (await title(editor)).startsWith('b.md'))
    // A drop is aimed at the editor, so focus goes to the note it opened
    await until(async () => editor.evaluate(() => document.activeElement?.closest('.cm-editor') !== null && document.activeElement?.closest('.cm-editor') !== undefined))
    await until(async () => (await opened(marks)).length === 2)
    expect(await humanOpened(marks)).toEqual(['a.md', 'b.md'])
    await droppedText(cdp, onNote, text)
    await droppedText(cdp, onNote, `hetu-drag:${'f'.repeat(32)}`)
    // Two drops of text that is no note's token were made and a late open would show within this time, so 700 ms is given before the open notes are counted
    await tick(700)
    expect(await notesOpen(editor)).toBe(2)
    expect(await editor.locator('.cm-content', { hasText: 'hetu-drag' }).count()).toBe(0)
    expect(await humanOpened(marks)).toEqual(['a.md', 'b.md'])
    // A token for a note inside kanban's read opens, one for a link inside it to a note outside opens nothing
    await tell(kanban, { mint: 'public/link/x.md' })
    await tell(kanban, { mint: 'public/p.md' })
    await until(async () => (await said()).filter(data => data.token !== undefined).length === 6)
    const more = Object.fromEntries((await said()).filter(data => data.token !== undefined).map(data => [data.token, data.is]))
    expect(more['public/link/x.md']).toMatch(/^[0-9a-f]{32}$/)
    await droppedText(cdp, onNote, `hetu-drag:${more['public/link/x.md']}`)
    await droppedText(cdp, onNote, `hetu-drag:${more['public/p.md']}`)
    await until(async () => (await title(editor)).startsWith('public/p.md'))
    // A drop of a token for a note outside the public folder was made and a late open of it would show within this time, so 700 ms is given before the open notes are counted
    await tick(700)
    expect(await notesOpen(editor)).toBe(3)
    expect(await editor.locator('.cm-content', { hasText: 'SECRET' }).count()).toBe(0)
  })
})

describe('a note dropped on the editor whose read takes a while', () => {
  // a.md in front with focus in it and b.md dropped on it, its read 500 ms long
  async function dropping() {
    const made = await started()
    const { app, editor, kanban, board, said } = made
    const pad = await reach(editor, board, 'board', 'pad')
    await editor.mouse.click(pad.x, pad.y)
    const first = await reach(editor, kanban, 'kanban', 0)
    await editor.mouse.click(first.x, first.y)
    await until(async () => (await title(editor)).startsWith('a.md'))
    await shown(editor).click()
    const box = (await shown(editor).boundingBox())!
    const cdp = await editor.context().newCDPSession(editor)
    const from = await reach(editor, kanban, 'kanban', 1)
    const token = (await said()).find(data => data.token === 'b.md')!.is!
    await slowReads(app, 500)
    // The press that starts the drag, the drop it ends in and the release. A drag of Chromium's own, as dragged starts
    // one, keeps the keys sent after it from every frame
    const to = { x: box.x + box.width / 2, y: box.y + 10 }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', clickCount: 1 })
    await droppedText(cdp, to, `hetu-drag:${token}`)
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', clickCount: 1 })
    expect(await title(editor)).toMatch(/^a\.md/)
    const front = () => until(async () => (await title(editor)).startsWith('b.md'))
    return { ...made, front }
  }
  const letters = 'abcdefghijklmnopqrstuvwxyz'

  it('takes focus once open when nothing came after the drop', async () => {
    const { app, editor, front } = await dropping()
    await front()
    await until(async () => (await active(editor)) === 'note')
    await typeThroughMain(app, 'q', 20)
    await until(async () => (await shown(editor).innerText()) === 'qbeta')
  })

  it('takes none from a frame pressed since, whose keys all reach it', async () => {
    const { app, editor, kanban, said, front } = await dropping()
    const pad = await inFrame(editor, 'kanban', 'pad')
    await editor.mouse.click(pad.x, pad.y)
    expect(await typeThroughMain(app, letters, 50)).toEqual([])
    await front()
    await until(async () => (await keysIn(said, kanban)) === letters)
    expect(await active(editor)).toBe('IFRAME')
    expect(await texts(editor)).toEqual(['alpha', 'beta'])
  })

  it('takes none from a frame pressed while the page works on the open, its press not yet heard', async () => {
    const { app, editor, kanban, said, front, dataDir } = await dropping()
    // The page works 300 ms as the note's editor is made
    await editor.evaluate(() => {
      const scope = window as unknown as { working: boolean }
      const observer = new MutationObserver(records => {
        if (!records.some(record => [...record.addedNodes].some(node => (node as Element).classList?.contains('editor')))) return
        observer.disconnect()
        console.log('working')
        const end = Date.now() + 300
        while (Date.now() < end) { /* the page's thread held */ }
        scope.working = true
      })
      observer.observe(document.getElementById('editors')!, { childList: true, subtree: true })
    })
    // Main's push of the press comes 10 ms after the page is free again
    await app.evaluate(({ webContents }) => {
      const contents = webContents.getAllWebContents().find(each => each.getURL() === 'hetu://editor/')!
      const send = contents.send.bind(contents)
      contents.send = (channel: string, ...args: unknown[]) => {
        if (channel !== 'hetu:press') return send(channel, ...args)
        void contents.executeJavaScript('0').then(() => setTimeout(() => send(channel, ...args), 10))
      }
    })
    const pad = await inFrame(editor, 'kanban', 'pad')
    await editor.waitForEvent('console', message => message.text() === 'working')
    await editor.mouse.click(pad.x, pad.y)
    await front()
    // The page is busy working when the click lands, so 400 ms is given for that to end before keys are typed through main
    await tick(400)
    expect(await typeThroughMain(app, 'abc', 20)).toEqual([])
    await until(async () => (await keysIn(said, kanban)) === 'abc')
    expect(await texts(editor)).toEqual(['alpha', 'beta'])
    expect(await logged(dataDir, 'frame.focus-taken')).toBe(false)
  })

  it('takes none from the frame it was dragged out of once a key was typed there', async () => {
    const { app, editor, kanban, said, front } = await dropping()
    expect(await typeThroughMain(app, letters, 50)).toEqual([])
    await front()
    await until(async () => (await keysIn(said, kanban)) === letters)
    expect(await active(editor)).toBe('IFRAME')
    expect(await texts(editor)).toEqual(['alpha', 'beta'])
  })

  it('takes none after a press in the note it was dropped on, whose hidden text gets no key either', async () => {
    const { app, editor, front } = await dropping()
    await shown(editor).click()
    await front()
    await until(async () => (await active(editor)) === 'title')
    await typeThroughMain(app, 'abc', 20)
    // The keys typed through main after the drop must change no note and a late one would show within this time, so 300 ms is given before the texts are read
    await tick(300)
    expect(await texts(editor)).toEqual(['alpha', 'beta'])
  })

  it('takes none after focus moved to an element of the page', async () => {
    const { app, editor, front } = await dropping()
    await editor.locator('#views').focus()
    await front()
    // A late move of focus away from the Views button would show within this time, so 300 ms is given before the focus is read as still on it
    await tick(300)
    expect(await editor.evaluate(() => document.activeElement?.id)).toBe('views')
    await typeThroughMain(app, 'ab', 20)
    expect(await texts(editor)).toEqual(['alpha', 'beta'])
  })

  it('takes focus all the same when another plugin\'s frame took it meanwhile and the page took it back', async () => {
    const { app, editor, board, said, front, dataDir } = await dropping()
    await tell(board, { steal: 0 })
    await until(() => logged(dataDir, 'frame.focus-taken', { plugin: 'board' }))
    await front()
    await until(async () => (await active(editor)) === 'note')
    // The pull back to the note is done and 300 ms is given for the hold of the last move to end before q is typed through main
    await tick(300)
    await typeThroughMain(app, 'q', 20)
    await until(async () => (await shown(editor).innerText()) === 'qbeta')
    expect(await keysIn(said, board)).toBe('')
  })
})
