import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { ElectronApplication, Frame, Page, Worker } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, type TestContext } from 'vitest'
import { buildPlugin } from '../../sdk/build/esbuild.ts'
import { drawerCases, type DrawerSide, notes } from '../contract/drawer.cases.ts'
import { padPage, padStyle, probeManifest, watcherManifest } from '../contract/drawer-probe.ts'
import { filesFor, writeFolder } from '../plugins-manager-fakes.ts'
import { busyClick, heard, mark } from './input.ts'
import { type Instance, start, until } from './instance.ts'
import { APP_STARTED, WINDOW_PAINTED } from '../waits.ts'

// The real drawer on the drawer's cases: the driven build with the shipped explorer, the probe and the watcher written
// approved beside it. Presses and Enter go through main's input route. Each answer is read where the probe meets it: its
// worker's port through the workers page and its frame's SDK through the frame, never the editor page's DOM but for which
// note is in front and the boxes, tables and pictures drawn in it

let probeFolder = ''
let watcherFolder = ''
beforeAll(async () => {
  probeFolder = await mkdtemp(path.join(os.tmpdir(), 'hetu-probe-'))
  const contract = path.join(import.meta.dirname, '..', 'contract')
  const built = await buildPlugin(contract, { entries: { 'worker.js': 'drawer-probe.ts', 'pad.js': 'drawer-probe-frame.ts' }, workers: ['worker.js'], write: false })
  const text = (name: string) => built.find(output => output.path === name)!.text
  await writeFolder(probeFolder, filesFor(probeManifest, { 'worker.js': text('worker.js'), 'pad.js': text('pad.js'), 'pad.css': padStyle, 'pad.html': padPage }))
  watcherFolder = await mkdtemp(path.join(os.tmpdir(), 'hetu-watcher-'))
  await writeFolder(watcherFolder, filesFor(watcherManifest, { 'worker.js': text('worker.js') }))
})
afterAll(() => Promise.all([probeFolder, watcherFolder].map(folder => rm(folder, { recursive: true, force: true }))))

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

// The Enter presses main pushed to the editor page on hetu:press, counted from when this ran
const watchKeyPushes = (app: ElectronApplication) => app.evaluate(({ webContents }) => {
  const contents = webContents.getAllWebContents().find(each => each.getURL() === 'hetu://editor/')!
  const scope = globalThis as unknown as { keyPushes: number }
  scope.keyPushes = 0
  const send = contents.send.bind(contents)
  contents.send = (channel: string, ...args: unknown[]) => {
    if (channel === 'hetu:press' && (args[0] as { key?: boolean } | undefined)?.key === true) scope.keyPushes++
    send(channel, ...args)
  }
})
const keyPushes = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { keyPushes: number }).keyPushes)

async function started(context: TestContext): Promise<{ instance: Instance, editor: Page, side: DrawerSide }> {
  const instance = await start(context, { profile: { name: 'drawer', plugins: ['file-explorer'] }, notes, tests: { probe: probeFolder, watcher: watcherFolder } })
  const editor = await instance.editor()
  // Both plugins logged their start by now. The probe's frame comes up behind the editor and Playwright shows the two
  // workers in its own time, so a wait for them is still part of the start and takes APP_STARTED
  let frame: Frame | undefined
  await until(async () => {
    frame = editor.frames().find(each => each.url().startsWith('hetu://probe.views/'))
    return frame !== undefined && await frame.evaluate(() => 'probeFrame' in globalThis).catch(() => false)
  }, 'the probe\'s frame connected', APP_STARTED)
  const element = editor.locator('iframe.hetu-frame[src^="hetu://probe.views/"]')
  await until(async () => ((await element.boundingBox())?.width ?? 0) > 0, 'the probe\'s frame laid out', WINDOW_PAINTED)
  const startedWorker = async (id: string): Promise<Worker> => {
    let worker: Worker | undefined
    // hetu logged its start by now, so a worker missing here is one Playwright lost or one that ended since
    const without = 'a worker there without the probe'
    let last = ''
    await until(async () => {
      worker = instance.app.windows().find(page => page.url() === `hetu://workers/?for=${id}`)?.workers()[0]
      // An ask the limit cuts short leaves what an earlier one answered
      if (worker === undefined) last = 'no worker there now'
      else if (last !== without) last = 'a worker there that never answered'
      const answered = worker !== undefined && await worker.evaluate(() => 'probeWorker' in globalThis).catch(() => null)
      if (answered === false && worker !== undefined) last = without
      return answered === true
    }, `the ${id}'s worker started`, APP_STARTED).catch(async (err: Error) => {
      throw new Error(`${err.message}, ${last}, ${await instance.reached(id).catch(() => 'its log not read')}`, { cause: err })
    })
    return worker!
  }
  const [worker, watcher] = [await startedWorker('probe'), await startedWorker('watcher')]
  await watchKeyPushes(instance.app)
  const inFrame = (code: string) => frame!.evaluate(`globalThis.probeFrame.${code}`)
  // The frame's own handler for the next click on its pad or the next keydown in it, asking to open each path there, or
  // posting each to the worker, so the ask is tied to the event and not to when this harness gets to it
  const arm = (on: 'click' | 'keydown', call: 'open' | 'post', values: unknown[]) => frame!.evaluate(([on, call, values]) => {
    const { view } = (globalThis as unknown as { probeFrame: { view: Record<'open' | 'post', (value: unknown) => void> } }).probeFrame
    const target = on === 'click' ? document.querySelector('#pad')! : document
    target.addEventListener(on, () => values.forEach(value => view[call](value)), { once: true })
  }, [on, call, values] as const)
  const side: DrawerSide = {
    press: async (where, holdMs = 0) => void await instance.click(where === 'frame' ? frame!.locator('#pad') : editor.locator('#title'), { holdMs }),
    pressOpening: async (paths, holdMs = 0) => {
      await arm('click', 'open', paths)
      await side.press('frame', holdMs)
    },
    pressPosting: async data => {
      await arm('click', 'post', [data])
      await side.press('frame')
    },
    enterOpening: async paths => {
      await arm('keydown', 'open', paths)
      await side.enter()
    },
    // The page busy as the press, or the release of a held one, comes, so main's push and the frame's ask wait for it
    // together
    lateClick: async (paths, holdMs = 0) => {
      await arm('click', 'open', paths)
      const box = (await element.boundingBox())!
      await busyClick(instance.app, editor, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, 100, holdMs)
    },
    linkClick: async how => void await instance.click(editor.locator('.editor:not([hidden]) .cm-hetu-link').first(), { mod: how === 'mod' }),
    // What is drawn, read off the page as the human sees it
    boxes: () => editor.locator('.editor:not([hidden]) .cm-hetu-task').evaluateAll(found => found.map(box => box.getAttribute('aria-checked') === 'true')),
    boxClick: async (nth, how) => void await instance.click(editor.locator('.editor:not([hidden]) .cm-hetu-task').nth(nth), { mod: how === 'mod' }),
    tables: () => editor.locator('.editor:not([hidden]) .cm-hetu-table table').evaluateAll(found => found.map(table => [...(table as HTMLTableElement).rows].map(row => [...row.cells].map(cell => cell.innerText)))),
    tableClick: async nth => void await instance.click(editor.locator('.editor:not([hidden]) .cm-hetu-table').nth(nth).locator('th').first()),
    images: () => editor.locator('.editor:not([hidden]) .cm-hetu-image img').evaluateAll(found => found.map(image => (image as HTMLImageElement).alt)),
    imageClick: async nth => void await instance.click(editor.locator('.editor:not([hidden]) .cm-hetu-image img').nth(nth)),
    topClick: async () => void await instance.click(editor.locator('.editor:not([hidden]) .cm-line').first()),
    // The one answer no plugin has, read off the page: what the bar names
    front: async () => (await editor.locator('#title').innerText()).replace(/ \(unsaved\)$/, ''),
    humanPaths: () => watcher.evaluate('globalThis.probeWorker.ask({ op: "paths" })') as Promise<string[]>,
    // Waits until main took the key and, with focus in the probe's frame, pushed it to the page, then for the push to
    // land there. Its landing isn't seen from outside the page, so that last wait is a fixed 100 ms
    enter: async () => {
      const focused = (await instance.focus()).main.find(window => window.url === 'hetu://editor/')?.focusedFrame ?? ''
      const [since, pushed] = [await mark(instance.app), await keyPushes(instance.app)]
      expect(await instance.frameKeys(['Enter'])).toEqual([])
      const enters = (await heard(instance.app, since, { kind: 'key' })).filter(input => input.key === 'Enter' && input.type === 'keyDown')
      expect(enters.map(input => input.prevented)).toEqual([false])
      if (focused.startsWith('hetu://probe.views/')) await until(async () => (await keyPushes(instance.app)) === pushed + 1, 'main\'s push of Enter')
      await sleep(100) // the landing isn't seen from outside the page, so a fixed beat of 100 ms
    },
    shortcut: () => instance.press(editor, 'Mod+p'),
    escape: () => instance.press(editor, 'Escape'),
    typeIn: text => instance.keys(editor, text),
    enterIn: () => instance.press(editor, 'Enter'),
    focusAt: () => editor.evaluate(() => {
      const active = document.activeElement
      if (active?.closest('.cm-editor') != null) return 'note' as const
      if (active?.closest<HTMLElement>('[data-hetu-view]')?.dataset.hetuOwner !== 'probe') return null
      return active.localName === 'input' ? 'input' as const : 'view' as const
    }),
    frameOpen: path => inFrame(`view.open(${JSON.stringify(path)})`) as Promise<void>,
    framePost: data => inFrame(`view.post(${JSON.stringify(data)})`) as Promise<void>,
    frameReceived: () => inFrame('received') as Promise<unknown[]>,
    dragToken: path => inFrame(`view.dragToken(${JSON.stringify(path)})`) as Promise<string | null>,
    ask: given => worker.evaluate(`globalThis.probeWorker.ask(${JSON.stringify(given)})`),
    wait: sleep,
  }
  return { instance, editor, side }
}

describe('the drawer on the driven build', () => {
  drawerCases(async context => (await started(context)).side)

  // X1's other half: the shipped explorer's own frame and payload, its row click the human's open, which the probe's
  // ui.read then reaches
  it('counts a click on the shipped explorer\'s row as the human\'s open, reached through another plugin\'s ui.read', async context => {
    const { instance, editor, side } = await started(context)
    const explorer = editor.frames().find(each => each.url().includes('file-explorer.views'))!
    const row = explorer.locator('[role=treeitem]', { hasText: /^c/ })
    await until(async () => await row.count() === 1, 'the c row')
    await instance.click(row)
    await until(async () => JSON.stringify(await side.ask({ op: 'paths' })) === '["c.md"]', 'c.md reaching the probe')
    expect(await side.ask({ op: 'read', path: 'c.md' })).toBe('gamma')
  })
})
