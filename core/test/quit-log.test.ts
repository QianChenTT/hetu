import { createHash } from 'node:crypto'
import { appendFile, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultLimits } from '../api/limits.ts'
import type { Recording } from '../backend/recording/header.ts'
import { createRecording } from '../backend/recording/recording.ts'
import { quitInOrder } from '../backend/runtime/quit.ts'
import { EventLog } from '../lib/event-log.ts'
import { worker } from './router-fakes.ts'

// Records that wait while the log refuses writes, at a quit over the real log and the real recording. The log keeps its
// default 5 s of refusing after a failure, so every quit here falls inside it
let dir: string
let log: EventLog
let recording: Recording
let off: boolean
const events = () => path.join(dir, 'events')

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'hetu-quit-log-'))
  off = false
  log = new EventLog(dir)
  await log.open()
  recording = createRecording({
    log, off: () => off, limit: name => defaultLimits[name],
    hash: text => createHash('sha256').update(text).digest('hex'), everyMs: 3_600_000,
  })
  await recording.record('security.request', { kind: 'plugin.on' })
})

afterEach(async () => {
  recording.close()
  await rm(dir, { recursive: true, force: true })
})

// A file in the folder's place fails every write. Two core records and a call record wait once this returns
async function breaks() {
  await rename(events(), `${events()}-away`)
  await writeFile(events(), '')
  recording.coreRecord('core.failed', { control: 'log' })
  recording.coreRecord('security.withdrawn', { kind: 'plugin.on' })
  recording.call({ at: 0, caller: worker('search'), root: worker('search'), action: 'luoshu.read', code: null, ms: 1, gate: 'on' }, false)
  await vi.waitFor(() => expect(log.healthy).toBe(false))
}

async function mend() {
  await rm(events())
  await rename(`${events()}-away`, events())
}

// closed runs once recording closed
const quit = (flush = 2000, closed = () => {}) => quitInOrder({
  leave: async () => {},
  pluginsManager: { shutdown: async () => {}, closeStagings: async () => {}, markerWritten: async () => {} },
  router: { close: () => {
    recording.close()
    closed()
  } },
  recording,
  release: async () => {},
}, { leave: 50, shutdown: 50, leftovers: 50, flush, release: 50 })

const written = async (n = 1, folder = events()) =>
  (await readFile(path.join(folder, `events-${n}.jsonl`), 'utf8')).trimEnd().split('\n').map(line => (JSON.parse(line) as { event: string }).event)

describe('a quit while the log refuses writes', () => {
  it('writes what waited once the folder is mended, core records in the order they were made', async () => {
    await breaks()
    await mend()
    expect(await quit()).toEqual([])
    expect(await written()).toEqual(['security.request', 'audit.call', 'core.failed', 'security.withdrawn'])
    expect(await log.verify()).toEqual({ ok: true })
    expect((await log.history()).map(each => each.breaks)).toEqual([[]])
  })

  it('writes them in a new segment after a record the failure cut short', async () => {
    await breaks()
    await mend()
    await appendFile(path.join(events(), 'events-1.jsonl'), '{"seq":2,"prev":"')
    expect(await quit()).toEqual([])
    expect(await written(2)).toEqual(['log.chain-broken', 'audit.call', 'core.failed', 'security.withdrawn'])
    expect(await log.verify()).toEqual({ ok: true })
    expect((await log.history()).map(each => each.breaks)).toEqual([[2], []])
  })

  it('looks once and writes nothing with the folder never mended', async () => {
    await breaks()
    const look = vi.spyOn(log, 'lookAgain')
    const start = performance.now()
    expect(await quit()).toEqual([])
    expect(performance.now() - start).toBeLessThan(1000)
    expect(look).toHaveBeenCalledTimes(1)
    expect(await written(1, `${events()}-away`)).toEqual(['security.request'])
  })

  it('ends within its deadlines when the look hangs', async () => {
    await breaks()
    await mend()
    const reopen = vi.spyOn(log as unknown as { reopen(): Promise<never> }, 'reopen').mockReturnValue(new Promise(() => {}))
    expect(await quit(50)).toEqual(['flush: no answer in 50 ms', 'flush: no answer in 50 ms'])
    expect(reopen).toHaveBeenCalledTimes(1)
  })

  // The look answers once close ran, when an idle core lane has let go of what it held, so it outlasts the first flush
  // on any machine and the second has its whole time to write
  it.each([
    ['the quit\'s own look', () => {}],
    ['a look due as the quit starts', () => log.lookAgain()],
  ])('writes every record when %s works but outlasts the first flush', async (_, before) => {
    await breaks()
    await mend()
    before()
    const slow = log as unknown as { reopen(): Promise<unknown> }
    const reopen = slow.reopen.bind(log)
    let answer = () => {}
    const closed = new Promise<void>(resolve => {
      answer = resolve
    })
    const looks = vi.spyOn(slow, 'reopen').mockImplementation(async () => {
      await closed
      return reopen()
    })
    expect(await quit(2000, answer)).toEqual(['flush: no answer in 2000 ms'])
    expect(looks).toHaveBeenCalledTimes(1)
    expect(await written()).toEqual(['security.request', 'audit.call', 'core.failed', 'security.withdrawn'])
    expect(await log.verify()).toEqual({ ok: true })
  })

  it('keeps the order within each kind when more call records wait than one batch holds', async () => {
    await breaks()
    for (let ms = 2; ms <= 600; ms++) recording.call({ at: 0, caller: worker('search'), root: worker('search'), action: 'luoshu.read', code: null, ms, gate: 'on' }, false)
    await mend()
    expect(await quit()).toEqual([])
    const lines = (await readFile(path.join(events(), 'events-1.jsonl'), 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line) as { event: string, ms?: number })
    expect(lines.filter(line => line.event !== 'audit.call').map(line => line.event)).toEqual(['security.request', 'core.failed', 'security.withdrawn'])
    expect(lines.filter(line => line.event === 'audit.call').map(line => line.ms)).toEqual(Array.from({ length: 600 }, (_, i) => i + 1))
    expect(await log.verify()).toEqual({ ok: true })
  })

  it('looks no more and writes nothing with recording switched off', async () => {
    await breaks()
    off = true
    await mend()
    const look = vi.spyOn(log, 'lookAgain')
    expect(await quit()).toEqual([])
    expect(look).not.toHaveBeenCalled()
    expect(await written()).toEqual(['security.request'])
    expect(await readdir(events())).toEqual(['events-1.jsonl'])
  })

  it('doesn\'t look with nothing waiting', async () => {
    const look = vi.spyOn(log, 'lookAgain')
    expect(await quit()).toEqual([])
    expect(look).not.toHaveBeenCalled()
  })

  it('keeps the look to the quit, so a drain for the switch still finds the log refusing', async () => {
    await breaks()
    await mend()
    const look = vi.spyOn(log, 'lookAgain')
    expect(await recording.drain(1000)).toBe(3)
    expect(look).not.toHaveBeenCalled()
  })
})
