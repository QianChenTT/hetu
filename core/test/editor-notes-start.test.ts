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
async function startedWith(count: number, listed: string[] = []) {
  const space = new Map<string, unknown>()
  const paths = Array.from({ length: count }, (_, n) => pathOf(n))
  for (const [n, path] of paths.entries()) space.set(await draftKey(path), { path, base: 'v', text: 'kept', at: n + 1, edits: [] })
  space.set(LIST, [...listed, ...paths].slice(-MAX_LISTED))
  const rate = newRate()
  let hear: (message: unknown) => void = () => {}
  const sent: { action: string, path?: string }[] = []
  const refused: string[] = []
  const answer = (action: string, args: { key: string, path: string }) => {
    if (action === 'luoshu.read') return { path: args.path, text: 'note', version: 'v' }
    if (action === 'luoshu.write') return { version: 'w' }
    return action === 'storage.get' ? space.get(args.key) ?? null : null
  }
  const link = new CoreLink({
    listen: next => { hear = next },
    send: message => {
      const call = message as { kind: string, id: number, action: string, args: { key: string, path: string } }
      const verdict = countMessage(rate, performance.now(), name => defaultLimits[name])
      if (call.kind !== 'call') return
      sent.push({ action: call.action, path: call.args?.path })
      if (verdict !== 'pass') refused.push(call.action)
      const reply = verdict === 'pass' ? { ok: true, result: answer(call.action, call.args) } : { ok: false, refusal: { code: 'throttled' } }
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
  let done = false
  const start = () => void notes.openDrafts(() => {}).then(() => { done = true })
  const run = async () => {
    for (let step = 0; step < STEPS && !done; step++) await vi.advanceTimersByTimeAsync(STEP_MS)
    expect(done).toBe(true)
  }
  const tabs = () => [...notes.opened.values()].map(note => note.path)
  return { notes, sent, refused, offered, tabs, start, run, done: () => done }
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

  it('waits for no turn with a few drafts', async () => {
    const window = await startedWith(5)
    window.start()
    await vi.advanceTimersByTimeAsync(FEW_MS)
    expect(window.done()).toBe(true)
    expect(window.sent).toHaveLength(46)
  })
})
