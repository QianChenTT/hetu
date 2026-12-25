import { describe, expect, it } from 'vitest'
import type { Change } from '../api/changes.ts'
import { CONSENT_LAPSE_MS } from '../api/changes.ts'
import { Requests, type HoldRefusal, type RequestHost } from '../backend/plugins-manager/requests.ts'

// A host that counts how often firstChanged was called, keeps what it named and whose clock the test moves
function fake() {
  const seen = { first: 0, changed: 0, named: [] as (string | null)[] }
  const clock = { now: 0 }
  const stopped = { refuses: false }
  const host: RequestHost = {
    effect: () => 'widens',
    refuses: () => stopped.refuses,
    fingerprint: async () => 'same',
    exclusive: work => work(),
    applyNow: async () => undefined,
    record: async () => 'landed',
    view: () => null,
    fault: () => {},
    confirmOff: () => false,
    declined: () => {},
    changed: () => { seen.changed++ },
    firstChanged: request => {
      seen.first++
      seen.named.push(request)
    },
    clock: () => clock.now,
    delayMs: 0,
    recording: { drain: async () => 0, resume: () => {} },
  }
  return { requests: new Requests(host), seen, clock, stopped }
}

const skip: Change = { kind: 'skipVerification', on: true }
const off: Change = { kind: 'confirmOff', on: true }
const consent: Change = {
  kind: 'consent.ask', plugin: 'alpha', client: 'client-1', clientHost: null, name: null, redirect: null, redirectHost: null, field: 'claude#1',
}

const idOf = (answer: string | HoldRefusal) => {
  if (typeof answer !== 'string') throw new Error(answer.code)
  return answer
}

describe('Requests tells the host when the request first in line changes', () => {
  it('tells firstChanged when a request becomes first with none before it (D-800)', () => {
    const { requests, seen } = fake()
    idOf(requests.raise(skip, null, 16))
    expect(seen.first).toBe(1)
  })

  it('tells firstChanged when the first is cancelled and the next becomes first (D-800)', async () => {
    const { requests, seen } = fake()
    const first = idOf(requests.raise(skip, null, 16))
    idOf(requests.raise(off, null, 16))
    expect(seen.first).toBe(1)
    await requests.cancel(first)
    expect(seen.first).toBe(2)
    expect(requests.pending()).toHaveLength(1)
  })

  it('tells firstChanged when the first is confirmed and none is left (D-800)', async () => {
    const { requests, seen } = fake()
    const first = idOf(requests.raise(skip, null, 16))
    expect(seen.first).toBe(1)
    await requests.confirm(first, { press: { request: first, seenMs: 0, draw: 1 }, draw: 1 })
    expect(seen.first).toBe(2)
    expect(requests.pending()).toEqual([])
  })

  it('names the request that came first, and null once none is left (EP-88)', async () => {
    const { requests, seen } = fake()
    const first = idOf(requests.raise(skip, null, 16))
    const second = idOf(requests.raise(off, null, 16))
    await requests.cancel(first)
    await requests.cancel(second)
    expect(seen.named).toEqual([first, second, null])
  })

  it('tells nothing when a request is raised behind the first (D-800)', () => {
    const { requests, seen } = fake()
    idOf(requests.raise(skip, null, 16))
    const before = seen.first
    idOf(requests.raise(off, null, 16))
    expect(seen.first - before).toBe(0)
    expect(seen.first).toBe(1)
  })

  it('tells nothing when the same change is asked again and finds its id (D-800)', () => {
    const { requests, seen } = fake()
    const first = idOf(requests.raise(skip, null, 16))
    const before = seen.first
    expect(requests.raise(skip, null, 16)).toBe(first)
    expect(seen.first - before).toBe(0)
    expect(seen.first).toBe(1)
  })

  it('tells firstChanged when the first lapses (D-800)', () => {
    const { requests, seen, clock } = fake()
    idOf(requests.raise(consent, 'alpha', 16))
    expect(seen.first).toBe(1)
    clock.now = CONSENT_LAPSE_MS
    expect(requests.pending()).toEqual([])
    expect(seen.first).toBe(2)
  })
})

describe('Requests holds nothing the host refuses (EP-29.17)', () => {
  it('answers not-granted for a new change and for one it holds already', () => {
    const { requests, stopped } = fake()
    const first = idOf(requests.raise(skip, null, 16))
    stopped.refuses = true
    expect(requests.raise(off, null, 16)).toEqual({ code: 'not-granted' })
    expect(requests.raise(skip, null, 16)).toEqual({ code: 'not-granted' })
    expect(requests.changes().map(one => one.id)).toEqual([first])
  })
})
