// What a start that never ended says of itself, on pages that stand in for Playwright's
import { EventEmitter } from 'node:events'
import type { ElectronApplication, Page } from 'playwright'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { lastLogged, watchStarts } from './start-reached.ts'

const page = (id: string) => Object.assign(new EventEmitter(), { url: () => `hetu://workers/?for=${id}`, workers: () => [] as unknown[] })
const appWith = (open: unknown[]) => Object.assign(new EventEmitter(), { windows: () => open })
const watched = (app: ReturnType<typeof appWith>) => watchStarts(app as unknown as Pick<ElectronApplication, 'on' | 'windows'>)

afterEach(() => void vi.useRealTimers())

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
    expect(starts.stoodStill()).toBeGreaterThanOrEqual(400)
    starts.stop()
  })

  it('takes no time in which this process went on running for a stall', () => {
    vi.useFakeTimers()
    const starts = watched(appWith([]))
    vi.advanceTimersByTime(60_000)
    expect(starts.stoodStill()).toBeLessThanOrEqual(100)
    starts.stop()
  })

  it('names the last record of the plugin with its reason, leaving out one that is no code of hetu\'s', () => {
    const records = [
      { event: 'plugin.checked', plugin: 'links', result: 'ok' }, { event: 'plugin.checked', plugin: 'mcp', result: 'tampered' },
      { event: 'plugin.refused', plugin: 'mcp', reason: 'tampered' }, { event: 'plugin.crashed', plugin: 'search', reason: 'My secret note' },
      { event: 'call', plugin: 'links' }, { event: 'plugin.waiting', plugin: 'tags', reason: 'dependency:file-explorer:failed' },
    ]
    expect(['links', 'mcp', 'search', 'tags', 'files'].map(id => lastLogged(records, id))).toEqual([
      'last logged checked ok', 'last logged refused tampered', 'last logged crashed', 'last logged waiting dependency file-explorer failed', 'nothing logged',
    ])
  })
})
