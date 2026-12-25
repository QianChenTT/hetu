import { describe, expect, it } from 'vitest'
import type { Change } from '../api/changes.ts'
import { FIRST_IN_LINE_MS } from '../api/trusted.ts'
import { Requests, type RequestHost } from '../backend/plugins-manager/requests.ts'
import type { SecurityView } from '../backend/security-view/header.ts'
import { createSecurityView } from '../backend/security-view/security-view.ts'
import { pressOn } from './plugins-manager-fakes.ts'
import { seenWindow } from './seen-window.ts'

// A Confirm is judged by its own press, however long it waits behind another change (EP-88): the real requests and the
// real trusted window on one clock moved by hand

const skip: Change = { kind: 'skipVerification', on: true }
const off: Change = { kind: 'confirmOff', on: true }
const code = (work: Promise<unknown>) => work.then(() => null, (err: { code?: string }) => err.code ?? String(err))

function made(view: SecurityView | null = createSecurityView()) {
  const seen = seenWindow()
  const applied: Change[] = []
  let last: Promise<unknown> = Promise.resolve()
  const host: RequestHost = {
    effect: () => 'widens',
    fingerprint: async () => 'same',
    // One change at a time, each after the one before it
    exclusive: work => {
      const run = last.then(work)
      last = run.catch(() => {})
      return run
    },
    applyNow: async change => void applied.push(change),
    record: async () => 'landed',
    view: () => view,
    fault: () => {},
    confirmOff: () => false,
    declined: () => {},
    changed: () => {},
    firstChanged: request => seen.window.first(request),
    clock: seen.clock,
    delayMs: FIRST_IN_LINE_MS,
    recording: { drain: async () => 0, resume: () => {} },
  }
  const requests = new Requests(host)
  const raise = (change: Change) => requests.raise(change, null, 16) as string
  // As the router does it: the press taken as the call arrives, then handed on
  const confirm = (id: string, draw = 1) => code(requests.confirm(id, { press: seen.take(), draw }))
  // Another change that takes until it is ended
  const busy = () => {
    let end = () => {}
    void host.exclusive(() => new Promise<void>(resolve => { end = resolve }))
    return async () => {
      await Promise.resolve()
      end()
    }
  }
  return { ...seen, requests, raise, confirm, busy, applied }
}

describe('a Confirm that waits behind another change', () => {
  // Contract run 4
  it('is refused when its press saw the request for 300 ms, though it waits 2 s more with a click elsewhere meanwhile', async () => {
    const { raise, open, say, pass, click, confirm, busy, applied } = made()
    const id = raise(skip)
    open()
    say({ request: id })
    pass(300)
    const end = busy()
    click()
    const early = confirm(id)
    pass(2000)
    click()
    await end()
    expect(await early).toBe('throttled')
    expect(applied).toEqual([])
    // The click made meanwhile saw it long enough and is still there for a call of its own
    expect(await confirm(id)).toBeNull()
    expect(applied).toEqual([skip])
  })

  it('counts when its press saw the request for 1 s, whatever the window did while it waited', async () => {
    const { raise, open, say, pass, click, confirm, busy, windows, applied } = made()
    const id = raise(skip)
    open()
    say({ request: id })
    pass(FIRST_IN_LINE_MS)
    const end = busy()
    click()
    const honest = confirm(id)
    pass(2000)
    windows[0]!.emit('focus')
    await end()
    expect(await honest).toBeNull()
    expect(applied).toEqual([skip])
  })
})

describe('the press a Confirm comes with', () => {
  it.each([['on', createSecurityView()], ['off', null]] as const)('is needed, on that request and in that drawing, the security view %s', async (_name, view) => {
    const { requests, raise, applied } = made(view)
    const first = raise(skip)
    const second = raise(off)
    expect(await code(requests.confirm(first, { press: null, draw: 1 }))).toBe('throttled')
    expect(await code(requests.confirm(first, { press: pressOn(null), draw: 1 }))).toBe('throttled')
    expect(await code(requests.confirm(first, { press: pressOn(second), draw: 1 }))).toBe('throttled')
    expect(await code(requests.confirm(second, { press: pressOn(first), draw: 1 }))).toBe('throttled')
    expect(await code(requests.confirm(first, { press: pressOn(first), draw: 2 }))).toBe('throttled')
    expect(applied).toEqual([])
    expect(await code(requests.confirm(first, { press: pressOn(first), draw: 1 }))).toBeNull()
    expect(applied).toEqual([skip])
  })

  it('saw the request for 1 s to the ms while the security view is on, which off asks for no second', async () => {
    const on = made()
    const id = on.raise(skip)
    expect(await code(on.requests.confirm(id, { press: pressOn(id, { seenMs: FIRST_IN_LINE_MS - 1 }), draw: 1 }))).toBe('throttled')
    expect(await code(on.requests.confirm(id, { press: pressOn(id, { seenMs: FIRST_IN_LINE_MS }), draw: 1 }))).toBeNull()
    const none = made(null)
    const other = none.raise(skip)
    expect(await code(none.requests.confirm(other, { press: pressOn(other, { seenMs: 0 }), draw: 1 }))).toBeNull()
  })
})
