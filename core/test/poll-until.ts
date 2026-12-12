import { vi } from 'vitest'

// The one polling wait of the tests: it asks the check again every interval until it holds, and fails once timeout has
// run out by the clock, saying what it waited for. It is vitest's own vi.waitFor underneath, which counts time by the
// clock (a hand-counted loop drifts by every await in it). The until of the e2e, tier 0, fakes and packaged helpers hand
// over to it and keep their own signatures, their limits coming from waits.ts

export type PollOptions = {
  // How long the wait may last, from waits.ts
  timeout: number
  // How often the check is asked, in ms
  interval: number
  // What the wait is for, said in the failure. Without it the failure holds the check's own source text
  what?: string
}

// The check's source on one line, never more than this long
const SOURCE_LIMIT = 160

const sourceOf = (check: () => unknown) => {
  const text = check.toString().replace(/\s+/g, ' ').trim()
  return text.length > SOURCE_LIMIT ? `${text.slice(0, SOURCE_LIMIT)}...` : text
}

const secondsOf = (ms: number) => `${Number((ms / 1000).toFixed(1))} s`

// What the check answered when it didn't throw: no
class NotYet extends Error {}

// Resolves when check returns something true, sync or async. A check that throws is asked again, as one that said no
export async function pollUntil(check: () => unknown, { timeout, interval, what }: PollOptions): Promise<void> {
  let last: unknown = new NotYet()
  try {
    await vi.waitFor(async () => {
      last = new NotYet()
      try {
        if (!(await check())) throw last
      } catch (err) {
        last = err
        throw err
      }
    }, { timeout, interval })
  } catch {
    const threw = last instanceof NotYet ? undefined : last
    const reason = threw === undefined ? '' : `, the check threw: ${threw instanceof Error ? threw.message : String(threw)}`
    throw new Error(`waited ${secondsOf(timeout)} for ${what ?? sourceOf(check)}${reason}`, threw === undefined ? undefined : { cause: threw })
  }
}
