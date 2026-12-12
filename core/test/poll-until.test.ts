import { describe, expect, it } from 'vitest'
import { pollUntil } from './poll-until.ts'

// The one polling wait every test helper hands over to. The limits below are short on purpose: each case is about what
// the wait does at its limit, not about how long a real wait takes

// A short limit and a short interval, so a failing case ends in a fraction of a second
const quick = { timeout: 200, interval: 10 } // short so the failing cases end fast

describe('pollUntil', () => {
  it('passes as soon as the check holds', async () => {
    let calls = 0
    const started = Date.now()
    await pollUntil(() => ++calls === 3, { ...quick, timeout: 5_000 }) // a long limit that a pass must not use up
    expect(calls).toBe(3)
    expect(Date.now() - started).toBeLessThan(2_000)
  })

  it('passes at once for a check that already holds', async () => {
    let calls = 0
    await pollUntil(() => { calls++; return true }, quick)
    expect(calls).toBe(1)
  })

  it('works with an async check', async () => {
    let calls = 0
    await pollUntil(async () => {
      await new Promise(resolve => setTimeout(resolve, 5)) // a check that takes a moment to answer
      return ++calls === 2
    }, quick)
    expect(calls).toBe(2)
  })

  it('fails at its limit naming what it waited for and how long', async () => {
    const started = Date.now()
    const failure = await pollUntil(() => false, { ...quick, what: 'the row to show' }).catch((err: unknown) => err)
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).toBe('waited 0.2 s for the row to show')
    expect(Date.now() - started).toBeLessThan(2_000)
  })

  it('names the check\'s own source text when it has no what', async () => {
    const failure = await pollUntil(async () => {
      return [1, 2, 3].length === 4
    }, quick).catch((err: unknown) => err)
    const message = (failure as Error).message
    expect(message).toContain('waited 0.2 s for ')
    expect(message).toContain('.length === 4')
    expect(message).not.toContain('\n')
  })

  it('keeps a long check\'s source text short', async () => {
    const failure = await pollUntil(() => 'x'.repeat(10) === 'y'.repeat(500) || 'z'.repeat(10) === 'w'.repeat(500), quick).catch((err: unknown) => err)
    expect((failure as Error).message.length).toBeLessThan(400)
  })

  it('carries the message of an error the check threw', async () => {
    const failure = await pollUntil(() => { throw new Error('the page is closed') }, { ...quick, what: 'the title' }).catch((err: unknown) => err)
    expect((failure as Error).message).toBe('waited 0.2 s for the title, the check threw: the page is closed')
  })

  it('keeps polling through a throw and passes once the check holds', async () => {
    let calls = 0
    await pollUntil(() => {
      if (++calls < 3) throw new Error('not yet')
      return true
    }, quick)
    expect(calls).toBe(3)
  })

  it('says nothing of an error when the last answer was a plain no', async () => {
    let calls = 0
    const failure = await pollUntil(() => {
      if (++calls === 1) throw new Error('first only')
      return false
    }, { ...quick, what: 'it' }).catch((err: unknown) => err)
    expect((failure as Error).message).toBe('waited 0.2 s for it')
  })

  it('polls by the interval it is given', async () => {
    let calls = 0
    await pollUntil(() => { calls++; return false }, { timeout: 300, interval: 100, what: 'nothing' }).catch(() => undefined) // a slow poll to count
    expect(calls).toBeLessThanOrEqual(5)
    expect(calls).toBeGreaterThan(1)
  })
})
