import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { draftKey, goneKey, LIST, offerKey } from '../frontend/editor/drafts.ts'
import { DRAFT_PAUSE_MS } from '../frontend/editor/notes.ts'
import { MOVE_WAIT_MS, OLD_LIST, OLD_OWNER } from '../frontend/editor/old-drafts.ts'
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
  // With no room for any key, or for a draft's alone
  const rooms: [string, ((key: string) => boolean) | undefined][] = [['any key', undefined], ['a draft', key => /^(draft|offer)/.test(key)]]

  it.each(rooms)('are offered in their folder at each start with no room for %s, and not in another', async (_name, only) => {
    const space = before()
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

  it('on no list is offered when its note opens', async () => {
    const w = start(new Map<string, unknown>([[OLD_LIST, []], [OLD_OWNER, { folder: 'id-work', done: true }], [oldKey('todo.md'), oldDraft('todo.md', 'past the cap')]]))
    full(w)
    await w.notes.open('todo.md')
    expect(offered(w)).toEqual([['todo.md', 'past the cap']])
  })

  it.each(rooms)('are answered one after another there with no room for %s, each gone with its answer', async (_name, only) => {
    const w = start(before())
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
          const space = before()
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
    const w = start(before())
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
    const w = start(new Map<string, unknown>([[OLD_LIST, ['todo.md']], [oldKey('todo.md'), oldDraft('todo.md', 'own', 1000)]]))
    const room = full(w)
    await flush()
    room()
    w.notes.restore([...w.notes.opened.keys()][0]!)
    await flush()
    expect([w.kept(), unfiled(w.space), (await w.draft('todo.md'))?.text]).toEqual([['own'], [], 'own'])
  })

  it('that can\'t be read either stay on the list', async () => {
    const w = start(before())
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
    const w = start(before())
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
    const w = start(new Map<string, unknown>([[OLD_LIST, ['todo.md']], [oldKey('todo.md'), oldDraft('todo.md', 'own')]]))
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

  it('ends the move at the first one lost, so a text typed is kept as soon as storage answers again', async () => {
    const w = start(before())
    const answers = Object.fromEntries(storage.map(action => [action, w.core.answers[action]!]))
    for (const action of storage) w.core.answers[action] = () => new Promise(() => {})
    const open = w.notes.open('b.md')
    await flush()
    await vi.advanceTimersByTimeAsync(MOVE_WAIT_MS - 1)
    Object.assign(w.core.answers, answers)
    await vi.advanceTimersByTimeAsync(1)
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
