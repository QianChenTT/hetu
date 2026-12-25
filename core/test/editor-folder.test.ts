import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { draftKey, goneKey, LIST } from '../frontend/editor/drafts.ts'
import { CoreLink } from '../frontend/editor/link.ts'
import { noteBar } from '../frontend/editor/note-bar.ts'
import type { ClosedTab, Editors, NoteNotice } from '../frontend/editor/note-types.ts'
import { DRAFT_PAUSE_MS, Notes } from '../frontend/editor/notes.ts'
import { NotesFolder } from '../frontend/editor/notes-folder.ts'
import { type Answer, fakeCore, type Sent } from './editor-fakes.ts'
import { until } from './until.ts'

// The editor's notes as their folder is left for another one, over a core that refuses a window what the real one does.
// editor-folder-joined.test.ts runs the same page over the real one

const refuse = (code: string): Answer => ({ ok: false, refusal: { code } })
const ok = (result: unknown = null): Answer => ({ ok: true, result })
type Folder = Record<string, string>

// The window's page on two folders, Work picked. A call of a held action waits until its release
function made(options: { work?: Folder, school?: Folder, space?: Map<string, unknown>, start?: boolean } = {}) {
  const folders: Record<'work' | 'school', Map<string, string>> = {
    work: new Map(Object.entries(options.work ?? { 'todo.md': 'same' })), school: new Map(Object.entries(options.school ?? { 'todo.md': 'same' })),
  }
  const at = { folder: 'work' as 'work' | 'school', owes: false }
  const ids = { work: 'id-work', school: 'id-school' } as Record<string, string | null>
  const space = options.space ?? new Map<string, unknown>()
  const locked = new Set<string>()
  const held = new Map<string, (() => void)[]>()
  const files = () => folders[at.folder]
  // The floor's refusal, then what the core answers, both as the call comes, which a held one does at its release
  const asked = (action: string, answer: (args: Record<string, string>, sent: Sent) => Answer) => async (args: unknown, sent: Sent): Promise<Answer> => {
    const waiting = held.get(action)
    if (waiting !== undefined) await new Promise<void>(resolve => waiting.push(resolve))
    return at.owes && /^(luoshu|lock)\./.test(action) ? refuse('unavailable') : answer(args as Record<string, string>, sent)
  }
  const answers: Record<string, (args: Record<string, string>, sent: Sent) => Answer> = {
    'events.subscribe': () => ok({ standing: [] }),
    'luoshu.read': ({ path }) => (files().has(path!) ? ok({ text: files().get(path!), version: `v-${files().get(path!)}`, path }) : refuse('not-found')),
    'luoshu.write': ({ path, text, baseVersion }) => {
      if (locked.has(path!)) return refuse('locked')
      if (`v-${files().get(path!)}` !== baseVersion) return refuse('stale')
      files().set(path!, text!)
      return ok({ version: `v-${text}` })
    },
    'lock.clear': () => {
      locked.clear()
      return ok()
    },
    'storage.get': ({ key }) => ok(space.get(key!) ?? null),
    'storage.set': ({ key, value }) => {
      space.set(key!, value)
      return ok()
    },
    'storage.delete': ({ key }) => {
      space.delete(key!)
      return ok()
    },
    'core.notesClosed': () => ok(),
    'core.folderId': () => {
      at.owes = false
      return ok({ id: ids[at.folder] })
    },
    'editor.draftsKept': () => ok(),
  }
  const core = fakeCore(Object.fromEntries(Object.entries(answers).map(([action, answer]) => [action, asked(action, answer)])))
  const link = new CoreLink(core.bridge)
  link.start()
  const texts = new Map<string, string>()
  const composing = new Set<string>()
  const editors: Editors = {
    create: (instance, text) => void texts.set(instance, text),
    text: instance => texts.get(instance) ?? '',
    composing: instance => (texts.has(instance) ? composing.has(instance) : null),
    replace: (instance, text) => void (texts.has(instance) && texts.set(instance, text)),
    destroy: instance => void texts.delete(instance),
    moved: () => {},
  }
  const told: NoteNotice[] = []
  const notes = new Notes(link, editors, notice => void told.push(notice), () => 1000)
  const page = { current: null as string | null, closed: [] as string[][], arrived: [] as boolean[], shown: [] as (string | undefined)[] }
  const folder = new NotesFolder(link, notes, {
    current: () => page.current,
    closed: tabs => void page.closed.push(tabs.map(tab => tab.path)),
    arrived: same => void page.arrived.push(same),
    reopen: async (tabs: readonly ClosedTab[], current, still) => {
      if (!still()) return
      const again = await notes.openAgain(tabs)
      page.shown.push(current === null ? undefined : notes.opened.get(again.get(current) ?? '')?.path)
      await notes.reopen(() => {})
    },
  })
  const started = options.start === false ? null : folder.start()
  notes.start()
  const say = (pick: number, state: string) => core.hears({ v: 1, kind: 'event', topic: 'core.folderLeaving', pick, state })
  // The folder is another one from here on, which the core says only after
  const swap = (to: 'work' | 'school' = 'school') => {
    at.folder = to
    at.owes = true
  }
  return {
    core, link, notes, folder, page, texts, told, folders, space, locked, at, ids, composing, started, say, swap, answers,
    type: (instance: string, text: string) => {
      texts.set(instance, text)
      notes.changed(instance)
    },
    hold: (action: string) => void held.set(action, []),
    waiting: (action: string) => held.get(action)?.length ?? 0,
    release: (action: string) => {
      const going = held.get(action) ?? []
      held.delete(action)
      for (const go of going) go()
    },
    paths: () => [...notes.opened.values()].map(note => note.path),
    draft: async (path: string) => space.get(await draftKey(path)) as { text: string, edits: string[] } | undefined,
    // The actions called, in their order, those that say something of a note or of the folder
    order: (from = 0) => core.sent.slice(from).filter(sent => sent.kind === 'call' && /^(luoshu\.(read|write)|lock\.|core\.)/.test(sent.action!)).map(sent => sent.action),
    closedSent: (pick: number) => core.calls('core.notesClosed').some(sent => (sent.args as { pick: number }).pick === pick),
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(() => {
  vi.useRealTimers()
})

// Everything under way that waits on no timer and no held call ends. Hashes settle outside the faked timers
const flush = async () => {
  for (let turn = 0; turn < 30; turn++) {
    await new Promise(resolve => setImmediate(resolve))
    await vi.advanceTimersByTimeAsync(0)
  }
}

describe('a page that loads', () => {
  it('subscribes and reads the folder\'s id before any note is read, an open waiting for both', async () => {
    const w = made()
    w.release('core.folderId')
    w.hold('core.folderId')
    const open = w.notes.open('todo.md')
    await flush()
    expect(w.order()).toEqual(['core.folderId'])
    expect(w.core.calls('events.subscribe')[0]!.args).toEqual({ topics: ['core.folderLeaving'] })
    w.release('core.folderId')
    expect(await open).toBe('n1')
    expect([w.folder.id, w.order()]).toEqual(['id-work', ['core.folderId', 'luoshu.read']])
  })

  it('asks again when the topic was refused, with nothing opened until it hears it', async () => {
    const w = made({ start: false })
    const subscribe = w.core.answers['events.subscribe']!
    w.core.answers['events.subscribe'] = () => refuse('throttled')
    void w.folder.start()
    void w.notes.open('todo.md')
    await flush()
    expect(w.order()).toEqual([])
    w.core.answers['events.subscribe'] = subscribe
    await vi.advanceTimersByTimeAsync(250)
    await flush()
    expect(w.paths()).toEqual(['todo.md'])
  })

  // A reload in the middle of a pick: the core tells it at once and the folder is another one by the time it reads the id
  it.each([['swapped', []], ['stays', ['todo.md']]])('told of a pick under way opens no note until it ended, with %s the drafts %j', async (state, paths) => {
    const w = made({ space: new Map<string, unknown>([[LIST, ['todo.md']], [await draftKey('todo.md'), { path: 'todo.md', base: 'v-same', text: 'typed', at: 1, edits: [] }]]) })
    w.say(1, 'leaving')
    const refused = expect(w.notes.open('todo.md')).rejects.toMatchObject({ code: 'folder-leaving' })
    await flush()
    await refused
    expect(w.closedSent(1)).toBe(true)
    expect(w.core.calls('luoshu.read')).toEqual([])
    if (state === 'swapped') w.swap()
    w.say(1, state)
    await flush()
    expect(w.paths()).toEqual(paths)
    expect((await w.draft('todo.md'))?.text).toBe('typed')
  })

  it('asks for the id again once the first folder is picked, which nothing is said of', async () => {
    const w = made()
    w.ids.work = null
    await flush()
    expect(w.folder.id).toBeNull()
    w.ids.work = 'id-work'
    w.core.event('core.security')
    await flush()
    expect(w.folder.id).toBe('id-work')
    w.core.event('core.security')
    await flush()
    expect(w.core.calls('core.folderId')).toHaveLength(2)
  })
})

// Work with a.md typed in and b.md clean, both open
async function working() {
  const w = made({ work: { 'a.md': 'a', 'b.md': 'b' }, school: { 'a.md': 'a', 'b.md': 'b' } })
  const a = await w.notes.open('a.md')
  const b = await w.notes.open('b.md')
  w.type(a, 'a typed')
  w.page.current = b
  return { ...w, a, b }
}

describe('the notes as their folder is left', () => {
  it('save, close and are said to be closed, then the id is read once the pick ended and nothing of them opens', async () => {
    const w = await working()
    const from = w.core.sent.length
    w.say(1, 'leaving')
    await flush()
    expect(w.folders.work.get('a.md')).toBe('a typed')
    expect([w.paths(), [...w.texts], w.page.closed]).toEqual([[], [], [['a.md', 'b.md']]])
    expect(w.order(from)).toEqual(['luoshu.write', 'core.notesClosed'])
    expect(w.folder.id).toBe('id-work')
    w.swap()
    w.say(1, 'swapped')
    await flush()
    expect(w.order(from)).toEqual(['luoshu.write', 'core.notesClosed', 'core.folderId'])
    expect([w.folder.id, w.paths(), w.page.arrived]).toEqual(['id-school', [], [true, false]])
    expect(w.folders.school.get('a.md')).toBe('a')
    expect(w.space.has(await draftKey('a.md'))).toBe(false)
    expect(await w.notes.open('a.md')).toBe('n3')
    expect(w.texts.get('n3')).toBe('a')
  })

  it('leave a text they can\'t save as a draft: a plugin\'s edit, a locked note, one changed outside', async () => {
    const w = made({ work: { 'edited.md': '1', 'locked.md': '2', 'stale.md': '3' } })
    for (const path of ['edited.md', 'locked.md', 'stale.md']) w.type(await w.notes.open(path), `${path} typed`)
    w.notes.edited('n1', 'mover')
    w.locked.add('locked.md')
    w.folders.work.set('stale.md', 'theirs')
    w.say(1, 'leaving')
    await flush()
    expect(w.closedSent(1)).toBe(true)
    expect([...w.folders.work.values()]).toEqual(['1', '2', 'theirs'])
    expect(await w.draft('edited.md')).toMatchObject({ text: 'edited.md typed', edits: ['mover'] })
    expect(await w.draft('locked.md')).toMatchObject({ text: 'locked.md typed' })
    expect(await w.draft('stale.md')).toMatchObject({ text: 'stale.md typed' })
    expect(w.paths()).toEqual([])
  })

  it('close though notes access is switched off, each text a draft', async () => {
    const w = await working()
    w.core.answers['luoshu.write'] = w.core.answers['luoshu.read'] = () => refuse('switched-off')
    w.say(1, 'leaving')
    await flush()
    expect([w.paths(), w.closedSent(1)]).toEqual([[], true])
    expect(await w.draft('a.md')).toMatchObject({ text: 'a typed' })
  })

  it('keep what is typed while they are saved', async () => {
    const w = await working()
    w.hold('luoshu.write')
    w.say(1, 'leaving')
    await until(() => w.waiting('luoshu.write') === 1)
    w.type(w.b, 'b typed late')
    w.type(w.a, 'a typed late')
    w.release('luoshu.write')
    await flush()
    expect(w.folders.work.get('a.md')).toBe('a typed late')
    expect(w.folders.work.get('b.md')).toBe('b typed late')
    expect(w.paths()).toEqual([])
  })

  it('save beside a quit under way, each told once every save ended', async () => {
    const w = await working()
    w.hold('luoshu.write')
    w.core.event('core.quitting')
    w.say(1, 'leaving')
    await flush()
    expect([w.closedSent(1), w.core.calls('editor.draftsKept').length]).toEqual([false, 0])
    w.release('luoshu.write')
    await flush()
    expect([w.closedSent(1), w.core.calls('editor.draftsKept').length]).toEqual([true, 1])
    expect(w.folders.work.get('a.md')).toBe('a typed')
    // The quit dropped the pick, and what closes for good opens nothing
    w.say(1, 'stays')
    await flush()
    expect(w.paths()).toEqual([])
  })

  it('answer nothing to a plugin from the start of it', async () => {
    const w = await working()
    expect(w.notes.served(w.a)).toBe(true)
    w.hold('luoshu.write')
    w.say(1, 'leaving')
    expect(w.notes.served(w.a)).toBe(false)
    w.release('luoshu.write')
    await flush()
  })

  it('wait for a draft being deleted, as each is by its key alone', async () => {
    const w = made({ space: new Map<string, unknown>([[await draftKey('todo.md'), { path: 'todo.md', base: 'v-old', text: 'older', at: 1, edits: [] }]]) })
    const todo = await w.notes.open('todo.md')
    w.hold('storage.delete')
    void w.notes.discard(todo)
    w.say(1, 'leaving')
    await flush()
    expect([w.paths(), w.closedSent(1)]).toEqual([['todo.md'], false])
    w.release('storage.delete')
    await flush()
    expect([w.closedSent(1), await w.draft('todo.md')]).toEqual([true, undefined])
  })

  it('wait for a draft whose key follows a move of its note', async () => {
    const draft = { path: 'a.md', base: 'v-old', text: 'older', at: 1, edits: [] }
    const w = made({ work: { 'a.md': 'a' }, space: new Map<string, unknown>([[LIST, ['a.md']], [await draftKey('a.md'), draft]]) })
    await w.notes.open('a.md')
    await flush()
    w.hold('storage.set')
    w.core.event('luoshu.changed', 'b.md', { from: 'a.md' })
    w.say(1, 'leaving')
    await flush()
    expect([w.paths(), w.closedSent(1)]).toEqual([['b.md'], false])
    w.release('storage.set')
    await flush()
    expect([w.closedSent(1), await w.draft('a.md')]).toEqual([true, undefined])
    expect(await w.draft('b.md')).toMatchObject({ path: 'b.md', text: 'older' })
  })

  it('let go of a draft being restored only once its text is under a key again', async () => {
    const draft = { path: 'todo.md', base: 'v-old', text: 'restored', at: 1, edits: ['mover'] }
    const w = made({ space: new Map<string, unknown>([[await goneKey('todo.md'), draft]]) })
    const todo = await w.notes.open('todo.md')
    w.hold('storage.set')
    w.notes.restore(todo)
    w.say(1, 'leaving')
    await flush()
    expect([w.paths(), w.closedSent(1)]).toEqual([['todo.md'], false])
    w.release('storage.set')
    await flush()
    expect(w.closedSent(1)).toBe(true)
    expect(await w.draft('todo.md')).toMatchObject({ text: 'restored' })
  })
})

// What the core could take for a save made in the folder picked: every write and lock.clear is over before it is told
describe('a save under way as the folder is left', () => {
  const lateCalls = (w: ReturnType<typeof made>) => {
    const sent = w.core.sent.filter(each => each.kind === 'call').map(each => each.action)
    return sent.slice(sent.indexOf('core.notesClosed')).filter(action => action === 'luoshu.write' || action === 'lock.clear')
  }
  const cases: [string, string, (w: Awaited<ReturnType<typeof working>>) => Promise<void>, number][] = [
    ['two saves queued behind another', 'luoshu.write', async w => {
      for (let n = 0; n < 3; n++) void w.notes.save(w.a)
    }, 3],
    ['a save of a clean tab', 'luoshu.write', async w => {
      w.release('luoshu.write')
      await w.notes.save(w.a)
      w.hold('luoshu.write')
      void w.notes.save(w.b)
    }, 2],
    ['a save of a text with a plugin\'s edit', 'luoshu.write', async w => {
      w.notes.edited(w.a, 'mover')
      void w.notes.save(w.a)
    }, 1],
    ['a take over waiting on lock.clear', 'lock.clear', async w => {
      w.locked.add('a.md')
      await w.notes.save(w.a)
      void w.notes.takeOver(w.a)
    }, 1],
  ]

  it.each(cases)('%s is waited for, and none is sent once the core was told', async (_name, action, begin, writes) => {
    const w = await working()
    if (action === 'luoshu.write') w.hold(action)
    else w.core.answers['lock.clear'] = (held => async (args, sent) => {
      await new Promise<void>(resolve => { clear = resolve })
      return held(args, sent)
    })(w.core.answers['lock.clear']!)
    let clear: () => void = () => {}
    await begin(w)
    w.say(1, 'leaving')
    await flush()
    expect([w.closedSent(1), w.paths()]).toEqual([false, ['a.md', 'b.md']])
    // The 5 s ran out, so whatever is sent from now on would be made in School, which holds the same bytes
    w.swap()
    w.say(1, 'swapped')
    await flush()
    expect([w.closedSent(1), w.core.calls('core.folderId').length]).toEqual([false, 1])
    clear()
    w.release(action)
    await flush()
    expect(w.closedSent(1)).toBe(true)
    expect(lateCalls(w)).toEqual([])
    expect(w.core.calls('luoshu.write').length).toBeGreaterThanOrEqual(writes)
    expect([...w.folders.school.values()]).toEqual(['a', 'b'])
    expect([w.folders.work.get('a.md'), (await w.draft('a.md'))?.text]).toContain('a typed')
    expect([w.paths(), w.folder.id]).toEqual([[], 'id-school'])
  })

  it('begins none by hand once the folder is being left', async () => {
    const w = await working()
    w.locked.add('b.md')
    await w.notes.save(w.b)
    w.notes.edited(w.a, 'mover')
    w.hold('storage.set')
    w.say(1, 'leaving')
    const from = w.core.sent.length
    expect([await w.notes.save(w.a), await w.notes.takeOver(w.b)]).toEqual(['refused', null])
    w.release('storage.set')
    await flush()
    expect(w.order(from).filter(action => action === 'lock.clear')).toEqual([])
    expect(w.core.calls('luoshu.write').filter(sent => (sent.args as { path: string }).path === 'a.md')).toEqual([])
    expect(await w.draft('a.md')).toMatchObject({ text: 'a typed' })
  })
})

describe('an open as the folder is left', () => {
  it('is refused from then until the id is read, a plugin\'s and one asked for a note still open among them', async () => {
    const w = await working()
    const code = (path: string) => w.notes.open(path, async () => true).then(() => null, (err: { code: string }) => err.code)
    w.hold('luoshu.write')
    w.say(1, 'leaving')
    expect([await code('b.md'), await code('c.md')]).toEqual(['folder-leaving', 'folder-leaving'])
    w.release('luoshu.write')
    await flush()
    expect(await code('b.md')).toBe('folder-leaving')
    w.swap()
    w.hold('core.folderId')
    w.say(1, 'swapped')
    await flush()
    expect(await code('b.md')).toBe('folder-leaving')
    w.release('core.folderId')
    await flush()
    expect(await code('b.md')).toBeNull()
    expect(w.core.calls('luoshu.read')).toHaveLength(3)
  })

  it('that read its note before adds no tab after, in either folder', async () => {
    const w = made()
    await flush()
    w.hold('luoshu.read')
    const first = w.notes.open('todo.md').then(() => null, (err: { code: string }) => err.code)
    await until(() => w.waiting('luoshu.read') === 1)
    const read = w.core.answers['luoshu.read']!
    w.say(1, 'leaving')
    await flush()
    w.swap()
    w.say(1, 'swapped')
    await flush()
    // The note of the folder picked opens while the read of the one before is still on its way
    w.core.answers['luoshu.read'] = async () => ok({ text: 'school', version: 'v-school', path: 'todo.md' })
    const second = await w.notes.open('todo.md')
    w.core.answers['luoshu.read'] = read
    w.release('luoshu.read')
    expect(await first).toBe('folder-leaving')
    await flush()
    expect([w.paths(), w.texts.get(second)]).toEqual([['todo.md'], 'school'])
    expect(await w.notes.open('todo.md')).toBe(second)
  })

  it('under way as the folder went ends no later one of the same path, which a third joins', async () => {
    const w = made()
    await flush()
    const reads: ((answer: Answer) => void)[] = []
    w.core.answers['luoshu.read'] = () => new Promise(resolve => { reads.push(resolve) })
    const first = w.notes.open('todo.md').catch(() => null)
    w.say(1, 'leaving')
    await flush()
    w.swap()
    w.say(1, 'swapped')
    await flush()
    const second = w.notes.open('todo.md')
    reads[0]!(ok({ text: 'work', version: 'v-work', path: 'todo.md' }))
    expect(await first).toBeNull()
    const third = w.notes.open('todo.md')
    expect(reads).toHaveLength(2)
    reads[1]!(ok({ text: 'school', version: 'v-school', path: 'todo.md' }))
    expect(await third).toBe(await second)
  })

  it('that a start\'s drafts wait for is not tried again by a core.security after the answer', async () => {
    const w = made({ work: { 'a.md': 'a' }, space: new Map<string, unknown>([[LIST, ['a.md']], [await draftKey('a.md'), { path: 'a.md', base: 'v-a', text: 'typed', at: 1, edits: [] }]]) })
    const read = w.core.answers['luoshu.read']!
    w.core.answers['luoshu.read'] = () => refuse('throttled')
    await flush()
    expect(w.core.calls('luoshu.read')).toHaveLength(1)
    w.core.answers['luoshu.read'] = read
    w.say(1, 'leaving')
    await flush()
    w.core.event('core.security')
    w.core.event('luoshu.changed')
    w.swap()
    w.say(1, 'swapped')
    await flush()
    w.core.event('core.security')
    await flush()
    expect([w.core.calls('luoshu.read').length, w.paths()]).toEqual([1, []])
  })

  // A move in the folder picked names paths of that folder
  it('is not made by a move heard while the tabs of the folder before are still open', async () => {
    const w = await working()
    w.hold('luoshu.write')
    w.say(1, 'leaving')
    await until(() => w.waiting('luoshu.write') === 1)
    w.swap()
    w.core.event('luoshu.changed', 'z.md', { from: 'a.md' })
    w.release('luoshu.write')
    await flush()
    expect(await w.draft('a.md')).toMatchObject({ path: 'a.md', text: 'a typed' })
    expect(await w.draft('z.md')).toBeUndefined()
  })
})

describe('a pick that comes to nothing', () => {
  it('opens the tabs again in their order, the one the human was in named and each draft offered', async () => {
    const w = await working()
    w.notes.edited(w.a, 'mover')
    w.say(1, 'leaving')
    await flush()
    w.say(1, 'stays')
    await flush()
    expect([w.paths(), w.page.shown.at(-1), w.page.arrived]).toEqual([['a.md', 'b.md'], 'b.md', [true, true]])
    const a = [...w.notes.opened.keys()][0]!
    expect(w.told.at(-1)).toMatchObject({ kind: 'draft', instance: a, path: 'a.md' })
    w.notes.restore(a)
    await flush()
    expect(await w.notes.save(a)).toBe('saved')
    expect(w.folders.work.get('a.md')).toBe('a typed')
  })

  it('opens a tab for the draft of a note that is gone, and none for a clean one that is', async () => {
    const w = await working()
    w.notes.edited(w.a, 'mover')
    w.say(1, 'leaving')
    await flush()
    w.folders.work.clear()
    w.say(1, 'stays')
    await flush()
    expect([...w.notes.opened.values()].map(({ path, gone }) => [path, gone])).toEqual([['a.md', true]])
  })

  it('leaves a gone tab with nothing kept closed, though a note is at its path since', async () => {
    const w = await working()
    w.folders.work.delete('b.md')
    w.core.event('luoshu.changed', 'b.md')
    await flush()
    expect(w.notes.opened.get(w.b)?.gone).toBe(true)
    w.say(1, 'leaving')
    await flush()
    w.folders.work.set('b.md', 'another note')
    w.say(1, 'stays')
    await flush()
    expect(w.paths()).toEqual(['a.md'])
  })

  it('reads the id too, which lifts what an earlier swap left refused', async () => {
    const w = await working()
    w.say(1, 'leaving')
    await flush()
    w.swap()
    w.hold('core.folderId')
    w.say(1, 'swapped')
    await flush()
    w.say(2, 'leaving')
    await flush()
    expect(w.closedSent(2)).toBe(true)
    w.say(2, 'stays')
    w.release('core.folderId')
    await flush()
    // Work was left all the same, so nothing of it opens
    expect([w.at.owes, w.folder.id, w.paths()]).toEqual([false, 'id-school', []])
  })
})

describe('a second pick', () => {
  it('heard while the first one\'s id is on its way is answered at once, and that id opens nothing', async () => {
    const w = await working()
    w.say(1, 'leaving')
    await flush()
    w.swap()
    w.hold('core.folderId')
    w.say(1, 'swapped')
    await flush()
    w.say(2, 'leaving')
    await flush()
    expect(w.closedSent(2)).toBe(true)
    w.release('core.folderId')
    await flush()
    expect([w.folder.id, w.page.arrived.length]).toEqual(['id-work', 1])
    await expect(w.notes.open('b.md')).rejects.toMatchObject({ code: 'folder-leaving' })
    // Back to Work before School was ever read, so its tabs come back
    w.swap('work')
    w.say(2, 'swapped')
    await flush()
    expect([w.folder.id, w.paths()]).toEqual(['id-work', ['a.md', 'b.md']])
  })

  it('heard before the notes closed for the first is answered by its own number once they did', async () => {
    const w = await working()
    w.hold('luoshu.write')
    w.say(1, 'leaving')
    await flush()
    w.swap()
    w.say(1, 'swapped')
    w.say(2, 'leaving')
    await flush()
    expect(w.core.calls('core.notesClosed')).toEqual([])
    w.release('luoshu.write')
    await flush()
    expect(w.closedSent(2)).toBe(true)
    w.say(2, 'stays')
    await flush()
    expect([w.folder.id, w.paths()]).toEqual(['id-school', []])
    expect(await w.draft('a.md')).toMatchObject({ text: 'a typed' })
  })

  it('of the same folder under another spelling opens the tabs again', async () => {
    const w = await working()
    w.say(1, 'leaving')
    await flush()
    w.at.owes = true
    w.say(1, 'swapped')
    await flush()
    expect(w.paths()).toEqual(['a.md', 'b.md'])
  })

  it('from a folder with no id to one with none opens nothing, as they may be two', async () => {
    const w = await working()
    w.folder.id = null
    w.ids.school = null
    w.say(1, 'leaving')
    await flush()
    w.swap()
    w.say(1, 'swapped')
    await flush()
    expect([w.folder.id, w.paths()]).toEqual([null, []])
    expect(await w.notes.open('b.md')).toBe('n3')
  })
})

describe('a call that comes to nothing', () => {
  it('goes again when the answer is refused or lost, or the window would stay refused', async () => {
    const w = await working()
    const answers = [() => refuse('throttled'), () => new Promise<Answer>(() => {}), () => ok()]
    w.core.answers['core.notesClosed'] = () => answers.shift()!()
    w.say(1, 'leaving')
    await flush()
    expect(w.core.calls('core.notesClosed')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(250)
    expect(w.core.calls('core.notesClosed')).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1000 + 500)
    expect(w.core.calls('core.notesClosed')).toHaveLength(3)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(w.core.calls('core.notesClosed')).toHaveLength(3)
  })

  it('is asked for again after a pause when the id is stale, never twice at once', async () => {
    const w = await working()
    const id = w.core.answers['core.folderId']!
    w.say(1, 'leaving')
    await flush()
    w.core.answers['core.folderId'] = () => refuse('stale')
    w.swap()
    w.say(1, 'swapped')
    await flush()
    expect(w.core.calls('core.folderId')).toHaveLength(2)
    w.core.answers['core.folderId'] = id
    await vi.advanceTimersByTimeAsync(249)
    expect(w.core.calls('core.folderId')).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    await flush()
    expect([w.core.calls('core.folderId').length, w.folder.id]).toEqual([3, 'id-school'])
  })
})

// The disk is full or the text is past what either takes
describe('a text that can be neither saved nor kept', () => {
  async function stuck() {
    const w = await working()
    const set = w.core.answers['storage.set']!
    const write = w.core.answers['luoshu.write']!
    w.core.answers['storage.set'] = w.core.answers['luoshu.write'] = () => refuse('failed')
    w.say(1, 'leaving')
    await flush()
    expect([w.closedSent(1), w.paths(), w.texts.get(w.a)]).toEqual([true, ['a.md'], 'a typed'])
    w.core.answers['storage.set'] = set
    w.core.answers['luoshu.write'] = write
    return { ...w, writes: () => w.core.calls('luoshu.write').length }
  }

  it('stays in its tab and never saves, in the folder before while it waits nor in the one picked', async () => {
    const w = await stuck()
    const writes = w.writes()
    expect(await w.notes.save(w.a)).toBe('refused')
    w.core.event('core.quitting')
    await flush()
    w.swap()
    w.say(1, 'swapped')
    await flush()
    expect(noteBar(w.told.at(-1)!).text).toBe('This note is in the notes folder you had before, so this tab can\'t save it. Your text couldn\'t be kept as a draft. Copy it before you close hetu')
    expect([await w.notes.save(w.a), w.notes.served(w.a), w.writes()]).toEqual(['gone', false, writes])
    expect(noteBar(w.told.at(-1)!).text).toBe('This note is in the notes folder you had before, so this tab can\'t save it. Your text is kept as a draft')
    // A move there of a note at its path, with the version its text was read at, doesn't bring it back
    w.folders.school.set('z.md', 'a')
    w.core.event('luoshu.changed', 'z.md', { from: 'a.md' })
    await flush()
    expect(w.notes.opened.get(w.a)).toMatchObject({ gone: true, left: true, path: 'a.md' })
    // The same path in the folder picked is a note and a tab of its own
    expect(await w.notes.open('a.md')).not.toBe(w.a)
    expect([w.texts.get(w.a), w.folders.school.get('a.md')]).toEqual(['a typed', 'a'])
  })

  it('goes on as it was when the pick comes to nothing, and closes at the next one it is kept for', async () => {
    const w = await stuck()
    w.say(1, 'stays')
    await flush()
    expect(w.paths()).toEqual(['a.md', 'b.md'])
    expect(w.notes.served(w.a)).toBe(true)
    w.say(2, 'leaving')
    await flush()
    expect([w.paths(), w.folders.work.get('a.md')]).toEqual([[], 'a typed'])
  })
})

describe('a tab that closed', () => {
  it.each([['answered', false], ['refused', true]])('hears nothing after: no notice, no draft timer and no read on its way, %s', async (_name, swapped) => {
    const w = await working()
    w.type(w.b, 'b typed')
    w.hold('luoshu.read')
    void w.notes.outside('a.md')
    const reload = w.notes.reload(w.b)
    await flush()
    w.say(1, 'leaving')
    await flush()
    expect(w.closedSent(1)).toBe(true)
    const [told, sent] = [w.told.length, w.core.sent.length]
    if (swapped) w.swap()
    w.release('luoshu.read')
    await reload
    await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS * 5)
    await flush()
    expect(w.core.sent.slice(sent)).toEqual([])
    expect([w.told.length, w.paths()]).toEqual([told, []])
  })

  it('is not brought back by a move of its note that was being followed', async () => {
    const w = made({ work: { 'a.md': 'a', 'b.md': 'b' } })
    await w.notes.open('a.md')
    w.folders.work.delete('a.md')
    w.core.event('luoshu.changed', 'a.md')
    await flush()
    w.folders.work.set('c.md', 'a')
    w.hold('luoshu.read')
    w.core.event('luoshu.changed', 'c.md', { from: 'a.md' })
    await flush()
    w.say(1, 'leaving')
    await flush()
    w.say(1, 'stays')
    w.release('luoshu.read')
    await flush()
    expect(w.paths()).toEqual([])
    expect(await w.notes.open('c.md')).toBe('n2')
    expect(w.texts.get('n2')).toBe('a')
  })
})
