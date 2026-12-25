import type { ElectronApplication, Page } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import type { DrawnWord } from '../../api/actions.ts'
import { FIRST_IN_LINE_MS } from '../../api/trusted.ts'
import { defaultSwitches, StateStore } from '../../backend/boot/state.ts'
import { NO_ANSWER_MS } from '../../frontend/trusted/drawn.ts'
import { ask, openTrusted } from '../drive.ts'
import { APP_STARTED, WINDOW_PAINTED } from '../waits.ts'
import { cleanup, editorPage, launch, logged, pageAt, setUp, temp, until, visibleWindows } from './helpers.ts'

// The trusted page's word that its Confirm is drawn, main's count from it and the line that says why Confirm waits, in
// the built app (EP-88). What each count does is trusted-seen.test.ts and trusted-drawn.test.tsx

afterEach(cleanup)

type Heard = DrawnWord & { at: number }
const change = (value: number) => ({ kind: 'limit.set', constant: 'readyMs', value, plugin: null })
const button = (page: Page, name: string) => page.locator('section.request').getByRole('button', { name, exact: true })

async function started(): Promise<{ dataDir: string, app: ElectronApplication, editor: Page }> {
  const dataDir = await temp()
  await new StateStore(dataDir).writeSwitches(defaultSwitches())
  await setUp(dataDir)
  const app = await launch(dataDir, { HETU_INSTALL_DIR: await temp(), HETU_NO_RELAUNCH: '1' })
  const editor = await editorPage(app)
  // Each word as main hears it, by main's own clock
  await app.evaluate(({ app }) => {
    const words: unknown[] = (globalThis as unknown as { hetuWords: unknown[] }).hetuWords = []
    app.on('browser-window-created', (_event, window) => {
      window.webContents.ipc.on('hetu:window', (_event, message: { action?: string, args?: object }) => {
        if (message.action === 'app.drawn') words.push({ ...message.args, at: performance.now() })
      })
    })
  })
  return { dataDir, app, editor }
}

const words = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { hetuWords: Heard[] }).hetuWords)

async function held(editor: Page, value: number): Promise<string> {
  const reply = await ask(editor, 'security.request', { change: change(value) })
  expect(reply.ok).toBe(true)
  return (reply.result as { held: string }).held
}

async function opened(app: ElectronApplication, editor: Page): Promise<Page> {
  await openTrusted(editor)
  const page = await pageAt(app, 'hetu://trusted/')
  await until(async () => (await visibleWindows(app)).includes('hetu://trusted/'))
  return page
}

describe('a Confirm once main counted from its drawing', () => {
  // The slower the page the later its word, so main's second starts late and Confirm still goes live and counts
  it.each([1, 20])('goes live and counts at %d times slower, a second after main heard it was painted', async rate => {
    const { dataDir, app, editor } = await started()
    const page = await opened(app, editor)
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setCPUThrottlingRate', { rate })
    const waits: number[] = []
    for (const value of [20000, 21000, 22000, 23000, 24000]) {
      const id = await held(editor, value)
      await until(async () => await button(page, 'Confirm').isEnabled(), WINDOW_PAINTED, `Confirm live at ${rate} times slower`)
      const live = await app.evaluate(() => performance.now())
      const mine = (await words(app)).filter(word => word.request === id)
      const placed = mine.find(word => !word.painted)!
      const painted = mine.find(word => word.painted)!
      expect(painted.at).toBeGreaterThan(placed.at)
      expect(live - painted.at).toBeGreaterThanOrEqual(FIRST_IN_LINE_MS)
      waits.push(painted.at - placed.at)
      if (value === 24000) await button(page, 'Confirm').click()
      else expect((await ask(page, 'security.cancel', { requestId: id })).ok).toBe(true)
      await until(async () => await button(page, 'Confirm').count() === 0, WINDOW_PAINTED, 'the request answered')
    }
    await until(() => logged(dataDir, 'security.applied', { kind: 'limit.set', by: 'confirm' }))
    // For the record of each run: how long after the drawing was placed main heard that it is painted
    console.log(`from the draw to main hearing the word at ${rate}x: ${waits.map(ms => ms.toFixed(1)).join(', ')} ms`)
  })
})

describe('the line that says why Confirm waits', () => {
  it('comes once main never answered and goes with its answer, with Cancel live and no button moved', async () => {
    const { app, editor } = await started()
    const page = await opened(app, editor)
    const id = await held(editor, 20000)
    await until(async () => await button(page, 'Confirm').isEnabled())
    // Kept by the page itself, since nothing here reaches it while main is stuck
    await page.evaluate(() => {
      const kept: object[] = (window as unknown as { kept: object[] }).kept = []
      let last = ''
      const read = () => {
        const line = document.querySelector('.why-grey > span')!.textContent
        const at = (name: string) => {
          const one = [...document.querySelectorAll('.decide button')].find(each => each.textContent === name)!
          const { x, y, width, height } = one.getBoundingClientRect()
          return { grey: one.getAttribute('aria-disabled') === 'true', at: [x, y, width, height].join() }
        }
        const now = { line, cancel: at('Cancel'), confirm: at('Confirm') }
        if (JSON.stringify(now) !== last) kept.push(now)
        last = JSON.stringify(now)
        requestAnimationFrame(read)
      }
      read()
    })
    // The window gains focus on the page as main gets stuck for longer than the page waits
    await page.evaluate(() => { setTimeout(() => window.dispatchEvent(new Event('focus')), 200) }) // 200 ms lets the block below begin first
    await app.evaluate((_electron, ms) => {
      const end = performance.now() + ms
      while (performance.now() < end);
    }, NO_ANSWER_MS + 1500)
    await until(async () => await button(page, 'Confirm').isEnabled(), APP_STARTED, 'Confirm live again')
    // Its frame reads after the page drew it live
    await until(() => page.evaluate(() => (window as unknown as { kept: { confirm: { grey: boolean } }[] }).kept.at(-1)!.confirm.grey === false), 'the live Confirm read')
    type Kept = { line: string, cancel: { grey: boolean, at: string }, confirm: { grey: boolean, at: string } }
    const kept = await page.evaluate(() => (window as unknown as { kept: Kept[] }).kept)
    const silent = kept.filter(one => one.line.startsWith('hetu can’t tell this window is drawn'))
    expect(silent.length).toBeGreaterThan(0)
    expect(silent.every(one => !one.cancel.grey && one.confirm.grey)).toBe(true)
    expect(kept.at(-1)).toMatchObject({ line: '', confirm: { grey: false } })
    expect(new Set(kept.map(one => one.cancel.at)).size).toBe(1)
    expect(new Set(kept.map(one => one.confirm.at)).size).toBe(1)
    await button(page, 'Cancel').click()
    await until(async () => ((await ask(editor, 'core.status')).result as { pending: { id: string }[] }).pending.every(one => one.id !== id))
  })
})
