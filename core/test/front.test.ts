import { describe, expect, it } from 'vitest'
import { type Front, FRONT_MS } from '../api/editor.ts'
import { FrontTeller } from '../api/front.ts'

// The fold of front words for one connection, which the page's Drawer and the SDK's fake drawer both tell through, on a
// fake clock and timer (D-899)

type Timer = { at: number, run: () => void, cancelled: boolean }

function setup() {
  let now = 1000
  const timers: Timer[] = []
  const sent: Front[] = []
  const times: number[] = []
  const teller = new FrontTeller(word => {
    sent.push(word)
    times.push(now)
  }, () => now, (run, ms) => {
    const timer = { at: now + ms, run, cancelled: false }
    timers.push(timer)
    return () => {
      timer.cancelled = true
    }
  })
  const live = () => timers.filter(timer => !timer.cancelled)
  // Moves the clock on, firing each timer due on the way in order
  const pass = (ms: number) => {
    const until = now + ms
    for (;;) {
      const due = live().filter(timer => timer.at <= until).sort((a, b) => a.at - b.at)[0]
      if (due === undefined) break
      now = due.at
      due.cancelled = true
      due.run()
    }
    now = until
  }
  return { teller, sent, times, live, pass }
}

const a = { instance: 'n1', path: 'a.md' }
const b = { instance: 'n2', path: 'b.md' }
const c = { instance: 'n3', path: 'c.md' }

describe('FrontTeller', () => {
  it('sends the first word at once, numbered from 1', () => {
    const { teller, sent, live } = setup()
    teller.want(a)
    expect(sent).toEqual([{ seq: 1, note: a }])
    expect(live()).toEqual([])
  })

  it('folds a burst inside 50 ms to its last word, sent when the 50 ms end', () => {
    const { teller, sent, live, pass } = setup()
    teller.want(a)
    pass(10)
    teller.want(b)
    pass(10)
    teller.want(c)
    expect(sent).toEqual([{ seq: 1, note: a }])
    expect(live()).toHaveLength(1)
    pass(FRONT_MS - 21)
    expect(sent).toHaveLength(1)
    pass(1)
    expect(sent).toEqual([{ seq: 1, note: a }, { seq: 2, note: c }])
    expect(live()).toEqual([])
  })

  it('sends at once again once 50 ms passed since the last word', () => {
    const { teller, sent, pass } = setup()
    teller.want(a)
    pass(FRONT_MS)
    teller.want(b)
    expect(sent).toEqual([{ seq: 1, note: a }, { seq: 2, note: b }])
  })

  it('never sends more than one word in 50 ms under a held Ctrl+Tab', () => {
    const { teller, sent, times, pass } = setup()
    const notes = [a, b, c]
    for (let step = 0; step < 100; step++) {
      teller.want(notes[step % 3] ?? null)
      pass(7)
    }
    pass(FRONT_MS)
    expect(times.slice(1).every((at, index) => at - (times[index] ?? 0) >= FRONT_MS)).toBe(true)
    expect(sent.map(word => word.seq)).toEqual(sent.map((_word, index) => index + 1))
    // The last word is the last wanted
    expect(sent.at(-1)?.note).toEqual(notes[99 % 3])
  })

  it('sends no word equal to the last sent, by instance and path', () => {
    const { teller, sent, pass } = setup()
    teller.want(a)
    pass(FRONT_MS)
    teller.want({ instance: 'n1', path: 'a.md' })
    teller.want(a)
    expect(sent).toHaveLength(1)
    teller.want(null)
    pass(FRONT_MS)
    teller.want(null)
    expect(sent).toEqual([{ seq: 1, note: a }, { seq: 2, note: null }])
  })

  it('tells instance and path alone, whatever else the object handed to it holds', () => {
    const { teller, sent } = setup()
    const open = { instance: 'n1', path: 'a.md', text: 'secret', human: true }
    teller.want(open)
    open.path = 'b.md'
    expect(sent).toEqual([{ seq: 1, note: { instance: 'n1', path: 'a.md' } }])
    expect(Object.keys(sent[0]?.note ?? {})).toEqual(['instance', 'path'])
  })

  it('sends nothing for null before any word, since a plugin starts knowing none', () => {
    const { teller, sent, live } = setup()
    teller.want(null)
    expect(sent).toEqual([])
    expect(live()).toEqual([])
  })

  it('sends a moved note again, the same instance at another path', () => {
    const { teller, sent, pass } = setup()
    teller.want(a)
    pass(FRONT_MS)
    teller.want({ instance: 'n1', path: 'notes/a.md' })
    expect(sent.at(-1)).toEqual({ seq: 2, note: { instance: 'n1', path: 'notes/a.md' } })
  })

  it('sends nothing at the end of a burst that came back to the last word sent', () => {
    const { teller, sent, live, pass } = setup()
    teller.want(a)
    pass(10)
    teller.want(b)
    teller.want(a)
    pass(FRONT_MS)
    expect(sent).toEqual([{ seq: 1, note: a }])
    expect(live()).toEqual([])
  })

  it('turns a held word naming a closed instance to null', () => {
    const { teller, sent, pass } = setup()
    teller.want(a)
    pass(10)
    teller.want(b)
    teller.closed('n2')
    expect(sent).toEqual([{ seq: 1, note: a }])
    pass(FRONT_MS)
    expect(sent).toEqual([{ seq: 1, note: a }, { seq: 2, note: null }])
  })

  it('sends what is held at once when the last word sent names the closed instance, so no front names it after its closed', () => {
    const { teller, sent, live, pass } = setup()
    teller.want(a)
    pass(10)
    teller.want(b)
    teller.closed('n1')
    expect(sent).toEqual([{ seq: 1, note: a }, { seq: 2, note: b }])
    expect(live()).toEqual([])
  })

  it('sends null at once when the last word sent names the closed instance and nothing is held', () => {
    const { teller, sent } = setup()
    teller.want(a)
    teller.closed('n1')
    expect(sent).toEqual([{ seq: 1, note: a }, { seq: 2, note: null }])
  })

  it('sends nothing for a closed instance no word named', () => {
    const { teller, sent, live } = setup()
    teller.want(a)
    teller.closed('n2')
    expect(sent).toEqual([{ seq: 1, note: a }])
    expect(live()).toEqual([])
  })

  it('drops the held word and its timer at the end, and tells nothing after', () => {
    const { teller, sent, live, pass } = setup()
    teller.want(a)
    pass(10)
    teller.want(b)
    expect(live()).toHaveLength(1)
    teller.end()
    expect(live()).toEqual([])
    pass(FRONT_MS)
    teller.want(c)
    teller.closed('n1')
    expect(teller.answer(c)).toBe(null)
    expect(sent).toEqual([{ seq: 1, note: a }])
  })

  it("answers editor.follow with the front now on the same seq, dropping a held word, and counts it as a word", () => {
    const { teller, sent, live, pass } = setup()
    teller.want(a)
    pass(10)
    teller.want(b)
    expect(teller.answer(c)).toEqual({ seq: 2, note: c })
    expect(live()).toEqual([])
    teller.want(c)
    expect(sent).toEqual([{ seq: 1, note: a }])
    teller.want(a)
    expect(sent).toHaveLength(1)
    pass(FRONT_MS)
    expect(sent).toEqual([{ seq: 1, note: a }, { seq: 3, note: a }])
  })

  it('answers a stop with null and keeps counting, so the seq a plugin heard never goes back', () => {
    const { teller, sent, pass } = setup()
    teller.want(a)
    expect(teller.answer(null)).toEqual({ seq: 2, note: null })
    pass(FRONT_MS)
    expect(teller.answer(b)).toEqual({ seq: 3, note: b })
    pass(FRONT_MS)
    teller.want(a)
    expect(sent.at(-1)).toEqual({ seq: 4, note: a })
  })
})
