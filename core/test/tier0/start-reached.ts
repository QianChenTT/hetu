// How far each plugin's start got, for a start that never ended: what hetu's log says last of the plugin and what
// Playwright saw of its worker, which it holds paused until this process answers. The words name steps and hetu's own
// codes only, so a public log may print them
import type { ElectronApplication, Page } from 'playwright'
import { type Logged, type Stamp, stampOf } from './log.ts'

const WORKERS = 'hetu://workers/?for='
// How often this process checks that it still runs, short beside the time a plugin has to start
const BEAT_MS = 100

export type Starts = {
  // What Playwright saw of a plugin's worker since the launch, kept once its window closed. A worker seen may still be
  // held paused, since Playwright tells of it before it lets it run
  worker(id: string): string
  // The longest gap between two beats since the launch, in ms, so this process stood still no longer than that. An
  // idle one reads about a beat
  stoodStill(): number
  stop(): void
}

// Watches the plugins' hidden windows from the launch on. hetu ends a plugin that isn't ready in time and closes its
// window, so a look once the wait is over would find nothing
export function watchStarts(app: Pick<ElectronApplication, 'on' | 'windows'>): Starts {
  const pages = new Set<Page>()
  const withWorker = new Set<Page>()
  const seen = (page: Page) => {
    if (pages.has(page)) return
    pages.add(page)
    page.on('worker', () => withWorker.add(page))
    if (page.workers().length > 0) withWorker.add(page)
  }
  app.on('window', seen)
  app.windows().forEach(seen)
  let longest = 0
  let last = performance.now()
  const beat = () => {
    const now = performance.now()
    longest = Math.max(longest, now - last)
    last = now
  }
  const timer = setInterval(beat, BEAT_MS) // no wait: how often the gap is read
  timer.unref()
  return {
    worker: id => {
      const its = [...pages].filter(page => page.url() === `${WORKERS}${id}`)
      if (its.length === 0) return 'no window seen'
      return its.some(page => withWorker.has(page)) ? 'its worker seen' : 'its window seen with no worker'
    },
    stoodStill: () => {
      beat()
      return Math.round(longest)
    },
    stop: () => clearInterval(timer),
  }
}

// A code of hetu's own, never a sentence. A wait on another plugin names it and why between colons, which a public log's
// filter doesn't take
const code = (value: unknown) => (typeof value === 'string' && /^(?:dependency:[a-z0-9_-]+:)?[a-z]+(?:-[a-z]+)*$/.test(value) ? ` ${value.replaceAll(':', ' ')}` : '')

// The last thing hetu's log says of a plugin among records, such as "crashed start-timeout"
export function lastLogged(records: readonly (Logged & { result?: string })[], id: string): string {
  const last = records.findLast(record => record.plugin === id && record.event.startsWith('plugin.'))
  return last === undefined ? 'nothing logged' : `last logged${code(last.event.slice('plugin.'.length))}${code(last.reason ?? last.result)}`
}

export type StartTime = { plugin: string, ms: number }

// How long each plugin that started took from hetu's check of its files to its ready, among records, in log order. hetu
// ends one that takes over its readyMs, so times near that say the machine was slow and times far below it that a plugin
// that never started was stuck
export function startTimes(records: readonly (Logged & Stamp)[]): StartTime[] {
  const checked = new Map<string, number>()
  const times: StartTime[] = []
  for (const record of records) {
    if (record.plugin === undefined) continue
    if (record.event === 'plugin.checked') checked.set(record.plugin, Date.parse(stampOf(record)))
    const from = checked.get(record.plugin)
    if (record.event !== 'plugin.started' || from === undefined) continue
    times.push({ plugin: record.plugin, ms: Date.parse(stampOf(record)) - from })
    // A start again with no check of its own has nothing to be timed from
    checked.delete(record.plugin)
  }
  return times
}

const slowestWords = (records: readonly (Logged & Stamp)[]) => {
  const times = startTimes(records).map(time => time.ms)
  return times.length === 0 ? 'no start timed' : `the slowest of ${times.length} starts took ${Math.max(...times)} ms`
}

// How far each of ids got among the records of this launch, the words a wait for a start or for a worker fails with
export const reachedWords = (records: readonly (Logged & Stamp)[], ids: readonly string[], starts: Pick<Starts, 'worker' | 'stoodStill'>) =>
  `${ids.map(id => `${id} - ${lastLogged(records, id)} - ${starts.worker(id)}`).join(', ')}, ${slowestWords(records)}, this process stood still ${starts.stoodStill()} ms at most`
