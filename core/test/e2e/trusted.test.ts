import { readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication, Page, Worker as PageWorker } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import { FIRST_IN_LINE_MS, INPUT_DELAY_MS } from '../../api/trusted.ts'
import { defaultSwitches, StateStore, type Plugin, type Switches } from '../../backend/boot/state.ts'
import { buildPlugin } from '../../sdk/build/esbuild.ts'
import { filesFor, hashOf, workerManifest, writeFolder, writeApproved } from '../plugins-manager-fakes.ts'
import { makeZip } from '../zip-maker.ts'
import { editLimit, openInstall, rowOf, switchOf } from '../trusted-rows.ts'
import { FIRST_IN_LINE_WAIT } from '../waits.ts'
import { drawNow, hearDraws } from './draw-number.ts'
import { cleanup, editorPage, exited, launch, logged, pageAt, records, temp, tick, until, visibleWindows, workersPage } from './helpers.ts'
import { ask, openTrusted, stubPicker } from '../drive.ts'

afterEach(cleanup)

// An empty install folder, so no door runs and the door reads as missing. The gate and the other core modules ship
// inside the core
const install = temp

// A worker speaking the lifecycle as text on the port its page hands it. after runs once it is ready
const lifecycle = (after = '') => `
self.onmessage = event => {
  const port = event.ports[0]
  self.onmessage = null
  const send = message => port.postMessage(JSON.stringify(message))
  port.onmessage = ({ data }) => {
    const message = JSON.parse(data)
    if (message.kind === 'init') {
      send({ v: 1, kind: 'ready' })
      ${after}
    }
    else if (message.kind === 'ping') send({ v: 1, kind: 'pong' })
    else if (message.kind === 'stop') send({ v: 1, kind: 'stopped' })
  }
}
`

type Worker = { code: string, manifest?: object, entry?: Partial<Plugin> }

// An approved plugin holding nothing that never draws, which ends the startup flow, so the trusted window opens only
// when asked. startup leaves it out
const quiet: Worker = { code: lifecycle(), manifest: { capabilities: [] }, entry: { granted: [] } }

async function data(options: { switches?: Partial<Switches>, workers?: Record<string, Worker>, before?: (dataDir: string) => Promise<void>, startup?: boolean } = {}): Promise<string> {
  const dataDir = await temp()
  const store = new StateStore(dataDir)
  await store.writeSwitches({ ...defaultSwitches(), ...options.switches })
  const workers = { ...(options.startup === true ? {} : { quiet }), ...options.workers }
  for (const [id, worker] of Object.entries(workers)) {
    const root = path.join(dataDir, 'plugins', id)
    await writeFolder(root, filesFor(workerManifest(id, worker.manifest ?? {}), { 'worker.js': worker.code }))
    await writeApproved(store, id, root, worker.entry ?? {})
  }
  await options.before?.(dataDir)
  return dataDir
}

// hetu from the source, never starting itself again, so a test starts each next run
const start = async (dataDir: string, installDir: string) => launch(dataDir, { HETU_INSTALL_DIR: installDir, HETU_NO_RELAUNCH: '1' })

async function trustedPage(app: ElectronApplication): Promise<Page> {
  const page = await pageAt(app, 'hetu://trusted/')
  await until(async () => (await visibleWindows(app)).includes('hetu://trusted/'))
  return page
}

const text = (page: Page) => page.locator('#root').innerText()
const showing = (page: Page, line: string) => until(async () => (await text(page)).includes(line), `${line} in the window`)
// One tab drawn at a time, Plugins first
// A tab's name ends with its mark when it has one, so it is matched by its start
const tabTo = (page: Page, name: string) => page.getByRole('tab', { name: new RegExp(`^${name}(,|$)`) }).click()

// The core's log is the one security control left whose failure stops hetu. Its folder swapped for a file makes every
// write fail. logFailMs lowered makes it count as failed soon
describe('the core\'s log failing while hetu runs', () => {
  const folder = (dataDir: string) => path.join(dataDir, 'events')
  // Windows refuses to rename a folder while a file in it is open, which the log's own append or a scanner holds for
  // a moment, so a refused rename is tried again for up to 10 s
  async function moved(from: string, to: string): Promise<void> {
    for (let tries = 0; ; tries++) {
      try {
        return await rename(from, to)
      } catch (err) {
        if (!['EPERM', 'EBUSY', 'EACCES'].includes((err as NodeJS.ErrnoException).code ?? '') || tries >= 50) throw err
        // The retry interval of a file another program holds, not a wait on a limit
        await tick(200)
      }
    }
  }
  async function breakLog(dataDir: string): Promise<void> {
    await moved(folder(dataDir), `${folder(dataDir)}-away`)
    await writeFile(folder(dataDir), '')
  }
  async function mendLog(dataDir: string): Promise<void> {
    await rm(folder(dataDir), { force: true, maxRetries: 5, retryDelay: 100 })
    await moved(`${folder(dataDir)}-away`, folder(dataDir))
  }
  const readied = async (dataDir: string) => (await records(dataDir)).filter(record => record.event === 'core.ready').length

  it('quits with an error to start again, then stops in the stopped mode when it fails in the next run', async () => {
    const dataDir = await data({ switches: { limits: { all: { logFailMs: 1000 }, plugins: {} } } })
    const installDir = await install()
    const app = await start(dataDir, installDir)
    const editor = await editorPage(app)
    await until(async () => await readied(dataDir) === 1)
    const done = exited(app)
    await breakLog(dataDir)
    // An applied change writes a record that can't land
    await ask(editor, 'security.request', { change: { kind: 'confirmOff', on: false } })
    expect(await done).toBe(1)
    expect(await readFile(path.join(dataDir, 'failed-once'), 'utf8')).toBe('log')
    await mendLog(dataDir)

    const again = await start(dataDir, installDir)
    const second = await editorPage(again)
    await until(async () => await readied(dataDir) === 2)
    await breakLog(dataDir)
    await ask(second, 'security.request', { change: { kind: 'confirmOff', on: false } })
    const page = await trustedPage(again)
    await showing(page, 'The event log also failed before')
    await until(async () => (await visibleWindows(again)).length === 1)
  })

  // Restart hetu goes the way Try again goes, through app.relaunch
  it('keeps the restart marker through Restart hetu and clears it on a clean Quit', async () => {
    const dataDir = await data({ before: async dir => writeFile(path.join(dir, 'failed-once'), 'log') })
    const installDir = await install()
    for (const [button, kept] of [['Restart hetu', true], ['Quit', false]] as const) {
      const app = await start(dataDir, installDir)
      const editor = await editorPage(app)
      await tick(FIRST_IN_LINE_WAIT)
      await editor.getByRole('button', { name: 'Plugins and security' }).click()
      const page = await trustedPage(app)
      await tick(FIRST_IN_LINE_WAIT)
      const done = exited(app)
      await page.getByRole('button', { name: button, exact: true }).click()
      expect(await done).toBe(0)
      expect(await readFile(path.join(dataDir, 'failed-once'), 'utf8').then(() => true, () => false), button).toBe(kept)
    }
  })
})

type NoticeTimes = { timeOrigin: number, shown?: number, clicked?: number }

// Room for a time to trail the moment it records and for the clocks of two processes to differ
const CLOCK_SLACK_MS = 50

// Put in the editor page before its own code runs, or through evaluate when that came too late: when the notice named
// first showed and when the first click on it landed, each by the page's clock the shell times notices by, with the
// page's time origin to turn them into epoch ms. The click is recorded as it bubbles up to the window, after the
// notice's own handler read the clock. Put in once the notice already showed, shown stays unset
function recordNoticeTimes(name: string): void {
  if (!location.href.startsWith('hetu://editor/')) return
  const holder = window as unknown as { noticeTimes?: NoticeTimes }
  if (holder.noticeTimes !== undefined) return
  const times: NoticeTimes = { timeOrigin: performance.timeOrigin }
  holder.noticeTimes = times
  const isNotice = (node: unknown) => node instanceof HTMLButtonElement && node.textContent === name
  const noticeShowing = () => [...document.querySelectorAll('button')].some(isNotice)
  const alreadyShowing = noticeShowing()
  new MutationObserver(() => {
    if (!alreadyShowing && times.shown === undefined && noticeShowing()) times.shown = performance.now()
  }).observe(document, { subtree: true, childList: true })
  window.addEventListener('click', event => {
    if (times.clicked === undefined && isNotice(event.target)) times.clicked = performance.now()
  })
}

const noticeTimes = (editor: Page) => editor.evaluate(() => ({ ...(window as unknown as { noticeTimes: NoticeTimes }).noticeTimes }))

// When main created the first window that loads the trusted page, in epoch ms
const recordTrustedCreated = (app: ElectronApplication) => app.evaluate(({ app: electronApp }) => {
  const holder = globalThis as { trustedCreatedAt?: number }
  electronApp.on('browser-window-created', (_event, window) => {
    const created = Date.now()
    window.once('ready-to-show', () => {
      if (window.webContents.getURL().startsWith('hetu://trusted/')) holder.trustedCreatedAt ??= created
    })
  })
})

// When main created the first trusted window, waiting up to ms for one
async function trustedCreatedAt(app: ElectronApplication, ms = 0): Promise<number | undefined> {
  const created = () => app.evaluate(() => (globalThis as { trustedCreatedAt?: number }).trustedCreatedAt)
  for (let waited = 0; waited < ms && await created() === undefined; waited += 50) await tick(50)
  return created()
}

describe('a prompt a plugin\'s call raises', () => {
  // asker's plugin.call to target asks at its first use, since asker reads notes and target has network, the pair the
  // grant risk classifier makes ask. Both hold class 4 already, so the pass at start raises no notice of a move.
  // asker calls target.hello as soon as it is ready
  const workers = {
    target: { code: lifecycle(), manifest: { provides: { actions: { hello: {} } } }, entry: { granted: [{ type: 'net.fetch', hosts: ['example.com'] }], class: 4 } },
    // It requires target, so it starts once target is ready to be called
    asker: {
      manifest: { requires: ['target'] },
      code: lifecycle('send({ v: 1, kind: \'call\', id: 1, action: \'target.hello\', args: {} })'),
      entry: {
        granted: [{ type: 'luoshu.read', paths: ['**'] }, { type: 'plugin.call', targets: ['target'] }],
        firstUse: [{ type: 'plugin.call', targets: ['target'] }], class: 4,
      },
    },
  } satisfies Record<string, Worker>

  it('waits as a notice, opens the trusted window only on a click past its delay, and a Confirm sent early confirms nothing (D-768)', async () => {
    const dataDir = await data({ workers })
    const app = await start(dataDir, await install())
    const name = 'The plugin "asker" asks to use something for the first time'
    await app.context().addInitScript(recordNoticeTimes, name)
    await recordTrustedCreated(app)
    await hearDraws(app)
    const editor = await editorPage(app)
    await editor.evaluate(recordNoticeTimes, name)
    const notice = editor.getByRole('button', { name })
    await notice.waitFor()
    // The call opened nothing, and a click as the notice appears opens nothing either. Checked only when the click
    // landed inside the delay by the page's clock. A slower machine skips it, the delay checked by when the trusted
    // window was created at the end
    await notice.click()
    // A quiet period: a click inside the delay opens no window and one opened late would show within this time, so 500 ms is given before the notice's times are read
    await tick(500)
    const times = await noticeTimes(editor)
    expect(times.shown, 'notice drawn before its times were recorded').toBeDefined()
    expect(times.clicked, 'the click on the notice was not recorded').toBeDefined()
    const early = times.clicked! - times.shown! < FIRST_IN_LINE_MS - CLOCK_SLACK_MS
    if (early) {
      expect(await visibleWindows(app)).toEqual(['hetu://editor/'])
    } else if (await trustedCreatedAt(app, 3000) !== undefined) {
      // The click past the delay opened the trusted window. Closed, so the click below opens it again with a delay of
      // its own
      await app.evaluate(({ BrowserWindow }) => {
        for (const window of BrowserWindow.getAllWindows()) if (window.webContents.getURL().startsWith('hetu://trusted/')) window.close()
      })
      await until(() => !app.windows().some(page => page.url() === 'hetu://trusted/'))
    }
    // No window but the trusted one confirms
    const status = (await ask(editor, 'core.status')).result as { pending: { id: string, kind: string }[] }
    const request = status.pending[0]
    expect(request.kind).toBe('item.on')
    expect((await ask(editor, 'security.confirm', { requestId: request.id, draw: 1 })).refusal?.code).toBe('not-granted')

    await tick(FIRST_IN_LINE_WAIT)
    await notice.click()
    const page = await trustedPage(app)
    await showing(page, 'Let asker call the plugin "target"')
    // Inside the focus delay: the core refuses a Confirm whatever the page sends, and a click on Cancel acts on nothing.
    // The delay is INPUT_DELAY_MS, which a click sent from here can outlast, so focus is gained again on both sides and
    // the press follows in one page task: main's window by an emitted focus as tier 0's throughDelay does, the page by
    // the focus event its own listener hears, then the Confirm asked and the greyed Cancel clicked, which the page holds
    // back. The Confirm is refused whenever it is asked, with no press behind it. The click is made only while the page's
    // clock still reads inside the delay, checked right before it, so a slow machine skips that half and never lets a
    // late click cancel the request
    await app.evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) if (window.webContents.getURL().startsWith('hetu://trusted/')) window.emit('focus')
    })
    const pressed = await page.evaluate(async ([id, requestId, draw, within]) => {
      const gained = performance.now()
      window.dispatchEvent(new Event('focus'))
      const bridge = (window as unknown as { hetu: { send(m: unknown): void, listen(f: (m: unknown) => void): void } }).hetu
      const reply = await new Promise<{ refusal?: { code: string } }>(resolve => {
        bridge.listen(message => {
          const one = message as { kind?: string, id?: number }
          if (one.kind === 'reply' && one.id === id) resolve(message as { refusal?: { code: string } })
        })
        bridge.send({ v: 1, kind: 'call', id, action: 'security.confirm', args: { requestId, draw } })
      })
      const cancel = [...document.querySelectorAll('button')].find(each => each.textContent === 'Cancel')!
      while (!cancel.hasAttribute('aria-disabled') && performance.now() - gained < within) await new Promise(resolve => setTimeout(resolve, 1))
      const clicked = cancel.hasAttribute('aria-disabled') && performance.now() - gained < within
      if (clicked) cancel.click()
      return { confirmed: reply.refusal?.code, clicked }
    }, [9_100_001, request.id, await drawNow(app), INPUT_DELAY_MS - CLOCK_SLACK_MS] as const)
    // The press inside the delay is throttled and a late effect on the held request would show within this time, so 200 ms is given before the answer and the pending request are read
    await tick(200)
    expect(pressed.confirmed).toBe('throttled')
    expect((await ask(editor, 'core.status')).result).toMatchObject({ pending: [{ id: request.id }] })

    await tick(FIRST_IN_LINE_WAIT)
    await page.getByRole('button', { name: 'Confirm' }).click()
    await until(() => logged(dataDir, 'security.applied', { kind: 'item.on', target: 'asker' }))
    const entry = (await new StateStore(dataDir).load()).state.plugins.asker
    expect(entry.firstUse).toEqual([])

    // Past the delay the early check above was skipped, so this one shows the trusted window wasn't created sooner
    // than the delay after the notice showed. Inside the delay the window comes from the later click, so the early
    // check is the guard there
    if (!early) {
      const created = await trustedCreatedAt(app)
      expect(created).toBeDefined()
      expect(created! - (times.timeOrigin + times.shown!)).toBeGreaterThanOrEqual(FIRST_IN_LINE_MS - CLOCK_SLACK_MS)
    }
  })

  it('keeps the trusted page where it is when it tries to navigate', async () => {
    const dataDir = await data()
    const app = await start(dataDir, await install())
    const editor = await editorPage(app)
    await tick(FIRST_IN_LINE_WAIT)
    await editor.getByRole('button', { name: 'Plugins and security' }).click()
    const page = await trustedPage(app)
    await page.evaluate(() => { location.href = 'hetu://editor/' })
    // The page was sent to the editor's address and a late navigation would show within this time, so 300 ms is given before the address is read as still the trusted window's
    await tick(300)
    expect(page.url()).toBe('hetu://trusted/')
  })
})

describe('the plugin list', () => {
  it('stops a hung worker for the human while another plugin floods', async () => {
    const dataDir = await data({
      switches: { limits: { all: { heartbeatMs: 300 }, plugins: {} } },
      workers: {
        hung: { code: lifecycle('setTimeout(() => { for (;;) {} }, 50)') },
        flood: { code: lifecycle('setInterval(() => { for (let i = 0; i < 5000; i++) send({ v: 1, kind: \'pong\' }) }, 0)') },
      },
    })
    const app = await start(dataDir, await install())
    const editor = await editorPage(app)
    await until(() => logged(dataDir, 'plugin.unresponsive', { plugin: 'hung' }))
    await tick(FIRST_IN_LINE_WAIT)
    await editor.getByRole('button', { name: 'Plugins and security' }).click()
    const page = await trustedPage(app)
    const row = rowOf(page, 'folder:hung')
    await until(async () => (await row.locator('.word').textContent()) === 'no reply')
    await tick(FIRST_IN_LINE_WAIT)
    await row.getByRole('button', { name: 'hung', exact: true }).click()
    expect(await row.innerText()).toContain('From the plugin folder, runs sandboxed')
    await row.getByRole('button', { name: 'Stop hung', exact: true }).click()
    await until(() => logged(dataDir, 'plugin.stopped', { plugin: 'hung' }))
    await until(async () => (await row.locator('.word').textContent()) === 'stopped')
  })
})

// Main hears Playwright's mouse on the trusted window and sendInputEvent's keys, never Playwright's keys
describe('the press behind a Confirm', () => {
  const holding = async () => {
    const dataDir = await data()
    const app = await start(dataDir, await install())
    const editor = await editorPage(app)
    const held = (await ask(editor, 'security.request', { change: { kind: 'limit.set', constant: 'readyMs', value: 20000, plugin: null } })).result as { held: string }
    await hearDraws(app)
    await openTrusted(editor)
    const page = await trustedPage(app)
    await showing(page, 'Set the limit Time to start (ms) to 20000 for every plugin')
    await tick(FIRST_IN_LINE_WAIT)
    return { dataDir, app, page, requestId: held.held }
  }
  const limitSet = async (dataDir: string) => (await new StateStore(dataDir).load()).state.switches.limits.all.readyMs === 20000

  it('takes no Confirm a script sends, then takes the click on it (D-768)', async () => {
    const { dataDir, app, page, requestId } = await holding()
    // Each names the drawing on screen, so only the missing press refuses it
    expect((await ask(page, 'security.confirm', { requestId, draw: await drawNow(app) })).refusal?.code).toBe('throttled')
    // The button's own click made by a script has no press behind it either
    await page.evaluate(() => [...document.querySelectorAll('button')].find(button => button.textContent === 'Confirm')!.click())
    await showing(page, 'no click or key press came with it')
    // A press spent on a tab a while ago counts for nothing
    await tabTo(page, 'Limits')
    await tick(FIRST_IN_LINE_WAIT)
    expect((await ask(page, 'security.confirm', { requestId, draw: await drawNow(app) })).refusal?.code).toBe('throttled')
    expect(await limitSet(dataDir)).toBe(false)

    await page.getByRole('button', { name: 'Confirm' }).click()
    await until(() => limitSet(dataDir))
  })

  it.each([['Enter', 'Enter'], ['Space', 'Space']])('takes %s on the focused Confirm as it is let go (D-768)', async (_name, keyCode) => {
    const { dataDir, app, page } = await holding()
    const confirm = page.getByRole('button', { name: 'Confirm' })
    await confirm.focus()
    const send = (type: 'keyDown' | 'keyUp') => app.evaluate(({ webContents }, [type, keyCode]) => {
      webContents.getAllWebContents().find(each => each.getURL() === 'hetu://trusted/')!.sendInputEvent({ type, keyCode })
    }, [type, keyCode] as const)
    await send('keyDown')
    // The key down on Confirm must confirm nothing before the key up and a late confirm would be logged within this time, so 300 ms is given before the log is read
    await tick(300)
    expect(await logged(dataDir, 'security.confirm', { kind: 'limit.set' })).toBe(false)
    await send('keyUp')
    await until(() => limitSet(dataDir))
  })

  it('applies nothing a script asks for with confirmOff on, then applies what a click asks for', async () => {
    const dataDir = await data({ switches: { confirmOff: true } })
    const app = await start(dataDir, await install())
    const editor = await editorPage(app)
    await tick(FIRST_IN_LINE_WAIT)
    await editor.getByRole('button', { name: 'Plugins and security' }).click()
    const page = await trustedPage(app)
    await tick(FIRST_IN_LINE_WAIT)
    expect((await ask(page, 'security.request', { change: { kind: 'skipVerification', on: true } })).refusal?.code).toBe('throttled')
    await tabTo(page, 'Limits')
    await editLimit(page, 'Time to start')
    await page.getByLabel('New value for Time to start').fill('20 s')
    await page.locator('.limit', { hasText: 'Time to start' }).getByRole('button', { name: 'Set', exact: true }).click()
    await until(async () => await page.locator('.limit', { hasText: 'Time to start' }).locator('.limit-now').textContent() === '20 s')
    expect((await new StateStore(dataDir).load()).state.switches.skipVerification).toBe(false)
  })
})

describe('the switches and limits', () => {
  it('sets a limit and a switch from their sections, each waiting for its Confirm', async () => {
    const dataDir = await data()
    const app = await start(dataDir, await install())
    const editor = await editorPage(app)
    await tick(FIRST_IN_LINE_WAIT)
    await editor.getByRole('button', { name: 'Plugins and security' }).click()
    const page = await trustedPage(app)
    // The note about the install folder is drawn on macOS only, under the install controls the fold holds
    await openInstall(page)
    await until(async () => (await page.locator('.install-controls').count()) === 1)
    const mac = await page.evaluate(() => /Mac/.test(navigator.platform))
    expect((await page.locator('.install-controls').innerText()).includes('On macOS, programs running as you can change hetu’s install')).toBe(mac)
    await tick(FIRST_IN_LINE_WAIT)
    await tabTo(page, 'Limits')
    await editLimit(page, 'Time to start')
    await page.getByLabel('New value for Time to start').fill('20 s')
    await page.locator('.limit', { hasText: 'Time to start' }).getByRole('button', { name: 'Set', exact: true }).click()
    await showing(page, 'Set the limit Time to start (ms) to 20000 for every plugin')
    await tick(FIRST_IN_LINE_WAIT)
    await page.getByRole('button', { name: 'Confirm' }).click()
    await until(async () => await page.locator('.limit', { hasText: 'Time to start' }).locator('.limit-now').textContent() === '20 s')
    expect((await new StateStore(dataDir).load()).state.switches.limits.all).toEqual({ readyMs: 20000 })

    await tabTo(page, 'Switches')
    await page.locator('summary').click()
    await switchOf(page, 'Ask for a Confirm in this window').click()
    await showing(page, 'Apply changes made in this window without a Confirm')
    await tick(FIRST_IN_LINE_WAIT)
    await page.getByRole('button', { name: 'Confirm' }).click()
    await until(async () => await switchOf(page, 'Ask for a Confirm in this window').getAttribute('aria-checked') === 'false')

    await tabTo(page, 'Limits')
    await editLimit(page, 'Time to start')
    await page.getByLabel('New value for Time to start').fill('ten')
    await page.locator('.limit', { hasText: 'Time to start' }).getByRole('button', { name: 'Set', exact: true }).click()
    await showing(page, 'Type a time with its unit, such as 30 s')
  })

  it('switches the gate off only once the human typed its id and confirmed after the delay, the banner saying so', async () => {
    const dataDir = await data()
    const app = await start(dataDir, await install())
    const editor = await editorPage(app)
    await tick(FIRST_IN_LINE_WAIT)
    await editor.getByRole('button', { name: 'Plugins and security' }).click()
    const page = await trustedPage(app)
    await tick(FIRST_IN_LINE_WAIT)
    await tabTo(page, 'Switches')
    await page.locator('summary').click()
    const gate = rowOf(page, 'core:gate')
    await gate.waitFor()
    await switchOf(gate, 'gate').click()
    await showing(page, 'Switch gate off')
    const confirm = page.getByRole('button', { name: 'Confirm' })
    await tick(FIRST_IN_LINE_WAIT)
    expect(await confirm.isDisabled()).toBe(true)
    await page.getByLabel('Type gate to confirm').fill('gat')
    expect(await confirm.isDisabled()).toBe(true)
    await page.getByLabel('Type gate to confirm').fill('gate')
    expect(await confirm.isDisabled()).toBe(false)
    await confirm.click()
    await until(() => logged(dataDir, 'security.confirm', { kind: 'plugin.off', target: 'gate' }))
    // The record lands before the change applies
    await until(async () => (await new StateStore(dataDir).load()).state.switches.off.includes('gate'))
    await until(async () => (await editor.locator('#banner li').allTextContents()).includes('gate: off'))
  })
})

describe('the identities list', () => {
  const sdk = path.join(import.meta.dirname, '..', '..', 'sdk', 'index.ts').split(path.sep).join('/')
  // asker hands its context to the test, which calls callee on behalf of a field. callee asks the human for read on
  // inbox for the pair of the call it got, asker and that field
  const asker = `import { definePlugin } from '${sdk}'
export default definePlugin({ start(ctx) { ;(globalThis as Record<string, unknown>).ctx = ctx } })
`
  const callee = `import { definePlugin } from '${sdk}'
export default definePlugin({
  start(ctx) {
    ctx.provide('ask', call => call.ctx.call('core', 'identityAsk', { capabilities: [{ type: 'luoshu.read', paths: ['inbox/**'] }] }))
  },
})
`
  const built = async (code: string) => {
    const source = await temp()
    await writeFolder(source, { 'src/worker.ts': code })
    const [one] = await buildPlugin(source, { entries: { 'worker.js': 'src/worker.ts' }, workers: ['worker.js'], write: false })
    return one!.text
  }
  const askFor = (worker: PageWorker, field: string) => worker.evaluate(field => (globalThis as unknown as {
    ctx: { call(target: string, action: string, args: unknown, options: object): Promise<unknown> }
  }).ctx.call('callee', 'ask', {}, { onBehalf: field }), field)

  it('lists each pair the human gave items by its field in quotes under its root plugin in a face that wraps, revoking one at once', async () => {
    const calls = [{ type: 'plugin.call' as const, targets: ['callee'] }]
    const dataDir = await data({
      workers: {
        asker: { code: await built(asker), manifest: { requires: ['callee'], capabilities: calls }, entry: { granted: calls } },
        callee: { code: await built(callee), manifest: { provides: { actions: { ask: {} } } } },
      },
    })
    const app = await start(dataDir, await install())
    const editor = await editorPage(app)
    await until(() => logged(dataDir, 'plugin.started', { plugin: 'asker' }))
    const workers = await workersPage(app, 'asker')
    await until(() => workers.workers().length === 1)
    const worker = workers.workers()[0] as PageWorker
    const prefix = 'https://claude.ai/oauth/'
    const long = `${prefix}${'x'.repeat(255 - prefix.length)}-7`
    const fields = [long, 'client-1', 'cIient-1']

    // Each ask waits for the human, who confirms it in the trusted window once its delay passed
    await tick(FIRST_IN_LINE_WAIT)
    await editor.getByRole('button', { name: 'Plugins and security' }).click()
    const page = await trustedPage(app)
    for (const field of fields) {
      expect(await askFor(worker, field)).toEqual({ asked: 'waiting' })
      await until(async () => (await page.locator('section.request h1 span.label').innerText().catch(() => '')) === JSON.stringify(field), `the request label to be ${JSON.stringify(field)}`)
      expect(await page.locator('section.request h1').innerText()).toBe(`Give ${JSON.stringify(field)} under asker what it asks for through callee`)
      await tick(FIRST_IN_LINE_WAIT)
      await page.getByRole('button', { name: 'Confirm' }).click()
      await until(async () => (await page.locator('section.request').count()) === 0)
    }
    await tabTo(page, 'Identities')
    const identities = page.locator('section.identities')
    // A pair is a row of its own, its field in quotes as its name
    const pair = (field: string) => identities.locator('section.entry', { hasText: JSON.stringify(field) })
    await until(async () => (await pair('cIient-1').count()) === 1 && (await pair('cIient-1').innerText()).includes('Read the notes at "inbox/**"'))
    expect((await page.getByRole('tab', { selected: true }).innerText()).startsWith('Identities')).toBe(true)
    expect(await identities.innerText()).not.toMatch(/\bagents?\b/i)

    // One more ask stays waiting, so its heading is measured beside the rows
    expect(await askFor(worker, 'client-2')).toEqual({ asked: 'waiting' })
    await until(async () => (await page.locator('section.request h1 span.label').innerText().catch(() => '')) === '"client-2"')
    const measured = await page.evaluate(() => {
      const width = document.documentElement.clientWidth
      const lines = [...document.querySelectorAll('section.identities .entry-head'), document.querySelector('section.request h1')!]
      const all = lines.map(line => {
        const drawn = line.querySelector('.label')!
        const text = drawn.firstChild!
        // The box of the field's last two characters
        const end = document.createRange()
        end.setStart(text, text.textContent!.length - 2)
        end.setEnd(text, text.textContent!.length)
        const style = getComputedStyle(drawn)
        return { label: drawn.textContent, font: style.fontFamily, wrap: style.overflowWrap, fits: line.scrollWidth <= line.clientWidth, right: Math.ceil(end.getBoundingClientRect().right) }
      })
      // The face the field is drawn in: every character as wide as every other, so the system had a fixed-width one
      const span = document.querySelector('section.identities .label')!
      const pen = document.createElement('canvas').getContext('2d')!
      pen.font = `${getComputedStyle(span).fontSize} ${getComputedStyle(span).fontFamily}`
      const widths = Object.fromEntries(['I', 'l', '1', 'i', 'm', 'W'].map(glyph => [glyph, pen.measureText(glyph).width]))
      return { width, scroll: document.documentElement.scrollWidth, all, widths }
    })
    expect(measured.scroll).toBeLessThanOrEqual(measured.width)
    for (const drawn of measured.all) {
      expect(drawn.font).toContain('monospace')
      expect(drawn.wrap).toBe('anywhere')
      expect(drawn.fits).toBe(true)
      expect(drawn.right).toBeLessThanOrEqual(measured.width)
    }
    expect(measured.all.map(drawn => drawn.label)).toEqual([...fields.map(field => JSON.stringify(field)), '"client-2"'])
    expect(new Set(Object.values(measured.widths)).size).toBe(1)

    // Cancel and revoke turns the waiting pair away, Revoke takes a pair's items at once with no Confirm
    await tick(FIRST_IN_LINE_WAIT)
    await page.getByRole('button', { name: 'Cancel and revoke' }).click()
    await until(async () => (await pair('client-2').locator('.word').textContent()) === 'revoked')
    await tick(FIRST_IN_LINE_WAIT)
    await pair('client-1').getByRole('button', { name: 'Revoke' }).click()
    await until(async () => (await pair('client-1').locator('.word').textContent()) === 'revoked')
    expect(await page.locator('section.request').count()).toBe(0)
    expect(await pair('client-1').getByRole('button').count()).toBe(0)
    expect(await logged(dataDir, 'security.applied', { kind: 'identity.revoke', target: 'asker', field: 'client-1', by: 'narrows' })).toBe(true)
    // A revoked pair asks for nothing again in the run
    await expect(askFor(worker, 'client-1')).rejects.toThrow(/not-granted/)
  })
})

describe('a plugin’s class', () => {
  // target holds network. writer reads and can call target, so together they could send notes out: class 4, and the
  // plugin.call that brings the network in asks at its first use
  const workers = {
    target: { code: lifecycle(), manifest: { provides: { actions: { hello: {} } } }, entry: { granted: [{ type: 'net.fetch', hosts: ['example.com'] }], class: 3 } },
  } satisfies Record<string, Worker>

  it('shows on the approval and the plugin list, and the item that closes a read plus network pair asks at its first use', async () => {
    const dataDir = await data({
      workers,
      before: async dir => {
        const root = path.join(dir, 'plugins', 'writer')
        const capabilities = [{ type: 'luoshu.read', paths: ['notes/**'] }, { type: 'plugin.call', targets: ['target'] }]
        await writeFolder(root, filesFor(workerManifest('writer', { requires: ['target'], capabilities }), {
          'worker.js': lifecycle('send({ v: 1, kind: \'call\', id: 1, action: \'target.hello\', args: {} })'),
        }))
        // An approval writes no signer until plugin provenance, so this build is trusted as the human would trust one
        const store = new StateStore(dir)
        const { switches } = (await store.load()).state
        await store.writeSwitches({ ...switches, allowUnsigned: [...switches.allowUnsigned, await hashOf(root)] })
      },
    })
    const app = await start(dataDir, await install())
    const editor = await editorPage(app)
    // The grant risk classifier is a core module, on from the start
    await until(() => logged(dataDir, 'core.ready', { 'grant-risk-classifier': 'on' }))
    await tick(FIRST_IN_LINE_WAIT)
    await editor.getByRole('button', { name: 'Plugins and security' }).click()
    const page = await trustedPage(app)
    const writer = rowOf(page, 'folder:writer')
    await until(async () => (await writer.locator('.word').textContent()) === 'waiting')
    await tick(FIRST_IN_LINE_WAIT)
    // hetu raises the approval of a plugin it found, which stands at the top, so the row points to it
    await writer.getByRole('button', { name: 'Go to the request for writer', exact: true }).click()
    await showing(page, 'Class 4, Powerful: it can read notes and reach the network, so it could send notes out')
    await showing(page, 'Through the plugins it is linked to by calls it can send data to and get data from "example.com" over the network')
    await tick(FIRST_IN_LINE_WAIT)
    await page.getByRole('button', { name: 'Confirm' }).click()
    await showing(page, 'class 4')
    const notice = editor.getByRole('button', { name: 'The plugin "writer" asks to use something for the first time' })
    await notice.waitFor()
    const entry = (await new StateStore(dataDir).load()).state.plugins.writer
    expect(entry).toMatchObject({ class: 4, firstUse: [{ type: 'plugin.call', targets: ['target'] }] })
  })
})

// The roadmap's first proof end to end: a plugin's worker reaches no security or window lifecycle action
describe('a plugin', () => {
  // editor.draftsKept among them, so no plugin ends a quit's draft grace (EP-46.1)
  it('reaches no security.* or window lifecycle action, each refused not-granted and recorded', async () => {
    const actions = ['security.request', 'security.confirm', 'security.cancel', 'app.openSecurity', 'security.list', 'core.stop', 'core.restart', 'app.quit', 'app.relaunch', 'editor.draftsKept']
    const calls = actions.map((action, i) => `send({ v: 1, kind: 'call', id: ${i + 1}, action: '${action}', args: ${action === 'security.request' ? "{ change: { kind: 'plugin.off', plugin: 'gate' } }" : action.startsWith('core.') && action !== 'app.quit' && action !== 'app.relaunch' ? "{ plugin: 'reacher' }" : action === 'security.confirm' ? "{ requestId: 'r1', draw: 1 }" : action === 'security.cancel' ? "{ requestId: 'r1' }" : '{}'} })`).join('\n')
    const dataDir = await data({ workers: { reacher: { code: lifecycle(calls) } } })
    const app = await start(dataDir, await install())
    await editorPage(app)
    for (const action of actions) {
      await until(() => logged(dataDir, 'audit.call', { action, code: 'not-granted' }), `a not-granted audit.call of ${action}`)
    }
    expect(await logged(dataDir, 'security.request')).toBe(false)
    expect(await visibleWindows(app)).toEqual(['hetu://editor/'])
  })
})

// hetu ships no plugin, so the trusted window opens by itself over the editor on the startup flow every install goes
// through. With no plugin installed it has no way out and the window stays, and Quit still quits hetu
describe('the startup flow', () => {
  it('opens over the editor at start, goes a step at a time with no way out, keeps its window open and quits on Quit', async () => {
    const app = await start(await data({ startup: true }), await install())
    await editorPage(app)
    const page = await trustedPage(app)
    const guide = page.getByRole('region', { name: 'Get started with hetu' })
    // The step the list marks as current, by its title
    const step = async () => ((await guide.locator('button[aria-current=step]').textContent()) ?? '').replace(/ \(done\)$/, '')
    await until(async () => await guide.count() === 1)
    expect(await page.getByRole('tab', { selected: true }).innerText()).toBe('Get started')
    expect(await step()).toBe('Pick the notes folder')
    expect(await guide.getByRole('button', { name: 'Pick a folder' }).count()).toBe(1)
    await tick(FIRST_IN_LINE_WAIT)
    // Next is held until a folder is confirmed, its press acting on nothing
    const next = guide.getByRole('button', { name: 'Next' })
    expect(await next.getAttribute('aria-disabled')).toBe('true')
    expect(await guide.innerText()).toContain('Pick a folder and confirm it to go on')
    await next.click({ force: true })
    await next.evaluate(button => (button as HTMLElement).click())
    // The clicks on the disabled Next must change no step and a late one would show within this time, so 300 ms is given before the step is read
    await tick(300)
    expect(await step()).toBe('Pick the notes folder')
    await stubPicker(app, await temp())
    await guide.getByRole('button', { name: 'Pick a folder' }).click()
    await showing(page, 'The folder you picked waits for your Confirm')
    expect(await next.getAttribute('aria-disabled')).toBe('true')
    await tick(FIRST_IN_LINE_WAIT)
    await page.getByRole('button', { name: 'Confirm' }).click()
    await until(async () => await next.getAttribute('aria-disabled') === null)
    expect(await guide.getByRole('button', { name: 'Pick the notes folder (done)' }).count()).toBe(1)
    expect(await guide.innerText()).not.toContain('to go on')
    await next.click()
    await until(async () => (await step()) === 'Install your first plugin')
    expect(await guide.getByLabel('or from a GitHub link, a suggestion to edit or replace').inputValue()).toBe('https://github.com/QianChenTT/hetu-plugins')
    await guide.getByRole('button', { name: 'Back' }).click()
    await until(async () => (await step()) === 'Pick the notes folder')
    expect(await guide.getByRole('button', { name: 'Go to Plugins' }).count()).toBe(0)
    const titles = ['Pick the notes folder', 'Install your first plugin', 'Approve it', 'What a grant is']
    await guide.getByRole('button', { name: 'Next' }).click()
    await until(async () => (await step()) === titles[1])
    // With no plugin installed Next is held on the second step, so the later steps are picked by their names
    expect(await next.getAttribute('aria-disabled')).toBe('true')
    expect(await guide.innerText()).toContain('Install a plugin to go on')
    for (const title of titles.slice(2)) {
      await guide.getByRole('list', { name: 'Steps' }).getByRole('button', { name: title }).click()
      await until(async () => (await step()) === title, `the step to be ${title}`)
    }
    // The last step is held too, with what is left to do
    expect(await next.getAttribute('aria-disabled')).toBe('true')
    expect(await guide.innerText()).toContain('Install a plugin to finish')
    expect(await guide.getByRole('button', { name: 'Done', exact: true }).count()).toBe(0)
    expect(await guide.getByRole('button', { name: 'Go to Plugins' }).count()).toBe(0)
    // Closing the window does nothing while the flow is due
    await app.evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) if (window.webContents.getURL() === 'hetu://trusted/') window.close()
    })
    // Closing the window does nothing while the flow is due and a late close would show within this time, so 500 ms is given before the visible windows are read
    await tick(500)
    expect((await visibleWindows(app)).sort()).toEqual(['hetu://editor/', 'hetu://trusted/'])
    const done = exited(app)
    await page.getByRole('button', { name: 'Quit', exact: true }).click()
    expect(await done).toBe(0)
  })

  it('goes to a step by its name and stays on Install after an install, its Confirm still waiting out the delay', async () => {
    const dataDir = await data({ startup: true })
    const zip = path.join(await temp(), 'greeter.zip')
    const files = filesFor(workerManifest('greeter', { name: 'Greeter', capabilities: [{ type: 'luoshu.read', paths: ['notes/**'] }] }), { 'worker.js': lifecycle() })
    await writeFile(zip, makeZip(Object.entries(files).map(([name, text]) => ({ name, data: text }))))
    const app = await start(dataDir, await install())
    await stubPicker(app, zip)
    await editorPage(app)
    const page = await trustedPage(app)
    const guide = page.getByRole('region', { name: 'Get started with hetu' })
    // The step the list marks as current, by its title
    const step = async () => ((await guide.locator('button[aria-current=step]').textContent()) ?? '').replace(/ \(done\)$/, '')
    const heading = () => step()
    const steps = guide.getByRole('list', { name: 'Steps' })
    await until(async () => await guide.count() === 1)
    await tick(FIRST_IN_LINE_WAIT)
    await steps.getByRole('button', { name: 'Install your first plugin' }).click()
    await until(async () => (await heading()) === 'Install your first plugin')
    expect(await steps.getByRole('button', { name: 'Install your first plugin' }).getAttribute('aria-current')).toBe('step')
    await guide.getByRole('button', { name: 'Install from a zip' }).click()
    await showing(page, '"Greeter" (greeter), version 1.0.0')
    await tick(FIRST_IN_LINE_WAIT)
    await page.locator('section.installing').getByRole('button', { name: 'Install', exact: true }).click()
    await showing(page, 'Class 1, Reader')
    const confirm = page.getByRole('button', { name: 'Confirm' })
    // A step picked while the Confirm is new arms nothing early
    await steps.getByRole('button', { name: 'Approve it' }).click()
    await until(async () => (await heading()) === 'Approve it')
    // One line says where the plugin installed is approved, with no Approve of its own
    expect(await guide.locator('.guide-step p').first().innerText()).toBe('Approve what you installed in its Confirm at the top of this window, or with Approve in the Plugins tab for a plugin copied in by hand')
    expect(await guide.getByRole('button', { name: 'Approve', exact: true }).count()).toBe(0)
    expect(await confirm.isDisabled()).toBe(true)
    await steps.getByRole('button', { name: 'Install your first plugin' }).click()
    await tick(FIRST_IN_LINE_WAIT)
    await confirm.click()
    await until(() => logged(dataDir, 'plugin.started', { plugin: 'greeter' }))
    await showing(page, '1 plugin in the plugin folder')
    expect(await heading()).toBe('Install your first plugin')
    expect(await steps.getByRole('button', { name: 'Approve it (done)' }).count()).toBe(1)
    // A plugin installed ends the flow: the guide stays where it was, now with a way out, and shows again from its tab
    await guide.getByRole('button', { name: 'Go to Plugins' }).click()
    await until(async () => await guide.count() === 0)
    expect((await page.getByRole('tab', { selected: true }).innerText()).startsWith('Plugins')).toBe(true)
    await page.getByRole('tab', { name: 'Get started', exact: true }).click()
    await until(async () => await guide.count() === 1)
  })
})

// The Install button wired to main: main's own dialog picks the zip, main stages it, the page names it by its handle
describe('the Install button', () => {
  it('installs a plugin zip picked in main’s dialog through one Confirm, which stores the class shown and starts it', async () => {
    const dataDir = await data()
    const zip = path.join(await temp(), 'greeter.zip')
    const files = filesFor(workerManifest('greeter', { name: 'Greeter', capabilities: [{ type: 'luoshu.read', paths: ['notes/**'] }] }), { 'worker.js': lifecycle() })
    await writeFile(zip, makeZip(Object.entries(files).map(([name, text]) => ({ name, data: text }))))
    const app = await start(dataDir, await install())
    await stubPicker(app, zip)
    const editor = await editorPage(app)
    await until(() => logged(dataDir, 'core.ready'))
    await tick(FIRST_IN_LINE_WAIT)
    await editor.getByRole('button', { name: 'Plugins and security' }).click()
    const page = await trustedPage(app)
    await tick(FIRST_IN_LINE_WAIT)
    // Cancel drops the staging main made
    await openInstall(page)
    await page.getByRole('button', { name: 'Install from a zip' }).first().click()
    await showing(page, '"Greeter" (greeter), version 1.0.0')
    await page.locator('section.installing').getByRole('button', { name: 'Cancel' }).click()
    await until(async () => !(await text(page)).includes('"Greeter" (greeter)'))
    await until(async () => (await readdir(path.join(dataDir, 'staging', 'installs'))).length === 0)
    await tick(FIRST_IN_LINE_WAIT)
    await page.getByRole('button', { name: 'Install from a zip' }).first().click()
    await showing(page, '"Greeter" (greeter), version 1.0.0')
    await showing(page, `From the zip "${zip}"`)
    expect(await text(page)).toContain('Read the notes at "notes/**"')
    await tick(FIRST_IN_LINE_WAIT)
    await page.getByRole('button', { name: 'Install', exact: true }).click()
    await showing(page, 'Class 1, Reader')
    await tick(FIRST_IN_LINE_WAIT)
    await page.getByRole('button', { name: 'Confirm' }).click()
    await until(() => logged(dataDir, 'plugin.started', { plugin: 'greeter' }))
    const { state } = await new StateStore(dataDir).load()
    expect(state.plugins.greeter).toMatchObject({ class: 1, signer: null, granted: [{ type: 'luoshu.read', paths: ['notes/**'] }] })
    expect(state.switches.allowUnsigned).toContain(await hashOf(path.join(dataDir, 'plugins', 'greeter')))
    expect(await readdir(path.join(dataDir, 'staging', 'installs'))).toEqual([])
  })
})

// A real picker needs a person at the screen, so this one stands in for it: the first stays open until the quit started
// and then names a folder nobody picked, any later one shows its window as a real sheet does
describe('the trusted window and its pickers during a quit', () => {
  it('opens no picker, shows no window and asks for no folder while a quit waits for the editor (EP-23.21)', async () => {
    const dataDir = await data()
    const folder = await temp()
    const app = await start(dataDir, await install())
    const editor = await editorPage(app)
    await openTrusted(editor)
    const page = await trustedPage(app)
    await until(() => logged(dataDir, 'core.ready'))
    await app.evaluate(({ app, BrowserWindow, dialog }, folder) => {
      const shared = globalThis as unknown as { seen: { pickers: number, focused: number, opened: number } }
      shared.seen = { pickers: 0, focused: 0, opened: 0 }
      const at = (url: string) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === url)!
      // The editor's word that its drafts are kept never arrives, so the quit waits its whole grace
      const ipc = at('hetu://editor/').webContents.ipc
      const emit = ipc.emit.bind(ipc)
      ipc.emit = (channel, ...rest) => (rest[1] as { action?: string } | undefined)?.action === 'editor.draftsKept' || emit(channel, ...rest)
      const trusted = at('hetu://trusted/')
      const focus = trusted.focus.bind(trusted)
      trusted.focus = () => {
        shared.seen.focused++
        focus()
      }
      app.on('browser-window-created', () => { shared.seen.opened++ })
      dialog.showOpenDialog = (async (parent: InstanceType<typeof BrowserWindow>) => {
        if (++shared.seen.pickers === 1) await new Promise<void>(resolve => app.once('before-quit', () => resolve()))
        else parent.showInactive()
        return { canceled: false, filePaths: [folder] }
      }) as unknown as typeof dialog.showOpenDialog
    }, folder)
    const seen = () => app.evaluate(() => (globalThis as unknown as { seen: { pickers: number, focused: number, opened: number } }).seen)
    const open = ask(page, 'app.pickFolder')
    await until(async () => (await seen()).pickers === 1)
    const done = exited(app)
    await app.evaluate(({ app }) => { setImmediate(() => app.quit()) })
    await until(async () => (await visibleWindows(app)).length === 0)

    const answers = { open: await open, folder: await ask(page, 'app.pickFolder'), zip: await ask(page, 'app.stagePicked', { source: 'zip' }), security: await ask(editor, 'app.openSecurity') }
    const { requests } = (await ask(page, 'security.list')).result as { requests: unknown[] }
    const visible = await visibleWindows(app)
    expect({ ...await seen(), visible, requests, answers }).toMatchObject({
      pickers: 1, focused: 0, opened: 0, visible: [], requests: [],
      answers: { open: { ok: true, result: null }, folder: { ok: true, result: null }, zip: { ok: true, result: null }, security: { ok: true, result: null } },
    })
    expect(await done).toBe(0)
    expect((await new StateStore(dataDir).load()).state.luoshu ?? null).toBeNull()
  })
})

// A control the human is on stays the same one through every change
describe('the trusted page across a redraw', () => {
  it('keeps a link being typed in the same field with its caret when an event redraws the page, beside a status line read aloud', async () => {
    const app = await start(await data(), await install())
    const editor = await editorPage(app)
    await tick(FIRST_IN_LINE_WAIT)
    await editor.getByRole('button', { name: 'Plugins and security' }).click()
    const page = await trustedPage(app)
    await openInstall(page)
    const field = page.locator('.plugins input[data-key="link:list"]')
    await until(async () => await field.count() === 1)
    await field.fill('https://github.com/someone/plu')
    await field.evaluate(input => {
      (input as HTMLInputElement).setSelectionRange(8, 8)
      ;(input as unknown as { drawnBefore: boolean }).drawnBefore = true
    })
    // A request from the editor makes the core tell every window, so the trusted page reads its list and draws again
    await ask(editor, 'security.request', { change: { kind: 'limit.set', constant: 'readyMs', value: 20000, plugin: null } })
    await showing(page, 'Set the limit Time to start (ms) to 20000 for every plugin')
    expect(await page.evaluate(() => {
      const active = document.activeElement as HTMLInputElement & { drawnBefore?: boolean }
      return { key: active.dataset.key, drawnBefore: active.drawnBefore === true, value: active.value, start: active.selectionStart }
    })).toEqual({ key: 'link:list', drawnBefore: true, value: 'https://github.com/someone/plu', start: 8 })
    expect(await page.getByRole('status').count()).toBe(1)
  })
})
