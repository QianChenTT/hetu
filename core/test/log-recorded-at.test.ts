import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultLimits } from '../api/limits.ts'
import type { CoreLog, Recording } from '../backend/recording/header.ts'
import { createRecording } from '../backend/recording/recording.ts'
import { EventLog } from '../lib/event-log.ts'
import { worker } from './router-fakes.ts'

const NOON = Date.UTC(2026, 10, 29, 12)
const iso = (ms: number) => new Date(ms).toISOString()
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

// A segment as the log wrote it before its lines carried recordedAt
const STORED = [
  '{"seq":1,"prev":"0000000000000000000000000000000000000000000000000000000000000000","at":"2026-11-29T13:47:00.347Z","event":"boot.checked","dev":false}',
  '{"seq":2,"prev":"40515442ad4fee8ef3c52919188c5235ef5d426160cfe476c82c3b356c850038","at":"2026-11-29T13:47:00.350Z","event":"audit.call","record":1,"action":"luoshu.read"}',
  '{"seq":3,"prev":"a71fd47cb5332379d7effb179a34c971b9e15ab364ca3b25015ab345f9c830d8","at":"2026-11-29T13:47:00.350Z","event":"audit.call","record":2,"action":"luoshu.list"}',
  '{"seq":4,"prev":"7b68f1ae10a037c2c34af6405a9ff13cf589d12b0538dba864b9bffa47d79a6a","at":"2026-11-29T13:47:00.352Z","event":"core.quit"}',
]

let dir: string
const made: Recording[] = []
const file = (n: number) => path.join(dir, 'events', `events-${n}.jsonl`)
const records = async (n = 1) => (await readFile(file(n), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>)
const clock = (ms: number) => vi.setSystemTime(ms)

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'hetu-recorded-'))
  vi.useFakeTimers({ toFake: ['Date'] })
  clock(NOON)
})

afterEach(async () => {
  for (const recording of made.splice(0)) recording.close()
  vi.useRealTimers()
  await rm(dir, { recursive: true, force: true })
})

async function opened(options: ConstructorParameters<typeof EventLog>[1] = {}) {
  const log = new EventLog(dir, options)
  await log.open()
  return log
}

async function stored(lines = STORED) {
  await mkdir(path.join(dir, 'events'))
  await writeFile(file(1), lines.map(line => `${line}\n`).join(''))
}

function recordingOver(log: CoreLog) {
  const one = createRecording({ log, off: () => false, limit: name => defaultLimits[name], hash: sha256, everyMs: 3_600_000, retryMs: 3_600_000 })
  made.push(one)
  return one
}

const call = (action = 'luoshu.read') => ({ at: NOON - 5, caller: worker('search'), root: worker('search'), action, code: null, ms: 1, gate: 'on' as const })

// The log with its appends held until let through, as a slow disk holds them
function held(log: EventLog) {
  let open = () => {}
  const gate = new Promise<void>(resolve => { open = resolve })
  const front: CoreLog = {
    append: async (...args) => {
      await gate
      await log.append(...args)
    },
    appendMany: async (...args) => {
      await gate
      await log.appendMany(...args)
    },
    history: () => log.history(),
    verify: () => log.verify(),
    get healthy() { return log.healthy },
  }
  return { front, open }
}

describe('a line\'s recordedAt', () => {
  it('is the time append was called, beside the time the line was written', async () => {
    const log = await opened()
    const first = log.append('test.line')
    const second = log.append('test.line', { n: 2 })
    clock(NOON + 190)
    await Promise.all([first, second])
    const [, record] = await records()
    expect(Object.keys(record)).toEqual(['seq', 'prev', 'at', 'recordedAt', 'event', 'n'])
    expect(record).toMatchObject({ at: iso(NOON + 190), recordedAt: iso(NOON) })
  })

  it('is each record\'s own in a batch written at once', async () => {
    const log = await opened()
    await log.appendMany([{ event: 'test.line', recordedAt: NOON - 100 }, { event: 'test.line', recordedAt: NOON - 50 }, { event: 'test.line' }])
    expect((await records()).map(record => [record.at, record.recordedAt])).toEqual([
      [iso(NOON), iso(NOON - 100)], [iso(NOON), iso(NOON - 50)], [iso(NOON), iso(NOON)],
    ])
  })

  it('is on the log\'s own lines too', async () => {
    await stored(['not json'])
    await opened()
    expect((await records(2))[0]).toMatchObject({ event: 'log.chain-broken', recordedAt: iso(NOON) })
  })

  it('is covered by the chain, so one edited reads as a break', async () => {
    const log = await opened()
    await log.append('test.line', { n: 1 })
    await log.append('test.line', { n: 2 })
    const text = await readFile(file(1), 'utf8')
    await writeFile(file(1), text.replace(`"recordedAt":"${iso(NOON)}"`, `"recordedAt":"${iso(NOON + 1)}"`))
    expect(await log.verify()).toEqual({ ok: false, seq: 2 })
    expect((await log.history())[0].breaks).toEqual([2])
  })

  it.each(['recordedAt', 'recordedat', 'RECORDEDAT'])('can\'t be handed over as the field %s', async name => {
    const log = await opened()
    await expect(log.append('test.line', { [name]: 'yesterday' })).rejects.toThrow('field name is not allowed')
    expect(log.healthy).toBe(true)
  })

  it.each([Number.NaN, Infinity, 8.64e15 + 1])('refuses %s as a time before anything is written and stays healthy', async recordedAt => {
    const log = await opened()
    await expect(log.appendMany([{ event: 'test.line' }, { event: 'test.line', recordedAt }])).rejects.toThrow()
    expect(log.healthy).toBe(true)
    await log.append('test.line', { n: 1 })
    expect((await records()).map(record => record.n)).toEqual([1])
  })

  it('leaves the order and the chain alone when the clock steps back', async () => {
    const log = await opened()
    await log.append('test.line', { n: 1 })
    clock(NOON - 3 * 3_600_000)
    await log.append('test.line', { n: 2 })
    await log.appendMany([
      { event: 'test.line', fields: { n: 3 }, recordedAt: NOON + 60_000 },
      { event: 'test.line', fields: { n: 4 }, recordedAt: 0 },
    ])
    expect((await records()).map(record => [record.seq, record.n, record.recordedAt])).toEqual([
      [1, 1, iso(NOON)], [2, 2, iso(NOON - 3 * 3_600_000)], [3, 3, iso(NOON + 60_000)], [4, 4, iso(0)],
    ])
    expect(await readdir(path.join(dir, 'events'))).toEqual(['events-1.jsonl'])
    expect(await log.verify()).toEqual({ ok: true })
    expect(await new EventLog(dir).open()).toEqual({ lastSeq: 4, broken: null, unlinked: null })
  })

  // 8.64e15 is the last time a Date holds, written with a sign and a year of six digits
  it('fits with a long event name and the largest fields in a line a read holds whole', async () => {
    const log = await opened()
    const room = 2 ** 20 - 512
    const fields: Record<string, string> = { last: '' }
    for (let n = 0; n < 254; n++) fields[`f${n}`] = 'x'.repeat(4096)
    let left = room - JSON.stringify(fields).length
    for (let n = 0; left > 4096; n++) {
      fields[`g${n}`] = 'x'.repeat(2048)
      left = room - JSON.stringify(fields).length
    }
    fields.last = 'x'.repeat(left)
    expect(JSON.stringify(fields)).toHaveLength(room)
    await log.appendMany([{ event: 'a'.repeat(300), fields, recordedAt: 8.64e15 }])
    await log.append('test.line')
    expect(await log.verify()).toEqual({ ok: true })
    const name = Object.keys(fields).find(each => fields[each].length < 4096)!
    await expect(log.append('test.line', { ...fields, [name]: `${fields[name]}x` })).rejects.toThrow('fields make a line longer')
  })
})

describe('a segment stored before lines carried recordedAt', () => {
  it('checks out as it did and takes new lines after the old ones', async () => {
    await stored()
    const log = await opened({ idleGapMs: Infinity })
    expect(await log.verify()).toEqual({ ok: true })
    await log.append('test.line')
    expect((await records()).map(record => record.recordedAt)).toEqual([undefined, undefined, undefined, undefined, iso(NOON)])
    expect(await log.verify()).toEqual({ ok: true })
    expect(await log.history()).toEqual([{ segment: 1, lines: 5, first: 1, last: 5, start: 'zero', breaks: [] }])
    expect(await new EventLog(dir).open()).toEqual({ lastSeq: 5, broken: null, unlinked: null })
  })

  it('is followed by a segment that continues its chain', async () => {
    await stored()
    clock(Date.UTC(2026, 11, 1))
    const log = await opened()
    await log.append('test.line')
    expect((await log.history()).map(each => [each.segment, each.start, each.breaks])).toEqual([[1, 'zero', []], [2, 'continues', []]])
    expect(await new EventLog(dir).open()).toEqual({ lastSeq: 5, broken: null, unlinked: null })
  })

  it('still reads as broken at the line after the one edited', async () => {
    await stored(STORED.map((line, i) => (i === 1 ? line.replace('luoshu.read', 'luoshu.list') : line)))
    expect((await (new EventLog(dir)).history())[0].breaks).toEqual([3])
  })
})

describe('what recording writes', () => {
  it('carries when each record was made, however long the log held it', async () => {
    const { front, open } = held(await opened())
    const one = recordingOver(front)
    one.coreRecord('core.ready')
    clock(NOON + 10)
    const waited = one.record('plugin.copied', {})
    clock(NOON + 20)
    one.call(call(), false)
    clock(NOON + 30)
    one.call(call('luoshu.list'), false)
    clock(NOON + 500)
    open()
    await waited
    await one.flush()
    const lines = await records()
    expect(lines.map(line => [line.event, line.recordedAt])).toEqual([
      ['core.ready', iso(NOON)], ['plugin.copied', iso(NOON + 10)], ['audit.call', iso(NOON + 20)], ['audit.call', iso(NOON + 30)],
    ])
    expect(lines.every(line => line.at === iso(NOON + 500))).toBe(true)
    expect(lines[2].calledAt).toBe(iso(NOON - 5))
  })

  it('keeps the first time of a record and of a batch tried again', async () => {
    const log = await opened()
    let down = true
    const refuse = () => { if (down) throw new Error('EIO') }
    const one = recordingOver({
      append: async (...args) => {
        refuse()
        await log.append(...args)
      },
      appendMany: async (...args) => {
        refuse()
        await log.appendMany(...args)
      },
      history: () => log.history(),
      verify: () => log.verify(),
      get healthy() { return !down },
    })
    one.coreRecord('core.ready')
    one.call(call(), false)
    await one.flush()
    down = false
    clock(NOON + 5000)
    await one.flush()
    expect((await records()).map(line => [line.event, line.recordedAt])).toEqual([['audit.call', iso(NOON)], ['core.ready', iso(NOON)]])
  })

  it('carries the first call\'s time for calls joined in one second and the first later hit\'s for a coalesced record', async () => {
    const one = recordingOver(await opened())
    one.call(call(), true)
    one.coalesced('fault', { step: 'decide' })
    for (const ms of [10, 20]) {
      clock(NOON + ms)
      one.call(call(), true)
      one.coalesced('fault', { step: 'decide' })
    }
    clock(NOON + 900)
    await one.flush()
    one.close()
    await vi.waitFor(async () => expect((await records()).map(line => [line.event, line.count, line.recordedAt]).sort()).toEqual([
      ['audit.call', 3, iso(NOON)], ['fault', 1, iso(NOON)], ['fault', 2, iso(NOON + 10)],
    ]))
  })
})
