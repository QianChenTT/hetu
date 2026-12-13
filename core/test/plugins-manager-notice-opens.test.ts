import { afterEach, describe, expect, it } from 'vitest'
import type { Caller } from '../api/envelope.ts'
import { FIRST_IN_LINE_MS } from '../api/trusted.ts'
import { cleanup, harness } from './plugins-manager-fakes.ts'

// A click on a notice opens the trusted window only once the request it names was raised FIRST_IN_LINE_MS ago, held in
// main so it doesn't rest on the editor page alone (EP-29.4, A-29)

afterEach(cleanup)

const editor: Caller = { kind: 'window', role: 'editor', n: 1 }
const code = (work: () => unknown) => {
  try {
    work()
    return null
  } catch (err) {
    return (err as { code?: string }).code ?? String(err)
  }
}

async function started() {
  const clock = { now: 1000 }
  // The harness names a delay of 0 unless told otherwise, so the default is asked for by leaving it undefined
  const made = await harness({ pluginsManager: { clock: () => clock.now, confirmDelayMs: undefined } })
  await made.pluginsManager.start()
  const raise = async (change: Parameters<typeof made.pluginsManager.request>[0]) => ((await made.pluginsManager.request(change, editor)) as { held: string }).held
  return { ...made, clock, raise }
}

describe('opening the trusted window from a notice', () => {
  it('refuses throttled until the request it names was raised FIRST_IN_LINE_MS ago', async () => {
    const { pluginsManager, clock, raise } = await started()
    const id = await raise({ kind: 'skipVerification', on: true })
    expect(code(() => pluginsManager.noticeOpens(id))).toBe('throttled')
    clock.now += FIRST_IN_LINE_MS - 1
    expect(code(() => pluginsManager.noticeOpens(id))).toBe('throttled')
    clock.now += 1
    expect(code(() => pluginsManager.noticeOpens(id))).toBeNull()
  })

  it('counts from when that request was raised, not from when it became first in line', async () => {
    const { pluginsManager, clock, raise } = await started()
    const first = await raise({ kind: 'skipVerification', on: true })
    clock.now += FIRST_IN_LINE_MS
    const second = await raise({ kind: 'confirmOff', on: true })
    expect(code(() => pluginsManager.noticeOpens(first))).toBeNull()
    expect(code(() => pluginsManager.noticeOpens('no-such-request'))).toBe('not-found')
    clock.now += FIRST_IN_LINE_MS
    expect(code(() => pluginsManager.noticeOpens(second))).toBeNull()
    // The first leaves, so the second is first in line from now and its own raise time still stands
    await pluginsManager.cancel(first)
    expect(code(() => pluginsManager.noticeOpens(second))).toBeNull()
  })

  it('checks the first in line whatever the click names, a click naming none and one naming a later request included', async () => {
    const { pluginsManager, clock, raise } = await started()
    const first = await raise({ kind: 'skipVerification', on: true })
    const second = await raise({ kind: 'confirmOff', on: true })
    expect(code(() => pluginsManager.noticeOpens(undefined))).toBe('throttled')
    expect(code(() => pluginsManager.noticeOpens(second))).toBe('throttled')
    expect(code(() => pluginsManager.beforeWindowAction('app.openSecurity', undefined))).toBe('throttled')
    expect(code(() => pluginsManager.beforeWindowAction('app.openSecurity', {}))).toBe('throttled')
    clock.now += FIRST_IN_LINE_MS
    expect(code(() => pluginsManager.noticeOpens(undefined))).toBeNull()
    expect(code(() => pluginsManager.noticeOpens(second))).toBeNull()
    await pluginsManager.cancel(first)
    await pluginsManager.cancel(second)
    // Nothing held, so the shell's plugin-list button opens it
    expect(code(() => pluginsManager.noticeOpens(undefined))).toBeNull()
  })

  it('refuses not-found for a request that is not held, one answered or never raised', async () => {
    const { pluginsManager, clock, raise } = await started()
    const id = await raise({ kind: 'skipVerification', on: true })
    clock.now += FIRST_IN_LINE_MS
    expect(code(() => pluginsManager.noticeOpens('no-such-request'))).toBe('not-found')
    await pluginsManager.cancel(id)
    expect(code(() => pluginsManager.noticeOpens(id))).toBe('not-found')
  })

  it('is checked through what main asks before a window\'s action, an action that is none of the two passing, and a click naming none passing while nothing is held', async () => {
    const { pluginsManager, clock, raise } = await started()
    const id = await raise({ kind: 'skipVerification', on: true })
    expect(code(() => pluginsManager.beforeWindowAction('app.openSecurity', { requestId: id }))).toBe('throttled')
    expect(code(() => pluginsManager.beforeWindowAction('app.quit', { requestId: id }))).toBeNull()
    clock.now += FIRST_IN_LINE_MS
    expect(code(() => pluginsManager.beforeWindowAction('app.openSecurity', { requestId: id }))).toBeNull()
    // Nothing held, so a click naming none is the shell's plugin-list button
    await pluginsManager.cancel(id)
    expect(code(() => pluginsManager.beforeWindowAction('app.openSecurity', undefined))).toBeNull()
  })
})
