import { describe, expect, it } from 'vitest'
import { FIRST_IN_LINE_MS, INPUT_DELAY_MS } from '../api/trusted.ts'
import { Arming, type Armed } from '../frontend/trusted/arming.ts'
import { UNHEARD } from '../frontend/trusted/drawn.ts'

// A clock and its timers, moved by at. A timer runs at its time or when at passes it
function started(focusMs = 1000, placedMs = 1000) {
  let now = 0
  let timers: { act: () => void, at: number }[] = []
  const heard: Armed[] = []
  const arming = new Arming(() => now, { focusMs, placedMs }, (act, ms) => {
    const timer = { act, at: now + ms }
    timers.push(timer)
    return () => { timers = timers.filter(one => one !== timer) }
  })
  arming.subscribe(() => heard.push(arming.snapshot()))
  const at = (ms: number) => {
    for (;;) {
      const next = timers.filter(timer => timer.at <= ms).sort((a, b) => a.at - b.at)[0]
      if (next === undefined) break
      timers = timers.filter(timer => timer !== next)
      now = Math.max(now, next.at)
      next.act()
    }
    now = ms
  }
  return { arming, at, heard, waiting: () => timers.length }
}

describe('when the page arms its controls', () => {
  it('greys 200 ms after focus and 1000 ms after something new, from the api constants (D-878)', () => {
    const { arming, at } = started(INPUT_DELAY_MS, FIRST_IN_LINE_MS)
    expect([INPUT_DELAY_MS, FIRST_IN_LINE_MS]).toEqual([200, 1000])
    expect(arming.focusDelayRuns()).toBe(true)
    at(199)
    expect([arming.focusDelayRuns(), arming.snapshot().focus]).toEqual([true, true])
    at(200)
    expect(arming.focusDelayRuns()).toBe(false)
    at(300)
    expect(arming.snapshot().focus).toBe(false)
    at(5000)
    arming.place('request', 'r1')
    arming.place('staging', 's1')
    at(5999)
    expect(arming.snapshot()).toEqual({ focus: false, request: null, staging: null, confirms: false, main: UNHEARD })
    at(6100)
    expect(arming.snapshot()).toEqual({ focus: false, request: 'r1', staging: 's1', confirms: true, main: UNHEARD })
  })

  it('waits the delay after the window shows and after each time it gains focus', () => {
    const { arming, at } = started()
    expect(arming.snapshot().focus).toBe(true)
    at(999)
    expect(arming.snapshot().focus).toBe(true)
    at(1100)
    expect(arming.snapshot().focus).toBe(false)
    at(5000)
    arming.focused()
    expect(arming.snapshot().focus).toBe(true)
    at(6100)
    expect(arming.snapshot().focus).toBe(false)
  })

  it('waits the whole delay again for a focus gained inside it, with one timer waiting', () => {
    const { arming, at, waiting } = started()
    at(900)
    arming.focused()
    expect(waiting()).toBe(1)
    at(1800)
    expect(arming.snapshot().focus).toBe(true)
    at(2000)
    expect(arming.snapshot().focus).toBe(false)
    expect(waiting()).toBe(0)
  })

  // As main's own delay does, which a request the page sends inside counts for nothing
  it('says the delay since the window showed or gained focus still runs, a new request not counting', () => {
    const { arming, at } = started()
    expect(arming.focusDelayRuns()).toBe(true)
    at(1000)
    expect(arming.focusDelayRuns()).toBe(false)
    arming.place('request', 'r1')
    expect(arming.focusDelayRuns()).toBe(false)
    arming.focused()
    expect(arming.focusDelayRuns()).toBe(true)
    at(2000)
    expect(arming.focusDelayRuns()).toBe(false)
  })

  it('arms a request and a staging each by its own delay since it was on the page, never by its first draw', () => {
    const { arming, at } = started()
    at(2000)
    arming.place('staging', 's1')
    expect(arming.snapshot()).toEqual({ focus: false, request: null, staging: null, confirms: false, main: UNHEARD })
    at(2500)
    arming.place('request', 'r1')
    at(3100)
    expect(arming.snapshot()).toEqual({ focus: false, request: null, staging: 's1', confirms: false, main: UNHEARD })
    at(3600)
    expect(arming.snapshot()).toEqual({ focus: false, request: 'r1', staging: 's1', confirms: true, main: UNHEARD })
    arming.place('request', 'r1')
    expect(arming.snapshot().request).toBe('r1')
    arming.place('request', 'r2')
    expect(arming.snapshot()).toEqual({ focus: false, request: null, staging: 's1', confirms: false, main: UNHEARD })
  })

  it('arms the buttons that approve only once the delay passed since the last new one of either kind, one gone since included', () => {
    const { arming, at } = started()
    at(2000)
    expect(arming.snapshot().confirms).toBe(true)
    arming.place('staging', 's1')
    at(3100)
    arming.place('request', 'r1')
    at(3500)
    arming.place('request', null)
    expect(arming.snapshot().confirms).toBe(false)
    at(4000)
    expect(arming.snapshot().confirms).toBe(false)
    at(4200)
    expect(arming.snapshot()).toEqual({ focus: false, request: null, staging: 's1', confirms: true, main: UNHEARD })
  })

  it('waits again for a staging placed after none, though it is one placed before', () => {
    const { arming, at } = started()
    at(2000)
    arming.place('staging', 's1')
    at(3100)
    expect(arming.snapshot().staging).toBe('s1')
    arming.place('staging', null)
    arming.place('staging', 's1')
    expect(arming.snapshot().staging).toBeNull()
  })

  it('is the same object until something changed and tells its listeners only then, until they leave', () => {
    const { arming, at, heard } = started()
    const first = arming.snapshot()
    arming.focused()
    expect(arming.snapshot()).toBe(first)
    expect(heard).toEqual([])
    let more = 0
    const leave = arming.subscribe(() => more++)
    at(1100)
    expect(heard).toEqual([{ focus: false, request: null, staging: null, confirms: true, main: UNHEARD }])
    leave()
    leave()
    arming.focused()
    expect([heard.length, more]).toEqual([2, 1])
  })

  it('holds what main answered through its own delays, and tells of each answer', () => {
    const { arming, at, heard } = started()
    const live = { input: true, confirm: true, says: null }
    arming.answered(live)
    expect(heard).toEqual([{ focus: true, request: null, staging: null, confirms: true, main: live }])
    at(1100)
    arming.place('request', 'r1')
    expect(arming.snapshot()).toEqual({ focus: false, request: null, staging: null, confirms: false, main: live })
    arming.answered(UNHEARD)
    at(2200)
    expect(arming.snapshot()).toEqual({ focus: false, request: 'r1', staging: null, confirms: true, main: UNHEARD })
  })
})
