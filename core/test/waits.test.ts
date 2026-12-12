import { describe, expect, it } from 'vitest'
import { FIRST_IN_LINE_MS, INPUT_DELAY_MS } from '../api/trusted.ts'
import { HOLD_TIMEOUT } from './hold.ts'
import * as exported from './waits.ts'
import { waitsFor } from './waits.ts'

// waits.ts itself: its two sets of values and fast-fail mode. The check that no wait carries a bare number is
// wait-detector.test.ts

const local = waitsFor({})
const ci = waitsFor({ CI: 'true' })
const names = Object.keys(local) as (keyof typeof local)[]

describe('the wait constants', () => {
  it('holds the generic constants and the trusted delays', () => {
    expect(names).toEqual(expect.arrayContaining([
      'DRAWN', 'CORE_ANSWER', 'WINDOW_PAINTED', 'APP_STARTED', 'SETTLED', 'TEST_BODY', 'TEST_HOOKS', 'INPUT_DELAY_WAIT', 'FIRST_IN_LINE_WAIT',
    ]))
  })

  it('exports each one under its own name, from the environment it runs in', () => {
    const here = waitsFor(process.env)
    for (const name of names) expect(exported[name]).toBe(here[name])
  })

  it('gives each a longer value under CI than on a capable machine', () => {
    for (const name of names) expect(ci[name], name).toBeGreaterThan(local[name])
  })

  it.each(['', 'false', '0'])('takes CI=%j as a local run', value => {
    expect(waitsFor({ CI: value })).toEqual(local)
  })

  it('keeps each trusted wait above the delay it waits out, under CI and in fast-fail too', () => {
    for (const set of [local, ci, waitsFor({ HETU_FAST_FAIL: '1' }), waitsFor({ CI: 'true', HETU_FAST_FAIL: '1' })]) {
      expect(set.INPUT_DELAY_WAIT).toBeGreaterThan(INPUT_DELAY_MS)
      expect(set.FIRST_IN_LINE_WAIT).toBeGreaterThan(FIRST_IN_LINE_MS)
    }
  })

  it('folds HOLD_TIMEOUT in from the hooks constant', () => {
    expect(HOLD_TIMEOUT).toBe(exported.TEST_HOOKS)
  })
})

describe('fast-fail mode', () => {
  const fast = (env: NodeJS.ProcessEnv) => waitsFor({ ...env, HETU_FAST_FAIL: '1' })

  // Each value written out: a third of the limit rounded, and never under 1 s, so a 500 ms margin stays 500 ms (a floor
  // never raises a limit). The two trusted waits are their delay, 200 ms and 1000 ms, plus the margin
  it('gives each constant its third on a capable machine', () => {
    expect(fast({})).toEqual({
      DRAWN: 1667, CORE_ANSWER: 1667, WINDOW_PAINTED: 5000, APP_STARTED: 10000, SETTLED: 3333, TEST_BODY: 6667, TEST_HOOKS: 10000,
      TRUSTED_MARGIN: 500, INPUT_DELAY_WAIT: 700, FIRST_IN_LINE_WAIT: 1500,
    })
  })

  it('gives each constant its third under CI', () => {
    expect(fast({ CI: 'true' })).toEqual({
      DRAWN: 5000, CORE_ANSWER: 5000, WINDOW_PAINTED: 15000, APP_STARTED: 30000, SETTLED: 8333, TEST_BODY: 13333, TEST_HOOKS: 20000,
      TRUSTED_MARGIN: 1000, INPUT_DELAY_WAIT: 1200, FIRST_IN_LINE_WAIT: 2000,
    })
  })

  it('floors a third under 1 s at 1 s', () => {
    // CI's margin is 2000 ms, a third is 667 ms, so the floor holds it at 1000 ms
    expect(fast({ CI: 'true' }).TRUSTED_MARGIN).toBe(1000)
  })

  it('leaves the folded-in HOLD_TIMEOUT at 10 s, the hooks constant under fast-fail', () => {
    expect(fast({}).TEST_HOOKS).toBe(10000)
  })

  it('never raises a constant', () => {
    for (const name of names) expect(fast({})[name], name).toBeLessThanOrEqual(local[name])
  })

  it.each(['0', '', 'true', 'yes'])('is on only for HETU_FAST_FAIL=1, not %j', value => {
    expect(waitsFor({ HETU_FAST_FAIL: value })).toEqual(local)
  })
})
