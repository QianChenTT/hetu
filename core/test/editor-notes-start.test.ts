import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultLimits } from '../api/limits.ts'
import { countMessage, newRate } from '../api/rate.ts'
import { draftKey, LIST, MAX_LISTED } from '../frontend/editor/drafts.ts'
import { CoreLink } from '../frontend/editor/link.ts'
import type { Editors, NoteNotice } from '../frontend/editor/note-types.ts'
import { Notes } from '../frontend/editor/notes.ts'

// A start with many drafts against the core's own count of a window's messages and its real limits

// How long the core here takes to answer, about the least a real one does, so the window asks as fast as it can
const ANSWER_MS = 1
// Time enough for any start here, gone by a tenth of a second at a time
const STEPS = 600
const STEP_MS = 100
// Five drafts' start in answers one after another: the list, then two goes of four notes and of the fifth, each note's
// four reads of its keys, its own read and four more of its keys
const FEW_MS = (1 + 2 * (4 + 1 + 4)) * ANSWER_MS
// Time for what the human does by hand to be answered, while most of the start's notes still wait
const HAND_MS = 100
// The calls each plugin here has asked for, three of them asking far more than a second's rate
const PLUGIN_CALLS = 900
const PLUGINS = ['one', 'two', 'three']
// What the page lets its paced work and a start send in any second, four fifths of the rate, and the two calls no turn
// counts: the subscription and the read of the list
const PACED_MOST = defaultLimits.messagesPerSecond * 0.8 + 2

const pathOf = (n: number) => `n${n}.md`

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  // Hashed at once, not on another thread, which the fake time would run past
  vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (_, data) => new Uint8Array(createHash('sha256').update(data as Uint8Array).digest()).buffer)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

// A window whose storage holds a draft for each of count notes, the newest last, listed as the window lists them. Like
// the router, the core here counts each message and answers a call over the rate throttled
async function startedWith(count: number, listed: string[] = [], draftOf: (n: number) => string = () => 'kept') {
  const space = new Map<string, unknown>()
  const paths = Array.from({ length: count }, (_, n) => pathOf(n))
  for (const [n, path] of paths.entries()) space.set(await draftKey(path), { path, base: 'v', text: draftOf(n), at: n + 1, edits: [] })
  // The paths no note is at
  const gone = new Set<string>()
  space.set(LIST, [...listed, ...paths].slice(-MAX_LISTED))
  const rate = newRate()
  let hear: (message: unknown) => void = () => {}
  const sent: { action: string, path?: string, at: number }[] = []
  const refused: string[] = []
  const answer = (action: string, args: { key: string, path: string, value: unknown }) => {
    if (action === 'luoshu.read') return gone.has(args.path) ? undefined : { path: args.path, text: 'note', version: 'v' }
    if (action === 'luoshu.write') return { version: 'w' }
    if (action === 'storage.set') space.set(args.key, args.value)
    if (action === 'storage.delete') space.delete(args.key)
    return action === 'storage.get' ? space.get(args.key) ?? null : null
  }
  const link = new CoreLink({
    listen: next => { hear = next },
    send: message => {
      const call = message as { kind: string, id: number, action: string, args: { key: string, path: string, value: unknown } }
      const verdict = countMessage(rate, performance.now(), name => defaultLimits[name])
      if (call.kind !== 'call') return
      sent.push({ action: call.action, path: call.args?.path, at: performance.now() })
      if (verdict !== 'pass') refused.push(call.action)
      const result = verdict === 'pass' ? answer(call.action, call.args) : undefined
      const reply = verdict !== 'pass' ? { ok: false, refusal: { code: 'throttled' } }
        : result === undefined && call.action === 'luoshu.read' ? { ok: false, refusal: { code: 'not-found' } } : { ok: true, result }
      setTimeout(() => hear({ v: 1, kind: 'reply', id: call.id, ...reply }), ANSWER_MS)
    },
  })
  link.start()
  const texts = new Map<string, string>()
  const editors: Editors = {
    create: (instance, text) => void texts.set(instance, text), text: instance => texts.get(instance) ?? '', composing: () => false,
    replace: () => {}, destroy: () => {}, moved: () => {},
  }
  const offered: string[] = []
  const notes = new Notes(link, editors, (notice: NoteNotice) => {
    if (notice.kind === 'draft') offered.push(notice.path)
    return true
  })
  notes.start()
  let done = false
  const start = () => void notes.openDrafts(() => {}).then(() => { done = true })
  const run = async () => {
    for (let step = 0; step < STEPS && !done; step++) await vi.advanceTimersByTimeAsync(STEP_MS)
    expect(done).toBe(true)
  }
  const tabs = () => [...notes.opened.values()].map(note => note.path)
  // An event from the core, numbered as the router numbers them
  let seq = 0
  const changed = (path: string, from?: string) => hear({ v: 1, kind: 'event', topic: 'luoshu.changed', seq: ++seq, path, from })
  const pass = () => vi.advanceTimersByTimeAsync(HAND_MS)
  // What the human does, done once answered
  const hand = async <T>(work: Promise<T>) => {
    await pass()
    return work
  }
  // The most messages sent within any one second
  const most = () => sent.reduce((found, call, n) => {
    let first = found.first
    while (call.at - sent[first]!.at >= 1000) first++
    return { first, count: Math.max(found.count, n - first + 1) }
  }, { first: 0, count: 0 }).count
  return { notes, link, sent, refused, offered, tabs, start, run, gone, changed, pass, hand, most, done: () => done }
}

// A start under way with the note kept first, so opened last, opened by hand before its turn
async function openedByHand() {
  const path = pathOf(0)
  const window = await startedWith(100)
  window.start()
  while (window.tabs().length === 0) await window.pass()
  const instance = await window.hand(window.notes.open(path))
  const close = () => window.hand(window.notes.close(instance, () => {}))
  const rename = async (to: string) => {
    window.gone.add(path)
    window.changed(to, path)
    await window.pass()
  }
  const remove = async () => {
    window.gone.add(path)
    window.changed(path)
    await window.pass()
  }
  const ended = async () => {
    expect(window.done()).toBe(false)
    await window.run()
    expect(window.refused).toEqual([])
  }
  const of = (tab: string) => window.tabs().filter(each => each === tab).length
  return { ...window, instance, close, rename, remove, ended, of }
}

describe('a start with many drafts', () => {
  it.each([150, 500])('offers each of the %i kept that are listed, once, the newest first, with no call refused', async count => {
    const window = await startedWith(count)
    window.start()
    await window.run()
    const newestFirst = Array.from({ length: Math.min(count, MAX_LISTED) }, (_, n) => pathOf(count - 1 - n))
    expect(window.refused).toEqual([])
    expect(window.tabs()).toEqual(newestFirst)
    expect(window.offered).toEqual(newestFirst)
  })

  it('refuses no call for paths listed with no draft left', async () => {
    const window = await startedWith(0, Array.from({ length: MAX_LISTED }, (_, n) => pathOf(n)))
    window.start()
    await window.run()
    expect(window.refused).toEqual([])
    expect(window.tabs()).toEqual([])
  })

  it('sends a save the human makes during it before the notes still to open', async () => {
    const window = await startedWith(150)
    window.start()
    // Until a tab is there to type in, with most still to open
    while (window.tabs().length === 0) await vi.advanceTimersByTimeAsync(STEP_MS)
    expect(window.done()).toBe(false)
    const [instance] = window.notes.opened.keys()
    const before = window.sent.length
    window.notes.changed(instance!)
    const saved = window.notes.save(instance!)
    expect(window.sent[before]!.action).toBe('luoshu.write')
    await window.run()
    expect(await saved).toBe('saved')
    expect(window.refused).toEqual([])
  })

  it.each<[string, (window: Awaited<ReturnType<typeof openedByHand>>) => Promise<unknown>]>([
    ['closed with its offer not answered', async ({ close }) => close()],
    ['typed in and closed, its text kept', async ({ notes, instance, close }) => {
      notes.changed(instance)
      await close()
    }],
    ['its draft discarded and closed', async ({ notes, instance, hand, close }) => {
      await hand(notes.discard(instance))
      await close()
    }],
    ['its draft restored, saved and closed', async ({ notes, instance, hand, pass, close }) => {
      notes.restore(instance)
      await pass()
      expect(await hand(notes.save(instance))).toBe('saved')
      await close()
    }],
    ['deleted and closed', async ({ remove, close }) => {
      await remove()
      await close()
    }],
    ['its draft discarded, closed and then deleted', async ({ notes, instance, hand, close, remove }) => {
      await hand(notes.discard(instance))
      await close()
      await remove()
    }],
  ])('brings no tab back for a note the human %s before its turn', async (_name, act) => {
    const window = await openedByHand()
    await act(window)
    expect(window.of(pathOf(0))).toBe(0)
    const offers = () => window.offered.filter(path => path === pathOf(0)).length
    const byHand = offers()
    await window.ended()
    expect(window.of(pathOf(0))).toBe(0)
    expect(offers()).toBe(byHand)
    expect(window.tabs()).toHaveLength(99)
  })

  it.each([['renamed', 'b.md'], ['moved with its folder', 'moved/n0.md']])('brings no tab back at the path of a note %s before its turn', async (_name, to) => {
    const window = await openedByHand()
    await window.rename(to)
    await window.ended()
    expect([window.of(pathOf(0)), window.of(to)]).toEqual([0, 1])
    expect(window.tabs()).toHaveLength(100)
  })

  it('brings no tab back for a note renamed, then closed under its new path', async () => {
    const window = await openedByHand()
    await window.rename('b.md')
    await window.close()
    await window.ended()
    expect([window.of(pathOf(0)), window.of('b.md')]).toEqual([0, 0])
    expect(window.tabs()).toHaveLength(99)
  })

  it('brings no tab back for a note renamed onto a listed path no note was at, then closed', async () => {
    const to = pathOf(50)
    const window = await startedWith(100)
    window.gone.add(to)
    window.start()
    while (window.tabs().length === 0) await window.pass()
    const instance = await window.hand(window.notes.open(pathOf(0)))
    window.gone.add(pathOf(0))
    window.gone.delete(to)
    window.changed(to, pathOf(0))
    await window.pass()
    await window.hand(window.notes.close(instance, () => {}))
    expect(window.done()).toBe(false)
    await window.run()
    expect(window.tabs()).not.toContain(to)
    expect(window.tabs()).toHaveLength(98)
  })

  it('leaves the one tab of a note closed and opened anew before its turn', async () => {
    const window = await openedByHand()
    await window.close()
    await window.hand(window.notes.open(pathOf(0)))
    await window.ended()
    expect(window.of(pathOf(0))).toBe(1)
    expect(window.tabs()).toHaveLength(100)
  })

  it('leaves the one tab of a note made at a path renamed away and opened before its turn', async () => {
    const window = await openedByHand()
    await window.rename('b.md')
    window.gone.delete(pathOf(0))
    await window.hand(window.notes.open(pathOf(0)))
    await window.ended()
    expect([window.of(pathOf(0)), window.of('b.md')]).toEqual([1, 1])
    expect(window.tabs()).toHaveLength(101)
  })

  // Each path's calls: its four keys, then a note's read and four keys again, or its read and the seven that drop a draft
  // already in the note, or for a note that is gone the read, the five that take its draft aside and four keys
  it.each([['holding a draft', 9, 'kept', false], ['whose draft landed', 12, 'note', false], ['that is gone', 14, 'kept', true]])(
    'asks the core for a note %s %i times', async (_name, calls, text, gone) => {
      const window = await startedWith(1, [], () => text)
      if (gone) window.gone.add(pathOf(0))
      window.start()
      await window.run()
      // Less the subscription, and the list's own read beside them
      expect(window.sent.filter(call => call.action !== 'events.subscribe')).toHaveLength(1 + calls)
    })

  // 88 is as many as the first second's room takes at nine calls a note, so a note charged less than it asks shows there
  it.each([[88, 'landed'], [MAX_LISTED, 'landed'], [88, 'gone'], [MAX_LISTED, 'gone']])(
    'refuses no call where each of %i drafts is of a note %s', async (count, kind) => {
      const window = await startedWith(count, [], () => (kind === 'landed' ? 'note' : 'kept'))
      if (kind === 'gone') for (let n = 0; n < count; n++) window.gone.add(pathOf(n))
      window.start()
      await window.run()
      expect(window.refused).toEqual([])
      expect(window.most()).toBeLessThanOrEqual(PACED_MOST)
      expect(window.tabs()).toHaveLength(kind === 'gone' ? count : 0)
    })

  it('stays under the rate in any second with plugins asking all they can beside it', async () => {
    const window = await startedWith(MAX_LISTED, [], n => (n % 3 === 0 ? 'note' : 'kept'))
    for (let n = 1; n < MAX_LISTED; n += 3) window.gone.add(pathOf(n))
    const asked = PLUGINS.flatMap(plugin => Array.from({ length: PLUGIN_CALLS }, () => window.link.call('gate.reach', { plugin })))
    window.start()
    await window.run()
    // What the plugins still wait for goes out at the page's pace
    let answered: Awaited<(typeof asked)[number]>[] | null = null
    void Promise.all(asked).then(replies => { answered = replies })
    for (let step = 0; step < STEPS && answered === null; step++) await vi.advanceTimersByTimeAsync(STEP_MS)
    expect(window.refused).toEqual([])
    expect(answered!.filter(reply => !reply.ok)).toEqual([])
    expect(window.most()).toBeLessThanOrEqual(PACED_MOST)
  })

  it('waits for no turn with a few drafts', async () => {
    const window = await startedWith(5)
    window.start()
    await vi.advanceTimersByTimeAsync(FEW_MS)
    expect(window.done()).toBe(true)
    expect(window.sent.filter(call => call.action !== 'events.subscribe')).toHaveLength(46)
  })
})
