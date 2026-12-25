import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { draftKey, goneKey, LIST, offerKey } from '../frontend/editor/drafts.ts'
import { DRAFT_PAUSE_MS } from '../frontend/editor/notes.ts'
import { OLD_LIST, OLD_OWNER } from '../frontend/editor/old-drafts.ts'
import { flush, made, refuse } from './folder-fakes.ts'

// The drafts kept before they named a notes folder, brought under the folder's id at the first start that knows folders

// The keys and the shape of before, written out here since no code writes them any more
const oldKey = (path: string) => `draft${createHash('sha256').update(path).digest('hex').slice(0, 56)}`
const oldGone = (path: string) => oldKey(`${path}\u0000gone`)
const oldDraft = (path: string, text: string, at = 1) => ({ path, base: 'v-same', text, at, edits: [] })
const work = (path: string) => ({ folder: 'id-work', path })

// todo.md with a draft under each of its four keys, b.md with one and c.md, a note that is gone, with one
const TEXTS = ['b', 'c', 'gone', 'gone offer', 'offer 1', 'offer 2', 'own']
const before = () => new Map<string, unknown>([
  [OLD_LIST, ['todo.md', 'b.md', 'c.md']],
  [oldKey('todo.md'), oldDraft('todo.md', 'own', 9)], [offerKey(oldKey('todo.md')), [oldDraft('todo.md', 'offer 1', 2), oldDraft('todo.md', 'offer 2', 3)]],
  [oldGone('todo.md'), oldDraft('todo.md', 'gone', 4)], [offerKey(oldGone('todo.md')), [oldDraft('todo.md', 'gone offer', 5)]],
  [oldKey('b.md'), oldDraft('b.md', 'b', 6)], [oldKey('c.md'), oldDraft('c.md', 'c', 7)],
])
const start = (space: Map<string, unknown>, at: 'work' | 'school' = 'work') => made({ space, at, work: { 'todo.md': 'same', 'b.md': 'note b' }, school: { 'todo.md': 'same', 'b.md': 'note b' } })
const offered = (w: ReturnType<typeof made>) => [...w.notes.opened.values()].map(note => [note.path, note.draft?.text]).sort()
const OFFERED = [['b.md', 'b'], ['c.md', 'c'], ['todo.md', 'own']]
// The drafts still in the shape of before, none of which names a folder
const unfiled = (space: Map<string, unknown>) => [...space].filter(([key]) => /^(draft|offer)/.test(key)).flatMap(([, value]) => value as object).filter(draft => !('folder' in draft))
const changes = (w: ReturnType<typeof made>) => w.core.sent.filter(sent => sent.action === 'storage.set' || sent.action === 'storage.delete').length

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('the drafts with no folder at the first start', () => {
  it('are the folder\'s picked then, each under its key there with its folder, and are offered as at any start', async () => {
    const w = start(before())
    await flush()
    expect(offered(w)).toEqual(OFFERED)
    expect(w.space.get(await draftKey(work('todo.md')))).toEqual({ folder: 'id-work', ...oldDraft('todo.md', 'own', 9) })
    expect(w.space.get(offerKey(await draftKey(work('todo.md'))))).toMatchObject([{ text: 'offer 1' }, { text: 'offer 2' }])
    expect(w.space.get(await goneKey(work('todo.md')))).toMatchObject({ text: 'gone' })
    expect(w.space.get(offerKey(await goneKey(work('todo.md'))))).toMatchObject([{ text: 'gone offer' }])
    expect([w.space.get(LIST), w.space.get(OLD_OWNER), w.space.has(OLD_LIST)]).toEqual([['todo.md', 'b.md', 'c.md'].map(path => ['id-work', path]), { folder: 'id-work', done: true }, false])
    expect([w.kept(), unfiled(w.space)]).toEqual([TEXTS, []])
  })

  // The space takes this many changes, then hetu is gone: no later one is made or answered
  async function cutAfter(space: Map<string, unknown>, writes: number) {
    const w = start(space)
    let left = writes
    for (const action of ['storage.set', 'storage.delete']) {
      const answer = w.core.answers[action]!
      w.core.answers[action] = (args, sent) => (left-- > 0 ? answer(args, sent) : new Promise(() => {}))
    }
    await flush()
  }

  it('are all found once by the next start, cut off after any of its writes, whichever folder it is in', async () => {
    const whole = start(before())
    await flush()
    const writes = changes(whole)
    expect(writes).toBeGreaterThan(14)
    for (let cut = 0; cut <= writes; cut++) {
      const space = before()
      await cutAfter(space, cut)
      // Each text is in one of the two shapes at least
      expect([...new Set(start(space).kept())], `cut after ${cut}`).toEqual(TEXTS)
      // Cut before anything was written, nothing says yet whose they are
      if (cut > 0) {
        const school = start(space, 'school')
        await flush()
        expect([school.paths(), school.told], `School, cut after ${cut}`).toEqual([[], []])
        await school.notes.open('todo.md')
        expect(school.told, `School by hand, cut after ${cut}`).toEqual([])
      }
      const next = start(space)
      await flush()
      expect([offered(next), next.kept(), unfiled(space)], `cut after ${cut}`).toEqual([OFFERED, TEXTS, []])
    }
  })

  it('cut off twice are all found once too', async () => {
    for (let first = 1; first < 16; first += 2) {
      for (let second = 0; second < 16; second += 3) {
        const space = before()
        await cutAfter(space, first)
        await cutAfter(space, second)
        const next = start(space)
        await flush()
        expect([offered(next), next.kept()], `cut after ${first} and ${second}`).toEqual([OFFERED, TEXTS])
      }
    }
  })

  it('go to that folder though another is picked before a refused call lets them move', async () => {
    const w = start(before())
    const set = w.core.answers['storage.set']!
    w.core.answers['storage.set'] = () => refuse('throttled')
    await flush()
    expect([w.kept(), w.space.has(OLD_LIST)]).toEqual([TEXTS, true])
    w.say(1, 'leaving')
    await flush()
    w.core.answers['storage.set'] = set
    w.swap()
    w.say(1, 'swapped')
    await flush()
    expect([w.paths(), w.space.get(OLD_OWNER), unfiled(w.space)]).toEqual([[], { folder: 'id-work', done: true }, []])
    w.say(2, 'leaving')
    await flush()
    w.swap('work')
    w.say(2, 'swapped')
    await flush()
    expect(offered(w)).toEqual(OFFERED)
  })

  it.each(['storage.get', 'storage.set', 'storage.delete'])('are tried again on the next core.security when a %s was refused, any one of them', async action => {
    for (let nth = 0; nth < 12; nth++) {
      const w = start(before())
      const answer = w.core.answers[action]!
      let n = 0
      w.core.answers[action] = (args, sent) => (n++ >= nth ? refuse('throttled') : answer(args, sent))
      await flush()
      expect([...new Set(w.kept())], `${action} ${nth}`).toEqual(TEXTS)
      w.core.answers[action] = answer
      w.core.event('core.security')
      await flush()
      expect(unfiled(w.space), `${action} ${nth}`).toEqual([])
      const next = start(w.space)
      await flush()
      expect([offered(next), next.kept(), unfiled(w.space)], `${action} ${nth}`).toEqual([OFFERED, TEXTS, []])
    }
  })

  it('of a note whose keys could not be read then are looked for as it opens, and again at its next open', async () => {
    for (const refusals of [1, 2]) {
      const w = start(before())
      const get = w.core.answers['storage.get']!
      let left = refusals
      w.core.answers['storage.get'] = (args, sent) => ((args as { key: string }).key === oldKey('b.md') && left-- > 0 ? refuse('failed') : get(args, sent))
      await flush()
      expect(w.kept()).toEqual(TEXTS)
      await w.notes.open('b.md')
      if (refusals === 2) {
        expect(w.told.filter(notice => notice.path === 'b.md')).toEqual([])
        for (const state of ['leaving', 'stays']) {
          w.say(1, state)
          await flush()
        }
      }
      expect(offered(w)).toEqual(OFFERED)
    }
  })

  it('beside one of the folder\'s own at the path are both kept, the newest offered', async () => {
    const space = new Map<string, unknown>([[OLD_LIST, ['todo.md']], [oldKey('todo.md'), oldDraft('todo.md', 'older', 1)]])
    space.set(LIST, [['id-work', 'todo.md']])
    space.set(await draftKey(work('todo.md')), { ...work('todo.md'), base: 'v-same', text: 'newer', at: 5, edits: [] })
    const w = start(space)
    await flush()
    expect([offered(w), w.kept()]).toEqual([[['todo.md', 'newer']], ['newer', 'older']])
  })

  // The tab found nothing under its key, so what moved there would be written over by its next draft
  it('are never put under the key of a tab open since', async () => {
    const w = start(before())
    const get = w.core.answers['storage.get']!
    w.core.answers['storage.get'] = async (args, sent) => (Object.values(args as object)[0] === OLD_OWNER ? refuse('throttled') : get(args, sent))
    const todo = await w.notes.open('todo.md')
    await flush()
    expect(w.told).toEqual([])
    w.core.answers['storage.get'] = get
    w.core.event('core.security')
    await flush()
    w.type(todo, 'typed since')
    await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS)
    await flush()
    expect(w.kept()).toEqual([...TEXTS, 'typed since'].sort())
  })

  it('more than a few move in bursts under the window\'s message rate, and an open waits for them', async () => {
    const paths = Array.from({ length: 25 }, (_, n) => `${n}.md`)
    const space = new Map<string, unknown>([[OLD_LIST, paths], ...paths.map(path => [oldKey(path), oldDraft(path, path)] as const)])
    const w = made({ space, work: Object.fromEntries(paths.map(path => [path, 'note'])) })
    const open = w.notes.open('24.md')
    await flush()
    expect(unfiled(space)).toHaveLength(15)
    await vi.advanceTimersByTimeAsync(100)
    await flush()
    await vi.advanceTimersByTimeAsync(100)
    await flush()
    expect([unfiled(space), w.notes.opened.get(await open)?.draft?.text, w.paths().length]).toEqual([[], '24.md', 25])
  })
})

describe('a draft with no folder on no list', () => {
  const unlisted = () => new Map<string, unknown>([[OLD_LIST, []], [oldKey('todo.md'), oldDraft('todo.md', 'past the cap')]])

  it('is offered when its note opens in the folder the others went to, at any later start, and listed then', async () => {
    const space = unlisted()
    start(space)
    await flush()
    const w = start(space)
    await flush()
    expect(w.paths()).toEqual([])
    await w.notes.open('todo.md')
    await flush()
    expect([offered(w), w.space.get(LIST), unfiled(space)]).toEqual([[['todo.md', 'past the cap']], [['id-work', 'todo.md']], []])
  })

  it('is looked for again at the next open when it could not be read at one', async () => {
    const w = start(unlisted())
    await flush()
    const get = w.core.answers['storage.get']!
    w.core.answers['storage.get'] = (args, sent) => ((args as { key: string }).key === oldKey('todo.md') ? refuse('failed') : get(args, sent))
    await w.notes.open('todo.md')
    expect(w.told).toEqual([])
    w.core.answers['storage.get'] = get
    for (const state of ['leaving', 'stays']) {
      w.say(1, state)
      await flush()
    }
    expect(offered(w)).toEqual([['todo.md', 'past the cap']])
  })

  it('is not offered in another folder, nor deleted there by equal text', async () => {
    const space = unlisted()
    space.set(oldKey('todo.md'), oldDraft('todo.md', 'same'))
    start(space)
    await flush()
    const w = start(space, 'school')
    await w.notes.open('todo.md')
    await flush()
    expect([w.told, w.kept()]).toEqual([[], ['same']])
  })
})

describe('an older hetu run since', () => {
  it('has what it kept brought to the folder picked then, what moved before staying where it is', async () => {
    const space = before()
    start(space)
    await flush()
    // It reads neither the new list nor the new keys, and keeps its own
    space.set(OLD_LIST, ['todo.md'])
    space.set(oldKey('todo.md'), oldDraft('todo.md', 'typed in an older hetu', 20))
    const school = start(space, 'school')
    await flush()
    expect(offered(school)).toEqual([['todo.md', 'typed in an older hetu']])
    const w = start(space)
    await flush()
    expect([offered(w), w.kept()]).toEqual([OFFERED, [...TEXTS, 'typed in an older hetu'].sort()])
  })

  it('finds nothing of the new shape under a key it reads, so it writes over none of it', async () => {
    const w = start(before())
    await flush()
    const keys = [...w.space.keys()]
    for (const path of ['todo.md', 'b.md', 'c.md']) {
      for (const key of [oldKey(path), oldGone(path)]) expect(keys).not.toContain(key)
    }
    expect(keys).not.toContain('listedDrafts')
  })
})

describe('a value of another shape among them', () => {
  it('stays where it is, with the rest moved', async () => {
    const odd = { path: 'todo.md', words: 'newer' }
    const space = before()
    space.set(oldGone('todo.md'), odd)
    const w = start(space)
    await flush()
    expect([space.get(oldGone('todo.md')), offered(w)]).toEqual([odd, OFFERED])
  })

  it('saying whose they are leaves every one alone', async () => {
    const space = before()
    space.set(OLD_OWNER, { shape: 2 })
    const kept = structuredClone([...space])
    const w = start(space)
    await flush()
    await w.notes.open('todo.md')
    await flush()
    expect([...space]).toEqual(kept)
  })
})

it('a first start with no draft of before writes down the folder once, and later ones nothing', async () => {
  const w = start(new Map())
  await flush()
  expect([[...w.space], changes(w)]).toEqual([[[OLD_OWNER, { folder: 'id-work', done: true }]], 1])
  const next = start(w.space, 'school')
  await flush()
  expect(changes(next)).toBe(0)
})
