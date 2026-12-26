import type { ChildProcess } from 'node:child_process'
import type { CDPSession, Page } from 'playwright'
import { afterAll, afterEach, beforeAll } from 'vitest'
import { DRIVEN_SHORT } from '../waits.ts'
import { assertModelled, benchPage, closeBenchPages, hasPlugins, startBench } from './bench-page.ts'

// The bench's windows in a grid as a look run drives them: one bench and one page for a file, and what a test reads off it

// What the bench puts on its window for a test: benchCalls are the page's calls to the core, benchHeard what each stand-in was
// told of its views
export type Bench = { benchDone?: boolean, benchDoor?: string | null, benchCalls: string[], benchHeard: string[], benchCall(plugin: string, verb: string, args: object): void }

export function gridBench() {
  let server: ChildProcess | null = null
  let base = ''
  let page: Page
  // The browser's own input, for what the mouse of a driver can't do: a touch and a release the page never heard
  let input: CDPSession | null = null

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
  const cdp = async () => (input ??= await page.context().newCDPSession(page))
  return {
    page: () => page,
    settled,
    // One finger, down, moved or lifted at this point
    touch: async (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', at?: { x: number, y: number }) => {
      await (await cdp()).send('Input.dispatchTouchEvent', { type, touchPoints: at === undefined ? [] : [at] })
    },
    // The mouse at this point with no button down, its release never heard
    released: async ({ x, y }: { x: number, y: number }) => {
      await (await cdp()).send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 })
    },
    open: async (state: string, more = '', size = { width: 1280, height: 800 }) => {
      await page.setViewportSize(size)
      await page.goto(`${base}?state=${state}${more}`)
      await page.waitForFunction(() => (window as unknown as Bench).benchDone === true, undefined, { timeout: DRIVEN_SHORT })
      await settled()
    },
    windows: () => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-grid-window]')].map(each => each.dataset.gridWindow)),
    // What holds focus: a tab, a window, a strip, a divider, the note, or the page's body
    focus: () => page.evaluate(() => {
      const active = document.activeElement as HTMLElement
      const { gridTab, gridWindow, gridDivider } = active.dataset
      const strip = active.closest<HTMLElement>('[data-grid-strip]')?.dataset.gridStrip
      if (gridTab !== undefined) return `tab ${gridTab}`
      if (gridWindow !== undefined) return `window ${gridWindow}`
      if (strip !== undefined) return `strip ${strip}`
      if (gridDivider !== undefined) return `divider ${gridDivider}`
      return active.closest('.editor') !== null ? 'note' : active.localName
    }),
    // The note's lines, an empty one too
    noteText: () => page.evaluate(() => [...document.querySelectorAll('.editor:not([hidden]) .cm-line')].map(line => line.textContent).join('\n')),
  }
}
