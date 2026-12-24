import { describe, expect, it } from 'vitest'
import { FIRST_IN_LINE_MS, INPUT_DELAY_MS } from '../api/trusted.ts'
import { HOLD_TIMEOUT } from './hold.ts'
import * as exported from './waits.ts'
import { waitsFor } from './waits.ts'
import unit from '../vitest.config.ts'
import e2e from './e2e/vitest.config.ts'
import installed from './installed/vitest.config.ts'
import look from './look/vitest.config.ts'
import packaged from './packaged/vitest.config.ts'
import tier0 from './tier0/vitest.config.ts'

// waits.ts itself: its two sets of values and fast-fail mode. The check that no wait carries a bare number is
// wait-detector.test.ts

const local = waitsFor({})
const ci = waitsFor({ CI: 'true' })
const names = Object.keys(local) as (keyof typeof local)[]

describe('the wait constants', () => {
  it('holds the generic constants and the trusted delays', () => {
    expect(names).toEqual(expect.arrayContaining([
      'DRAWN', 'CORE_ANSWER', 'FAKE_ANSWER', 'WINDOW_PAINTED', 'APP_STARTED', 'SETTLED', 'TEST_BODY', 'LONG_TEST_BODY', 'TEST_HOOKS', 'DRIVEN_TEST', 'DRIVEN_SEQUENCES', 'DRIVEN_SHORT', 'INPUT_DELAY_WAIT', 'FIRST_IN_LINE_WAIT',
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
      DRAWN: 1667, CORE_ANSWER: 1667, FAKE_ANSWER: 1000, WINDOW_PAINTED: 5000, APP_STARTED: 10000, SETTLED: 3333, TEST_BODY: 6667, LONG_TEST_BODY: 20000, TEST_HOOKS: 10000,
      DRIVEN_TEST: 40000, DRIVEN_SEQUENCES: 80000, DRIVEN_SHORT: 20000,
      TRUSTED_MARGIN: 500, INPUT_DELAY_WAIT: 700, FIRST_IN_LINE_WAIT: 1500,
    })
  })

  it('gives each constant its third under CI', () => {
    expect(fast({ CI: 'true' })).toEqual({
      DRAWN: 5000, CORE_ANSWER: 5000, FAKE_ANSWER: 2667, WINDOW_PAINTED: 15000, APP_STARTED: 30000, SETTLED: 8333, TEST_BODY: 13333, LONG_TEST_BODY: 40000, TEST_HOOKS: 20000,
      DRIVEN_TEST: 80000, DRIVEN_SEQUENCES: 160000, DRIVEN_SHORT: 40000,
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

describe('the fakes\' answer', () => {
  it('holds the 3 s the fakes\' until had, and less than the core\'s answer, locally and under CI', () => {
    expect(local.FAKE_ANSWER).toBe(3_000)
    for (const set of [local, ci]) expect(set.FAKE_ANSWER).toBeLessThan(set.CORE_ANSWER)
  })
})

describe('the long unit body', () => {
  it('holds 60 s locally and twice that under CI, the longest limit a unit body had', () => {
    expect(local.LONG_TEST_BODY).toBe(60_000)
    expect(ci.LONG_TEST_BODY).toBe(120_000)
  })

  it('stays above a plain body and under the driven limits, locally, under CI and in fast-fail', () => {
    for (const set of [local, ci, waitsFor({ HETU_FAST_FAIL: '1' }), waitsFor({ CI: 'true', HETU_FAST_FAIL: '1' })]) {
      expect(set.LONG_TEST_BODY).toBeGreaterThan(set.TEST_BODY)
      expect(set.LONG_TEST_BODY).toBeLessThanOrEqual(set.DRIVEN_SHORT)
    }
  })
})

describe('the driven suites', () => {
  it('holds what each config used before the constants, so nothing loosens on a capable machine', () => {
    expect(local.DRIVEN_TEST).toBe(120_000)
    expect(local.DRIVEN_SHORT).toBe(60_000)
  })

  it('keeps the short driven limit under the full one', () => {
    for (const set of [local, ci, waitsFor({ HETU_FAST_FAIL: '1' })]) expect(set.DRIVEN_SHORT).toBeLessThan(set.DRIVEN_TEST)
  })
})

describe('the six vitest configs', () => {
  const limits = (config: { test?: { testTimeout?: number, hookTimeout?: number } }) => [config.test?.testTimeout, config.test?.hookTimeout]
  const here = waitsFor(process.env)

  it.each([
    ['unit', unit, [here.TEST_BODY, here.TEST_HOOKS]],
    ['e2e', e2e, [here.DRIVEN_TEST, here.DRIVEN_TEST]],
    ['installed', installed, [here.DRIVEN_TEST, here.DRIVEN_SHORT]],
    ['look', look, [here.DRIVEN_SHORT, here.DRIVEN_TEST]],
    ['packaged', packaged, [here.DRIVEN_TEST, here.DRIVEN_SHORT]],
    ['tier 0', tier0, [here.DRIVEN_TEST, here.DRIVEN_TEST]],
  ])('takes the %s config\'s body and hook limits from waits.ts', (_name, config, expected) => {
    expect(limits(config)).toEqual(expected)
  })
})
