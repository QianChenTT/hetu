import type { ChildProcess } from 'node:child_process'
import type { Page } from 'playwright'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { DRIVEN_SHORT } from '../waits.ts'
import { assertModelled, benchPage, benchSuite, closeBenchPages, hasPlugins, startBench } from './bench-page.ts'

// The bench's windows in a grid, pressed and typed at as a person does: what goes, where focus is after and what the page keeps

type Bench = { benchDone?: boolean, benchDoor?: string | null, benchCalls: string[], benchCall(plugin: string, verb: string, args: object): void }

let server: ChildProcess | null = null
let base = ''
let page: Page

beforeAll(async () => {
  if (!hasPlugins) return
  const started = await startBench()
  server = started.server
  base = `http://127.0.0.1:${started.port}/editor.html`
  page = await benchPage()
})

afterEach(async () => assertModelled(page, page.url()))

afterAll(async () => {
  server?.kill()
  await closeBenchPages()
})

const settled = () => page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))

async function open(state: string, more = '', size = { width: 1280, height: 800 }): Promise<void> {
  await page.setViewportSize(size)
  await page.goto(`${base}?state=${state}${more}`)
  await page.waitForFunction(() => (window as unknown as { benchDone?: boolean }).benchDone === true, undefined, { timeout: DRIVEN_SHORT })
  await settled()
}

const windows = () => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-grid-window]')].map(each => each.dataset.gridWindow))
// What holds focus: a tab, a window, the note, or the page's body
const focus = () => page.evaluate(() => {
  const active = document.activeElement as HTMLElement
  return active.dataset.gridTab !== undefined ? `tab ${active.dataset.gridTab}` : active.dataset.gridWindow !== undefined ? `window ${active.dataset.gridWindow}` : active.closest('.editor') !== null ? 'note' : active.localName
})
const away = (view: string) => page.locator(`[data-grid-window="${view}"] .grid-away`)
// The note's lines, an empty one too
const noteText = () => page.evaluate(() => [...document.querySelectorAll('.editor:not([hidden]) .cm-line')].map(line => line.textContent).join('\n'))
const instanceOf = (view: string) => page.evaluate(view => document.querySelector<HTMLElement>(`[data-grid-window="${view}"] .grid-body`)?.dataset.of, view)
const plain = () => page.evaluate(() => document.querySelector('#base > .hetu-plain') !== null)
const FILES = 'file-explorer/files'
const LINKS = 'links/links'
const FOOTNOTES = 'footnotes/footnotes'

describe.skipIf(!hasPlugins)(benchSuite('the grid on the bench'), () => {
  it('puts a view away by a press, focus staying in the window it was in', async () => {
    await open('grid-split')
    await page.locator(`[data-grid-window="${FILES}"]`).focus()
    await page.locator(`[data-grid-window="${LINKS}"]`).hover({ position: { x: 5, y: 5 } })
    await away(LINKS).click()
    expect(await windows()).toEqual([FILES, 'editor', FOOTNOTES])
    expect(await focus()).toBe(`window ${FILES}`)
  })

  it('puts one view away by an Enter held down, focus going to the note and nothing typed in it', async () => {
    await open('grid-split')
    const text = await noteText()
    await away(LINKS).focus()
    // Playwright sends each further down of a key held as a repeat
    for (let i = 0; i < 6; i++) await page.keyboard.down('Enter')
    expect(await windows()).toEqual([FILES, 'editor', FOOTNOTES])
    expect(await focus()).toBe('note')
    expect(await noteText()).toBe(text)
    await page.keyboard.up('Enter')
    await page.keyboard.press('x')
    expect(await noteText()).not.toBe(text)
  })

  it('gives focus to the tab left when the one that held it is put away or closed by its plugin, and never to the page', async () => {
    await open('grid-crowded')
    const tab = (view: string) => page.locator(`[data-grid-tab="${view}"]`)
    await tab(FILES).focus()
    await page.keyboard.press('ArrowRight')
    expect(await focus()).toBe('tab hidden-marks/settings')
    await page.keyboard.press('Home')
    expect(await focus()).toBe(`tab ${FILES}`)
    await page.evaluate(instance => (window as unknown as Bench).benchCall('file-explorer', 'view.close', { instance }), await instanceOf(FILES))
    await expect.poll(windows).not.toContain(FILES)
    expect(await focus()).toBe('window hidden-marks/settings')
  })

  it('gives focus to the note when the plugin closes the window that holds it', async () => {
    await open('grid-split')
    await page.locator(`[data-grid-window="${FOOTNOTES}"]`).focus()
    await page.evaluate(instance => (window as unknown as Bench).benchCall('footnotes', 'view.close', { instance }), await instanceOf(FOOTNOTES))
    await expect.poll(windows).not.toContain(FOOTNOTES)
    expect(await focus()).toBe('note')
  })

  // A head drawn anew takes its old elements with it, and focus on one of them with it
  const closes = async (plugin: string, instance: string) => page.evaluate(([plugin, instance]) => (window as unknown as Bench).benchCall(plugin!, 'view.close', { instance }), [plugin, instance])
  const MARKS = 'hidden-marks/settings'

  const tabs = () => page.locator('[data-grid-tab]').count()
  // Picked, the other view of the Files window stands where Files stands, so it has that window alone once Files is closed.
  // Answers the instance Files had
  const pickMarks = async () => {
    await open('grid-crowded')
    const files = await instanceOf(FILES)
    await page.locator(`[data-grid-tab="${FILES}"]`).focus()
    await page.keyboard.press('ArrowRight')
    expect(await focus()).toBe(`tab ${MARKS}`)
    return files!
  }

  it('keeps focus on a tab’s view when the head beside it goes, as the plugin of the other tab closes its view', async () => {
    await closes('file-explorer', await pickMarks())
    await expect.poll(tabs).toBe(0)
    expect(await focus()).toBe(`window ${MARKS}`)
  })

  it('keeps focus on a view when another joins its window while its control holds it', async () => {
    await closes('file-explorer', await pickMarks())
    await expect.poll(tabs).toBe(0)
    await away(MARKS).focus()
    await page.evaluate(() => (window as unknown as Bench).benchCall('file-explorer', 'view.open', { view: 'files' }))
    await expect.poll(tabs).toBe(2)
    expect(await focus()).toBe(`tab ${MARKS}`)
    // And the keys go on from there
    await page.keyboard.press('Home')
    expect(await focus()).toBe(`tab ${FILES}`)
  })

  it('keeps focus on a view whose head takes two rows as the app window narrows', async () => {
    await open('grid-split', '', { width: 940, height: 800 })
    await away(FILES).focus()
    await page.setViewportSize({ width: 900, height: 800 })
    await expect.poll(() => page.locator(`[data-grid-window="${FILES}"] .grid-rows`).count()).toBe(1)
    await expect.poll(focus).toBe(`window ${FILES}`)
    await page.keyboard.press('Tab')
    expect(await page.evaluate(() => document.activeElement?.className)).toBe('grid-away')
  })

  it('opens a view by its shortcut with focus in its input, lifted, and gives back what it covered at Escape', async () => {
    await open('grid-shortcut')
    expect(await windows()).toEqual([FILES, 'editor'])
    const before = await page.locator(`[data-grid-window="${FILES}"]`).boundingBox()
    await page.locator('.editor:not([hidden]) .cm-content').click()
    await page.keyboard.press('ControlOrMeta+p')
    expect(await windows()).toEqual(['search/search', 'editor'])
    expect(await page.evaluate(() => document.activeElement?.className)).toMatch(/hetu-shortcut-input.*hetu-shortcut-focus|hetu-shortcut-focus.*hetu-shortcut-input/)
    await page.keyboard.type('plan')
    expect(await page.evaluate(() => (document.activeElement as HTMLInputElement).value)).toBe('plan')
    await page.keyboard.press('Escape')
    expect(await windows()).toEqual([FILES, 'editor'])
    expect(await page.locator(`[data-grid-window="${FILES}"]`).boundingBox()).toEqual(before)
    expect(await focus()).toBe('note')
  })

  it('lays the notes\' tabs in the head of the note\'s window, which a press picks and closes', async () => {
    await open('grid-split')
    const strip = (await page.locator('.grid-tabs').boundingBox())!
    const tab = (at: number) => page.locator('.hetu-title').nth(at)
    const box = (await tab(1).boundingBox())!
    expect(box.x).toBeGreaterThan(strip.x)
    expect(box.x + box.width).toBeLessThanOrEqual(strip.x + strip.width)
    await tab(1).click({ position: { x: 10, y: 10 } })
    expect(await tab(1).getAttribute('aria-selected')).toBe('true')
    expect(await page.locator('.grid-tabs').getAttribute('role')).toBe('tablist')
    await tab(1).locator('.tab-close').click()
    await expect.poll(() => page.locator('.hetu-title').count()).toBe(1)
    expect(await focus()).toBe('note')
  })

  it('writes the arrangement at a put away and never before one', async () => {
    const writes = () => page.evaluate(() => (window as unknown as Bench).benchCalls.filter(call => call === 'storage.set arrangement').length)
    await open('grid-crowded', '', { width: 900, height: 700 })
    await page.setViewportSize({ width: 1500, height: 900 })
    await settled()
    // Past the time a write waits, as nothing says that none came
    await page.waitForTimeout(700)
    expect(await writes()).toBe(0)
    await away(FILES).focus()
    await page.keyboard.press('Enter')
    await expect.poll(writes).toBe(1)
  })

  it('offers keep and no Hide or Show in the views menu, which the columns still do', async () => {
    const buttons = async (state: string) => {
      await open(state)
      await page.locator('#views').click()
      return page.locator('.menu-views button').evaluateAll(all => all.map(each => each.getAttribute('aria-label') ?? each.textContent))
    }
    expect(await buttons('grid-fresh')).toEqual(['Keep file-explorer · Files on screen'])
    expect(await buttons('fresh')).toEqual(['Keep file-explorer · Files on screen', 'Hide'])
  })

  it.each(['text', 'twice', 'ghost', 'noteless', 'nothing', 'throws', 'body', 'text-root'])('draws the plain layout with every view and the note under a bad answer: %s', async door => {
    await open('grid-split', `&door=${door}`)
    expect(await plain()).toBe(true)
    expect(await page.locator('.hetu-surface:visible').count()).toBe(3)
    expect(await page.locator('.editor:visible').count()).toBe(1)
    // And the grid again once it answers well and something changed
    await page.evaluate(() => { (window as unknown as Bench).benchDoor = null })
    await page.setViewportSize({ width: 1270, height: 800 })
    await expect.poll(plain).toBe(false)
    expect(await windows()).toEqual([FILES, 'editor', FOOTNOTES, LINKS])
  })

  it('draws the grid for a door the bench doesn’t name, one every object has too', async () => {
    await open('grid-split', '&door=toString')
    expect(await plain()).toBe(false)
  })

  it('goes to the plain layout as an answer turns bad, focus in a head going to the note', async () => {
    await open('grid-split')
    await away(LINKS).focus()
    await page.evaluate(() => { (window as unknown as Bench).benchDoor = 'nothing' })
    await page.setViewportSize({ width: 1270, height: 800 })
    await expect.poll(plain).toBe(true)
    expect(await focus()).toBe('note')
  })
})
