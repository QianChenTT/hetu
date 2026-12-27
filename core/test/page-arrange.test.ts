// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Grid } from '../frontend/editor/layout/grid-page/wire.tsx'

// The editor page started whole over a core that answers nothing, with a stand-in for the grid or none, as hetu's own page
// has none. What the core key Arrange does there, by the page's own keydown and by main's word

const html = readFileSync(path.join(import.meta.dirname, '..', 'frontend', 'editor', 'index.html'), 'utf8')
const mod = /Mac/.test(navigator.userAgent) ? { metaKey: true } : { ctrlKey: true }
let stops: (() => void)[] = []

// Each start puts its listeners on the window, so they are taken off after the test
beforeEach(() => {
  const add = window.addEventListener.bind(window)
  vi.spyOn(window, 'addEventListener').mockImplementation(((type: string, listener: EventListener, options?: boolean) => {
    add(type, listener, options)
    stops.push(() => window.removeEventListener(type, listener, options))
  }) as typeof window.addEventListener)
  document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(html)![1]!
})
afterEach(() => {
  for (const stop of stops) stop()
  stops = []
  vi.restoreAllMocks()
})

async function started(grid: boolean) {
  const { start } = await import('../frontend/editor/page.ts')
  const calls: string[] = []
  const arrange = vi.fn()
  const bridge = { send: (message: unknown) => void calls.push(String((message as { action?: unknown }).action)), listen() {} }
  if (grid) start(bridge, () => ({ arrange }) as unknown as Grid)
  else start(bridge)
  calls.length = 0
  return { arrange, calls, drawn: () => document.body.innerHTML }
}

function press(key: string, more: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, code: 'Backslash', bubbles: true, cancelable: true, ...mod, ...more })
  document.body.dispatchEvent(event)
  return event
}
const fromMain = (key: unknown, source: unknown = window) =>
  window.dispatchEvent(new MessageEvent('message', { data: { hetu: 'key', key }, origin: location.origin, source: source as Window }))

describe('the core key Arrange in the editor page', () => {
  it('calls the grid once a press, by the page and by main, and not again while held', async () => {
    const { arrange } = await started(true)
    expect(press('\\').defaultPrevented).toBe(true)
    expect(press('\\', { repeat: true }).defaultPrevented).toBe(true)
    expect(arrange).toHaveBeenCalledTimes(1)
    fromMain('arrange')
    expect(arrange).toHaveBeenCalledTimes(2)
  })

  it('is taken with no grid and does nothing, so it quits, saves and says nothing', async () => {
    const { calls, drawn } = await started(false)
    const before = drawn()
    expect(press('\\').defaultPrevented).toBe(true)
    fromMain('arrange')
    await new Promise(resolve => setTimeout(resolve, 20)) // Nothing says that no call came, and one the key made would be sent within a turn or two
    expect(calls).toEqual([])
    expect(drawn()).toBe(before)
  })

  it('never comes from a message a frame posted', async () => {
    const { arrange } = await started(true)
    fromMain('arrange', null)
    fromMain('arrange', {})
    expect(arrange).not.toHaveBeenCalled()
  })
})
