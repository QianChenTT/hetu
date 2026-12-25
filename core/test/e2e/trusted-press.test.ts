import path from 'node:path'
import type { CDPSession, ElectronApplication, Locator, Page } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import { FIRST_IN_LINE_MS, INPUT_DELAY_MS } from '../../api/trusted.ts'
import { defaultSwitches, StateStore } from '../../backend/boot/state.ts'
import { ask, openTrusted, type Reply } from '../drive.ts'
import { filesFor, workerManifest, writeFolder } from '../plugins-manager-fakes.ts'
import { FIRST_IN_LINE_WAIT, WINDOW_PAINTED } from '../waits.ts'
import { markConfirm, marksOf } from './confirm-marks.ts'
import { drawNow, hearDraws } from './draw-number.ts'
import { cleanup, editorPage, launch, logged, pageAt, records, setUp, temp, tick, until, visibleWindows, QUIET } from './helpers.ts'

// Main refuses an early press by itself, in the built app, on a slow page and with main stuck, the page's grey working or
// not (EP-88). What a press is and how each Confirm is judged by it is runtime-trusted.test.ts and join.test.ts

afterEach(cleanup)

// A Confirm's arguments. draw is the page's number of its drawing
const confirming = (requestId: string, draw: number) => ({ requestId, draw })

const button = (page: Page, name: string) => page.locator('section.request').getByRole('button', { name, exact: true })
const pending = async (editor: Page) => ((await ask(editor, 'core.status')).result as { pending: { id: string }[] }).pending.map(one => one.id)

async function held(editor: Page, value: number): Promise<string> {
  const reply = await ask(editor, 'security.request', { change: { kind: 'limit.set', constant: 'readyMs', value, plugin: null } })
  expect(reply.ok).toBe(true)
  return (reply.result as { held: string }).held
}

async function started(prepare: (dataDir: string) => Promise<void> = async () => {}): Promise<{ dataDir: string, app: ElectronApplication, editor: Page }> {
  const dataDir = await temp()
  await new StateStore(dataDir).writeSwitches(defaultSwitches())
  await setUp(dataDir)
  await prepare(dataDir)
  const app = await launch(dataDir, { HETU_INSTALL_DIR: await temp(), HETU_NO_RELAUNCH: '1' })
  const editor = await editorPage(app)
  await hearDraws(app)
  return { dataDir, app, editor }
}

async function opened(app: ElectronApplication, editor: Page): Promise<Page> {
  await openTrusted(editor)
  const page = await pageAt(app, 'hetu://trusted/')
  await until(async () => (await visibleWindows(app)).includes('hetu://trusted/'))
  return page
}

// The strip at the page's top is a place where a press does nothing on the page
async function middleOf(target: Locator): Promise<{ x: number, y: number }> {
  const box = (await target.boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

// A press and its release at a point of the page, main hearing both, neither waiting for the other's answer
const clickAt = (cdp: CDPSession, at: { x: number, y: number }) => Promise.all((['mousePressed', 'mouseReleased'] as const).map(type =>
  cdp.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 })))

// When main heard each press of the mouse in the trusted window and its release, by the wall clock
const watchMouse = (app: ElectronApplication) => app.evaluate(({ BrowserWindow }) => {
  const heard: { type: string, at: number }[] = (globalThis as unknown as { hetuMouse: object[] }).hetuMouse = []
  const window = BrowserWindow.getAllWindows().find(each => each.webContents.getURL() === 'hetu://trusted/')!
  window.webContents.on('before-mouse-event', (_event, mouse) => {
    if (mouse.type === 'mouseDown' || mouse.type === 'mouseUp') heard.push({ type: mouse.type, at: Date.now() })
  })
})
const mouseHeard = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { hetuMouse: { type: string, at: number }[] }).hetuMouse)

describe('a slow page', () => {
  // By main's own clock the request had been first in line for over a second before its Confirm was on the screen, so a
  // click aimed at what stood there before was good for it
  it('gets no Confirm for a press as its first frame comes, however long ago the request came, then one once it was seen', async () => {
    const { dataDir, app, editor } = await started()
    const page = await opened(app, editor)
    await tick(FIRST_IN_LINE_WAIT)
    await watchMouse(app)
    const strip = await middleOf(page.locator('header'))
    const cdp = await page.context().newCDPSession(page)
    // The heading of the request takes longer to make than the whole second, on any machine. The CPU itself is not slowed,
    // since that slows the press too and it would come after the second
    await page.evaluate(ms => {
      const real = document.createElement.bind(document)
      let slow = true
      document.createElement = ((tag: string, options?: ElementCreationOptions) => {
        const end = performance.now() + (slow && tag === 'h1' ? ms : 0)
        if (tag === 'h1') slow = false
        while (performance.now() < end);
        return real(tag, options)
      }) as typeof document.createElement
      const marks: { frame?: number } = (window as unknown as { marks: object }).marks = {}
      const look = () => {
        if (document.querySelector('section.request .decide') !== null) marks.frame = Date.now()
        else requestAnimationFrame(look)
      }
      requestAnimationFrame(look)
    }, FIRST_IN_LINE_MS + 300)
    const raised = Date.now()
    const id = await held(editor, 20000)
    await page.waitForFunction(() => (window as unknown as { marks: { frame?: number } }).marks.frame !== undefined, undefined, { polling: 'raf', timeout: WINDOW_PAINTED })
    await clickAt(cdp, strip)
    const reply = await ask(page, 'security.confirm', confirming(id, await drawNow(app)))
    const frame = await page.evaluate(() => (window as unknown as { marks: { frame: number } }).marks.frame)
    const down = (await mouseHeard(app)).find(one => one.type === 'mouseDown')!
    console.log(`the request came ${down.at - raised} ms and its first frame ${down.at - frame} ms before the press`)
    expect(down.at - raised).toBeGreaterThan(FIRST_IN_LINE_MS)
    if (down.at - frame >= FIRST_IN_LINE_MS) throw new Error(`a harness miss: the press came ${down.at - frame} ms after the first frame`)
    expect(reply.refusal?.code).toBe('throttled')
    expect(await pending(editor)).toEqual([id])
    expect(await logged(dataDir, 'security.confirm')).toBe(false)

    await until(async () => await button(page, 'Confirm').isEnabled(), WINDOW_PAINTED, 'Confirm live')
    await button(page, 'Confirm').click()
    await until(() => logged(dataDir, 'security.applied', { kind: 'limit.set', by: 'confirm' }))
  })
})

// The window shows or gains focus, then main is stuck and a click sent 40 ms after waits in line until main gets to it,
// later than the whole input delay by the clock
describe('a click 40 ms after the window showed or gained focus, main stuck for 400 ms', () => {
  const STUCK_MS = 400
  const CLICK_AFTER_MS = 40

  it.each([
    ['focus', 'the page’s grey working'], ['show', 'the page’s grey working'], ['focus', 'the page’s grey broken'], ['show', 'the page’s grey broken'],
  ] as const)('confirms nothing after %s, %s', async (event, grey) => {
    const { dataDir, app, editor } = await started()
    const page = await opened(app, editor)
    const id = await held(editor, 20000)
    await until(async () => await button(page, 'Confirm').isEnabled(), WINDOW_PAINTED, 'Confirm live')
    await tick(FIRST_IN_LINE_WAIT)
    await watchMouse(app)
    const broken = grey === 'the page’s grey broken'
    // What the page did with the click. Its listener that holds a greyed control back comes first on the window, so one on
    // the document hears only a click the page let through. With the grey broken the Confirm goes out as the mouse is let
    // go, whatever the page shows
    await page.evaluate(([broken, args]) => {
      const marks = { focus: 0, through: false, up: 0, replies: [] as unknown[] }
      Object.assign(window, { marks })
      const bridge = (window as unknown as { hetu: { send(m: unknown): void, listen(f: (m: unknown) => void): void } }).hetu
      const call = 9_200_001
      bridge.listen(message => {
        const one = message as { kind?: string, id?: number }
        if (one.kind === 'reply' && one.id === call) marks.replies.push(message)
      })
      document.addEventListener('click', () => { marks.through = true }, true)
      window.addEventListener('pointerup', () => {
        marks.up = Date.now()
        if (broken) bridge.send({ v: 1, kind: 'call', id: call, action: 'security.confirm', args })
      }, true)
    }, [broken, confirming(id, await drawNow(app))] as const)
    // Broken, the click falls beside every control, so the page itself sends nothing
    const at = await middleOf(broken ? page.locator('header') : button(page, 'Confirm'))
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at })

    // The page hears of its focus, then main does, as the system tells both. Main is stuck 20 ms on
    await page.evaluate(() => {
      (window as unknown as { marks: { focus: number } }).marks.focus = Date.now()
      window.dispatchEvent(new Event('focus'))
    })
    const emitted = await app.evaluate(({ BrowserWindow }, [event, ms]) => {
      const window = BrowserWindow.getAllWindows().find(each => each.webContents.getURL() === 'hetu://trusted/')!
      const at = Date.now()
      window.emit(event)
      // 20 ms lets what the event sends the page go out first, and the click sent 40 ms after still finds main stuck
      setTimeout(() => {
        const end = performance.now() + ms
        while (performance.now() < end);
      }, 20)
      return at
    }, [event, STUCK_MS] as const)
    await tick(Math.max(0, emitted + CLICK_AFTER_MS - Date.now()))
    const sent = Date.now()
    await clickAt(cdp, at)
    await until(async () => await page.evaluate(() => (window as unknown as { marks: { up: number } }).marks.up) > 0, 'the mouse let go on the page')
    // A Confirm that counted would be logged within this time, so 500 ms is given before the log is read
    await tick(500)

    const mouse = await mouseHeard(app)
    const marks = await page.evaluate(() => (window as unknown as { marks: { focus: number, through: boolean, up: number, replies: Reply[] } }).marks)
    const confirmed = await logged(dataDir, 'security.confirm')
    console.log(`${event}, ${grey}: the click was sent ${sent - emitted} ms after, main heard it ${mouse[0]?.at === undefined ? 'never' : `${mouse[0].at - emitted} ms after`} and the page ${marks.up - marks.focus} ms after its focus. `
      + `The page's own grey ${broken ? 'was not asked' : marks.through ? 'LET THE CLICK THROUGH' : 'held the click back'}. Main ${confirmed ? 'COUNTED THE CONFIRM' : 'counted none'}`)
    // What the test is about: sent inside the delay and read past it
    expect(mouse.map(one => one.type)).toEqual(['mouseDown', 'mouseUp'])
    if (sent - emitted >= INPUT_DELAY_MS || mouse[0]!.at - emitted < INPUT_DELAY_MS) throw new Error('a harness miss: the click was not sent inside the delay and heard past it')
    if (broken) expect(marks.replies).toMatchObject([{ refusal: { code: 'throttled' } }])
    expect(confirmed).toBe(false)
    expect(await pending(editor)).toEqual([id])

    // Seen again for long enough, the same click counts
    await until(async () => await button(page, 'Confirm').isEnabled(), WINDOW_PAINTED, 'Confirm live again')
    if (broken) await clickAt(cdp, at)
    else await button(page, 'Confirm').click()
    await until(() => logged(dataDir, 'security.applied', { kind: 'limit.set', by: 'confirm' }))
  })
})

// With the view off a window's own ask applies with no Confirm, so the request is the core's, for a plugin found with no
// approval
describe('the security view switched off', () => {
  it('leaves a Confirm grey for the whole second, then one click on it counts', async () => {
    const { dataDir, app, editor } = await started(async dataDir => {
      await new StateStore(dataDir).writeSwitches({ ...defaultSwitches(), off: ['security-view'] })
      await writeFolder(path.join(dataDir, 'plugins', 'found'), filesFor(workerManifest('found', { capabilities: [] }), { 'worker.js': QUIET }))
    })
    await until(async () => (await pending(editor)).length === 1, WINDOW_PAINTED, 'the approval waiting')
    await app.context().addInitScript(markConfirm)
    const page = await opened(app, editor)
    await until(async () => (await marksOf(page)).enabled !== undefined, WINDOW_PAINTED, 'Confirm live')
    const marks = await marksOf(page)
    expect(marks.enabled! - marks.shown!).toBeGreaterThanOrEqual(FIRST_IN_LINE_MS)
    expect(await logged(dataDir, 'security.confirm')).toBe(false)

    await button(page, 'Confirm').click()
    await until(() => logged(dataDir, 'security.applied', { kind: 'plugin.approve', target: 'found', by: 'confirm' }))
    expect(await pending(editor)).toEqual([])
    const confirms = (await records(dataDir)).filter(record => record.event === 'security.confirm')
    expect(confirms).toMatchObject([{ kind: 'plugin.approve', target: 'found', by: 'confirm' }])
  })
})
