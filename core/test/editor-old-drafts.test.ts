import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { draftKey, goneKey, LIST, MAX_LISTED, offerKey } from '../frontend/editor/drafts.ts'
import { DRAFT_PAUSE_MS } from '../frontend/editor/notes.ts'
import { MOVE_WAIT_MS, OLD_LIST, OLD_OWNER } from '../frontend/editor/old-drafts.ts'
import { flush, made, refuse, settled, slowed } from './folder-fakes.ts'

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
    for (const refusals of [1, Infinity]) {
      const w = start(before())
      const get = w.core.answers['storage.get']!
      let left = refusals
      w.core.answers['storage.get'] = (args, sent) => ((args as { key: string }).key === oldKey('b.md') && left-- > 0 ? refuse('failed') : get(args, sent))
      await flush()
      expect(w.kept()).toEqual(TEXTS)
      await w.notes.open('b.md')
      if (refusals > 1) {
        expect(w.told.filter(notice => notice.path === 'b.md')).toEqual([])
        left = 0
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

  it('is still that folder\'s after a start cut off at any write, though another is picked by the next', async () => {
    const spaceNow = () => new Map([...before(), [oldKey('mine.md'), oldDraft('mine.md', 'mine')]])
    const whole = start(spaceNow())
    await flush()
    for (let cut = 1; cut <= changes(whole); cut++) {
      const space = spaceNow()
      await cutAfter(space, cut)
      const school = made({ space, at: 'school', school: { 'mine.md': 'same' } })
      await flush()
      await school.notes.open('mine.md')
      await flush()
      expect([school.told, (space.get(OLD_OWNER) as { folder: string }).folder], `cut after ${cut}`).toEqual([[], 'id-work'])
    }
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

describe('an open tab once the folder\'s id comes late', () => {
  it.each([['listed', ['todo.md']], ['on no list', []]])('is offered the draft of before, %s, and typing over it loses none', async (_name, list) => {
    const w = made({ space: new Map<string, unknown>([[OLD_LIST, list], [oldKey('todo.md'), oldDraft('todo.md', 'typed before')]]), start: false })
    w.ids.work = null
    void w.folder.start()
    await flush()
    const todo = await w.notes.open('todo.md')
    expect(w.told).toEqual([])
    w.ids.work = 'id-work'
    w.core.event('core.security')
    await flush()
    expect([w.paths(), offered(w), unfiled(w.space)]).toEqual([['todo.md'], [['todo.md', 'typed before']], []])
    w.type(todo, 'typed on')
    await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS)
    await flush()
    expect(w.kept()).toEqual(['typed before', 'typed on'])
  })
})

describe('drafts with no folder whose move is refused', () => {
  // The space has no room for another key, so what is there stays and nothing new comes in. What is written over is let in
  function full(w: ReturnType<typeof made>, only: (key: string) => boolean = () => true) {
    const set = w.core.answers['storage.set']!
    w.core.answers['storage.set'] = (args, sent) => {
      const { key } = args as { key: string }
      return w.space.has(key) || !only(key) ? set(args, sent) : { ok: false, refusal: { code: 'failed', reason: 'quota' } }
    }
    return () => { w.core.answers['storage.set'] = set }
  }
  // Whose they are was written down at a start before, while there was room
  const known = (space = before()) => space.set(OLD_OWNER, { folder: 'id-work', done: false })
  // With no room for any key, or for a draft's alone
  const rooms: [string, ((key: string) => boolean) | undefined][] = [['any key', undefined], ['a draft', key => /^(draft|offer)/.test(key)]]

  it.each(rooms)('are offered in their folder at each start with no room for %s, and not in another', async (_name, only) => {
    const space = known()
    for (let n = 0; n < 2; n++) {
      const w = start(space)
      full(w, only)
      await flush()
      expect([offered(w), w.kept()]).toEqual([OFFERED, TEXTS])
      w.say(1, 'leaving')
      await flush()
      w.swap()
      w.say(1, 'swapped')
      await flush()
      const told = w.told.length
      await w.notes.open('todo.md')
      expect([offered(w), w.told.length]).toEqual([[['todo.md', undefined]], told])
    }
  })

  // Work's own first start knew the folder, but nothing says so to the next one
  it.each([['listed', ['todo.md']], ['on no list', []]])('are offered in no folder while whose they are can\'t be written down, %s, and stay stored until it can', async (_name, list) => {
    const space = new Map<string, unknown>([[OLD_LIST, list], [oldKey('todo.md'), oldDraft('todo.md', 'typed in Work')]])
    for (const at of ['work', 'school', 'work'] as const) {
      const w = start(space, at)
      full(w)
      await flush()
      const todo = await w.notes.open('todo.md')
      await flush()
      w.notes.restore(todo)
      await w.notes.discard(todo)
      await flush()
      expect([offered(w), w.told, w.texts.get(todo), w.kept(), space.has(OLD_OWNER)], at).toEqual([[['todo.md', undefined]], [], 'same', ['typed in Work'], false])
    }
    const w = start(space)
    const room = full(w)
    await flush()
    // Another folder picked in the same run doesn't take them
    w.say(1, 'leaving')
    await flush()
    w.swap()
    w.say(1, 'swapped')
    await flush()
    room()
    w.core.event('core.security')
    await flush()
    await w.notes.open('todo.md')
    expect([offered(w), space.get(OLD_OWNER)]).toEqual([[['todo.md', undefined]], { folder: 'id-work', done: true }])
    const back = start(space)
    await back.notes.open('todo.md')
    await flush()
    expect(offered(back)).toEqual([['todo.md', 'typed in Work']])
  })

  it('on no list is offered when its note opens, and at each start after', async () => {
    const space = new Map<string, unknown>([[LIST, []], [OLD_OWNER, { folder: 'id-work', done: true }], [oldKey('todo.md'), oldDraft('todo.md', 'past the cap')]])
    const w = start(space)
    full(w)
    await w.notes.open('todo.md')
    await flush()
    expect(offered(w)).toEqual([['todo.md', 'past the cap']])
    for (let n = 0; n < 2; n++) {
      const next = start(space)
      full(next)
      await flush()
      expect([offered(next), space.get(LIST)]).toEqual([[['todo.md', 'past the cap']], [['id-work', 'todo.md']]])
    }
  })

  // A tab whose note is gone and the one of a note made at the path since are both offered it
  it('restored in one tab and kept nowhere else stays when it is discarded in another', async () => {
    const w = made({ space: known(new Map<string, unknown>([[OLD_LIST, ['todo.md']], [oldKey('todo.md'), oldDraft('todo.md', 'own')]])), work: {} })
    full(w)
    await flush()
    const [gone] = w.notes.opened.keys()
    w.folders.work.set('todo.md', 'same')
    const live = await w.notes.open('todo.md')
    await flush()
    expect(offered(w)).toEqual([['todo.md', 'own'], ['todo.md', 'own']])
    w.notes.restore(live)
    await flush()
    await w.notes.discard(gone!)
    await flush()
    expect([w.texts.get(live), w.kept()]).toEqual(['own', ['own']])
  })

  it('restored stays through a save with text typed on during it, and goes with the save after', async () => {
    const w = start(known(new Map<string, unknown>([[OLD_LIST, ['todo.md']], [oldKey('todo.md'), oldDraft('todo.md', 'own')]])))
    full(w)
    await flush()
    const [todo] = w.notes.opened.keys()
    w.notes.restore(todo!)
    await flush()
    w.hold('luoshu.write')
    const saved = w.notes.save(todo!)
    await flush()
    w.type(todo!, 'typed on')
    w.release('luoshu.write')
    expect([await saved, w.kept()]).toEqual(['saved', ['own']])
    expect([await w.notes.save(todo!), w.kept()]).toEqual(['saved', []])
  })

  it.each(rooms)('are answered one after another there with no room for %s, each gone with its answer', async (_name, only) => {
    const w = start(known())
    full(w, only)
    await flush()
    const todo = [...w.notes.opened.values()].find(note => note.path === 'todo.md')!
    const left = [...TEXTS]
    for (const text of ['own', 'gone offer', 'gone', 'offer 2', 'offer 1']) {
      expect(todo.draft?.text).toBe(text)
      await w.notes.discard(todo.instance)
      left.splice(left.indexOf(text), 1)
      expect(w.kept()).toEqual(left)
    }
    expect(todo.draft).toBeNull()
  })

  // Answered before the move works or after, each text is in one place at the end
  it('are in one place each once the move works, whatever was answered before or since', async () => {
    for (const first of ['own', 'gone offer', 'gone', 'offer 2', 'offer 1']) {
      for (const answer of ['restore', 'discard', 'restore and save'] as const) {
        for (const answered of ['before', 'since'] as const) {
          const name = `${first}, ${answer} ${answered}`
          // The one named is the newest, so the one offered
          const space = known()
          for (const value of space.values()) for (const draft of [value].flat() as { text: string, at: number }[]) if (draft.text === first) draft.at = 50
          const w = start(space)
          const room = full(w)
          await flush()
          const todo = [...w.notes.opened.values()].find(note => note.path === 'todo.md')!
          expect(todo.draft?.text, name).toBe(first)
          const move = async () => {
            room()
            w.core.event('core.security')
            await flush()
          }
          if (answered === 'since') await move()
          if (answer === 'discard') await w.notes.discard(todo.instance)
          else w.notes.restore(todo.instance)
          await flush()
          if (answer === 'restore and save') expect(await w.notes.save(todo.instance), name).toBe('saved')
          await flush()
          if (answered === 'before') await move()
          await w.notes.keepAll()
          await flush()
          const left = answer === 'restore' ? TEXTS : TEXTS.filter(text => text !== first)
          expect([w.kept(), unfiled(w.space)], name).toEqual([left, []])
          if (answer !== 'discard') expect(w.texts.get(todo.instance), name).toBe(first)
        }
      }
    }
  })

  it('restored and not kept yet is not offered again in its tab as the next one is', async () => {
    const w = start(known())
    full(w)
    await flush()
    const todo = [...w.notes.opened.values()].find(note => note.path === 'todo.md')!
    w.type(todo.instance, 'typed')
    w.notes.restore(todo.instance)
    await flush()
    expect(todo.draft?.text).toBe('typed')
    await w.notes.discard(todo.instance)
    expect(todo.draft?.text).toBe('gone offer')
  })

  // The clock of these windows stands at 1000, so the text restored is a draft of the same time and words as the one it is of
  it('restored once there is room keeps the tab\'s own draft of it', async () => {
    const w = start(known(new Map<string, unknown>([[OLD_LIST, ['todo.md']], [oldKey('todo.md'), oldDraft('todo.md', 'own', 1000)]])))
    const room = full(w)
    await flush()
    room()
    w.notes.restore([...w.notes.opened.keys()][0]!)
    await flush()
    expect([w.kept(), unfiled(w.space), (await w.draft('todo.md'))?.text]).toEqual([['own'], [], 'own'])
  })

  it('that can\'t be read either stay on the list', async () => {
    const w = start(known())
    full(w, key => /^(draft|offer)/.test(key))
    const get = w.core.answers['storage.get']!
    w.core.answers['storage.get'] = (args, sent) => ((args as { key: string }).key === oldKey('b.md') ? refuse('failed') : get(args, sent))
    await flush()
    expect(w.paths().sort()).toEqual(['c.md', 'todo.md'])
    expect(w.space.get(LIST)).toContainEqual(['id-work', 'b.md'])
  })

  it('that are the note\'s own text open no tab, copied already with the old one left', async () => {
    const w = start(new Map<string, unknown>([[OLD_LIST, ['b.md']], [oldKey('b.md'), oldDraft('b.md', 'note b')]]))
    const remove = w.core.answers['storage.delete']!
    w.core.answers['storage.delete'] = (args, sent) => ((args as { key: string }).key === oldKey('b.md') ? refuse('failed') : remove(args, sent))
    await flush()
    expect([w.paths(), w.told]).toEqual([[], []])
  })

  it('restored and neither kept nor saved is offered again at the next start', async () => {
    const w = start(known())
    full(w)
    await flush()
    const todo = [...w.notes.opened.values()].find(note => note.path === 'todo.md')!
    w.notes.restore(todo.instance)
    await flush()
    expect(w.store.snapshot().notices.get(todo.instance)).toMatchObject({ kind: 'refused', reason: 'quota' })
    const next = start(w.space)
    await flush()
    expect([offered(next), next.kept()]).toEqual([OFFERED, TEXTS])
  })

  it('answered on a tab whose note moved since goes from under the path it was at', async () => {
    const w = start(known(new Map<string, unknown>([[OLD_LIST, ['todo.md']], [oldKey('todo.md'), oldDraft('todo.md', 'own')]])))
    const room = full(w)
    await flush()
    const [todo] = w.notes.opened.keys()
    w.folders.work.set('new.md', 'same')
    w.folders.work.delete('todo.md')
    w.core.event('luoshu.changed', 'new.md', { from: 'todo.md' })
    await flush()
    room()
    w.core.event('core.security')
    await flush()
    await w.notes.discard(todo!)
    await flush()
    expect(w.kept()).toEqual([])
  })

  it('restored and moved since goes from where the note\'s rename took it, once the text is kept', async () => {
    const w = start(known(new Map<string, unknown>([[OLD_LIST, ['todo.md']], [oldKey('todo.md'), oldDraft('todo.md', 'own')]])))
    const room = full(w)
    await flush()
    const [todo] = w.notes.opened.keys()
    w.notes.restore(todo!)
    await flush()
    room()
    w.core.event('core.security')
    await flush()
    expect([w.kept(), unfiled(w.space)]).toEqual([['own'], []])
    w.type(todo!, 'typed on')
    w.folders.work.set('new.md', 'same')
    w.folders.work.delete('todo.md')
    w.core.event('luoshu.changed', 'new.md', { from: 'todo.md' })
    await flush()
    expect(w.kept()).toEqual(['typed on'])
  })
})

describe('a storage reply that doesn\'t come while they move', () => {
  const storage = ['storage.get', 'storage.set', 'storage.delete']
  // The nth call to storage is answered only by late, which with landed had it done as it came, else never. in order has
  // every later one wait behind it, as the core's storage does with a disk that stands still
  function lose(w: ReturnType<typeof made>, nth: number, how: 'landed' | 'dropped' | 'in order') {
    let n = 0
    const late = Promise.withResolvers<void>()
    const calls: string[] = []
    for (const action of storage) {
      const answer = w.core.answers[action]!
      w.core.answers[action] = async (args, sent) => {
        const at = n++
        calls.push(`${action} ${(args as { key: string }).key}`)
        if (at < nth || (at > nth && how !== 'in order')) return answer(args, sent)
        if (how === 'dropped') return new Promise(() => {})
        const landed = how === 'landed' ? answer(args, sent) : null
        await late.promise
        return landed ?? answer(args, sent)
      }
    }
    return { calls, late: () => late.resolve() }
  }
  // How many calls the move makes
  async function moving() {
    const w = start(before())
    const { calls } = lose(w, Infinity, 'landed')
    await flush()
    return calls.lastIndexOf(`storage.set ${OLD_OWNER}`) + 1
  }

  it('holds no open past a few seconds, whichever reply it is', async () => {
    const count = await moving()
    expect(count).toBeGreaterThan(30)
    for (const how of ['landed', 'dropped'] as const) {
      for (let nth = 0; nth < count; nth++) {
        const w = start(before())
        lose(w, nth, how)
        let opened = false
        void w.notes.open('b.md').then(() => { opened = true })
        await flush()
        await vi.advanceTimersByTimeAsync(MOVE_WAIT_MS)
        await flush()
        expect(opened, `${how} ${nth}`).toBe(true)
      }
    }
  })

  it('loses and doubles nothing, with text typed and kept meanwhile and the reply come after', async () => {
    const count = await moving()
    for (const how of ['landed', 'dropped', 'in order'] as const) {
      for (let nth = 0; nth < count; nth++) {
        const name = `${how} ${nth}`
        const w = start(before())
        const { late } = lose(w, nth, how)
        const open = w.notes.open('todo.md')
        await flush()
        await vi.advanceTimersByTimeAsync(MOVE_WAIT_MS)
        await flush()
        // A disk that stands still holds each read of the note's own drafts too, as it always did
        if (how === 'in order') late()
        const todo = await open
        w.type(todo, 'typed since')
        await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS)
        await flush()
        expect(w.kept(), name).toContain('typed since')
        late()
        await flush()
        expect([...new Set(w.kept())], name).toEqual([...TEXTS, 'typed since'].sort())
        w.core.event('core.security')
        await flush()
        const next = start(w.space)
        await flush()
        expect([next.kept(), unfiled(w.space), next.paths().sort()], name).toEqual([[...TEXTS, 'typed since'].sort(), [], ['b.md', 'c.md', 'todo.md']])
      }
    }
  })

  it('ends the move at the first one lost, so a text typed is kept with no wait for the next', async () => {
    const w = start(before())
    const get = w.core.answers['storage.get']!
    w.core.answers['storage.get'] = (args, sent) => ([OLD_OWNER, OLD_LIST].includes((args as { key: string }).key) ? new Promise(() => {}) : get(args, sent))
    const open = w.notes.open('b.md')
    await flush()
    await vi.advanceTimersByTimeAsync(MOVE_WAIT_MS)
    await flush()
    w.type(await open, 'typed since')
    await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS)
    await flush()
    expect(w.kept()).toContain('typed since')
  })

  it('leaves an offer answered meanwhile gone for good', async () => {
    const count = await moving()
    for (let nth = 0; nth < count; nth++) {
      const w = start(before())
      const { late } = lose(w, nth, 'landed')
      const open = w.notes.open('todo.md')
      await flush()
      await vi.advanceTimersByTimeAsync(MOVE_WAIT_MS)
      await flush()
      const todo = await open
      const text = w.notes.opened.get(todo)?.draft?.text
      await w.notes.discard(todo)
      late()
      await flush()
      w.core.event('core.security')
      await flush()
      const next = start(w.space)
      await flush()
      expect(next.kept(), `${nth}`).toEqual(TEXTS.filter(each => each !== text))
    }
  })

  // Each within the wait, all of them far past it
  describe('for long', () => {
    const SLOW_MS = MOVE_WAIT_MS / 10
    function slow(space: Map<string, unknown>) {
      const w = start(space)
      w.folders.work.set('d.md', 'note d')
      for (const action of storage) {
        const answer = w.core.answers[action]!
        w.core.answers[action] = async (args, sent) => {
          const landed = answer(args, sent)
          await new Promise(resolve => setTimeout(resolve, SLOW_MS))
          return landed
        }
      }
      return w
    }
    // work ends before that many answers of the storage took their time
    async function endsIn(work: Promise<unknown>, answers: number) {
      let ended = false
      void work.then(() => { ended = true })
      for (let n = 0; n < answers && !ended; n++) {
        await flush()
        await vi.advanceTimersByTimeAsync(SLOW_MS)
      }
      await flush()
      expect(ended).toBe(true)
    }
    // The wait for the move and the one for the offer
    const WAITS = 2 * MOVE_WAIT_MS / SLOW_MS + 1

    it('leaves an open the drafts where they are, offered and answered while the rest moves', async () => {
      const w = slow(before())
      const open = w.notes.open('b.md')
      await endsIn(open, WAITS)
      const b = w.notes.opened.get(await open)!
      // Far more than one offer reads
      for (let n = 0; n < 20 && b.draft === null; n++) {
        await vi.advanceTimersByTimeAsync(SLOW_MS)
        await flush()
      }
      expect([b.draft?.text, unfiled(w.space).length > 0]).toEqual(['b', true])
      await endsIn(w.notes.discard(b.instance), 200)
      const next = start(w.space)
      await flush()
      expect([next.kept(), unfiled(w.space)]).toEqual([TEXTS.filter(text => text !== 'b'), []])
    })

    it('holds no open whose own draft has to go in a turn after it', async () => {
      const space = before()
      space.set(await draftKey(work('d.md')), { ...work('d.md'), base: 'v-old', text: 'note d', at: 1, edits: [] })
      const w = slow(space)
      await endsIn(w.notes.open('d.md'), WAITS)
      expect(unfiled(w.space).length).toBeGreaterThan(0)
    })
  })
})

// Each note of the move takes a turn, so whatever a person does lands between two of them
describe('what is done while the others still move', () => {
  const REPLY_MS = 250
  const slow = (space: Map<string, unknown>, ms = REPLY_MS) => (
    slowed(made({ space, work: { 'mine.md': 'same', 'todo.md': 'same', 'b.md': 'note b' }, school: { 'todo.md': 'same', 'b.md': 'note b' } }), ms)
  )
  type Slow = ReturnType<typeof slow>
  const listOf = (paths: string[], more: [string, unknown][] = []) => new Map<string, unknown>([[OLD_LIST, paths], ...paths.map(path => [oldKey(path), oldDraft(path, path)] as [string, unknown]), ...more])
  const fill = (count: number) => Array.from({ length: count }, (_, n) => `n${n}.md`)
  async function opened(w: Slow, path: string) {
    let instance: string | null = null
    void w.notes.open(path).then(id => { instance = id })
    for (let n = 0; n < 120 && instance === null; n++) await w.pass()
    expect([typeof instance, unfiled(w.space).length > 0]).toEqual(['string', true])
    return instance!
  }

  it('a text typed is kept within a few answers, not after the last of them', async () => {
    const w = slow(listOf(fill(40)))
    const mine = await opened(w, 'mine.md')
    w.type(mine, 'typed')
    await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS)
    // The note on its way takes 7, the list 1 and the text 1
    await w.pass(9)
    expect(w.kept()).toContain('typed')
    expect(unfiled(w.space).length).toBeGreaterThan(20)
  })

  it('a quit keeps and saves the text typed and says so in time', async () => {
    const ms = 100
    const w = slow(listOf(fill(40)), ms)
    const mine = await opened(w, 'mine.md')
    w.type(mine, 'typed')
    w.core.event('core.quitting')
    // The most the core waits, DRAFT_GRACE_CAP_MS
    await w.pass(5000 / ms)
    expect([w.folders.work.get('mine.md'), w.core.calls('editor.draftsKept').length]).toEqual(['typed', 1])
    const next = start(new Map(structuredClone([...w.space])))
    for (let n = 0; n < 5; n++) {
      await flush()
      await vi.advanceTimersByTimeAsync(100)
    }
    expect([next.kept(), unfiled(next.space)]).toEqual([fill(40).sort(), []])
  })

  // With the folder's id come late the text goes on the list before the first of them moves
  it('a text typed stays on a full list, which none still to move is put on again', async () => {
    const paths = fill(MAX_LISTED)
    const w = made({ space: listOf(paths), start: false })
    w.ids.work = null
    void w.folder.start()
    await flush()
    w.type(await w.notes.open('todo.md'), 'typed')
    w.ids.work = 'id-work'
    w.hold('storage.get')
    w.core.event('core.security')
    await flush()
    w.release('storage.get')
    for (let n = 0; n < MAX_LISTED / 5; n++) {
      await flush()
      await vi.advanceTimersByTimeAsync(100)
    }
    expect([unfiled(w.space), w.kept().length]).toEqual([[], MAX_LISTED + 1])
    const listed = w.space.get(LIST) as string[][]
    expect([listed.length, listed.at(-1)]).toEqual([MAX_LISTED, ['id-work', 'todo.md']])
  })

  // todo.md comes after enough others that its tab opens some notes before its own turn, with b.md after it
  const FIRST = fill(8)
  const OWN = ['offer 1', 'own', 'typed before']
  const todoAfter = () => listOf([...FIRST, 'todo.md', 'b.md'], [
    [oldKey('todo.md'), oldDraft('todo.md', 'own', 9)], [offerKey(oldKey('todo.md')), [oldDraft('todo.md', 'offer 1', 2), oldDraft('todo.md', 'typed before', 3)]],
  ])
  const REST = ['b.md', ...FIRST].sort()
  const all = (...texts: string[]) => [...REST, ...texts].sort()
  const at = (w: { space: Map<string, unknown> }, path: string) => [...w.space].filter(([key]) => /^(draft|offer)/.test(key)).flatMap(([, value]) => value as { path: string, text: string }[]).filter(draft => draft.path === path).map(draft => draft.text).sort()
  const rename = (w: Slow, from: string, to: string) => void w.move(from, to)
  const pick = async (w: Slow, n: number, to: 'work' | 'school') => {
    w.say(n, 'leaving')
    for (let k = 0; k < 40 && !w.closedSent(n); k++) await w.pass()
    expect(w.closedSent(n)).toBe(true)
    w.swap(to)
    w.say(n, 'swapped')
  }

  // What is done to the tab of todo.md after each answer of the storage, from its open to past the move of its drafts, and
  // the texts then kept at the path. Null when nothing was offered yet, so there was nothing to answer
  const DONE: [string, (w: Slow, todo: string) => Promise<{ path: string, texts: string[] } | null>][] = [
    ['typed on', async (w, todo) => {
      w.type(todo, 'typed on')
      void w.notes.keepAll()
      return { path: 'todo.md', texts: [...OWN, 'typed on'] }
    }],
    ['renamed', async (w, todo) => {
      rename(w, 'todo.md', 'new.md')
      expect(w.notes.opened.get(todo)!.path).toBe('new.md')
      return { path: 'new.md', texts: OWN }
    }],
    ['typed on twice and renamed', async (w, todo) => {
      w.type(todo, 'typed on')
      void w.notes.keepAll()
      w.type(todo, 'typed on twice')
      void w.notes.keepAll()
      rename(w, 'todo.md', 'new.md')
      return { path: 'new.md', texts: [...OWN, 'typed on twice'] }
    }],
    ['renamed and read as gone first', async w => {
      await w.move('todo.md', 'new.md', () => w.pass(4))
      return { path: 'new.md', texts: OWN }
    }],
    ['typed on and renamed twice', async (w, todo) => {
      w.type(todo, 'typed on')
      rename(w, 'todo.md', 'mid.md')
      rename(w, 'mid.md', 'new.md')
      void w.notes.keepAll()
      return { path: 'new.md', texts: [...OWN, 'typed on'] }
    }],
    ['its offer discarded', async (w, todo) => {
      const text = w.notes.opened.get(todo)!.draft?.text
      if (text === undefined) return null
      void w.notes.discard(todo)
      return { path: 'todo.md', texts: OWN.filter(each => each !== text) }
    }],
    ['its offer discarded once renamed', async (w, todo) => {
      const text = w.notes.opened.get(todo)!.draft?.text
      if (text === undefined) return null
      rename(w, 'todo.md', 'new.md')
      void w.notes.discard(todo)
      return { path: 'new.md', texts: OWN.filter(each => each !== text) }
    }],
    ['its offer restored', async (w, todo) => {
      if (w.notes.opened.get(todo)!.draft === null) return null
      w.notes.restore(todo)
      return { path: 'todo.md', texts: OWN }
    }],
    ['its offer restored and renamed', async (w, todo) => {
      if (w.notes.opened.get(todo)!.draft === null) return null
      w.notes.restore(todo)
      rename(w, 'todo.md', 'new.md')
      return { path: 'new.md', texts: OWN }
    }],
    ['its offer restored and saved', async (w, todo) => {
      const text = w.notes.opened.get(todo)!.draft?.text
      if (text === undefined) return null
      w.notes.restore(todo)
      void w.notes.save(todo)
      return { path: 'todo.md', texts: OWN.filter(each => each !== text) }
    }],
    ['typed on and saved', async (w, todo) => {
      w.type(todo, 'typed on')
      void w.notes.save(todo)
      return { path: 'todo.md', texts: OWN }
    }],
    ['typed on and its note deleted', async (w, todo) => {
      w.type(todo, 'typed on')
      w.folders.work.delete('todo.md')
      w.core.event('luoshu.changed', 'todo.md')
      return { path: 'todo.md', texts: [...OWN, 'typed on'] }
    }],
    ['closed for another folder and back', async (w, todo) => {
      w.notes.edited(todo, 'mover')
      w.type(todo, 'typed on')
      await pick(w, 1, 'school')
      await w.pass(3)
      expect([...w.notes.opened.values()].filter(note => note.draft !== null)).toEqual([])
      await pick(w, 2, 'work')
      return { path: 'todo.md', texts: [...OWN, 'typed on'] }
    }],
    ['quit', async (w, todo) => {
      w.type(todo, 'typed on')
      w.core.event('core.quitting')
      return { path: 'todo.md', texts: OWN }
    }],
  ]

  it.each(DONE)('%s: every draft is there once, under its note, whichever answer it came after', async (_name, act) => {
    let acted = 0
    let before = 0
    for (let answers = 0; ; answers++) {
      const w = slow(todoAfter())
      const todo = await opened(w, 'todo.md')
      await w.pass(answers)
      if ((w.space.get(OLD_OWNER) as { done: boolean }).done) break
      const unmoved = at(w, 'todo.md').length > 0 && unfiled(w.space).some(draft => (draft as { path: string }).path === 'todo.md')
      const end = await act(w, todo)
      if (end === null) continue
      acted++
      if (unmoved) before++
      await w.rush()
      expect([w.kept(), at(w, end.path), unfiled(w.space)], `after ${answers}`).toEqual([all(...end.texts), [...end.texts].sort(), []])
      const next = made({ space: w.space, work: Object.fromEntries(w.folders.work) })
      await flush()
      expect([next.kept(), next.paths().sort()], `next start, after ${answers}`).toEqual([all(...end.texts), [...REST, end.path].sort()])
    }
    // Both before the note's own turn and after it
    expect([before > 3, acted - before > 3]).toEqual([true, true])
  })

  it.each(['refused', 'lost'])('one that can\'t move as its note is renamed is written over by no text typed after, its call %s', async how => {
    let failed = 0
    for (let answers = 0; answers < 12; answers++) {
      const w = slow(listOf([...fill(4), 'todo.md'], [[oldKey('todo.md'), oldDraft('todo.md', 'own', 9)]]))
      const todo = await opened(w, 'todo.md')
      await w.pass(answers)
      const get = w.core.answers['storage.get']!
      let fails = true
      w.core.answers['storage.get'] = (args, sent) => {
        if (!fails || (args as { key: string }).key !== oldKey('todo.md')) return get(args, sent)
        fails = false
        failed++
        return how === 'refused' ? refuse('throttled') : new Promise(() => {})
      }
      rename(w, 'todo.md', 'new.md')
      await w.pass(3)
      w.type(todo, 'typed')
      await vi.advanceTimersByTimeAsync(MOVE_WAIT_MS)
      await w.rush()
      w.core.event('core.security')
      await w.rush()
      expect(w.kept(), `after ${answers}`).toContain('own')
      // A lost reply may be one the tab itself waits for, which holds its text
      if (how === 'refused') expect([w.kept(), unfiled(w.space)], `after ${answers}`).toEqual([[...fill(4), 'own', 'typed'].sort(), []])
    }
    expect(failed).toBeGreaterThan(3)
  })

  it.each(['discard', 'restore'] as const)('an offer of a note renamed and read as gone first goes with its %s', async answer => {
    let answered = 0
    for (let answers = 0; answers < 12; answers++) {
      const w = slow(listOf([...fill(4), 'todo.md'], [[oldKey('todo.md'), oldDraft('todo.md', 'own', 9)]]))
      const todo = await opened(w, 'todo.md')
      await w.move('todo.md', 'new.md', () => w.pass(answers))
      await w.rush()
      const note = w.notes.opened.get(todo)!
      expect([note.path, at(w, 'new.md')], `after ${answers}`).toEqual(['new.md', ['own']])
      if (note.draft === null) continue
      answered++
      await w.notes[answer](todo)
      await flush()
      expect(at(w, 'new.md').concat(at(w, 'todo.md')), `${answer} after ${answers}`).toEqual(answer === 'restore' ? ['own'] : [])
    }
    expect(answered).toBeGreaterThan(3)
  })

  it('one of a note that is gone stays offered at each start, another note renamed to its path as that one\'s tab opens', async () => {
    for (const then of ['saved', 'renamed on']) {
      for (let answers = 0; answers < 12; answers++) {
        const w = slow(listOf([...fill(12), 'c.md']))
        // From when the tab is there, its drafts still looked for
        void w.notes.open('todo.md')
        for (let n = 0; n < 120 && w.notes.opened.size === 0; n++) await w.pass()
        const [todo] = [...w.notes.opened.keys()] as [string]
        await w.pass(answers)
        rename(w, 'todo.md', 'c.md')
        await w.pass(2)
        if (then === 'saved') void w.notes.save(todo)
        else rename(w, 'c.md', 'd.md')
        await w.rush()
        const next = made({ space: w.space, work: Object.fromEntries(w.folders.work) })
        await flush()
        expect(next.told.map(notice => [notice.kind, notice.path]), `${then} after ${answers}`).toContainEqual(['draft', at(w, 'c.md').length > 0 ? 'c.md' : 'd.md'])
      }
    }
  })

  it('one that ends at a lost answer goes on at the next ask, a pick between them or not', async () => {
    for (const picked of [true, false]) {
      const w = slow(todoAfter())
      await w.pass(12)
      const get = w.core.answers['storage.get']!
      w.core.answers['storage.get'] = () => new Promise(() => {})
      await w.pass(1)
      w.core.answers['storage.get'] = get
      if (picked) await pick(w, 1, 'school')
      await vi.advanceTimersByTimeAsync(MOVE_WAIT_MS)
      await w.rush()
      if (!picked) {
        w.core.event('core.security')
        await w.rush()
      }
      expect([w.kept(), unfiled(w.space), w.space.get(OLD_OWNER)]).toEqual([all(...OWN), [], { folder: 'id-work', done: true }])
    }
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
