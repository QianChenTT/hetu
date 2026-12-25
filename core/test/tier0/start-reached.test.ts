// What a start that never ended says of itself, on pages that stand in for Playwright's
import { EventEmitter } from 'node:events'
import type { ElectronApplication, Page } from 'playwright'
import { describe, expect, it } from 'vitest'
import { publicMessage } from './public-report.ts'
import { lastLogged, watchStarts } from './start-reached.ts'

const page = (id: string) => Object.assign(new EventEmitter(), { url: () => `hetu://workers/?for=${id}`, workers: () => [] as unknown[] })
const appWith = (open: unknown[]) => Object.assign(new EventEmitter(), { windows: () => open })
const watched = (app: ReturnType<typeof appWith>) => watchStarts(app as unknown as Pick<ElectronApplication, 'on' | 'windows'>)

describe('how far a plugin\'s start got', () => {
  it('tells a worker seen, a window with none and no window, and keeps what it saw once the window closed', () => {
    const [early, late, bare] = [page('early'), page('late'), page('bare')]
    early.workers = () => [{}]
    const open: unknown[] = [early]
    const app = appWith(open)
    const starts = watched(app)
    app.emit('window', late as unknown as Page)
    app.emit('window', bare as unknown as Page)
    late.emit('worker', {})
    open.length = 0
    expect(['early', 'late', 'bare', 'gone'].map(starts.worker)).toEqual(['its worker seen', 'its worker seen', 'its window seen with no worker', 'no window seen'])
    starts.stop()
  })

  it('counts how long this process stood still', () => {
    const starts = watched(appWith([]))
    const until = performance.now() + 400 // the stall itself, a few beats long
    while (performance.now() < until) { /* nothing else runs meanwhile */ }
    expect(starts.stoodStill()).toBeGreaterThanOrEqual(250)
    starts.stop()
  })

  it('names the last record of the plugin by hetu\'s own codes, nothing a plugin could have written', () => {
    const records = [
      { event: 'plugin.checked', plugin: 'links', result: 'ok' }, { event: 'plugin.checked', plugin: 'mcp', result: 'tampered' },
      { event: 'plugin.refused', plugin: 'mcp', reason: 'tampered' }, { event: 'plugin.crashed', plugin: 'search', reason: 'My secret note' },
      { event: 'call', plugin: 'links' },
    ]
    expect(['links', 'mcp', 'search', 'files'].map(id => lastLogged(records, id))).toEqual([
      'last logged checked ok', 'last logged refused tampered', 'last logged crashed', 'nothing logged',
    ])
  })

  it('is printed whole in a public log', () => {
    const text = 'waited 25 s for every plugin to start, not started probe - last logged crashed start-timeout - its window seen with no worker, mcp - nothing logged - no window seen, this process stood still 12 ms at most'
    expect(publicMessage(`Error: ${text}`)).toBe(text)
  })
})
