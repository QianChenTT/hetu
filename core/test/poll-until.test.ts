import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PollTimeout, pollUntil } from './poll-until.ts'

// The one polling wait every test helper hands over to. The limits below are short on purpose: each case is about what
// the wait does at its limit, not about how long a real wait takes

// A short limit and a short interval, so a failing case ends in a fraction of a second
const quick = { timeout: 200, interval: 10 } // short so the failing cases end fast
// A long limit for the cases that must end at once: a throw that waited it out would show
const long = { timeout: 5_000, interval: 10 } // far longer than any case takes
// On the fake clock a limit costs no real time
const clocked = { timeout: 300 } // the fake clock runs it at once

describe('pollUntil', () => {
  it('passes as soon as the check holds', async () => {
    let calls = 0
    await pollUntil(() => ++calls === 3, { ...quick, timeout: 5_000 }) // a long limit that a pass must not use up
    expect(calls).toBe(3)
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
    const failure = await pollUntil(() => false, { ...quick, what: 'the row to show' }).catch((err: unknown) => err)
    expect(failure).toBeInstanceOf(PollTimeout)
    expect((failure as Error).message).toBe('waited 0.2 s for the row to show')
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

  it('fails at once with the error a check threw, not at its limit', async () => {
    let calls = 0
    const failure = await pollUntil(() => { calls++; throw new Error('the page is closed') }, { ...long, what: 'the title' }).catch((err: unknown) => err)
    expect(calls).toBe(1)
    expect(failure).not.toBeInstanceOf(PollTimeout)
    expect((failure as Error).message).toBe('the check for the title threw: the page is closed')
    expect(((failure as Error).cause as Error).message).toBe('the page is closed')
  })

  it('fails at once on an async check that rejects, naming the check\'s source text without a what', async () => {
    let calls = 0
    const failure = await pollUntil(async () => { calls++; throw new Error('gone') }, long).catch((err: unknown) => err)
    expect(calls).toBe(1)
    expect((failure as Error).message).toContain('threw: gone')
    expect((failure as Error).message).toContain('calls++')
  })

  it('keeps asking through plain no answers and fails at once when a later ask throws', async () => {
    let calls = 0
    const failure = await pollUntil(() => {
      if (++calls === 3) throw new Error('it broke')
      return false
    }, { ...long, what: 'it' }).catch((err: unknown) => err)
    expect(calls).toBe(3)
    expect((failure as Error).message).toBe('the check for it threw: it broke')
  })

  it('fails at its limit, naming what it waited for, on an async check that never settles', async () => {
    const failure = await pollUntil(() => new Promise<boolean>(() => {}), { ...quick, what: 'a reply that never comes' }).catch((err: unknown) => err)
    expect(failure).toBeInstanceOf(PollTimeout)
    expect((failure as Error).message).toBe('waited 0.2 s for a reply that never comes')
  })

  // npm run attach waits by it with no test run around it, where vitest's own wait throws at once
  it('waits, times out and hands on a throw the same in plain Node, outside a test run', () => {
    const script = `
      const { PollTimeout, pollUntil } = await import(${JSON.stringify(pathToFileURL(path.join(import.meta.dirname, 'poll-until.ts')).href)})
      const quick = ${JSON.stringify(quick)}
      const failed = (check, what) => pollUntil(check, { ...quick, what }).then(() => 'passed', err => [err instanceof PollTimeout, err.message])
      let calls = 0
      const passed = await failed(async () => ++calls === 3, 'the third ask')
      console.log(JSON.stringify([passed, calls, await failed(() => false, 'the row'), await failed(() => new Promise(() => {}), 'a reply'), await failed(() => { throw new Error('gone') }, 'the title')]))
    `
    const { VITEST: _, ...env } = process.env
    const printed = execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', env })
    expect(JSON.parse(printed)).toEqual(['passed', 3, [true, 'waited 0.2 s for the row'], [true, 'waited 0.2 s for a reply'], [false, 'the check for the title threw: gone']])
  })

  describe('the interval, on vitest\'s fake timers', () => {
    afterEach(() => { vi.useRealTimers() })

    // vi.waitFor ends at its limit by the real clock and advances the fake clock one interval at each real tick, so how
    // many asks fit in the limit depends on how busy the machine is. What the interval decides holds on any machine: the
    // fake clock moves by exactly one interval between one ask and the next
    const gaps = async (interval: number) => {
      vi.useFakeTimers()
      const at: number[] = []
      const failure = await pollUntil(() => { at.push(Date.now()); return false }, { ...clocked, interval, what: 'nothing' }).catch((err: unknown) => err)
      expect(failure).toBeInstanceOf(PollTimeout)
      expect(at.length, 'asks made').toBeGreaterThanOrEqual(2)
      return at.slice(1).map((time, i) => time - at[i]!)
    }

    it('asks again once per interval until the limit', async () => {
      expect(new Set(await gaps(100))).toEqual(new Set([100]))
    })

    it('asks more often for a shorter interval', async () => {
      expect(new Set(await gaps(50))).toEqual(new Set([50]))
    })
  })
})
