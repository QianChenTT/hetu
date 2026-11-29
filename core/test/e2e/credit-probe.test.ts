import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication, Page, Worker } from 'playwright'
import { afterEach, describe, it } from 'vitest'
import type { Capability } from '../../api/capabilities.ts'
import { defaultSwitches, StateStore } from '../../backend/boot/state.ts'
import { buildPlugin } from '../../sdk/build/esbuild.ts'
import { filesFor, workerManifest, writeFolder, writeApproved } from '../plugins-manager-fakes.ts'
import { click as tier0Click, watchInput } from '../tier0/input.ts'
import { cleanup, editorPage, launch, logged, temp, tick, until, workersPage } from './helpers.ts'

// Throwaway probe: how often a frame's ask to open reaches the page before main's press push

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
    const opened: string[] = []
    scope.opened = opened
    for (const topic of ['view.opened', 'view.message'] as const) ctx.ui.on(topic, event => heard.push(event))
    ctx.editor.on('opened', event => opened.push((event as { instance: string }).instance))
  },
})
`
const frameScript = `
var rows = [].slice.call(document.querySelectorAll('button'))
var port = null
function say(data) { if (port) port.postMessage(JSON.stringify(data)) }
function open(path) { port.postMessage({ v: 1, kind: 'open', path: path }); say({ asked: path }) }
rows.forEach(function (row) { row.addEventListener('click', function () { open(row.textContent) }) })
window.addEventListener('message', function (event) {
  if (event.source !== parent || !event.ports[0]) return
  port = event.ports[0]
  say({ hello: true })
})
`
const row = (name: string) => `<button>${name}</button>`
const framePage = `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="board.css"></head><body>${['a.md', 'b.md', 'c.md', 'd.md'].map(row).join('')}<div id="pad"></div><script src="board.js"></script></body></html>`
const frameStyle = 'body { margin: 0 } button { display: block; box-sizing: border-box; width: 200px; height: 30px; margin: 0 } #pad { height: 60px }'
const notes = { 'a.md': 'alpha', 'b.md': 'beta', 'c.md': 'gamma', 'd.md': 'delta' }
const viewer = (reads: string[]): Capability[] => [{ type: 'ui.view' }, { type: 'luoshu.read', paths: reads }]

async function started() {
  const folder = await temp()
  for (const [name, text] of Object.entries(notes)) {
    await mkdir(path.dirname(path.join(folder, name)), { recursive: true })
    await writeFile(path.join(folder, name), text)
  }
  const dataDir = await temp()
  const store = new StateStore(dataDir)
  await store.writeSwitches({ ...defaultSwitches(), off: [] })
  await store.writeLuoshu({ folder })
  const source = await temp()
  await writeFolder(source, { 'src/worker.ts': fixture })
  const [built] = await buildPlugin(source, { entries: { 'worker.js': 'src/worker.ts' }, workers: ['worker.js'], write: false })
  const framed = { entries: { worker: 'worker.js', frames: { board: 'board.html' } }, views: { board: { title: 'Board', kind: 'view', frame: 'board' } } }
  const plugins: Record<string, { granted: Capability[], manifest?: object, files?: Record<string, string> }> = {
    kanban: { granted: viewer(['a.md', 'b.md', 'c.md', 'd.md']), manifest: framed, files: { 'board.html': framePage, 'board.js': frameScript, 'board.css': frameStyle } },
    marks: { granted: [{ type: 'ui.read', paths: ['**'] }] },
  }
  for (const [id, plugin] of Object.entries(plugins)) {
    const root = path.join(dataDir, 'plugins', id)
    await writeFolder(root, filesFor(workerManifest(id, { capabilities: plugin.granted, ...plugin.manifest }), { 'worker.js': built!.text, ...plugin.files }))
    await writeApproved(store, id, root, { granted: plugin.granted })
  }
  const app = await launch(dataDir)
  const editor = await editorPage(app)
  await until(() => logged(dataDir, 'core.ready'))
  for (const id of Object.keys(plugins)) await until(() => logged(dataDir, 'plugin.started', { plugin: id }))
  const kanban = (await workersPage(app, 'kanban'))
  await until(() => kanban.workers().length === 1)
  const marks = (await workersPage(app, 'marks'))
  await until(() => marks.workers().length === 1)
  const frame = editor.locator('#editors iframe.hetu-frame[src^="hetu://kanban.views/"]')
  await until(async () => ((await frame.boundingBox())?.width ?? 0) > 0)
  await tick(1500)
  return { app, editor, frame, marks: marks.workers()[0] as Worker }
}

type Entry = { k: 'push' | 'ask', down?: boolean, key?: boolean, sentAt?: number, at: number, ok?: boolean, why?: string, age?: number | null, human?: boolean | null, path?: string }
const logLength = (editor: Page) => editor.evaluate(() => ((globalThis as unknown as { creditProbe?: unknown[] }).creditProbe ?? []).length)
const logFrom = (editor: Page, from: number) => editor.evaluate(from => ((globalThis as unknown as { creditProbe?: Entry[] }).creditProbe ?? []).slice(from), from) as Promise<Entry[]>

// A person's press and release at a point of the page: CDP to the window's target, the release sent hold ms after the
// press with no wait on the press's answer, as a hand lets go whether or not the page has answered. block starts the
// page's thread spinning for that many ms just before the press
const humanClick = (app: ElectronApplication, url: string, x: number, y: number, hold: number, block: number, atRelease: boolean) => app.evaluate(async ({ webContents }, [url, x, y, hold, block, atRelease]) => {
  const contents = webContents.getAllWebContents().find(each => each.getURL() === url)!
  if (!contents.debugger.isAttached()) contents.debugger.attach('1.3')
  const send = (type: string, more: object) => contents.debugger.sendCommand('Input.dispatchMouseEvent', { type, x, y, ...more })
  await send('mouseMoved', { button: 'none' })
  const spin = () => contents.executeJavaScript(`setTimeout(() => { const end = performance.now() + ${block}; while (performance.now() < end); }, 0)`)
  if (block > 0 && !atRelease) await spin()
  const pressed = send('mousePressed', { button: 'left', clickCount: 1 })
  if (hold > 0) await new Promise(resolve => setTimeout(resolve, hold))
  if (block > 0 && atRelease) await spin()
  const released = send('mouseReleased', { button: 'left', clickCount: 1 })
  await Promise.all([pressed, released])
}, [url, x, y, hold, block, atRelease] as const)

const sorted = (values: number[]) => [...values].sort((a, b) => a - b)
const at = (values: number[], q: number) => (values.length === 0 ? null : sorted(values)[Math.min(values.length - 1, Math.ceil(q * values.length) - 1)]!)
const round = (value: number | null) => (value === null ? null : Math.round(value * 10) / 10)

const clicks = Number(process.env.PROBE_CLICKS ?? 100)
const loads = (process.env.PROBE_LOADS ?? '0,50,100,200').split(',').map(Number)
const holds = (process.env.PROBE_HOLDS ?? '0,10,20,40,80,120,800').split(',').map(Number)
const route = process.env.PROBE_ROUTE ?? 'cdp,tier0'

describe('the press credit race probe', () => {
  it('measures each cell', async () => {
    const { app, editor, frame, marks } = await started()
    const url = editor.url()
    const platform = process.platform
    await watchInput(app)
    // Whether the page and the frame run in one process, so a blocked page blocks the frame too
    const procs = await app.evaluate(({ webContents }) => {
      const contents = webContents.getAllWebContents().find(each => each.getURL() === 'hetu://editor/')!
      return contents.mainFrame.framesInSubtree.map(frame => ({ url: frame.url.slice(0, 40), pid: frame.osProcessId }))
    })
    console.log(`PROBE-PROCS ${platform} ${JSON.stringify(procs)}`)
    const humanOpens = async () => ((await marks.evaluate('globalThis.opened')) as string[]).length
    // One cell: n clicks at the rows in turn, each given time to land and the credit to run out before the next
    const cell = async (name: string, hold: number, block: number, how: 'cdp' | 'tier0', atRelease = false, count = clicks) => {
      const rows: unknown[] = []
      const lateDown: number[] = []
      const lateUp: number[] = []
      const ages: number[] = []
      const holdsSeen: number[] = []
      const why: Record<string, number> = {}
      let lost = 0
      let askCount = 0
      let missing = 0
      let anomalies = 0
      const opensBefore = await humanOpens()
      let humanTrue = 0
      for (let i = 0; i < count; i++) {
        const box = (await frame.boundingBox())!
        const index = i % 3
        const point = { x: box.x + 20, y: box.y + 15 + 30 * index }
        const from = await logLength(editor)
        if (how === 'cdp') await humanClick(app, url, point.x, point.y, hold, block, atRelease)
        else {
          const target = editor.frameLocator('#editors iframe.hetu-frame[src^="hetu://kanban.views/"]').locator('button').nth(index)
          try { await tier0Click(app, target, 10_000, { holdMs: hold }) } catch (err) { anomalies++; console.log(`PROBE-ANOMALY ${name} ${i} ${String(err).slice(0, 160)}`) }
        }
        let entries: Entry[] = []
        for (let waited = 0; waited < 4000; waited += 20) {
          entries = await logFrom(editor, from)
          if (entries.some(entry => entry.k === 'ask') && entries.some(entry => entry.k === 'push' && entry.down === false)) break
          await tick(20)
        }
        await tick(650)
        const ask = entries.find(entry => entry.k === 'ask')
        const down = entries.find(entry => entry.k === 'push' && entry.down === true)
        const up = entries.find(entry => entry.k === 'push' && entry.down === false)
        if (ask === undefined || down === undefined || up === undefined) {
          missing++
          rows.push([i, ask === undefined ? 'noask' : 'ask', down === undefined ? 'nodown' : 'down', up === undefined ? 'noup' : 'up'])
          continue
        }
        askCount++
        if (down.sentAt !== undefined && up.sentAt !== undefined) holdsSeen.push(up.sentAt - down.sentAt)
        if (ask.age !== null && ask.age !== undefined) ages.push(ask.age)
        why[ask.why!] = (why[ask.why!] ?? 0) + 1
        const downFirst = down.at <= ask.at
        const upFirst = up.at <= ask.at
        let kind = '-'
        let late: number | null = null
        if (ask.human === true) humanTrue++
        else {
          lost++
          if (!downFirst) { kind = 'down'; late = down.at - ask.at; lateDown.push(late) }
          else if (!upFirst) { kind = 'up'; late = up.at - ask.at; lateUp.push(late) }
          else kind = 'other'
        }
        rows.push([i, ask.human === true ? 1 : 0, ask.why, round(ask.age ?? null), round(down.at - ask.at), round(up.at - ask.at), kind, round(late), round((up.sentAt ?? 0) - (down.sentAt ?? 0))])
      }
      await tick(300)
      const opensDelta = (await humanOpens()) - opensBefore
      const summary = {
        platform, name, how, hold, block, atRelease, clicks: count, asks: askCount, missing, anomalies, lost, credited: humanTrue, why,
        lostDownLate: lateDown.length, lostUpLate: lateUp.length,
        lateDown: { median: round(at(lateDown, 0.5)), p95: round(at(lateDown, 0.95)), max: round(at(lateDown, 1)) },
        lateUp: { median: round(at(lateUp, 0.5)), p95: round(at(lateUp, 0.95)), max: round(at(lateUp, 1)) },
        ageAtAsk: { median: round(at(ages, 0.5)), p95: round(at(ages, 0.95)), max: round(at(ages, 1)) },
        holdSeen: { median: round(at(holdsSeen, 0.5)), p95: round(at(holdsSeen, 0.95)), max: round(at(holdsSeen, 1)) },
        markOpens: opensDelta,
      }
      console.log(`PROBE-CELL ${JSON.stringify(summary)}`)
      console.log(`PROBE-CLICKS ${name} [i,credit,why,ageAtAsk,downMinusAsk,upMinusAsk,lateKind,late,holdSeenInMain] ${JSON.stringify(rows)}`)
    }
    if (process.env.PROBE_MODE === 'extra') {
      // The release push: a long press with the page blocked from just before the release, then many idle 0 ms clicks
      for (const block of loads) await cell(`cdp-hold800-block${block}-atrelease`, 800, block, 'cdp', true)
      await cell('cdp-hold0-block0-big', 0, 0, 'cdp', false, 500)
      return
    }
    if (route.includes('cdp')) {
      for (const block of loads) for (const hold of holds) await cell(`cdp-hold${hold}-block${block}`, hold, block, 'cdp')
    }
    if (route.includes('tier0')) {
      for (const hold of [0, 800]) await cell(`tier0-hold${hold}-block0`, hold, 0, 'tier0')
    }
  }, 3_300_000)
})
