import { EventEmitter } from 'node:events'
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { DrawnWord } from '../api/actions.ts'
import type { Caller } from '../api/envelope.ts'
import { FIRST_IN_LINE_MS, INPUT_DELAY_MS } from '../api/trusted.ts'
import { MOST_AT_ONCE_MS, SeenCount, TICK_MS } from '../backend/runtime/seen-count.ts'
import { TrustedWindow, type TrustedLike } from '../backend/runtime/trusted.ts'
import { handClock } from './hand-clock.ts'

// What main counts of the trusted window really being seen, from the page's word that what it shows is painted (EP-88)

const trustedCaller: Caller = { kind: 'window', role: 'trusted', n: 1 }
const editorCaller: Caller = { kind: 'window', role: 'editor', n: 1 }

class FakeWindow extends EventEmitter {
  readonly webContents = new EventEmitter()
  destroyed = false
  focus = () => void this.emit('focus')
  isDestroyed = () => this.destroyed
  close(): void {
    this.destroyed = true
    this.emit('closed')
  }
}

function made() {
  const time = handClock()
  const windows: FakeWindow[] = []
  const told: number[] = []
  const window = new TrustedWindow({
    open: () => {
      const one = new FakeWindow()
      windows.push(one)
      return one as unknown as TrustedLike
    },
    quitting: () => false, showing: () => told.push(time.clock()), clock: time.clock, later: time.later,
  })
  const drew = (word: Partial<DrawnWord>) => window.drew(trustedCaller, { showing: 0, draw: 1, request: 'a', painted: true, ...word })
  // The page's way: a word naming a showing it doesn't know, whose answer names the one main is at, then the word again
  const say = (word: Partial<DrawnWord> = {}) => drew({ ...word, showing: drew({ ...word, showing: 0 }).showing })
  return { ...time, window, windows, told, drew, say }
}

// The window open, shown and focused with request a first in line
function shown() {
  const parts = made()
  parts.window.first('a')
  parts.window.show()
  parts.windows[0]!.emit('show')
  parts.windows[0]!.emit('focus')
  return parts
}

const none = { input: INPUT_DELAY_MS, confirm: FIRST_IN_LINE_MS }

describe('what main counts of the trusted window being seen', () => {
  // Contract run 1
  it('starts nothing before the page’s word, then ends the input delay after 200 ms and the request’s wait after 1 s', () => {
    const { drew, say, pass } = shown()
    pass(5000)
    expect(say()).toMatchObject(none)
    pass(INPUT_DELAY_MS - 1)
    expect(say()).toMatchObject({ input: 1, confirm: 801 })
    pass(1)
    expect(say()).toMatchObject({ input: 0, confirm: 800 })
    pass(799)
    expect(say()).toMatchObject({ input: 0, confirm: 1 })
    pass(1)
    expect(say()).toMatchObject({ input: 0, confirm: 0 })
    expect(drew({}).showing).toBeGreaterThan(0)
  })

  // Contract run 2
  it('starts nothing on a late word that names another request’s Confirm or an older showing, and names its own showing', () => {
    const { window, windows, drew, say, pass } = shown()
    const { showing } = say()
    pass(500)
    window.first('b')
    // a's Confirm still stands on the page, whose word says so
    pass(5000)
    expect(drew({ showing }).confirm).toBe(FIRST_IN_LINE_MS)
    drew({ showing, draw: 2, request: 'b' })
    pass(300)
    windows[0]!.emit('focus')
    for (let i = 0; i < 3; i++) {
      const answer = drew({ showing, draw: 2, request: 'b' })
      expect(answer).toEqual({ showing: showing + 1, ...none })
      pass(2000)
    }
    expect(drew({ showing: showing + 1, draw: 2, request: 'b' })).toMatchObject({ input: INPUT_DELAY_MS, confirm: 700 })
  })

  // Contract run 6
  it('ends nothing while the page says no word, however long', () => {
    const { windows, say, pass, waiting } = shown()
    say()
    pass(5000)
    windows[0]!.emit('focus')
    pass(60_000)
    expect(waiting()).toBe(0)
    expect(say()).toMatchObject({ input: INPUT_DELAY_MS, confirm: 0 })
  })

  it.each(['show', 'focus', 'restore', 'move', 'resize'])('starts another showing on %s: the 200 ms again, the request’s count held until the word', event => {
    const { windows, drew, say, pass } = shown()
    const { showing } = say()
    pass(400)
    windows[0]!.emit(event)
    pass(3000)
    expect(drew({ showing })).toEqual({ showing: showing + 1, ...none })
    expect(drew({ showing: showing + 1 })).toEqual({ showing: showing + 1, input: INPUT_DELAY_MS, confirm: 600 })
    pass(600)
    expect(drew({ showing: showing + 1 })).toMatchObject({ input: 0, confirm: 0 })
  })

  it.each(['did-start-loading', 'did-navigate'])('starts another showing on %s and forgets the draw, so the new page’s first counts from nothing', event => {
    const { windows, say, pass } = shown()
    say()
    pass(2000)
    windows[0]!.webContents.emit(event)
    // The new page numbers its draws from 1 again, as the one before did
    expect(say()).toMatchObject(none)
  })

  it('forgets a word the old page said between the load starting and the new page coming', () => {
    const { windows, say, pass } = shown()
    say()
    windows[0]!.webContents.emit('did-start-loading')
    say()
    pass(2000)
    windows[0]!.webContents.emit('did-navigate')
    expect(say()).toMatchObject(none)
  })

  it('holds the request’s count while the window is without focus and goes on from there once back and drawn', () => {
    const { windows, say, pass } = shown()
    say()
    pass(700)
    windows[0]!.emit('blur')
    pass(10_000)
    expect(say()).toMatchObject({ input: 0, confirm: 300 })
    windows[0]!.emit('focus')
    pass(10_000)
    say()
    pass(299)
    expect(say()).toMatchObject({ confirm: 1 })
    pass(1)
    expect(say()).toMatchObject({ confirm: 0 })
  })

  it('counts no second for a request drawn beside the window in focus', () => {
    const { window, windows, say, pass } = made()
    window.first('a')
    window.show()
    windows[0]!.emit('show')
    say()
    pass(60_000)
    expect(say()).toMatchObject({ input: 0, confirm: FIRST_IN_LINE_MS })
  })

  it('starts nothing anew for the same word said again', () => {
    const { say, pass } = shown()
    for (let i = 0; i < 10; i++) {
      say()
      pass(100)
    }
    expect(say()).toMatchObject({ input: 0, confirm: 0 })
  })

  it('ends both counts at a word not painted yet, one that names an old showing too, and starts them at the painted one', () => {
    const { windows, drew, say, pass } = shown()
    const { showing } = say()
    pass(2000)
    expect(drew({ showing, draw: 2, painted: false })).toEqual({ showing, ...none })
    pass(2000)
    expect(drew({ showing, draw: 2 })).toEqual({ showing, ...none })
    pass(2000)
    windows[0]!.emit('move')
    drew({ showing, draw: 2, painted: false })
    expect(drew({ showing: showing + 1, draw: 2 })).toEqual({ showing: showing + 1, ...none })
  })

  it('ends both counts at a painted word of another draw or another request, whose word not painted got lost', () => {
    for (const other of [{ draw: 2 }, { request: null }]) {
      const { say, pass } = shown()
      say()
      pass(2000)
      expect(say(other), JSON.stringify(other)).toMatchObject(none)
    }
  })

  it('ends both counts as another request comes first in line, and none is left for one that isn’t', () => {
    const { window, say, pass } = shown()
    say()
    pass(2000)
    window.first('b')
    expect(say()).toMatchObject(none)
    pass(2000)
    expect(say()).toMatchObject({ input: 0, confirm: FIRST_IN_LINE_MS })
    window.first(null)
    pass(2000)
    expect(say({ request: null, draw: 2 })).toMatchObject(none)
  })

  it('keeps the request first in line from before the window opened, and through its close', () => {
    const { window, windows, say, pass } = shown()
    say()
    pass(2000)
    windows[0]!.close()
    window.show()
    windows[1]!.emit('show')
    windows[1]!.emit('focus')
    expect(say()).toMatchObject(none)
    pass(1000)
    expect(say()).toMatchObject({ input: 0, confirm: 0 })
  })

  it('takes no event of a window that went as the open one’s, and no number twice', () => {
    const { window, windows, drew, say } = shown()
    const { showing } = say()
    windows[0]!.close()
    window.show()
    windows[1]!.emit('show')
    const at = drew({}).showing
    expect(at).toBeGreaterThan(showing)
    for (const event of ['show', 'focus', 'move', 'closed']) windows[0]!.emit(event)
    expect(drew({}).showing).toBe(at)
  })

  it('answers no word but the open trusted window’s', () => {
    const { window, windows, drew } = shown()
    const word = { showing: 1, draw: 1, request: null, painted: true }
    expect(() => window.drew(editorCaller, word)).toThrow(expect.objectContaining({ code: 'unavailable' }))
    windows[0]!.close()
    expect(() => drew({})).toThrow(expect.objectContaining({ code: 'unavailable' }))
  })
})

describe('time main was stuck', () => {
  it('adds 50 ms at most, whichever of a tick, an input and a word comes first after it', () => {
    const first: ((parts: ReturnType<typeof shown>) => void)[] = [
      () => {},
      ({ windows }) => windows[0]!.webContents.emit('before-mouse-event', {}, { type: 'mouseDown', button: 'left' }),
      ({ windows }) => windows[0]!.webContents.emit('before-input-event', {}, { type: 'keyDown', code: 'Enter' }),
      ({ say }) => say(),
    ]
    for (const read of first) {
      const parts = shown()
      parts.say()
      parts.pass(TICK_MS)
      parts.stall(10_000, () => read(parts))
      expect(parts.say()).toMatchObject({ input: INPUT_DELAY_MS - TICK_MS - MOST_AT_ONCE_MS, confirm: FIRST_IN_LINE_MS - TICK_MS - MOST_AT_ONCE_MS })
    }
  })

  it('adds 50 ms for each of several stalls in a row, so a busy main makes the second take long and still ends it', () => {
    const { say, stall } = shown()
    say()
    for (let i = 0; i < 19; i++) stall(500)
    expect(say()).toMatchObject({ input: 0, confirm: 50 })
    stall(500)
    expect(say()).toMatchObject({ confirm: 0 })
  })

  it('starts from an input read after a stall, so what waits behind it finds what went by since', () => {
    const inputs: ((parts: ReturnType<typeof shown>) => void)[] = [
      ({ windows }) => windows[0]!.webContents.emit('before-mouse-event', {}, { type: 'mouseDown', button: 'left' }),
      ({ windows }) => windows[0]!.webContents.emit('before-input-event', {}, { type: 'keyDown', code: 'Enter' }),
    ]
    for (const input of inputs) {
      const parts = shown()
      parts.say()
      let left = {}
      parts.stall(1000, () => {
        input(parts)
        parts.stall(30, () => { left = parts.say() })
      })
      expect(left).toMatchObject({ input: INPUT_DELAY_MS - MOST_AT_ONCE_MS - 30 })
    }
  })

  it('counts what went by up to a word, not only up to the last tick', () => {
    const { say, pass } = shown()
    say()
    pass(TICK_MS + 10)
    expect(say()).toMatchObject({ input: INPUT_DELAY_MS - TICK_MS - 10 })
  })
})

describe('telling the page that main counts anew', () => {
  it('tells at once, then at most once a tick, the last of many included', () => {
    const { windows, told, pass, clock } = shown()
    pass(1000)
    told.length = 0
    const from = clock()
    for (let i = 0; i < 100; i++) {
      windows[0]!.emit('move')
      pass(1)
    }
    pass(1000)
    expect(told.map(at => at - from)).toEqual([0, 25, 50, 75, 100])
  })

  it('ticks only while a count has time left', () => {
    const { windows, say, pass, waiting } = shown()
    pass(100)
    expect(waiting()).toBe(0)
    say()
    expect(waiting()).toBe(1)
    pass(1100)
    expect(waiting()).toBe(0)
    windows[0]!.emit('move')
    windows[0]!.emit('move')
    windows[0]!.close()
    expect(waiting()).toBe(0)
  })
})

// Random words, showings, stalls, focus and requests: main never says nothing is left before that much time it was awake
// went by since the word that counts. The model keeps only when each count could have begun at the earliest
describe('main’s answer over random runs', () => {
  type Step =
    | { does: 'pass', ms: number } | { does: 'stall', ms: number } | { does: 'showing' } | { does: 'loads' } | { does: 'focus' } | { does: 'blur' }
    | { does: 'first', request: string | null } | { does: 'word', old: boolean, draw: number, request: string | null, painted: boolean }
  const requests = fc.constantFrom('a', 'b', null)
  const step: fc.Arbitrary<Step> = fc.oneof(
    { weight: 6, arbitrary: fc.record({ does: fc.constant('pass' as const), ms: fc.integer({ min: 1, max: 700 }) }) },
    { weight: 2, arbitrary: fc.record({ does: fc.constant('stall' as const), ms: fc.integer({ min: 60, max: 3000 }) }) },
    { weight: 2, arbitrary: fc.record({ does: fc.constantFrom('showing' as const, 'loads' as const, 'focus' as const, 'blur' as const) }) },
    { weight: 1, arbitrary: fc.record({ does: fc.constant('first' as const), request: requests }) },
    { weight: 8, arbitrary: fc.record({ does: fc.constant('word' as const), old: fc.nat(4).map(n => n === 0), draw: fc.nat(9).map(n => (n === 0 ? 2 : 1)), request: fc.oneof({ weight: 12, arbitrary: fc.constant('a') }, requests), painted: fc.nat(9).map(n => n > 0) }) },
  )

  it('says that nothing is left only after 200 ms and 1 s of awake time since the word that counts', () => {
    let ended = 0
    fc.assert(fc.property(fc.array(step, { minLength: 5, maxLength: 60 }), steps => {
      const time = handClock()
      const count = new SeenCount({ clock: time.clock, later: time.later, tell: () => {} })
      // awake is time main ran, a stall 50 ms at most. seen is the most either count may hold
      let [awakeSinceWord, requestAwake] = [0, 0]
      let [showing, focused, first] = [0, false, null as string | null]
      let word: { draw: number, request: string | null } | null = null
      let draw: number | null = null
      const add = (ms: number) => {
        if (word === null) return
        awakeSinceWord += ms
        if (focused && word.request !== null && word.request === first) requestAwake += ms
      }
      const zero = () => { [awakeSinceWord, requestAwake] = [0, 0] }
      const anew = () => {
        showing++
        word = null
        awakeSinceWord = 0
      }
      // Each run starts as a window opened on a request does
      for (const one of [{ does: 'first', request: 'a' }, { does: 'focus' }, ...steps] as Step[]) {
        if (one.does === 'pass') {
          time.pass(one.ms)
          add(one.ms)
        } else if (one.does === 'stall') {
          time.stall(one.ms)
          add(MOST_AT_ONCE_MS)
        } else if (one.does === 'showing') {
          count.newShowing()
          anew()
        } else if (one.does === 'loads') {
          count.loads()
          draw = null
          anew()
        } else if (one.does === 'focus') {
          count.gainedFocus()
          focused = true
          anew()
        } else if (one.does === 'blur') {
          count.lostFocus()
          focused = false
        } else if (one.does === 'first') {
          count.first(one.request)
          first = one.request
          zero()
        } else {
          const named = one.old ? showing - 1 : showing
          const left = count.drew({ showing: Math.max(0, named), draw: one.draw, request: one.request, painted: one.painted })
          if (!one.painted || one.draw !== draw || (word !== null && (word as { request: string | null }).request !== one.request)) {
            draw = one.draw
            word = null
            zero()
          }
          if (one.painted && Math.max(0, named) === showing) word ??= { draw: one.draw, request: one.request }
          expect(left.showing).toBe(showing)
          expect(INPUT_DELAY_MS - left.input).toBeLessThanOrEqual(awakeSinceWord)
          expect(FIRST_IN_LINE_MS - left.confirm).toBeLessThanOrEqual(requestAwake)
          if (left.confirm === 0) {
            ended++
            expect([word === null, one.request]).toEqual([false, first])
          }
        }
      }
    }), { numRuns: 3000 })
    // The runs reach what they are about
    expect(ended).toBeGreaterThan(300)
  })
})
