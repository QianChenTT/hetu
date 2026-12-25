import { afterEach, describe, expect, it, vi } from 'vitest'
import { ENVELOPE_ROOM } from '../api/rate.ts'
import { type Limits, type PortLike, type Report, WorkerHost } from '../frontend/workers/host.ts'

// A worker as the page sees one: what it was started from, what it was sent and whether it was ended
class FakeWorker {
  posted: { message: unknown, transfer: unknown[] }[] = []
  ended = false
  readonly url: string
  readonly name: string
  private readonly listeners: ((event: { preventDefault(): void }) => void)[] = []

  constructor(url: string, name: string) {
    this.url = url
    this.name = name
  }

  postMessage(message: unknown, transfer: unknown[]): void {
    this.posted.push({ message, transfer })
  }

  terminate(): void {
    this.ended = true
  }

  addEventListener(_type: 'error', listener: (event: { preventDefault(): void }) => void): void {
    this.listeners.push(listener)
  }

  // An error event as Chromium sends it, with the plugin's own words on it. Returns whether the page kept it to itself
  fail(words: object = {}): boolean {
    let prevented = false
    const event = { ...words, preventDefault: () => { prevented = true } }
    for (const listener of this.listeners) listener(event)
    return prevented
  }
}

class FakePort implements PortLike {
  posted: unknown[] = []
  closed = false
  onmessage: ((event: { data: unknown, ports: readonly unknown[] }) => void) | null = null
  onmessageerror: (() => void) | null = null
  onclose: (() => void) | null = null

  postMessage(message: unknown): void {
    this.posted.push(message)
  }

  close(): void {
    this.closed = true
  }

  // A message arriving on this end
  gets(data: unknown, ports: unknown[] = []): void {
    this.onmessage?.({ data, ports })
  }
}

// How long the page gives a worker that only raised an error to send its first message
const WAIT = 250

afterEach(() => {
  vi.useRealTimers()
})

const limits: Limits = { messagesPerSecond: 3, floodFactor: 2, floodMs: 2000, bytesPerSecond: 100, resultBytes: 50 }
const cap = limits.resultBytes + ENVELOPE_ROOM
const text = (value: unknown) => JSON.stringify(value)

function host() {
  const workers: FakeWorker[] = []
  const inner: { port1: FakePort, port2: FakePort }[] = []
  const reports: Report[] = []
  let time = 0
  const page = new WorkerHost({
    prelude: 'delete globalThis.Worker',
    spawn: (url, name) => {
      const worker = new FakeWorker(url, name)
      workers.push(worker)
      return worker
    },
    report: report => reports.push(report),
    channel: () => {
      const made = { port1: new FakePort(), port2: new FakePort() }
      inner.push(made)
      return made
    },
    now: () => time,
  })
  return { page, workers, inner, reports, at: (ms: number) => { time = ms } }
}

const mark = '0123456789abcdef'.repeat(2)
const start = (id = 'search', incarnation = 1, text = 'run()', over: Partial<Limits> = {}) =>
  ({ id, incarnation, code: new TextEncoder().encode(text), mark, limits: { ...limits, ...over } })

// A started worker: the page's end of its channel, main's port and the worker
function running(over: Partial<Limits> = {}) {
  const parts = host()
  const main = new FakePort()
  parts.page.start(start('search', 1, 'run()', over), main)
  return { ...parts, main, worker: parts.workers[0], own: parts.inner[0].port1, theirs: parts.inner[0].port2 }
}

function script(url: string): string {
  const prefix = 'data:text/javascript;base64,'
  expect(url.startsWith(prefix)).toBe(true)
  return Buffer.from(url.slice(prefix.length), 'base64').toString('utf8')
}

describe('the worker host page', () => {
  it('starts a worker from one data: script, the start\'s mark on its first line, then the prelude and the bytes it was given', () => {
    const { page, workers } = host()
    page.start(start('search', 1, 'run("héllo")'), new FakePort())
    expect(workers).toHaveLength(1)
    expect(script(workers[0].url)).toBe(`//${mark}\ndelete globalThis.Worker\nrun("héllo")`)
    expect(workers[0].name).toBe('search')
  })

  it('hands the worker its end of a channel the page made, never main\'s port', () => {
    const { worker, theirs, main } = running()
    expect(worker.posted).toEqual([{ message: { v: 1, kind: 'port', limits }, transfer: [theirs] }])
    expect(worker.posted[0].transfer).not.toContain(main)
  })

  it('passes main\'s messages to the worker and the worker\'s text to main, each as it came', () => {
    const { main, own } = running()
    main.gets('{"v":1,"kind":"init"}')
    expect(own.posted).toEqual(['{"v":1,"kind":"init"}'])
    own.gets('{"v":1,"kind":"ready"}')
    expect(main.posted).toEqual(['{"v":1,"kind":"ready"}'])
  })

  it.each([
    ['an object', { v: 1, kind: 'ready' }],
    ['a number', 5],
    ['text past the cap', 'x'.repeat(cap + 1)],
    ['text that isn\'t JSON', 'ready'],
    ['JSON nested past the router\'s depth', '['.repeat(65) + ']'.repeat(65)],
    ['a key the router refuses', '{"__proto__":{"v":1}}'],
    ['JSON that weighs one past the cap', JSON.stringify('x'.repeat(cap - 7))],
  ])('cuts a worker off at once for %s, ending it before it tells main', (_name, data) => {
    const { worker, own, main, reports } = running()
    own.gets(data)
    expect(worker.ended).toBe(true)
    expect(own.closed).toBe(true)
    expect(reports).toEqual([{ kind: 'cutoff', id: 'search', incarnation: 1, reason: 'malformed' }])
    expect(main.posted).toEqual([])
    // main's port is the router's to close, so the reason reaches main first
    expect(main.closed).toBe(false)
    own.gets('{"v":1,"kind":"ready"}')
    expect(main.posted).toEqual([])
  })

  it('cuts a worker off for text of the cap that carries a port, or a message it couldn\'t read', () => {
    const carried = running()
    carried.own.gets('{"v":1}', [new FakePort()])
    expect(carried.reports).toEqual([{ kind: 'cutoff', id: 'search', incarnation: 1, reason: 'malformed' }])
    const unread = running()
    unread.own.onmessageerror?.()
    expect(unread.reports).toEqual([{ kind: 'cutoff', id: 'search', incarnation: 1, reason: 'malformed' }])
    // Measured at 8 and its bytes, so exactly the cap
    const fits = running()
    fits.own.gets(JSON.stringify('x'.repeat(cap - 8)))
    expect(fits.reports).toEqual([])
  })

  it('closes main\'s port when the worker\'s end closes, as when it closed itself, so main reads it as crashed', () => {
    const { own, main, worker, page, reports } = running()
    own.onclose?.()
    expect(main.closed).toBe(true)
    expect(worker.ended).toBe(true)
    expect(reports).toEqual([])
    page.terminate('search', 1)
    expect(main.posted).toEqual([])
  })

  // A script Chromium refused or couldn't fetch gives a bare event, one that doesn't parse or throws at its top level an
  // event with the plugin's own words
  it.each([
    ['couldn\'t load', {}],
    ['threw at its top level', Object.fromEntries(['message', 'filename', 'lineno', 'colno', 'error'].map(name => [name, 'the plugin\'s words']))],
  ])('ends a worker whose script %s and stays silent through the wait, telling main fixed words alone (EP-23.24)', (_name, words) => {
    vi.useFakeTimers()
    const { worker, own, main, reports } = running()
    expect(worker.fail(words)).toBe(true)
    vi.advanceTimersByTime(WAIT - 1)
    expect(worker.ended).toBe(false)
    expect(reports).toEqual([])
    vi.advanceTimersByTime(1)
    expect(worker.ended).toBe(true)
    expect(own.closed).toBe(true)
    expect(reports).toEqual([{ kind: 'cutoff', id: 'search', incarnation: 1, reason: 'start-failed' }])
    expect(main.posted).toEqual([])
    // main's port is the router's to close, so the reason reaches main first
    expect(main.closed).toBe(false)
  })

  it.each([
    ['to main', (parts: ReturnType<typeof running>) => parts.own.gets('{"v":1,"kind":"pong"}')],
    ['to the drawer', (parts: ReturnType<typeof running>) => {
      parts.page.drawer('search', 1, new FakePort())
      parts.inner[1].port1.gets('{"v":1,"kind":"call"}')
    }],
  ])('runs a worker on that sends a message %s within the wait after an error, later errors ending nothing (EP-23.24)', (_name, speak) => {
    vi.useFakeTimers()
    const parts = running()
    parts.worker.fail()
    vi.advanceTimersByTime(WAIT - 1)
    speak(parts)
    vi.advanceTimersByTime(WAIT)
    parts.worker.fail()
    vi.advanceTimersByTime(WAIT)
    expect(parts.worker.ended).toBe(false)
    expect(parts.reports).toEqual([])
  })

  it('gives a worker one wait, which a second error neither restarts nor shortens (EP-23.24)', () => {
    vi.useFakeTimers()
    const { worker, reports } = running()
    worker.fail()
    vi.advanceTimersByTime(WAIT - 50)
    worker.fail()
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(49)
    expect(worker.ended).toBe(false)
    vi.advanceTimersByTime(1)
    expect(worker.ended).toBe(true)
    expect(reports).toHaveLength(1)
  })

  it.each([
    ['main ends it, as for a stop or a start limit that ran out', (parts: ReturnType<typeof running>) => parts.page.terminate('search', 1)],
    ['the worker closes itself', (parts: ReturnType<typeof running>) => parts.own.onclose?.()],
  ])('drops the wait when %s, so it never fires at the next start (EP-23.24)', (_name, end) => {
    vi.useFakeTimers()
    const parts = running()
    parts.worker.fail()
    vi.advanceTimersByTime(WAIT - 50)
    end(parts)
    expect(vi.getTimerCount()).toBe(0)
    parts.page.start(start('search', 2), new FakePort())
    vi.advanceTimersByTime(WAIT)
    expect(parts.workers[1].ended).toBe(false)
    expect(parts.reports).toEqual([])
  })

  it('tells main once of a script that failed, however many errors come, and nothing for a worker main ended (EP-23.24)', () => {
    vi.useFakeTimers()
    const { worker, reports } = running()
    for (let i = 0; i < 100; i++) worker.fail()
    vi.advanceTimersByTime(WAIT)
    worker.fail()
    vi.advanceTimersByTime(WAIT)
    expect(reports).toHaveLength(1)
    const ended = running()
    ended.page.terminate('search', 1)
    ended.worker.fail()
    vi.advanceTimersByTime(WAIT)
    expect(ended.reports).toEqual([])
  })

  it('fails one start alone: another worker runs on and the next start of the same plugin runs (EP-23.24)', () => {
    vi.useFakeTimers()
    const { page, workers, reports } = running()
    page.start(start('git'), new FakePort())
    workers[0].fail()
    vi.advanceTimersByTime(WAIT)
    expect(workers[0].ended).toBe(true)
    expect(workers[1].ended).toBe(false)
    page.start(start('search', 2), new FakePort())
    expect(workers).toHaveLength(3)
    // An error of the first start that comes late says nothing about the second
    workers[0].fail()
    vi.advanceTimersByTime(WAIT)
    expect(workers[2].ended).toBe(false)
    expect(reports).toHaveLength(1)
  })

  it.each([
    ['to main', (parts: ReturnType<typeof running>) => parts.own.gets('{"v":1,"kind":"pong"}')],
    ['to the drawer', (parts: ReturnType<typeof running>) => {
      parts.page.drawer('search', 1, new FakePort())
      parts.inner[1].port1.gets('{"v":1,"kind":"call"}')
    }],
  ])('only keeps an error to itself once the worker sent a message %s (EP-23.24)', (_name, speak) => {
    const parts = running()
    speak(parts)
    expect(parts.worker.fail({ message: 'the plugin\'s words' })).toBe(true)
    expect(parts.worker.ended).toBe(false)
    expect(parts.reports).toEqual([])
    parts.own.gets('{"v":1,"kind":"ready"}')
    expect(parts.main.posted.at(-1)).toBe('{"v":1,"kind":"ready"}')
  })

  it('drops a message over the rate, as the router does', () => {
    const { own, main, page, reports, at } = running()
    at(1000)
    for (let i = 0; i < 4; i++) own.gets(text(`m${i}`))
    expect(main.posted).toEqual([text('m0'), text('m1'), text('m2')])
    at(2000)
    own.gets(text('m4'))
    expect(main.posted.at(-1)).toBe(text('m4'))
    expect(reports).toEqual([])
  })

  it('applies a running worker\'s new limits from then on, and ignores limits that aren\'t whole and positive', () => {
    const { own, main, page, at } = running()
    at(1000)
    page.relimit('search', 1, { ...limits, messagesPerSecond: 1, floodMs: 0 })
    page.relimit('search', 1, { ...limits, messagesPerSecond: 1 })
    page.relimit('search', 2, { ...limits, messagesPerSecond: 100 })
    own.gets(text('m0'))
    own.gets(text('m1'))
    expect(main.posted).toEqual([text('m0')])
    // and sends them down to the worker, so its SDK paces and caps the same way
    expect(own.posted).toEqual([{ v: 1, kind: 'limits', limits: { ...limits, messagesPerSecond: 1 } }])
  })

  it('drops a message past the budget, after one message of the cap went through at once', () => {
    const { own, main, at } = running({ bytesPerSecond: 10, resultBytes: 1 })
    at(0)
    own.gets(JSON.stringify('x'.repeat(1 + ENVELOPE_ROOM - 8)))
    // Weighs 9, the router's 8 for a value and 1 for its byte
    own.gets(text('y'))
    expect(main.posted).toHaveLength(1)
    at(1000)
    own.gets(text('z'))
    expect(main.posted.at(-1)).toBe(text('z'))
  })

  it('charges a message by what the router measures, so many small values cost more than their text', () => {
    const { own, main, at } = running({ bytesPerSecond: 100, resultBytes: 1 })
    at(0)
    // 3300 empty objects weigh about 64,900, near the bucket's 65,537, in under 10,000 characters of text. A message
    // of 2008 then fits what the text left but not what the weight left
    const values = JSON.stringify(Array.from({ length: 3300 }, () => ({})))
    expect(values.length).toBeLessThan(10_000)
    own.gets(values)
    own.gets(text('a'.repeat(2000)))
    expect(main.posted).toEqual([values])
  })

  it('cuts a worker off at the flood cap, the router\'s rule: floodFactor times the rate across floodMs', () => {
    const { own, reports, worker, at } = running()
    at(0)
    // 3 a second times 2 across 2 s is 12
    for (let i = 0; i < 12; i++) own.gets(text('m'))
    expect(worker.ended).toBe(false)
    own.gets(text('m'))
    expect(worker.ended).toBe(true)
    expect(reports).toEqual([{ kind: 'cutoff', id: 'search', incarnation: 1, reason: 'flood' }])
  })

  it('refuses a start without whole positive limits and closes main\'s port', () => {
    const { page, workers } = host()
    for (const bad of [{ ...limits, floodMs: 0 }, { ...limits, bytesPerSecond: 1.5 }, { messagesPerSecond: 3 }, null]) {
      const main = new FakePort()
      page.start({ ...start(), limits: bad }, main)
      expect(main.closed).toBe(true)
    }
    expect(workers).toHaveLength(0)
  })

  it('ends the worker of the incarnation named and no other', () => {
    const { page, workers } = host()
    page.start(start('search', 1), new FakePort())
    page.start(start('git', 1), new FakePort())
    page.terminate('search', 2)
    expect(workers.map(worker => worker.ended)).toEqual([false, false])
    page.terminate('search', 1)
    expect(workers.map(worker => worker.ended)).toEqual([true, false])
  })

  it('refuses a second start of a running incarnation and closes its port', () => {
    const { page, workers } = host()
    page.start(start('search', 1), new FakePort())
    const second = new FakePort()
    page.start(start('search', 1), second)
    expect(workers).toHaveLength(1)
    expect(second.closed).toBe(true)
  })

  it('refuses a start that isn\'t { id, incarnation, code, mark, limits } with a port', () => {
    const { page, workers } = host()
    const port = new FakePort()
    for (const bad of [null, {}, { ...start(), id: 5 }, { ...start(), incarnation: 0 }, { ...start(), code: 'run()' },
      { ...start(), incarnation: 1.5 }]) {
      page.start(bad, port)
    }
    page.start(start(), undefined)
    expect(workers).toHaveLength(0)
    expect(port.closed).toBe(true)
  })

  // The mark goes into the worker's script, so it is hex and nothing else
  it.each<[string, unknown]>([
    ['none', undefined], ['one that isn\'t text', 5], ['an empty one', ''], ['one a digit short', mark.slice(1)], ['one a digit long', `${mark}0`],
    ['one that isn\'t hex', `g${mark.slice(1)}`], ['one that ends its line', `${mark}\n`], ['one with code behind it', `${mark}\nrun()`],
  ])('refuses a start whose mark is %s and closes main\'s port', (_name, bad) => {
    const { page, workers } = host()
    const main = new FakePort()
    page.start({ ...start(), mark: bad }, main)
    expect(workers).toHaveLength(0)
    expect(main.closed).toBe(true)
  })
})

describe("the worker host page's relay to the drawer", () => {
  // A running worker given a port to the editor page: the page's own end of the worker's new channel and the drawer's
  function drawn(over: Partial<Limits> = {}) {
    const parts = running(over)
    const drawer = new FakePort()
    parts.page.drawer('search', 1, drawer)
    const made = parts.inner[1]
    return { ...parts, drawer, mine: made.port1, workers: made.port2 }
  }

  it("hands the worker its end of a new channel, never the editor page's port", () => {
    const { worker, workers, drawer } = drawn()
    expect(worker.posted[1]).toEqual({ message: { v: 1, kind: 'drawer' }, transfer: [workers] })
    expect(worker.posted[1].transfer).not.toContain(drawer)
  })

  it("passes the worker's text within the cap to the drawer and the drawer's messages to the worker", () => {
    const { mine, drawer, main } = drawn()
    mine.gets(text({ v: 1, kind: 'call', id: 1, verb: 'editor.read' }))
    expect(drawer.posted).toEqual([text({ v: 1, kind: 'call', id: 1, verb: 'editor.read' })])
    expect(main.posted).toEqual([])
    drawer.gets('{"v":1,"kind":"reply","id":1}')
    expect(mine.posted).toEqual(['{"v":1,"kind":"reply","id":1}'])
  })

  it.each([
    ['an object', { v: 1, kind: 'call' }],
    ['text past the cap', 'x'.repeat(cap + 1)],
    ['text that isn\'t JSON', 'call'],
  ])('cuts the worker off for %s on the drawer port, as on its calls', (_name, data) => {
    const { mine, worker, drawer, reports } = drawn()
    mine.gets(data)
    expect(worker.ended).toBe(true)
    expect(reports).toEqual([{ kind: 'cutoff', id: 'search', incarnation: 1, reason: 'malformed' }])
    expect(drawer.posted).toEqual([])
    expect(drawer.closed).toBe(true)
  })

  it('cuts the worker off at the flood cap on the drawer port', () => {
    const { mine, worker, reports, at } = drawn()
    at(0)
    for (let i = 0; i < 12; i++) mine.gets(text('m'))
    expect(worker.ended).toBe(false)
    mine.gets(text('m'))
    expect(worker.ended).toBe(true)
    expect(reports).toEqual([{ kind: 'cutoff', id: 'search', incarnation: 1, reason: 'flood' }])
  })

  it('counts the drawer apart from main, so the editor stream never starves calls', () => {
    const { mine, own, main, drawer, at } = drawn()
    at(1000)
    for (let i = 0; i < 3; i++) mine.gets(text(`d${i}`))
    for (let i = 0; i < 3; i++) own.gets(text(`m${i}`))
    expect(drawer.posted).toHaveLength(3)
    expect(main.posted).toHaveLength(3)
  })

  it('replaces the port for a new editor page and closes the old one', () => {
    const { page, drawer, inner, worker } = drawn()
    const next = new FakePort()
    page.drawer('search', 1, next)
    expect(drawer.closed).toBe(true)
    expect(inner[1].port1.closed).toBe(true)
    inner[2].port1.gets(text('m'))
    expect(next.posted).toEqual([text('m')])
    expect(drawer.posted).toEqual([])
    expect(worker.posted[2].message).toEqual({ v: 1, kind: 'drawer' })
  })

  it("drops a message past the drawer port's byte budget, on its own counter", () => {
    const { mine, drawer, at } = drawn({ bytesPerSecond: 10, resultBytes: 1 })
    at(0)
    mine.gets(JSON.stringify('x'.repeat(1 + ENVELOPE_ROOM - 8)))
    mine.gets(text('y'))
    expect(drawer.posted).toHaveLength(1)
    at(1000)
    mine.gets(text('z'))
    expect(drawer.posted.at(-1)).toBe(text('z'))
  })

  it('cuts the worker off for text within the cap that carries a port on the drawer port', () => {
    const { mine, worker, drawer, reports } = drawn()
    mine.gets('{"v":1}', [new FakePort()])
    expect(worker.ended).toBe(true)
    expect(reports).toEqual([{ kind: 'cutoff', id: 'search', incarnation: 1, reason: 'malformed' }])
    expect(drawer.posted).toEqual([])
  })

  it('passes JSON that weighs the cap to the drawer and cuts the worker off for one past it', () => {
    const { mine, worker, drawer, reports, at } = drawn()
    at(0)
    // Measured at 8 and its bytes, so exactly the cap
    const fits = JSON.stringify('x'.repeat(cap - 8))
    mine.gets(fits)
    expect(drawer.posted).toEqual([fits])
    expect(reports).toEqual([])
    mine.gets(JSON.stringify('x'.repeat(cap - 7)))
    expect(worker.ended).toBe(true)
    expect(reports).toEqual([{ kind: 'cutoff', id: 'search', incarnation: 1, reason: 'malformed' }])
    expect(drawer.posted).toEqual([fits])
  })

  it('drops a message over the rate on the drawer port and passes the next second\'s', () => {
    const { mine, drawer, reports, at } = drawn()
    at(1000)
    for (let i = 0; i < 4; i++) mine.gets(text(`d${i}`))
    expect(drawer.posted).toEqual([text('d0'), text('d1'), text('d2')])
    at(2000)
    mine.gets(text('d4'))
    expect(drawer.posted.at(-1)).toBe(text('d4'))
    expect(reports).toEqual([])
  })

  it("keeps the drawer port's byte budget apart from the one to main", () => {
    const { mine, own, drawer, main, at } = drawn({ bytesPerSecond: 10, resultBytes: 1 })
    at(0)
    const whole = JSON.stringify('x'.repeat(1 + ENVELOPE_ROOM - 8))
    mine.gets(whole)
    own.gets(whole)
    expect(drawer.posted).toEqual([whole])
    expect(main.posted).toEqual([whole])
  })

  it("ends the relay when the editor page's port closes, and the worker runs on", () => {
    const { drawer, mine, worker } = drawn()
    drawer.onclose?.()
    expect(mine.closed).toBe(true)
    expect(worker.ended).toBe(false)
  })

  it("cuts the worker off for a message on the drawer port it couldn't read", () => {
    const { mine, worker, reports } = drawn()
    mine.onmessageerror?.()
    expect(worker.ended).toBe(true)
    expect(reports).toEqual([{ kind: 'cutoff', id: 'search', incarnation: 1, reason: 'malformed' }])
  })

  it('closes the drawer port when the worker ends', () => {
    const { page, drawer } = drawn()
    page.terminate('search', 1)
    expect(drawer.closed).toBe(true)
  })

  it('closes a port for a worker it is not running', () => {
    const { page } = host()
    const drawer = new FakePort()
    page.drawer('search', 1, drawer)
    page.drawer(7, 1, new FakePort())
    expect(drawer.closed).toBe(true)
  })
})

describe.each(['main', 'the drawer'])("the order of the checks on a worker's messages to %s", way => {
  // The end the worker's messages arrive on and the port they are passed to, for this way
  function relayed(over: Partial<Limits> = {}) {
    const parts = running(over)
    if (way === 'main') return { ...parts, from: parts.own, to: parts.main }
    const drawer = new FakePort()
    parts.page.drawer('search', 1, drawer)
    return { ...parts, from: parts.inner[1].port1, to: drawer }
  }
  // A whole budget in one message, so what is left after it is only what the clock gives back
  const whole = JSON.stringify('x'.repeat(1 + ENVELOPE_ROOM - 8))

  it('passes a message that takes the last of the byte budget and drops one a byte past it, which takes nothing', () => {
    const { from, to, reports, at } = relayed({ bytesPerSecond: 10, resultBytes: 1 })
    at(0)
    from.gets(whole)
    at(1000)
    // The second gave 10 back, and these weigh 11 and 10
    from.gets(text('zzz'))
    expect(to.posted).toEqual([whole])
    from.gets(text('zz'))
    expect(to.posted).toEqual([whole, text('zz')])
    expect(reports).toEqual([])
  })

  it('takes nothing from the byte budget for a message dropped over the rate', () => {
    const { from, to, at } = relayed({ messagesPerSecond: 1, floodFactor: 10, bytesPerSecond: 10, resultBytes: 1 })
    at(0)
    from.gets(text('a'))
    // Fits the budget, so only the rate drops it
    from.gets(text('b'.repeat(100)))
    at(1000)
    // The second gave back what the first took, so the whole budget is there again
    from.gets(whole)
    expect(to.posted).toEqual([text('a'), whole])
  })

  it('counts a message dropped past the byte budget toward the flood cap', () => {
    const { from, to, worker, reports, at } = relayed({ bytesPerSecond: 1, resultBytes: 1 })
    at(0)
    from.gets(whole)
    for (let i = 0; i < 11; i++) from.gets(text('m'))
    expect(to.posted).toEqual([whole])
    expect(worker.ended).toBe(false)
    from.gets(text('m'))
    expect(worker.ended).toBe(true)
    expect(reports).toEqual([{ kind: 'cutoff', id: 'search', incarnation: 1, reason: 'flood' }])
  })

  it('names a malformed message malformed when it is also the one past the flood cap', () => {
    const { from, reports, at } = relayed()
    at(0)
    for (let i = 0; i < 12; i++) from.gets(text('m'))
    from.gets('m')
    expect(reports).toEqual([{ kind: 'cutoff', id: 'search', incarnation: 1, reason: 'malformed' }])
  })
})
