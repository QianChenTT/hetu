import { describe, expect, it } from 'vitest'
import { type Front, FRONT_MS } from '../api/editor.ts'
import { FrontTeller } from '../api/front.ts'

// The fold of front words for one connection, which the page's Drawer and the SDK's fake drawer both tell through, on a
// fake clock and timer (D-899)

type Timer = { at: number, run: () => void, cancelled: boolean }

// A teller on a fake clock at 1000. With following, the plugin asked editor.follow at 1000 - FRONT_MS with nothing in
// front, answered seq 1, so the first word told is seq 2 and goes at once
function setup({ following = true } = {}) {
  let now = 1000 - FRONT_MS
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
  if (following) teller.answer(null)
  now = 1000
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
  it('sends the first word at once', () => {
    const { teller, sent, live } = setup()
    teller.offer(a)
    expect(sent).toEqual([{ seq: 2, note: a }])
    expect(live()).toEqual([])
  })

  it('folds a burst inside 50 ms to its last word, sent when the 50 ms end', () => {
    const { teller, sent, live, pass } = setup()
    teller.offer(a)
    pass(10)
    teller.offer(b)
    pass(10)
    teller.offer(c)
    expect(sent).toEqual([{ seq: 2, note: a }])
    expect(live()).toHaveLength(1)
    pass(FRONT_MS - 21)
    expect(sent).toHaveLength(1)
    pass(1)
    expect(sent).toEqual([{ seq: 2, note: a }, { seq: 3, note: c }])
    expect(live()).toEqual([])
  })

  it('sends at once again once 50 ms passed since the last word', () => {
    const { teller, sent, pass } = setup()
    teller.offer(a)
    pass(FRONT_MS)
    teller.offer(b)
    expect(sent).toEqual([{ seq: 2, note: a }, { seq: 3, note: b }])
  })

  it('never sends more than one word in 50 ms under a held Ctrl+Tab', () => {
    const { teller, sent, times, pass } = setup()
    const notes = [a, b, c]
    // A switch each 7 ms for 700 ms: a word at once at 1000, then one at each 50 ms mark up to 1700, the last at 1700
    for (let step = 0; step < 100; step++) {
      teller.offer(notes[step % 3] ?? null)
      pass(7)
    }
    pass(FRONT_MS)
    expect(times).toEqual([1000, 1050, 1100, 1150, 1200, 1250, 1300, 1350, 1400, 1450, 1500, 1550, 1600, 1650, 1700])
    expect(sent.map(word => word.seq)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16])
    // The last word is the last offered, step 99
    expect(sent.at(-1)?.note).toEqual(a)
  })

  it('sends no word equal to the last sent, by instance and path', () => {
    const { teller, sent, pass } = setup()
    teller.offer(a)
    pass(FRONT_MS)
    teller.offer({ instance: 'n1', path: 'a.md' })
    teller.offer(a)
    expect(sent).toHaveLength(1)
    teller.offer(null)
    pass(FRONT_MS)
    teller.offer(null)
    expect(sent).toEqual([{ seq: 2, note: a }, { seq: 3, note: null }])
  })

  it('tells instance and path alone, whatever else the object handed to it holds', () => {
    const { teller, sent } = setup()
    const open = { instance: 'n1', path: 'a.md', text: 'secret', human: true }
    teller.offer(open)
    open.path = 'b.md'
    expect(sent).toEqual([{ seq: 2, note: { instance: 'n1', path: 'a.md' } }])
    expect(Object.keys(sent[0]?.note ?? {})).toEqual(['instance', 'path'])
  })

  it('copies a held word when offered, so a path changed on the object after the offer never goes out', () => {
    const { teller, sent, pass } = setup()
    teller.offer(a)
    pass(10)
    // The drawer hands its live object and the note then moves to a path the plugin may not read
    const open = { instance: 'n2', path: 'b.md', text: 'secret' }
    teller.offer(open)
    open.path = 'private/b.md'
    pass(FRONT_MS)
    expect(sent).toEqual([{ seq: 2, note: a }, { seq: 3, note: { instance: 'n2', path: 'b.md' } }])
    expect(Object.keys(sent[1]?.note ?? {})).toEqual(['instance', 'path'])
  })

  it('copies the answer to editor.follow too, held or told at once', () => {
    const { teller, sent, pass } = setup()
    pass(FRONT_MS)
    const open = { instance: 'n1', path: 'a.md' }
    expect(teller.answer(open)).toEqual({ seq: 2, note: a })
    open.path = 'private/a.md'
    pass(10)
    const other = { instance: 'n2', path: 'b.md' }
    expect(teller.answer(other)).toEqual({ seq: 2, note: a })
    other.path = 'private/b.md'
    pass(FRONT_MS)
    expect(sent).toEqual([{ seq: 3, note: b }])
  })

  it('sends nothing for null before any note was told, since a plugin starts knowing none', () => {
    const { teller, sent, live } = setup()
    teller.offer(null)
    expect(sent).toEqual([])
    expect(live()).toEqual([])
  })

  it('sends a moved note again, the same instance at another path', () => {
    const { teller, sent, pass } = setup()
    teller.offer(a)
    pass(FRONT_MS)
    teller.offer({ instance: 'n1', path: 'notes/a.md' })
    expect(sent.at(-1)).toEqual({ seq: 3, note: { instance: 'n1', path: 'notes/a.md' } })
  })

  it('sends nothing at the end of a burst that came back to the last word sent', () => {
    const { teller, sent, live, pass } = setup()
    teller.offer(a)
    pass(10)
    teller.offer(b)
    teller.offer(a)
    pass(FRONT_MS)
    expect(sent).toEqual([{ seq: 2, note: a }])
    expect(live()).toEqual([])
  })

  it('turns a held word naming a closed instance to null', () => {
    const { teller, sent, pass } = setup()
    teller.offer(a)
    pass(10)
    teller.offer(b)
    teller.closed('n2')
    expect(sent).toEqual([{ seq: 2, note: a }])
    pass(FRONT_MS)
    expect(sent).toEqual([{ seq: 2, note: a }, { seq: 3, note: null }])
  })

  it('sends what is held at once when the last word sent names the closed instance, so no front names it after its closed', () => {
    const { teller, sent, live, pass } = setup()
    teller.offer(a)
    pass(10)
    teller.offer(b)
    teller.closed('n1')
    expect(sent).toEqual([{ seq: 2, note: a }, { seq: 3, note: b }])
    expect(live()).toEqual([])
  })

  it('sends null at once when the last word sent names the closed instance and nothing is held', () => {
    const { teller, sent } = setup()
    teller.offer(a)
    teller.closed('n1')
    expect(sent).toEqual([{ seq: 2, note: a }, { seq: 3, note: null }])
  })

  it('sends nothing for a closed instance no word named', () => {
    const { teller, sent, live } = setup()
    teller.offer(a)
    teller.closed('n2')
    expect(sent).toEqual([{ seq: 2, note: a }])
    expect(live()).toEqual([])
  })

  it('drops the held word and its timer at the end, and tells nothing after', () => {
    const { teller, sent, live, pass } = setup()
    teller.offer(a)
    pass(10)
    teller.offer(b)
    expect(live()).toHaveLength(1)
    teller.end()
    expect(live()).toEqual([])
    pass(FRONT_MS)
    teller.offer(c)
    teller.closed('n1')
    expect(teller.answer(c)).toBe(null)
    expect(teller.stop()).toBe(null)
    expect(sent).toEqual([{ seq: 2, note: a }])
  })
})

describe('the answer to editor.follow', () => {
  it('answers the front now on the next seq once 50 ms passed since the last word', () => {
    const { teller, sent, live, pass } = setup()
    teller.offer(a)
    pass(10)
    teller.offer(b)
    // 10 ms after the last word: answered with that word, the latest held in place of b
    expect(teller.answer(c)).toEqual({ seq: 2, note: a })
    pass(FRONT_MS - 10)
    expect(sent).toEqual([{ seq: 2, note: a }, { seq: 3, note: c }])
    pass(FRONT_MS)
    expect(teller.answer(b)).toEqual({ seq: 4, note: b })
    expect(live()).toEqual([])
    // The answer counts as told, so the same note offered after it is not sent
    teller.offer(b)
    pass(FRONT_MS)
    expect(sent).toEqual([{ seq: 2, note: a }, { seq: 3, note: c }])
  })

  it('answers with the last word sent and its seq inside 50 ms of it, so asking again and again learns nothing events do not', () => {
    const { teller, sent, times, pass } = setup()
    teller.offer(a)
    const answers: (Front | null)[] = []
    for (let step = 0; step < 5; step++) {
      pass(5)
      answers.push(teller.answer(b))
    }
    expect(answers).toEqual([
      { seq: 2, note: a }, { seq: 2, note: a }, { seq: 2, note: a }, { seq: 2, note: a }, { seq: 2, note: a },
    ])
    // What changed reaches the plugin as an event at the window's end, no sooner
    pass(FRONT_MS)
    expect(sent).toEqual([{ seq: 2, note: a }, { seq: 3, note: b }])
    expect(times).toEqual([1000, 1050])
  })

  it('counts a fresh answer as a word for the 50 ms', () => {
    const { teller, sent, times, pass } = setup()
    pass(FRONT_MS)
    expect(teller.answer(a)).toEqual({ seq: 2, note: a })
    pass(10)
    teller.offer(b)
    expect(sent).toEqual([])
    pass(FRONT_MS)
    expect(sent).toEqual([{ seq: 3, note: b }])
    expect(times).toEqual([1100])
  })

  it('still sends at once on a close of the instance last told, inside 50 ms', () => {
    const { teller, sent, times, pass } = setup()
    teller.offer(a)
    pass(10)
    teller.closed('n1')
    expect(sent).toEqual([{ seq: 2, note: a }, { seq: 3, note: null }])
    expect(times).toEqual([1000, 1010])
  })
})

describe('a stop', () => {
  it('answers null on the next seq at once and drops a held word', () => {
    const { teller, sent, live, pass } = setup()
    teller.offer(a)
    pass(10)
    teller.offer(b)
    expect(teller.stop()).toEqual({ seq: 3, note: null })
    expect(live()).toEqual([])
    pass(FRONT_MS)
    expect(sent).toEqual([{ seq: 2, note: a }])
  })

  it('tells nothing after it until the next answer, offers and closes included', () => {
    const { teller, sent, live, pass } = setup()
    teller.offer(a)
    teller.stop()
    pass(FRONT_MS)
    teller.offer(b)
    teller.offer(c)
    teller.closed('n1')
    pass(FRONT_MS)
    expect(sent).toEqual([{ seq: 2, note: a }])
    expect(live()).toEqual([])
  })

  it('keeps counting through a stop and a new follow, so the seq a plugin heard never goes back', () => {
    const { teller, sent, pass } = setup()
    teller.offer(a)
    expect(teller.stop()).toEqual({ seq: 3, note: null })
    pass(FRONT_MS)
    expect(teller.answer(b)).toEqual({ seq: 4, note: b })
    pass(FRONT_MS)
    teller.offer(a)
    expect(sent).toEqual([{ seq: 2, note: a }, { seq: 5, note: a }])
  })

  it('answers a follow inside 50 ms of the stop with the null and its seq, then tells the front at the window end', () => {
    const { teller, sent, times, pass } = setup()
    teller.offer(a)
    pass(FRONT_MS)
    expect(teller.stop()).toEqual({ seq: 3, note: null })
    pass(10)
    expect(teller.answer(b)).toEqual({ seq: 3, note: null })
    pass(FRONT_MS)
    expect(sent).toEqual([{ seq: 2, note: a }, { seq: 4, note: b }])
    expect(times).toEqual([1000, 1100])
  })

  it('tells nothing before the first follow, since a plugin that never asked hears no front', () => {
    const { teller, sent, live } = setup({ following: false })
    teller.offer(a)
    teller.closed('n1')
    expect(sent).toEqual([])
    expect(live()).toEqual([])
    expect(teller.answer(a)).toEqual({ seq: 1, note: a })
    teller.closed('n1')
    expect(sent).toEqual([{ seq: 2, note: null }])
  })
})
