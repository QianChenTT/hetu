import type { ElectronApplication } from 'playwright'
import { describe, expect, it } from 'vitest'
import { pageAt, setActionLimit, until } from './e2e/helpers.ts'
import { WINDOW_PAINTED } from './waits.ts'

// The e2e helpers' limits with no app started: the default for an action, and the wait that says in its timeout what it
// waited for. The waits' limits are short on purpose: each case is about the message at the limit, not about a real window

// An app with no window open
const bare = { windows: () => [] } as unknown as ElectronApplication
const message = (failure: unknown) => (failure as Error).message

describe('the e2e action limit', () => {
  // Playwright's own is 30 s. A window or a plugin's frame starting is the slowest common wait the default has to hold
  it('is the window limit when launch is given none', () => {
    const set: number[] = []
    setActionLimit({ setDefaultTimeout: ms => set.push(ms) })
    expect(set).toEqual([WINDOW_PAINTED])
  })
})

describe('the e2e until', () => {
  it('names the window pageAt waited for, by its url', async () => {
    const failure = await pageAt(bare, 'hetu://nowhere/', 100).catch((err: unknown) => err) // a short limit so the failure ends fast
    expect(message(failure)).toContain('hetu://nowhere/')
  })

  it('names what a caller gives it in place of the check\'s source', async () => {
    const failure = await until(() => false, 100, 'the row to show').catch((err: unknown) => err) // a short limit so the failure ends fast
    expect(message(failure)).toBe('waited 0.1 s for the row to show')
  })

  it('takes the what with no limit and waits the default limit', async () => {
    let calls = 0
    await until(() => ++calls === 2, 'the second ask')
    expect(calls).toBe(2)
  })

  it('still names the check\'s source when it has no what', async () => {
    const failure = await until(() => [1].length === 2, 100).catch((err: unknown) => err) // a short limit so the failure ends fast
    expect(message(failure)).toContain('.length === 2')
  })
})
