import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { draftKey, goneKey, LIST, MAX_LISTED, offerKey } from '../frontend/editor/drafts.ts'
import { noteBar } from '../frontend/editor/note-bar.ts'
import { DRAFT_PAUSE_MS } from '../frontend/editor/notes.ts'
import { flush, made, ok, refuse, slowed, spaceOf } from './folder-fakes.ts'

// Each draft with the notes folder it was made in: Work and School hold a note at the same path, and neither ever offers,
// opens, restores, discards or deletes the other's draft. The drafts kept before they named a folder are in
// editor-old-drafts.test.ts

type Window = ReturnType<typeof made>
const WORK = { folder: 'id-work', path: 'todo.md' }
const SCHOOL = { folder: 'id-school', path: 'todo.md' }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(() => {
  vi.useRealTimers()
})

// Another folder picked, its id read, the pick numbered n
async function go(w: Window, n: number, to: 'work' | 'school') {
  w.say(n, 'leaving')
  await flush()
  w.swap(to)
  w.say(n, 'swapped')
  await flush()
}
// Text a plugin's edit is in, which no leave saves, so it is a draft
async function draftIn(w: Window, path: string, text: string) {
  const instance = await w.notes.open(path)
  w.notes.edited(instance, 'mover')
  w.type(instance, text)
  await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS)
  await flush()
  return instance
}
const offered = (w: Window) => [...w.notes.opened.values()].map(note => note.draft?.text ?? null)

describe('a draft of Work with School picked', () => {
  it('is not offered on the same path opened by hand, whose typing, save, Restore and Discard leave it whole', async () => {
    const w = made({ space: await spaceOf({ ...WORK, text: 'typed in Work' }), at: 'school' })
    const todo = await w.notes.open('todo.md')
    w.notes.restore(todo)
    await w.notes.discard(todo)
    expect([w.told, w.texts.get(todo)]).toEqual([[], 'same'])
    w.type(todo, 'typed in School')
    await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS)
    await flush()
    expect(w.kept()).toEqual(['typed in School', 'typed in Work'])
    expect(await w.notes.save(todo)).toBe('saved')
    expect([w.folders.school.get('todo.md'), w.kept(), w.space.get(LIST)]).toEqual(['typed in School', ['typed in Work'], [['id-work', 'todo.md']]])
  })

  it('stays when School\'s note holds the same text, and goes when Work\'s own does', async () => {
    const space = await spaceOf({ ...WORK, text: 'same' })
    const school = made({ space, at: 'school' })
    await school.notes.open('todo.md')
    await flush()
    expect(school.kept()).toEqual(['same'])
    const work = made({ space })
    await flush()
    expect([work.kept(), work.paths()]).toEqual([[], []])
  })

  // Each a page that knows nothing of the one before it
  it.each([['a start, a reload or a new window', 1], ['the load after that one', 2], ['many loads', 5]])('is opened by none of %s, and by Work after', async (_name, loads) => {
    const space = await spaceOf({ ...WORK, text: 'typed in Work' }, { ...SCHOOL, path: 'b.md', text: 'typed in School' })
    for (let load = 0; load < loads; load++) {
      const w = made({ space, at: 'school', school: { 'b.md': 'b' } })
      await flush()
      expect([w.paths(), offered(w)]).toEqual([['b.md'], ['typed in School']])
      // Nor is it looked for under School's id
      const asked = w.core.calls('storage.get').map(sent => (sent.args as { key: string }).key)
      expect(asked).not.toContain(await draftKey(SCHOOL))
    }
    const back = made({ space })
    await flush()
    expect([back.paths(), offered(back)]).toEqual([['todo.md'], ['typed in Work']])
  })

  it('is opened by no load that heard of the swap before it read an id', async () => {
    const w = made({ space: await spaceOf({ ...WORK, text: 'typed in Work' }, { ...SCHOOL, text: 'typed in School' }) })
    w.say(1, 'leaving')
    w.swap()
    w.say(1, 'swapped')
    await flush()
    expect(offered(w)).toEqual(['typed in School'])
  })
})

describe('Work, School and back', () => {
  it('offers each folder its own draft at every turn, neither lost nor doubled', async () => {
    const w = made()
    await draftIn(w, 'todo.md', 'typed in Work')
    await go(w, 1, 'school')
    expect([w.paths(), w.kept()]).toEqual([[], ['typed in Work']])
    await draftIn(w, 'todo.md', 'typed in School')
    for (let pick = 2; pick < 22; pick++) {
      const to = pick % 2 === 0 ? 'work' : 'school'
      await go(w, pick, to)
      expect([w.paths(), offered(w)]).toEqual([['todo.md'], [to === 'work' ? 'typed in Work' : 'typed in School']])
      expect(w.kept()).toEqual(['typed in School', 'typed in Work'])
    }
    expect(w.space.size).toBe(4)
    expect([...w.folders.work.values(), ...w.folders.school.values()]).toEqual(['same', 'same'])
  })

  it('restores and saves in the folder the draft is of, the other\'s untouched', async () => {
    const w = made()
    await draftIn(w, 'todo.md', 'typed in Work')
    await go(w, 1, 'school')
    await draftIn(w, 'todo.md', 'typed in School')
    await go(w, 2, 'work')
    const [todo] = w.notes.opened.keys()
    w.notes.restore(todo!)
    await flush()
    expect(await w.notes.save(todo!)).toBe('saved')
    expect([w.folders.work.get('todo.md'), w.folders.school.get('todo.md'), w.kept()]).toEqual(['typed in Work', 'same', ['typed in School']])
  })

  it('opens the draft of a note one folder lacks in the other alone', async () => {
    const w = made({ work: {}, space: await spaceOf({ ...WORK, text: 'typed in Work' }) })
    await flush()
    expect([...w.notes.opened.values()]).toMatchObject([{ gone: true, folder: 'id-work' }])
    await go(w, 1, 'school')
    expect(w.paths()).toEqual([])
    await go(w, 2, 'work')
    expect(offered(w)).toEqual(['typed in Work'])
  })
})

describe('a draft kept late', () => {
  it('while the folder is left goes under that folder, though another is picked by then', async () => {
    const w = made()
    const todo = await w.notes.open('todo.md')
    w.notes.edited(todo, 'mover')
    w.type(todo, 'typed in Work')
    w.hold('storage.set')
    w.say(1, 'leaving')
    await flush()
    w.swap()
    w.say(1, 'swapped')
    await flush()
    w.release('storage.set')
    await flush()
    expect(w.folder.id).toBe('id-school')
    expect(await w.draft('todo.md', 'id-work')).toMatchObject({ folder: 'id-work', text: 'typed in Work' })
    await w.notes.open('todo.md')
    expect(offered(w)).toEqual([null])
  })

  // The text could be neither saved nor kept, so its tab stayed
  async function leftBehind() {
    const w = made({ space: await spaceOf({ ...SCHOOL, text: 'typed in School' }) })
    const left = await w.notes.open('todo.md')
    w.type(left, 'typed in Work')
    const { 'storage.set': set, 'luoshu.write': write } = w.core.answers
    w.core.answers['storage.set'] = w.core.answers['luoshu.write'] = () => refuse('failed')
    await go(w, 1, 'school')
    Object.assign(w.core.answers, { 'storage.set': set, 'luoshu.write': write })
    return { ...w, left }
  }

  it('on a tab left behind goes under its own folder, and leaves School\'s draft of the path to School', async () => {
    const w = await leftBehind()
    // School's own draft opened beside it, as at a start
    expect(offered(w)).toEqual([null, 'typed in School'])
    w.type(w.left, 'typed in Work, late')
    await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS)
    await flush()
    expect(w.space.get(await goneKey(WORK))).toMatchObject({ folder: 'id-work', text: 'typed in Work, late' })
    expect(w.space.get(await draftKey(SCHOOL))).toMatchObject({ text: 'typed in School' })
    await go(w, 2, 'work')
    expect([w.paths(), offered(w)]).toEqual([['todo.md'], ['typed in Work, late']])
    expect(w.kept()).toEqual(['typed in School', 'typed in Work, late'])
  })

  it('answered on a tab left behind, Restore and Discard alike, moves or deletes no draft of School', async () => {
    for (const answer of ['restore', 'discard'] as const) {
      const w = await leftBehind()
      w.space.set(await draftKey(WORK), { ...WORK, base: 'v-same', text: 'older in Work', at: 1, edits: [] })
      w.type(w.left, 'typed in Work, late')
      await w.notes.save(w.left)
      // What Work kept under the path is offered there, though School's note is open at it
      expect(w.notes.opened.get(w.left)?.draft?.text).toBe('older in Work')
      await w.notes[answer](w.left)
      await flush()
      expect(w.space.get(await draftKey(SCHOOL))).toMatchObject({ folder: 'id-school', text: 'typed in School' })
      expect(w.kept()).toContain('typed in School')
    }
  })

  it('on a tab left behind holds no draft of School back, one of the same time and text neither', async () => {
    const w = await leftBehind()
    w.type(w.left, 'typed in both')
    await w.notes.save(w.left)
    const todo = await w.notes.open('todo.md')
    await w.notes.discard(todo)
    await flush()
    expect(w.space.get(LIST)).toEqual([['id-work', 'todo.md']])
    w.type(todo, 'typed in both')
    await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS)
    await flush()
    await w.notes.reload(todo)
    await w.notes.discard(todo)
    await flush()
    expect([w.kept(), w.space.has(await goneKey(WORK))]).toEqual([['typed in both'], true])
  })

  it('still unkept on the way back stays in its tab, and Work\'s note opens beside it', async () => {
    const w = await leftBehind()
    w.core.answers['storage.set'] = () => refuse('failed')
    w.space.set(LIST, [['id-work', 'todo.md'], ['id-school', 'todo.md']])
    w.space.set(await draftKey(WORK), { ...WORK, base: 'v-same', text: 'older in Work', at: 1, edits: [] })
    await go(w, 2, 'work')
    expect(w.texts.get(w.left)).toBe('typed in Work')
    expect(await w.notes.open('todo.md')).not.toBe(w.left)
    expect(w.kept()).toContain('older in Work')
  })
})

describe('the cap of the list with two folders', () => {
  it('drops the draft listed first, whichever folder it is of, tells nobody and keeps it stored, offered when its note opens', async () => {
    const paths = Array.from({ length: MAX_LISTED }, (_, n) => `${n}.md`)
    const w = made({ work: { 'todo.md': 'same' }, school: { ...Object.fromEntries(paths.map(path => [path, path])), 'last.md': 'last' } })
    w.space.set(LIST, [['id-work', 'todo.md'], ...paths.slice(1).map(path => ['id-school', path])])
    w.space.set(await draftKey(WORK), { ...WORK, base: 'v-same', text: 'typed in Work', at: 1, edits: [] })
    for (const path of paths.slice(1)) w.space.set(await draftKey({ folder: 'id-school', path }), { folder: 'id-school', path, base: '', text: 'typed', at: 1, edits: [] })
    await go(w, 1, 'school')
    await draftIn(w, 'last.md', 'the one past the cap')
    const listed = w.space.get(LIST) as string[][]
    expect([listed.length, listed[0], listed.at(-1)]).toEqual([MAX_LISTED, ['id-school', '1.md'], ['id-school', 'last.md']])
    expect(w.told.filter(notice => notice.kind !== 'draft')).toEqual([])
    const back = made({ space: w.space })
    await flush()
    expect([back.paths(), back.told]).toEqual([[], []])
    await back.notes.open('todo.md')
    await flush()
    expect(offered(back)).toEqual(['typed in Work'])
    expect((back.space.get(LIST) as string[][]).at(-1)).toEqual(['id-work', 'todo.md'])
  })
})

// The note's events and the storage's answers in any order
describe('a note that left its path with a text kept there', () => {
  const AT = { folder: 'id-work', path: 'todo.md' }
  // todo.md with its first text kept and a second typed
  async function typedTwice() {
    const w = slowed(made({ work: { 'todo.md': 'same', 'b.md': 'note b' } }), 5)
    await w.pass(60)
    let todo = ''
    void w.notes.open('todo.md').then(id => { todo = id })
    await w.pass(60)
    w.type(todo, 'first')
    void w.notes.keepAll()
    await w.pass(60)
    expect(w.kept()).toEqual(['first'])
    w.type(todo, 'second')
    return w
  }

  it('and was renamed as a text typed over its draft is being kept has both, and is told nothing of a text not kept', async () => {
    for (let answers = 0; answers < 16; answers++) {
      const w = slowed(made({ space: await spaceOf({ ...AT, text: 'offered' }) }), 5)
      await w.pass(60)
      const [todo] = [...w.notes.opened.keys()] as [string]
      w.type(todo, 'typed')
      void w.notes.keepAll()
      // At first in the same moment
      if (answers > 0) await w.pass(answers)
      void w.move('todo.md', 'new.md')
      await w.rush()
      expect([w.kept(), (await w.draft('new.md'))?.text, w.told.filter(notice => notice.kind === 'refused')], `after ${answers}`).toEqual([['offered', 'typed'], 'typed', []])
    }
  })

  it('and was read as gone before the move was heard of has its last text alone, under its new path', async () => {
    for (let answers = 0; answers < 16; answers++) {
      const w = await typedTwice()
      await w.move('todo.md', 'new.md', () => w.pass(answers))
      await w.rush()
      expect([w.kept(), (await w.draft('new.md'))?.text], `after ${answers}`).toEqual([['second'], 'second'])
    }
  })

  it('has its last text once when another note is moved there meanwhile, whose own draft stays', async () => {
    for (let answers = 0; answers < 16; answers++) {
      const w = await typedTwice()
      let theirs = ''
      void w.notes.open('b.md').then(id => { theirs = id })
      await w.pass(60)
      w.type(theirs, 'theirs')
      w.folders.work.delete('todo.md')
      w.core.event('luoshu.changed', 'todo.md')
      await w.pass(answers)
      void w.move('b.md', 'todo.md')
      void w.notes.keepAll()
      await w.rush()
      expect([w.kept(), w.notes.opened.get(theirs)!.path], `after ${answers}`).toEqual([['second', 'theirs'], 'todo.md'])
    }
  })

  it.each(['discard', 'restore'] as const)('and was read as gone before the move was heard of has its offer gone with a %s', async answer => {
    let answered = 0
    for (let answers = 0; answers < 16; answers++) {
      const w = slowed(made({ space: await spaceOf({ ...AT, text: 'offered' }) }), 5)
      await w.pass(60)
      const [todo] = [...w.notes.opened.keys()] as [string]
      w.type(todo, 'typed')
      await w.move('todo.md', 'new.md', () => w.pass(answers))
      await w.rush()
      expect(w.kept(), `after ${answers}`).toEqual(['offered', 'typed'])
      // Looked for just as the move came it is offered at the next open
      if (w.notes.opened.get(todo)!.draft === null) continue
      answered++
      await w.notes[answer](todo)
      await flush()
      expect([w.kept(), (await w.draft('new.md'))?.text], `after ${answers}`).toEqual(answer === 'restore' ? [['offered', 'typed'], 'offered'] : [['typed'], 'typed'])
    }
    expect(answered).toBeGreaterThan(3)
  })

  // c.md is gone with a draft kept
  it('takes no other note off the list that it is moved to as its text is saved', async () => {
    for (let answers = 0; answers < 24; answers++) {
      const w = slowed(made({ space: await spaceOf({ folder: 'id-work', path: 'c.md', text: 'own' }) }), 5)
      let todo = ''
      void w.notes.open('todo.md').then(id => { todo = id })
      await w.pass(80)
      w.type(todo, 'typed')
      void w.notes.keepAll()
      void w.notes.save(todo)
      await w.pass(answers)
      void w.move('todo.md', 'c.md')
      await w.rush()
      expect([w.kept().includes('own'), w.space.get(LIST)], `after ${answers}`).toEqual([true, expect.arrayContaining([['id-work', 'c.md']])])
    }
  })

  it('and was renamed to a path with a draft has no older text of its own left by a Restore', async () => {
    for (let answers = 0; answers < 24; answers++) {
      const w = slowed(made({ space: await spaceOf({ ...AT, text: 'offered' }) }), 5)
      await w.pass(60)
      const [todo] = [...w.notes.opened.keys()] as [string]
      w.type(todo, 'first')
      void w.notes.keepAll()
      await w.pass(60)
      w.space.set(await draftKey({ ...AT, path: 'new.md' }), { ...AT, path: 'new.md', base: 'v-same', text: 'there', at: 2, edits: [] })
      void w.move('todo.md', 'new.md')
      await w.pass(answers)
      w.type(todo, 'second')
      w.notes.restore(todo)
      await w.rush()
      expect([w.texts.get(todo), w.kept()], `after ${answers}`).toEqual(['offered', ['offered', 'second', 'there']])
    }
  })
})

describe('with no id for the folder', () => {
  async function nameless(space: Map<string, unknown>) {
    const w = made({ space, start: false })
    w.ids.work = null
    void w.folder.start()
    await flush()
    return w
  }

  it('nothing is reopened, moved, written or deleted, by an open, typing, a save or a pick', async () => {
    const space = await spaceOf({ ...WORK, text: 'typed in Work' }, { ...SCHOOL, text: 'typed in School' })
    space.set('listedDrafts', ['todo.md'])
    const before = structuredClone([...space])
    const w = await nameless(space)
    expect(w.paths()).toEqual([])
    const todo = await w.notes.open('todo.md')
    w.type(todo, 'typed on')
    await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS)
    await flush()
    expect(noteBar(w.told.at(-1)!).text).toBe('hetu couldn\'t tell which notes folder this note is in, so your text wasn\'t kept as a draft. Save the note')
    expect(await w.notes.save(todo)).toBe('saved')
    w.say(1, 'leaving')
    await flush()
    expect([w.paths(), w.closedSent(1), w.folders.work.get('todo.md')]).toEqual([[], true, 'typed on'])
    expect([...space]).toEqual(before)
    expect(w.core.sent.filter(sent => sent.action === 'storage.set' || sent.action === 'storage.delete')).toEqual([])
  })

  it('a text that can\'t be saved either stays in its tab at a pick, and never goes under the folder picked', async () => {
    const w = await nameless(new Map())
    const todo = await w.notes.open('todo.md')
    w.notes.edited(todo, 'mover')
    w.type(todo, 'typed in Work')
    await go(w, 1, 'school')
    await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS * 3)
    await flush()
    expect([w.folder.id, w.texts.get(todo), w.kept()]).toEqual(['id-school', 'typed in Work', []])
    expect(w.notes.opened.get(todo)).toMatchObject({ left: true, folder: null })
  })

  it('is asked for again by an open', async () => {
    const w = await nameless(await spaceOf({ ...WORK, text: 'typed in Work' }))
    w.ids.work = 'id-work'
    await w.notes.open('todo.md')
    await flush()
    expect([w.folder.id, offered(w)]).toEqual(['id-work', ['typed in Work']])
  })

  it('picked after one that had an id takes nothing of that one', async () => {
    const w = made({ space: await spaceOf({ ...WORK, text: 'typed in Work' }) })
    await flush()
    w.ids.school = null
    await go(w, 1, 'school')
    const todo = await w.notes.open('todo.md')
    w.type(todo, 'typed in School')
    await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS)
    await flush()
    expect([w.folder.id, offered(w), w.kept()]).toEqual([null, [null], ['typed in Work']])
  })

  it('answered only once another folder was picked is not taken for that one\'s', async () => {
    const w = await nameless(new Map())
    const answer = w.core.answers['core.folderId']!
    let late: (reply: Awaited<ReturnType<typeof answer>>) => void = () => {}
    w.core.answers['core.folderId'] = () => new Promise(resolve => { late = resolve })
    w.core.event('core.security')
    await flush()
    w.core.answers['core.folderId'] = answer
    w.ids.school = null
    await go(w, 1, 'school')
    late(ok({ id: 'id-work' }))
    await flush()
    expect([w.folder.id, w.page.arrived]).toEqual([null, [true, false]])
  })

  it('read later has the open tab\'s text kept under it and the draft already there offered', async () => {
    const w = await nameless(await spaceOf({ ...WORK, text: 'typed before' }))
    const todo = await w.notes.open('todo.md')
    expect(w.told).toEqual([])
    w.type(todo, 'typed on')
    w.ids.work = 'id-work'
    // The draft refused for want of an id asks for it again
    await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS)
    await flush()
    expect(w.space.get(await draftKey(WORK))).toMatchObject({ text: 'typed on' })
    expect(w.space.get(offerKey(await draftKey(WORK)))).toMatchObject([{ text: 'typed before' }])
    expect([w.paths(), offered(w)]).toEqual([['todo.md'], ['typed before']])
  })

  it('says so only until the text is kept, an offer not answered in its place', async () => {
    for (const texts of [[], ['typed before']]) {
      const w = await nameless(await spaceOf(...texts.map(text => ({ ...WORK, text }))))
      const todo = await w.notes.open('todo.md')
      const up = () => w.store.snapshot().notices.get(todo)
      w.type(todo, 'typed on')
      await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS)
      await flush()
      expect(up()).toMatchObject({ kind: 'refused', code: 'folder-unknown' })
      w.ids.work = 'id-work'
      w.core.event('core.security')
      await flush()
      expect(w.kept()).toEqual([...texts, 'typed on'])
      expect(up()?.kind).toBe(texts.length === 0 ? undefined : 'draft')
    }
  })

  it('said once answered or followed by another notice, leaves that one up', async () => {
    const w = await nameless(new Map())
    const todo = await w.notes.open('todo.md')
    w.type(todo, 'typed on')
    await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS)
    await flush()
    w.folders.work.set('todo.md', 'changed outside')
    w.core.event('luoshu.outside', 'todo.md')
    await flush()
    w.ids.work = 'id-work'
    w.core.event('core.security')
    await flush()
    expect([w.kept(), w.store.snapshot().notices.get(todo)?.kind]).toEqual([['typed on'], 'outside'])
  })

  it('tells a tab whose note was moved or deleted to copy its text, not to save it, until it is kept', async () => {
    const w = await nameless(new Map())
    const todo = await w.notes.open('todo.md')
    const up = () => noteBar(w.store.snapshot().notices.get(todo)!)
    w.type(todo, 'typed on')
    w.folders.work.delete('todo.md')
    w.core.event('luoshu.changed', 'todo.md')
    await flush()
    const gone = 'This note was moved or deleted, so this tab can\'t save it'
    expect(up()).toEqual({ text: `${gone}. Your text couldn't be kept as a draft. Copy it before you close hetu`, actions: ['dismiss'] })
    // A save there says the same
    w.store.dropNotice(todo)
    expect(await w.notes.save(todo)).toBe('gone')
    expect(up().text).toContain('Copy it before you close hetu')
    await flush()
    w.ids.work = 'id-work'
    w.core.event('core.security')
    await flush()
    expect([up().text, w.kept()]).toEqual([`${gone}. Your text is kept as a draft`, ['typed on']])
  })

  it('a text a Restore took the place of meanwhile is kept once, and goes with a Discard', async () => {
    const w = await nameless(new Map())
    const todo = await w.notes.open('todo.md')
    w.type(todo, 'typed')
    const note = w.notes.opened.get(todo)!
    note.draft = { folder: null, path: 'todo.md', base: 'v-same', text: 'older', at: 1, edits: [] }
    w.notes.restore(todo)
    await flush()
    const up = () => w.store.snapshot().notices.get(todo)?.kind
    expect(up()).toBe('refused')
    w.ids.work = 'id-work'
    w.core.event('core.security')
    await flush()
    // The offer the notice took the place of is up again
    expect([w.kept(), up()]).toEqual([['older', 'typed'], 'draft'])
    await w.notes.discard(todo)
    await flush()
    expect(w.kept()).toEqual(['older'])
  })

  // A tab with text a Restore took the place of, so the window alone holds it
  async function takenPlaceOf() {
    const w = await nameless(new Map())
    const todo = await w.notes.open('todo.md')
    w.type(todo, 'typed')
    w.notes.opened.get(todo)!.draft = { folder: null, path: 'todo.md', base: 'v-same', text: 'older', at: 1, edits: [] }
    w.notes.restore(todo)
    await flush()
    const named = async () => {
      w.ids.work = 'id-work'
      w.core.event('core.security')
      await flush()
    }
    return { ...w, todo, named, up: () => w.store.snapshot().notices.get(todo)! }
  }

  it('a text a Restore took the place of is offered as kept once it is, never still as one that couldn\'t be', async () => {
    for (const dismissed of [false, true]) {
      const w = await takenPlaceOf()
      if (dismissed) {
        w.store.dropNotice(w.todo)
        w.notes.offerAgain(w.todo)
        expect(noteBar(w.up()).text).toContain('couldn\'t be kept')
      }
      await w.named()
      expect(w.kept()).toEqual(['older', 'typed'])
      expect(noteBar(w.up())).toEqual({ text: expect.stringMatching(/ is kept(, made before the note last changed)?$/), actions: ['restore', 'discard'] })
    }
  })

  it('an offer comes back over no newer notice', async () => {
    const w = await takenPlaceOf()
    w.folders.work.set('todo.md', 'changed outside')
    w.core.event('luoshu.outside', 'todo.md')
    await flush()
    await w.named()
    expect([w.kept(), w.up().kind]).toEqual([['older', 'typed'], 'outside'])
  })

  it('that had one and is still picked it keeps the one it had', async () => {
    const w = made({ space: await spaceOf({ ...WORK, text: 'typed in Work' }) })
    await flush()
    w.say(1, 'leaving')
    await flush()
    w.ids.work = null
    w.say(1, 'stays')
    await flush()
    expect([w.folder.id, w.paths(), offered(w)]).toEqual(['id-work', ['todo.md'], ['typed in Work']])
  })
})

// The id is made of the folder's real path, so a folder renamed or moved on disk is another one, one whose capitals alone
// changed too (folder-id.test.ts)
describe('a folder whose id changed', () => {
  it('offers none of its drafts, which stay stored and come back with the id', async () => {
    const space = await spaceOf({ ...WORK, text: 'typed in Work' })
    const renamed = made({ space, start: false })
    renamed.ids.work = 'id-work-renamed'
    void renamed.folder.start()
    await flush()
    await renamed.notes.open('todo.md')
    expect([renamed.told, renamed.kept()]).toEqual([[], ['typed in Work']])
    const back = made({ space })
    await flush()
    expect(offered(back)).toEqual(['typed in Work'])
  })
})

it('a draft restored while storage refused the text goes from where it was once kept, though the note moved between', async () => {
  const space = await spaceOf({ ...WORK, text: 'older' })
  const key = await draftKey(WORK)
  space.set(offerKey(key), [space.get(key)])
  space.delete(key)
  const w = made({ space })
  const todo = await w.notes.open('todo.md')
  await flush()
  const set = w.core.answers['storage.set']!
  w.core.answers['storage.set'] = () => refuse('failed')
  w.notes.restore(todo)
  await flush()
  expect(w.kept()).toEqual(['older'])
  w.core.answers['storage.set'] = set
  w.type(todo, 'typed on')
  w.folders.work.set('new.md', 'same')
  w.folders.work.delete('todo.md')
  w.core.event('luoshu.changed', 'new.md', { from: 'todo.md' })
  await flush()
  expect([w.paths(), w.kept()]).toEqual([['new.md'], ['typed on']])
})

describe('a stored value of a shape this hetu doesn\'t know', () => {
  it.each([
    ['a draft with no text', { ...WORK, shape: 2, words: ['newer'] }], ['a draft of another path', { ...WORK, path: 'b.md', base: '', text: 'x', at: 1, edits: [] }],
    ['a draft of another folder', { ...SCHOOL, base: '', text: 'x', at: 1, edits: [] }],
    ['a list with one of them', [{ ...WORK, base: 'v-same', text: 'known', at: 1, edits: [] }, { shape: 2 }]],
  ])('is not written over or deleted under a draft\'s key: %s', async (_name, value) => {
    const key = await draftKey(WORK)
    const w = made({ space: new Map<string, unknown>([[LIST, [['id-work', 'todo.md']]], [key, structuredClone(value)]]) })
    const todo = await w.notes.open('todo.md')
    await flush()
    w.type(todo, 'typed')
    await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS)
    await flush()
    expect(w.told.at(-1)).toMatchObject({ kind: 'refused', code: 'failed' })
    expect(await w.notes.save(todo)).toBe('saved')
    w.say(1, 'leaving')
    await flush()
    expect([w.space.get(key), w.space.get(LIST), w.folders.work.get('todo.md')]).toEqual([value, [['id-work', 'todo.md']], 'typed'])
  })

  it('stays under the path a note moved from', async () => {
    const value = { ...WORK, shape: 2 }
    const w = made({ space: new Map<string, unknown>([[await draftKey(WORK), value]]) })
    await w.notes.open('todo.md')
    w.core.event('luoshu.changed', 'b.md', { from: 'todo.md' })
    await flush()
    expect([w.paths(), w.space.get(await draftKey(WORK))]).toEqual([['b.md'], value])
  })

  it('on the list goes back with every write of it', async () => {
    const w = made({ space: new Map<string, unknown>([[LIST, [{ shape: 2 }, ['id-work', 'gone.md']]]]) })
    await flush()
    await draftIn(w, 'todo.md', 'typed')
    expect(w.space.get(LIST)).toEqual([{ shape: 2 }, ['id-work', 'todo.md']])
  })
})
