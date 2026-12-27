import { vi } from 'vitest'

// The one polling wait of the tests: it asks the check again every interval until it holds, and fails once timeout has
// run out by the clock, saying what it waited for. It is vitest's own vi.waitFor underneath, which counts time by the
// clock (a hand-counted loop drifts by every await in it). The until of the e2e, tier 0, fakes and packaged helpers hand
// over to it and keep their own signatures, their limits coming from waits.ts. Outside a test run, as in npm run attach,
// vi.waitFor throws at once, so a loop of its own waits there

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

// The limit ran out with the check still saying no (or never answering). Callers that treat running out of time as an
// outcome catch this class alone, so a check that throws is never taken for it
export class PollTimeout extends Error {}

// What the check answered when it didn't throw: no
class NotYet extends Error {}

// What the check threw, handed out of vi.waitFor as a plain answer so vi.waitFor doesn't ask again
type Threw = { error: unknown }

type Limits = { timeout: number, interval: number }

// vi.waitFor's part outside a test run: asks until ask resolves, by the clock, and gives up on an ask that never settles
async function waitOutside(ask: () => Promise<void>, { timeout, interval }: Limits): Promise<void> {
  let timer: NodeJS.Timeout | undefined
  const limit = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new NotYet()), timeout) })
  try {
    for (;;) {
      if (await Promise.race([ask().then(() => true, () => false), limit])) return
      await new Promise(resolve => setTimeout(resolve, interval))
    }
  } finally {
    clearTimeout(timer)
  }
}

// Vitest sets VITEST in every process that runs tests
const wait = (ask: () => Promise<void>, limits: Limits): Promise<void> =>
  process.env.VITEST === undefined ? waitOutside(ask, limits) : vi.waitFor(ask, limits)

// Resolves when check returns something true, sync or async. Only a false answer is "not yet": a check that throws
// fails the wait at once with its error, so a red shows in seconds and not at the limit
export async function pollUntil(check: () => unknown, { timeout, interval, what }: PollOptions): Promise<void> {
  const name = () => what ?? sourceOf(check)
  let threw: Threw | undefined
  let asked = false
  try {
    await wait(async () => {
      asked = true
      let answer: unknown
      try {
        answer = await check()
      } catch (err) {
        threw = { error: err }
        return
      }
      if (!answer) throw new NotYet()
    }, { timeout, interval })
  } catch (err) {
    // A wait that failed before it asked anything ran out of no time
    if (!asked) throw err
    throw new PollTimeout(`waited ${secondsOf(timeout)} for ${name()}`)
  }
  if (threw !== undefined) {
    const { error } = threw
    throw new Error(`the check for ${name()} threw: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }
}
