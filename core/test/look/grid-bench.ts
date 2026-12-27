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
  // Everything the grid drew, by where it stands
  const layout = () => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-grid-window], [data-grid-strip]')]
    .map(each => [each.dataset.gridWindow ?? `strip ${each.dataset.gridStrip}`, ...['left', 'top', 'width', 'height'].map(side => each.style.getPropertyValue(side))].join(' ')).sort())
  return {
    page: () => page,
    settled,
    layout,
    // Drawn the same twice over a time longer than any two frames
    still: async () => {
      for (let last = '', now = ' '; now !== last;) {
        last = now
        await page.waitForTimeout(80) // The windows move by themselves, and only standing where they stood says they are done
        now = JSON.stringify(await layout())
      }
    },
    // The next press is one of its own: one this soon after the last, or after what stood over the page went, is taken for the same
    calm: async () => {
      await page.waitForFunction(() => !('gridPress' in document.documentElement.dataset), undefined, { timeout: DRIVEN_SHORT })
    },
    // The line in the bar and whether it offers Undo
    said: () => page.evaluate(() => [document.querySelector('.grid-said')?.textContent, document.querySelector('.grid-undo') !== null]),
    // How often the arrangement was written
    writes: () => page.evaluate(() => (window as unknown as Bench).benchCalls.filter(call => call === 'storage.set arrangement').length),
    // What is dragged by the mark on the page's root, null for nothing
    dragging: () => page.evaluate(() => document.documentElement.dataset.gridDrag ?? null),
    // The view closed by its own plugin
    closeView: async (view: string) => {
      const instance = await page.evaluate(view => document.querySelector<HTMLElement>(`[data-grid-window="${view}"] .grid-body`)?.dataset.of, view)
      await page.evaluate(([plugin, instance]) => (window as unknown as Bench).benchCall(plugin!, 'view.close', { instance }), [view.split('/')[0], instance])
    },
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
    // What holds focus: a tab, a window, a strip, a divider, the queue's control or a card in it, the note, the title in the bar,
    // or the page's body
    focus: () => page.evaluate(() => {
      const active = document.activeElement as HTMLElement
      const { gridTab, gridWindow, gridDivider, gridQueue, gridQueued } = active.dataset
      const strip = active.closest<HTMLElement>('[data-grid-strip]')?.dataset.gridStrip
      if (gridTab !== undefined) return `tab ${gridTab}`
      if (gridWindow !== undefined) return `window ${gridWindow}`
      if (strip !== undefined) return `strip ${strip}`
      if (gridDivider !== undefined) return `divider ${gridDivider}`
      if (gridQueue !== undefined) return 'queue'
      if (gridQueued !== undefined) return `card ${gridQueued}`
      return active.closest('.editor') !== null ? 'note' : active.id === 'title' ? 'title' : active.localName
    }),
    // The note's lines, an empty one too
    noteText: () => page.evaluate(() => [...document.querySelectorAll('.editor:not([hidden]) .cm-line')].map(line => line.textContent).join('\n')),
  }
}
