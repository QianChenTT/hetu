import { describe, expect, it } from 'vitest'
import { FIRST_IN_LINE_MS, INPUT_DELAY_MS } from '../api/trusted.ts'
import { HOLD_TIMEOUT } from './hold.ts'
import * as exported from './waits.ts'
import { waitsFor } from './waits.ts'

// waits.ts itself: its two sets of values and fast-fail mode. The check that no wait carries a bare number is
// waits-literal.test.ts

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

  it('divides each constant by 3 and floors it at 1 s', () => {
    for (const [base, quick] of [[local, fast({})], [ci, fast({ CI: 'true' })]] as const) {
      for (const name of names) {
        // The trusted waits are a delay plus a margin: only the margin is a limit, the delay is a fact
        const fixed = name === 'INPUT_DELAY_WAIT' ? INPUT_DELAY_MS : name === 'FIRST_IN_LINE_WAIT' ? FIRST_IN_LINE_MS : 0
        const limit = base[name] - fixed
        expect(quick[name] - fixed, name).toBe(Math.min(limit, Math.max(Math.round(limit / 3), 1000)))
      }
    }
  })

  it('divides a long constant exactly by 3', () => {
    expect(fast({}).TEST_BODY).toBe(Math.round(local.TEST_BODY / 3))
    expect(fast({ CI: 'true' }).APP_STARTED).toBe(Math.round(ci.APP_STARTED / 3))
  })

  it('floors a short constant at 1 s', () => {
    expect(fast({}).DRAWN).toBe(1667)
    expect(fast({ CI: 'true' }).DRAWN).toBe(Math.max(Math.round(ci.DRAWN / 3), 1000))
    expect(fast({}).TRUSTED_MARGIN).toBeGreaterThanOrEqual(500)
    expect(fast({}).TRUSTED_MARGIN).toBeLessThanOrEqual(local.TRUSTED_MARGIN)
  })

  it('never raises a constant', () => {
    for (const name of names) expect(fast({})[name], name).toBeLessThanOrEqual(local[name])
  })

  it.each(['0', '', 'true', 'yes'])('is on only for HETU_FAST_FAIL=1, not %j', value => {
    expect(waitsFor({ HETU_FAST_FAIL: value })).toEqual(local)
  })
})
