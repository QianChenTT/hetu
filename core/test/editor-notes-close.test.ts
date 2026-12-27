import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CoreLink } from '../frontend/editor/link.ts'
import type { Editors, NoteNotice } from '../frontend/editor/note-types.ts'
import { takesBack } from '../frontend/editor/note-close.ts'
import { EditorStore } from '../frontend/editor/store.ts'
import { TabClose } from '../frontend/editor/tab-close.ts'
import { viewHooks } from '../frontend/editor/view-hooks.ts'
import { DRAFT_PAUSE_MS, Notes } from '../frontend/editor/notes.ts'
import { type Answer, fakeCore } from './editor-fakes.ts'
import { until } from './until.ts'

// A tab closes once everything typed in it is saved or a draft on disk, and stays open when it can't be. The notes, the
// drafts, the window's store and its calls are the real ones over a fake core

const digest = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 56)
const keyOf = (path: string) => `draft${digest(path)}`
const goneKeyOf = (path: string) => `draft${digest(`${path}\u0000gone`)}`
const LIST = 'listedDrafts'
const refusal = (code: string): Answer => ({ ok: false, refusal: { code } })

// An open view's text by instance. One that went answers an empty text, as the page's do
function fakeEditors() {
  const texts = new Map<string, string>()
  const editors: Editors = {
    create: (instance, text) => void texts.set(instance, text),
    text: instance => texts.get(instance) ?? '',
    composing: instance => (texts.has(instance) ? false : null),
    replace: (instance, text) => {
      if (texts.has(instance)) texts.set(instance, text)
    },
    destroy: instance => void texts.delete(instance),
    moved: () => {},
  }
  return { editors, texts }
}

function started(files: Record<string, string> = { 'a.md': 'a' }, space = new Map<string, unknown>()) {
  const disk = new Map(Object.entries(files))
  const ok = (result: unknown = null): Answer => ({ ok: true, result })
  const core = fakeCore({
    'events.subscribe': () => ok({ standing: [] }),
    'editor.draftsKept': () => ok(),
    'luoshu.read': args => {
      const { path } = args as { path: string }
      const text = disk.get(path)
      return text === undefined ? refusal('not-found') : ok({ text, version: `v-${text}`, path })
    },
    'luoshu.write': args => {
      const { path, text, baseVersion } = args as { path: string, text: string, baseVersion: string }
      if (`v-${disk.get(path)}` !== baseVersion) return refusal('stale')
      disk.set(path, text)
      return ok({ version: `v-${text}` })
    },
    'storage.get': args => ok(space.get((args as { key: string }).key) ?? null),
    'storage.set': args => {
      const { key, value } = args as { key: string, value: unknown }
      space.set(key, structuredClone(value))
      return ok()
    },
    'storage.delete': args => {
      space.delete((args as { key: string }).key)
      return ok()
    },
  })
  const link = new CoreLink(core.bridge)
  link.start()
  const { editors, texts } = fakeEditors()
  const told: NoteNotice[] = []
  const clock = { at: 1000 }
  const store: EditorStore = new EditorStore(id => {
    const note = notes.opened.get(id)
    return note === undefined ? null : { path: note.path, unsaved: note.dirty, gone: note.gone }
  })
  const notes: Notes = new Notes(link, editors, (notice, over) => {
    told.push(notice)
    return store.setNotice(notice, over)
  }, () => ++clock.at)
  notes.start()
  const type = (instance: string, text: string) => {
    texts.set(instance, text)
    notes.changed(instance)
  }
  // Each close's go takes the view away, as the page's does
  const went: { instance: string, dirty: boolean, onDisk: unknown }[] = []
  const close = (instance: string) => notes.close(instance, note => {
    went.push({ instance, dirty: note.dirty, onDisk: (space.get(note.key) as { text?: string } | undefined)?.text })
    editors.destroy(instance)
  })
  // Holds the next call of the action until the answer is called
  const held = (action: string) => {
    const real = core.answers[action]!
    let let_go = () => {}
    core.answers[action] = (args, sent) => new Promise(resolve => {
      core.answers[action] = real
      let_go = () => resolve(real(args, sent))
    })
    return () => let_go()
  }
  return { core, notes, editors, disk, space, texts, told, store, type, close, went, held }
}

const draft = (space: Map<string, unknown>, key: string) => (space.get(key) as { text: string } | undefined)?.text
// Lets the hashes and the calls under way end, which no faked timer holds
const turns = async (count = 30) => {
  for (let turn = 0; turn < count; turn++) await new Promise(resolve => setImmediate(resolve))
}

beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }))
afterEach(() => void vi.useRealTimers())

describe('a tab that closes', () => {
  it('with nothing unsaved goes with no draft written, and its note opens anew', async () => {
    const { notes, close, went, core } = started()
    const a = await notes.open('a.md')
    expect(await close(a)).toBe(true)
    expect(went).toEqual([{ instance: a, dirty: false, onDisk: undefined }])
    expect(core.calls('storage.set')).toEqual([])
    expect(notes.opened.size).toBe(0)
    expect(await notes.open('a.md')).not.toBe(a)
  })

  it('with unsaved text has it on disk as a listed draft before it goes, offered as the note opens again', async () => {
    const { notes, close, went, space, type, told, disk } = started()
    const a = await notes.open('a.md')
    type(a, 'a typed')
    expect(await close(a)).toBe(true)
    expect(went).toEqual([{ instance: a, dirty: true, onDisk: 'a typed' }])
    expect(space.get(LIST)).toEqual(['a.md'])
    expect(disk.get('a.md')).toBe('a')
    const again = await notes.open('a.md')
    expect(told.at(-1)).toMatchObject({ kind: 'draft', instance: again, changedSince: false })
    // Text typed in the new tab keeps the closed one's text beside it
    type(again, 'more')
    await notes.keepAll()
    expect(JSON.stringify([...space.values()])).toContain('a typed')
  })

  it('leaves no timer that writes once it went', async () => {
    const { notes, close, type, core } = started()
    const a = await notes.open('a.md')
    type(a, 'a typed')
    await close(a)
    expect(vi.getTimerCount()).toBe(0)
    const written = core.calls('storage.set').length
    await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS * 2)
    expect(core.calls('storage.set')).toHaveLength(written)
  })

  it('takes what is typed while its draft is on its way', async () => {
    const { notes, close, type, went, held } = started()
    const a = await notes.open('a.md')
    type(a, 'one')
    await notes.keepAll()
    type(a, 'two')
    const land = held('storage.set')
    const closing = close(a)
    await turns()
    expect(went).toEqual([])
    type(a, 'three')
    land()
    expect(await closing).toBe(true)
    expect(went).toEqual([{ instance: a, dirty: true, onDisk: 'three' }])
  })

  it('stays with its text when the draft can\'t be written, and says why', async () => {
    const { notes, close, type, went, told, core, texts, space } = started()
    const a = await notes.open('a.md')
    type(a, 'a typed')
    const set = core.answers['storage.set']!
    core.answers['storage.set'] = args => ((args as { key: string }).key === LIST ? set(args, undefined as never) : refusal('invalid'))
    expect(await close(a)).toBe(false)
    expect(went).toEqual([])
    expect(told.at(-1)).toMatchObject({ kind: 'refused', instance: a, code: 'invalid' })
    expect(texts.get(a)).toBe('a typed')
    // It closes once the draft can be written
    core.answers['storage.set'] = set
    expect(await close(a)).toBe(true)
    expect(draft(space, keyOf('a.md'))).toBe('a typed')
  })

  it('says a refused draft on its own once the refused save\'s notice was answered', async () => {
    const { notes, close, type, core, disk, store } = started()
    const a = await notes.open('a.md')
    type(a, 'a typed')
    disk.set('a.md', 'changed outside')
    core.answers['storage.set'] = () => refusal('failed')
    expect(await notes.save(a)).toBe('stale')
    expect(store.snapshot().notices.get(a)).toMatchObject({ kind: 'stale', unkept: true })
    store.dropNotice(a)
    expect(await close(a)).toBe(false)
    expect(store.snapshot().notices.get(a)).toMatchObject({ kind: 'refused', code: 'failed' })
  })

  it('stays when its path can\'t be listed, since no start would open its draft', async () => {
    const { notes, close, type, told, core } = started()
    const a = await notes.open('a.md')
    type(a, 'a typed')
    const set = core.answers['storage.set']!
    core.answers['storage.set'] = (args, sent) => ((args as { key: string }).key === LIST ? refusal('failed') : set(args, sent))
    expect(await close(a)).toBe(false)
    expect(told.at(-1)).toMatchObject({ kind: 'refused', instance: a })
  })

  it('stays and says so when keeping it throws', async () => {
    const { notes, close, type, told, core } = started()
    const a = await notes.open('a.md')
    type(a, 'a typed')
    core.answers['storage.set'] = undefined as never
    const send = core.bridge.send
    core.bridge.send = message => {
      if ((message as { action?: string }).action === 'storage.set') throw new Error('the port is gone')
      send(message)
    }
    expect(await close(a)).toBe(false)
    expect(told.at(-1)).toMatchObject({ kind: 'refused', instance: a, code: 'failed' })
  })

  it('goes once when it is closed twice at once', async () => {
    const { notes, close, type, went } = started()
    const a = await notes.open('a.md')
    type(a, 'a typed')
    expect((await Promise.all([close(a), close(a)])).filter(Boolean)).toHaveLength(1)
    expect(went).toHaveLength(1)
    expect(await close(a)).toBe(false)
  })

  it('keeps an offered draft that was not answered', async () => {
    const kept = { path: 'a.md', base: 'v-a', text: 'from before', at: 5, edits: [] }
    const { notes, close, space, told } = started({ 'a.md': 'a' }, new Map<string, unknown>([[LIST, ['a.md']], [keyOf('a.md'), kept]]))
    const a = await notes.open('a.md')
    expect(await close(a)).toBe(true)
    expect(space.get(keyOf('a.md'))).toEqual(kept)
    await notes.open('a.md')
    expect(told.at(-1)).toMatchObject({ kind: 'draft', at: 5 })
  })

  it('stays while only its offer holds the text a Restore took the place of, and keeps that before it goes', async () => {
    const kept = { path: 'a.md', base: 'v-a', text: 'from before', at: 5, edits: [] }
    const { notes, close, space, type, core } = started({ 'a.md': 'a' }, new Map<string, unknown>([[LIST, ['a.md']], [keyOf('a.md'), kept]]))
    const a = await notes.open('a.md')
    type(a, 'typed over')
    const set = core.answers['storage.set']!
    core.answers['storage.set'] = () => refusal('failed')
    notes.restore(a)
    await turns()
    expect(await close(a)).toBe(false)
    core.answers['storage.set'] = set
    expect(await close(a)).toBe(true)
    const all = JSON.stringify([...space.values()])
    expect(all).toContain('typed over')
    expect(all).toContain('from before')
  })
})

describe('a tab that closes beside a save', () => {
  it('waits for the one under way and leaves no draft once it landed', async () => {
    const { notes, close, type, went, held, disk, space } = started()
    const a = await notes.open('a.md')
    type(a, 'a typed')
    const land = held('luoshu.write')
    const saving = notes.save(a)
    const closing = close(a)
    await turns()
    expect(went).toEqual([])
    land()
    expect(await saving).toBe('saved')
    expect(await closing).toBe(true)
    expect(went).toEqual([{ instance: a, dirty: false, onDisk: undefined }])
    expect(disk.get('a.md')).toBe('a typed')
    await until(() => !space.has(keyOf('a.md')))
  })

  it('keeps the text as a draft when that save is refused', async () => {
    const { notes, close, type, went, held, disk, space } = started()
    const a = await notes.open('a.md')
    type(a, 'a typed')
    const land = held('luoshu.write')
    const saving = notes.save(a)
    const closing = close(a)
    await turns()
    disk.set('a.md', 'changed outside')
    land()
    expect(await saving).toBe('stale')
    expect(await closing).toBe(true)
    expect(went).toEqual([{ instance: a, dirty: true, onDisk: 'a typed' }])
    expect(draft(space, keyOf('a.md'))).toBe('a typed')
    expect(disk.get('a.md')).toBe('changed outside')
  })

  it('keeps the text of a save that failed before', async () => {
    const { notes, close, type, space, disk } = started()
    const a = await notes.open('a.md')
    type(a, 'a typed')
    disk.set('a.md', 'changed outside')
    expect(await notes.save(a)).toBe('stale')
    expect(await close(a)).toBe(true)
    expect(draft(space, keyOf('a.md'))).toBe('a typed')
  })

  // A view that went answers an empty text, which a save asked while the tab closed would write over the note
  it('never lets a save that waited write the note empty', async () => {
    const { notes, close, type, held, disk, core } = started()
    const a = await notes.open('a.md')
    type(a, 'a typed')
    const land = held('luoshu.write')
    const first = notes.save(a)
    const closing = close(a)
    const second = notes.save(a)
    land()
    await Promise.all([first, closing, second])
    await turns()
    expect(disk.get('a.md')).toBe('a typed')
    expect(core.calls('luoshu.write').map(call => (call.args as { text: string }).text)).not.toContain('')
  })
})

describe('a save that comes to a tab gone since', () => {
  it('sends nothing, where the text of a view that went would be empty', async () => {
    const { notes, close, type, core, disk } = started()
    const a = await notes.open('a.md')
    type(a, 'a typed')
    const note = notes.opened.get(a)!
    await close(a)
    expect(await notes['send'](note)).toMatchObject({ ok: false })
    expect(await notes.save(a)).toBe('refused')
    expect(core.calls('luoshu.write')).toEqual([])
    expect(disk.get('a.md')).toBe('a')
  })
})

describe('a tab that closes as its note changes elsewhere', () => {
  it('keeps the human\'s text beside a change from outside, said to be older as the note opens again', async () => {
    const { notes, close, type, disk, told, core, space } = started()
    const a = await notes.open('a.md')
    type(a, 'a typed')
    disk.set('a.md', 'changed outside')
    core.event('luoshu.outside', 'a.md')
    await until(() => told.some(notice => notice.kind === 'outside'))
    expect(await close(a)).toBe(true)
    expect(draft(space, keyOf('a.md'))).toBe('a typed')
    await notes.open('a.md')
    expect(told.at(-1)).toMatchObject({ kind: 'draft', changedSince: true })
  })

  it('keeps the text of a note that is gone under the key of its gone tab', async () => {
    const { notes, close, type, disk, core, space, told } = started()
    const a = await notes.open('a.md')
    type(a, 'a typed')
    disk.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    await until(() => told.some(notice => notice.kind === 'gone'))
    type(a, 'a typed more')
    expect(await close(a)).toBe(true)
    expect(draft(space, goneKeyOf('a.md'))).toBe('a typed more')
    expect(space.get(LIST)).toEqual(['a.md'])
  })

  it('keeps the text when the note goes while the tab closes', async () => {
    const { notes, close, type, disk, core, space } = started()
    const a = await notes.open('a.md')
    type(a, 'a typed')
    disk.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    expect(await close(a)).toBe(true)
    await turns()
    expect([draft(space, keyOf('a.md')), draft(space, goneKeyOf('a.md'))]).toContain('a typed')
  })

  it('leaves the path a move ends at free for a tab of its own', async () => {
    const { notes, close, disk, core, held, told, texts } = started()
    const a = await notes.open('a.md')
    disk.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    await until(() => told.some(notice => notice.kind === 'gone'))
    disk.set('b.md', 'a')
    const land = held('luoshu.read')
    core.event('luoshu.changed', 'b.md', { from: 'a.md' })
    const closing = close(a)
    await turns()
    land()
    expect(await closing).toBe(true)
    const b = await notes.open('b.md')
    expect(texts.get(b)).toBe('a')
  })
})

describe('a tab that closes as hetu quits', () => {
  it('has its text saved or a draft, whichever of the two ends first', async () => {
    for (const first of ['close', 'quit']) {
      const { notes, close, type, disk, core, space } = started()
      const a = await notes.open('a.md')
      type(a, 'a typed')
      const closing = first === 'close' ? close(a) : null
      core.event('core.quitting')
      await (closing ?? close(a))
      await until(() => core.calls('editor.draftsKept').length > 0)
      expect(core.calls('luoshu.write').map(call => (call.args as { text: string }).text), first).not.toContain('')
      expect([disk.get('a.md'), draft(space, keyOf('a.md'))], first).toContain('a typed')
    }
  })

  it('is a draft the next start opens', async () => {
    const { notes, close, type, space } = started()
    const a = await notes.open('a.md')
    type(a, 'a typed')
    await close(a)
    const next = started({ 'a.md': 'a' }, space)
    const shown: string[] = []
    await next.notes.openDrafts(instance => void shown.push(instance))
    expect(shown).toHaveLength(1)
    expect(next.told.at(-1)).toMatchObject({ kind: 'draft', path: 'a.md' })
  })
})

describe('a closed tab\'s note opened again', () => {
  // Closes the tab with its text a draft and answers the note it held
  const closed = async (made: ReturnType<typeof started>, instance: string) => {
    const note = made.notes.opened.get(instance)!
    await made.close(instance)
    return note
  }

  it('takes its draft back when nothing changed since', async () => {
    const made = started()
    const a = await made.notes.open('a.md')
    made.type(a, 'a typed')
    const was = await closed(made, a)
    const again = await made.notes.openClosed(was)
    expect(takesBack(made.notes.opened.get(again), was)).toBe(true)
  })

  it('takes its draft back after a tab closed while its Reload read the note', async () => {
    const made = started()
    const { notes, type, held } = made
    const a = await notes.open('a.md')
    type(a, 'a typed')
    const land = held('luoshu.read')
    const reload = notes.reload(a)
    await turns()
    const was = await closed(made, a)
    expect(notes.opened.size).toBe(0)
    land()
    await reload
    await turns()
    const again = await notes.openClosed(was)
    expect(takesBack(notes.opened.get(again), was)).toBe(true)
  })

  it('is offered it and no more when the note changed since', async () => {
    const made = started()
    const a = await made.notes.open('a.md')
    made.type(a, 'a typed')
    const was = await closed(made, a)
    made.disk.set('a.md', 'changed outside')
    const again = await made.notes.openClosed(was)
    expect(takesBack(made.notes.opened.get(again), was)).toBe(false)
    expect(made.told.at(-1)).toMatchObject({ kind: 'draft', changedSince: true })
  })

  it('opens gone when the note is not at its path, beside another gone tab of the path too', async () => {
    const made = started()
    const { notes, disk, core, told, type } = made
    const a = await notes.open('a.md')
    type(a, 'first')
    disk.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    await until(() => told.some(notice => notice.kind === 'gone'))
    disk.set('a.md', 'new')
    const b = await notes.open('a.md')
    type(b, 'second')
    disk.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    await until(() => notes.opened.get(b)!.gone && draft(made.space, goneKeyOf('a.md')) === 'second')
    const was = await closed(made, a)
    const again = await notes.openClosed(was)
    expect(notes.opened.get(again)).toMatchObject({ gone: true, draft: { text: 'first' } })
    expect(takesBack(notes.opened.get(again), was)).toBe(true)
  })

  // A tab whose note went, with text typed in it
  const gone = async (made: ReturnType<typeof started>, text: string) => {
    const instance = await made.notes.open('a.md')
    made.type(instance, text)
    made.disk.delete('a.md')
    made.core.event('luoshu.changed', 'a.md')
    await until(() => made.notes.opened.get(instance)!.gone && draft(made.space, goneKeyOf('a.md')) === text)
    return instance
  }

  it('opens gone beside a new note\'s tab at the path, whose text and draft stay as they are', async () => {
    const made = started()
    const { notes, disk, type, texts, space } = made
    const a = await gone(made, 'a typed')
    disk.set('a.md', 'new')
    const b = await notes.open('a.md')
    type(b, 'new typed')
    await notes.keepAll()
    const was = await closed(made, a)
    const again = await notes.openClosed(was)
    expect(again).not.toBe(b)
    expect(notes.opened.get(again)).toMatchObject({ gone: true, draft: { text: 'a typed' } })
    expect(takesBack(notes.opened.get(again), was)).toBe(true)
    notes.restore(again)
    await turns()
    expect([texts.get(again), texts.get(b)]).toEqual(['a typed', 'new typed'])
    expect(draft(space, keyOf('a.md'))).toBe('new typed')
    expect(draft(space, goneKeyOf('a.md'))).toBe('a typed')
  })

  it('is offered on a new note opened at the path after it, before a newer draft of that note\'s own', async () => {
    const made = started()
    const { notes, disk, type, told, space } = made
    const a = await gone(made, 'a typed')
    const was = await closed(made, a)
    disk.set('a.md', 'new')
    const b = await notes.open('a.md')
    type(b, 'new typed')
    await made.close(b)
    const again = await notes.openClosed(was)
    expect(notes.opened.get(again)).toMatchObject({ gone: false, draft: { text: 'a typed' } })
    expect(told.at(-1)).toMatchObject({ kind: 'draft', instance: again, at: was.stored!.at })
    // The other is offered once this one is answered
    await notes.discard(again)
    expect(notes.opened.get(again)!.draft?.text).toBe('new typed')
    expect(JSON.stringify([...space.values()])).not.toContain('a typed')
  })

  // The path changes at once and the drafts' keys in the tab's next step, so a draft read in between is still the old path's
  it('is offered before a newer draft though the note moves while it is looked for', async () => {
    const made = started()
    const { notes, core, disk, type, told } = made
    const a = await gone(made, 'a typed')
    const was = await closed(made, a)
    disk.set('a.md', 'new')
    const b = await notes.open('a.md')
    type(b, 'new typed')
    await made.close(b)
    const get = core.answers['storage.get']!
    const before = told.length
    let moved = false
    core.answers['storage.get'] = (args, sent) => {
      if (!moved && told.length > before && (args as { key: string }).key === keyOf('a.md')) {
        moved = true
        disk.set('b.md', disk.get('a.md')!)
        disk.delete('a.md')
        core.event('luoshu.changed', 'b.md', { from: 'a.md' })
      }
      return get(args, sent)
    }
    const again = await notes.openClosed(was)
    await turns()
    expect(moved).toBe(true)
    expect(notes.opened.get(again)).toMatchObject({ path: 'b.md', gone: false, draft: { text: 'a typed', path: 'b.md' } })
    await notes.discard(again)
    expect(notes.opened.get(again)!.draft?.text).toBe('new typed')
  })

  it.each([['a link to another note', 'b.md'], ['a rename of its case only', 'A.md']])('opens gone with its draft offered when the path is %s by now', async (_name, now) => {
    for (const open of [false, true]) {
      const made = started({ 'a.md': 'a', [now]: 'other' })
      const { notes, core, type, told, texts } = made
      const other = open ? await notes.open(now) : null
      const a = await notes.open('a.md')
      type(a, 'a typed')
      const was = await closed(made, a)
      core.answers['luoshu.read'] = () => ({ ok: true, result: { text: 'other', version: 'v-other', path: now } })
      const again = await notes.openClosed(was)
      expect(notes.opened.get(again), String(open)).toMatchObject({ path: 'a.md', gone: true, draft: { text: 'a typed' } })
      expect(told.at(-1)).toMatchObject({ kind: 'draft', instance: again })
      expect(notes.opened.size).toBe(open ? 2 : 1)
      if (other !== null) expect(texts.get(other)).toBe('other')
    }
  })

  it('says so when the closed draft can\'t be read, and is offered it at the next press', async () => {
    const made = started()
    const { notes, core, type } = made
    const a = await notes.open('a.md')
    type(a, 'a typed')
    const was = await closed(made, a)
    const get = core.answers['storage.get']!
    core.answers['storage.get'] = () => refusal('failed')
    await expect(notes.openClosed(was)).rejects.toMatchObject({ code: 'failed' })
    core.answers['storage.get'] = get
    const again = await notes.openClosed(was)
    expect(takesBack(notes.opened.get(again), was)).toBe(true)
  })

  it('has the text of its newest draft back and the older one offered after it', async () => {
    const kept = { path: 'a.md', base: 'v-a', text: 'from before', at: 5, edits: [] }
    const made = started({ 'a.md': 'a' }, new Map<string, unknown>([[LIST, ['a.md']], [keyOf('a.md'), kept]]))
    const { notes, type, texts } = made
    const a = await notes.open('a.md')
    type(a, 'a typed')
    const was = await closed(made, a)
    const again = await notes.openClosed(was)
    expect(takesBack(notes.opened.get(again), was)).toBe(true)
    notes.restore(again)
    await turns()
    expect(texts.get(again)).toBe('a typed')
    expect(notes.opened.get(again)!.draft?.text).toBe('from before')
  })

  it('leaves its draft an offer on a new note made at the path of one that went', async () => {
    const made = started()
    const a = await made.notes.open('a.md')
    made.type(a, 'a typed')
    made.disk.delete('a.md')
    made.core.event('luoshu.changed', 'a.md')
    await until(() => made.told.some(notice => notice.kind === 'gone'))
    const was = await closed(made, a)
    made.disk.set('a.md', 'a')
    expect(takesBack(made.notes.opened.get(await made.notes.openClosed(was)), was)).toBe(false)
  })
})

describe('a note asked for while its tab closes', () => {
  it('stays in its tab with its text when the human opens it, and closes when it is closed once more', async () => {
    const { notes, close, type, held, texts, went } = started()
    const a = await notes.open('a.md')
    type(a, 'a typed')
    const land = held('storage.set')
    const closing = close(a)
    await turns()
    const asked = notes.open('a.md')
    land()
    expect([await closing, await asked]).toEqual([false, a])
    expect([went, texts.get(a), notes.opened.has(a)]).toEqual([[], 'a typed', true])
    expect(await close(a)).toBe(true)
  })

  it('stays when its tab is picked, unless that tab is closed again after', async () => {
    for (const again of [false, true]) {
      const { notes, close, type, held } = started()
      const a = await notes.open('a.md')
      type(a, 'a typed')
      const land = held('storage.set')
      const closing = close(a)
      await turns()
      notes.wanted(a, true)
      if (again) notes.wanted(a, false)
      land()
      expect(await closing).toBe(again)
      expect(notes.opened.has(a)).toBe(!again)
    }
  })

  // A plugin never keeps a tab open the human closed
  it('opens in a tab of its own after the close when a plugin asked', async () => {
    const { notes, close, type, held, told } = started()
    const a = await notes.open('a.md')
    type(a, 'a typed')
    const land = held('storage.set')
    const closing = close(a)
    await turns()
    const asked = notes.open('a.md', async () => true)
    land()
    expect(await closing).toBe(true)
    const again = await asked
    expect(again).not.toBe(a)
    expect(notes.opened.has(again)).toBe(true)
    expect(told.at(-1)).toMatchObject({ kind: 'draft', instance: again })
  })
})

describe('what else can come while a tab closes', () => {
  it('is a move by hetu, after which the text is a draft of the new path alone', async () => {
    const { notes, close, type, disk, core, space, held, went } = started()
    const a = await notes.open('a.md')
    type(a, 'a typed')
    const land = held('storage.set')
    const closing = close(a)
    await turns()
    disk.delete('a.md')
    disk.set('b.md', 'a')
    core.event('luoshu.changed', 'b.md', { from: 'a.md' })
    land()
    expect(await closing).toBe(true)
    expect(went).toEqual([{ instance: a, dirty: true, onDisk: 'a typed' }])
    expect([draft(space, keyOf('a.md')), draft(space, keyOf('b.md'))]).toEqual([undefined, 'a typed'])
    expect(space.get(LIST)).toEqual(['b.md'])
  })

  it.each(['locked', 'failed', 'timeout'])('is a save answered %s, whose text is a draft before the tab goes', async code => {
    const { notes, close, type, core, disk, went } = started()
    const a = await notes.open('a.md')
    type(a, 'a typed')
    let answer = () => {}
    core.answers['luoshu.write'] = () => new Promise(resolve => { answer = () => resolve(refusal(code)) })
    const saving = notes.save(a)
    const closing = close(a)
    await turns()
    expect(went).toEqual([])
    answer()
    expect(await saving).toBe(code === 'locked' ? 'locked' : 'refused')
    expect(await closing).toBe(true)
    expect(went).toEqual([{ instance: a, dirty: true, onDisk: 'a typed' }])
    expect(disk.get('a.md')).toBe('a')
  })

  it('is another tab closing, each text a draft of its own note', async () => {
    const { notes, close, type, space } = started({ 'a.md': 'a', 'b.md': 'b' })
    const [a, b] = [await notes.open('a.md'), await notes.open('b.md')]
    type(a, 'a typed')
    type(b, 'b typed')
    expect(await Promise.all([close(a), close(b)])).toEqual([true, true])
    expect([draft(space, keyOf('a.md')), draft(space, keyOf('b.md'))]).toEqual(['a typed', 'b typed'])
    expect(space.get(LIST)).toEqual(['a.md', 'b.md'])
  })

  it('is a plugin\'s edit, kept with the text under the plugin\'s name', async () => {
    const { notes, close, type, space, held, went } = started()
    const a = await notes.open('a.md')
    type(a, 'a typed')
    const land = held('storage.set')
    const closing = close(a)
    await turns()
    notes.edited(a, 'marks')
    type(a, 'a typed and edited')
    land()
    expect(await closing).toBe(true)
    expect(went).toEqual([{ instance: a, dirty: true, onDisk: 'a typed and edited' }])
    expect(space.get(keyOf('a.md'))).toMatchObject({ edits: ['marks'] })
  })

  // The letters of an open composition are in the text as they stand
  it('is a composition, whose letters so far are in the draft', async () => {
    const { notes, close, type, editors, space, texts, held } = started()
    const a = await notes.open('a.md')
    editors.composing = () => true
    type(a, 'a ni')
    const land = held('storage.set')
    const closing = close(a)
    await turns()
    type(a, 'a nih')
    land()
    expect(await closing).toBe(true)
    expect(texts.has(a)).toBe(false)
    expect(draft(space, keyOf('a.md'))).toBe('a nih')
  })

  it('is hetu ending right after, which the next start finds as a listed draft', async () => {
    const { notes, type, space } = started()
    const a = await notes.open('a.md')
    type(a, 'a typed')
    let ended = new Map<string, unknown>()
    await notes.close(a, () => { ended = structuredClone(space) })
    expect(ended.get(LIST)).toEqual(['a.md'])
    expect(draft(ended, keyOf('a.md'))).toBe('a typed')
  })

  it('is two moves of its gone note, the late one leaving no closed tab at a path', async () => {
    const { notes, close, disk, core, held, told, texts } = started()
    const a = await notes.open('a.md')
    disk.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    await until(() => told.some(notice => notice.kind === 'gone'))
    disk.set('b.md', 'a')
    disk.set('c.md', 'gone again')
    const landB = held('luoshu.read')
    core.event('luoshu.changed', 'b.md', { from: 'a.md' })
    const landC = held('luoshu.read')
    core.event('luoshu.changed', 'c.md', { from: 'a.md' })
    const closing = close(a)
    await turns()
    landC()
    expect(await closing).toBe(true)
    landB()
    await turns()
    const b = await notes.open('b.md')
    expect([notes.opened.has(b), texts.get(b)]).toEqual([true, 'a'])
  })
})

describe('a quit beside a closed tab', () => {
  it('deletes no draft a newer tab of the note wrote', async () => {
    const { notes, close, type, core, space, disk, texts } = started({ 'a.md': 'a', 'b.md': 'b' })
    const a = await notes.open('a.md')
    type(a, 'a typed')
    // b is read still for a draft of its own, so the quit waits to keep its text once a is saved
    const get = core.answers['storage.get']!
    let land = () => {}
    core.answers['storage.get'] = (args, sent) => (args as { key: string }).key !== keyOf('b.md') ? get(args, sent) : new Promise(resolve => { land = () => resolve(get(args, sent)) })
    const opening = notes.open('b.md')
    await until(() => texts.has('n2'))
    type('n2', 'b typed')
    core.event('core.quitting')
    await until(() => disk.get('a.md') === 'a typed')
    await turns()
    expect(await close(a)).toBe(true)
    const again = await notes.open('a.md')
    type(again, 'a typed anew')
    await notes['keep'](notes.opened.get(again)!)
    expect(draft(space, keyOf('a.md'))).toBe('a typed anew')
    core.answers['storage.get'] = get
    land()
    await opening
    await until(() => core.calls('editor.draftsKept').length > 0)
    expect(draft(space, keyOf('a.md'))).toBe('a typed anew')
  })
})

describe('text only an offer holds in memory', () => {
  it('is a draft on disk once its note goes', async () => {
    const kept = { path: 'a.md', base: 'v-a', text: 'from before', at: 5, edits: [] }
    const { notes, disk, space, type, core, told } = started({ 'a.md': 'a' }, new Map<string, unknown>([[LIST, ['a.md']], [keyOf('a.md'), kept]]))
    const a = await notes.open('a.md')
    type(a, 'typed over')
    const set = core.answers['storage.set']!
    core.answers['storage.set'] = () => refusal('failed')
    notes.restore(a)
    await turns()
    expect(notes.opened.get(a)).toMatchObject({ loose: true, draft: { text: 'typed over' } })
    core.answers['storage.set'] = set
    disk.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    await until(() => notes.opened.get(a)!.gone)
    await turns()
    expect(JSON.stringify([...space.values()])).toContain('typed over')
    expect(notes.opened.get(a)).toMatchObject({ loose: false, draft: { text: 'typed over' } })
    expect(told.at(-1)).toMatchObject({ kind: 'draft', gone: true })
  })

  // A Restore whose replaced text couldn't be kept aside, which leaves that text in the offer alone
  const loose = async () => {
    const kept = { path: 'a.md', base: 'v-a', text: 'from before', at: 5, edits: [] }
    const made = started({ 'a.md': 'a' }, new Map<string, unknown>([[LIST, ['a.md']], [keyOf('a.md'), kept]]))
    const a = await made.notes.open('a.md')
    made.type(a, 'typed over')
    const set = made.core.answers['storage.set']!
    made.core.answers['storage.set'] = () => refusal('failed')
    made.notes.restore(a)
    await turns()
    expect(made.notes.opened.get(a)).toMatchObject({ loose: true, draft: { text: 'typed over' } })
    made.core.answers['storage.set'] = set
    return { ...made, a, set }
  }

  it('is a draft on disk once the note is reloaded', async () => {
    const { notes, a, space } = await loose()
    await notes.reload(a)
    await turns()
    expect(JSON.stringify([...space.values()])).toContain('typed over')
    // Offered once the newer one, the text the reload kept, is answered
    expect(notes.opened.get(a)).toMatchObject({ loose: false, draft: { text: 'from before' } })
    await notes.discard(a)
    await turns()
    expect(notes.opened.get(a)).toMatchObject({ draft: { text: 'typed over' } })
  })

  it('stays offered after a reload when it still can\'t be kept', async () => {
    const { notes, a, core, set } = await loose()
    core.answers['storage.set'] = (args, sent) => JSON.stringify(args).includes('typed over') ? refusal('failed') : set(args, sent)
    await notes.reload(a)
    await turns()
    expect(notes.opened.get(a)).toMatchObject({ loose: true, draft: { text: 'typed over' } })
  })

  it('stays offered when it still can\'t be kept', async () => {
    const kept = { path: 'a.md', base: 'v-a', text: 'from before', at: 5, edits: [] }
    const { notes, disk, type, core } = started({ 'a.md': 'a' }, new Map<string, unknown>([[LIST, ['a.md']], [keyOf('a.md'), kept]]))
    const a = await notes.open('a.md')
    type(a, 'typed over')
    const set = core.answers['storage.set']!
    const aside = `offer${digest('a.md\u0000gone')}`
    core.answers['storage.set'] = (args, sent) => [aside, `offer${digest('a.md')}`].includes((args as { key: string }).key) ? refusal('failed') : set(args, sent)
    notes.restore(a)
    await turns()
    disk.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    await until(() => notes.opened.get(a)!.gone)
    await turns()
    expect(notes.opened.get(a)).toMatchObject({ loose: true, draft: { text: 'typed over' } })
  })
})

describe('a Reopen and a closed tab\'s word, on the page\'s own store and view hooks', () => {
  // The notes, the close and the store are the page's, and a view made is heard by the hook the page hears it by
  const page = () => {
    const made = started()
    const { notes, editors, texts, store } = made
    const hooks = viewHooks(store, () => ({ notes, drawer: null, layers: null }), () => {}, () => {}, false)
    const create = editors.create
    editors.create = (instance, text, path) => {
      create(instance, text, path)
      hooks.created({ id: instance, path } as Parameters<typeof hooks.created>[0])
    }
    const failed: string[] = []
    const tabs = new TabClose({
      mac: false, notes, store, drawer: { closed: () => {} },
      views: { ids: () => [...texts.keys()], current: () => store.snapshot().current, destroy: id => {
        editors.destroy(id)
        if (store.snapshot().current === id) store.setCurrent(null)
      } },
      show: id => store.setCurrent(id), focusAt: () => 'note', viewInMain: () => null, uncover: () => {}, acts: () => 0, pressing: () => false, restLater: () => {},
      own: move => move(), heldKey: () => {}, toNote: () => {}, restore: id => notes.restore(id), failed: path => void failed.push(path),
    })
    const closedTab = async () => {
      const a = await notes.open('a.md')
      store.setCurrent(a)
      made.type(a, 'a typed')
      await tabs.close(a)
      expect(store.snapshot().closed).toEqual({ path: 'a.md', name: 'a' })
    }
    return { ...made, store, tabs, failed, closedTab }
  }
  const word = { path: 'a.md', name: 'a' }

  it.each([['at its path', false], ['gone', true]])('keeps the row and leaves no tab, a note %s, and opens at the next press', async (_name, gone) => {
    const { tabs, store, texts, notes, disk, core, failed, closedTab } = page()
    await closedTab()
    if (gone) disk.delete('a.md')
    const get = core.answers['storage.get']!
    core.answers['storage.get'] = () => refusal('failed')
    await tabs.reopen()
    await turns()
    expect([store.snapshot().closed, texts.size, notes.opened.size, failed]).toEqual([word, 0, 0, ['a.md']])
    core.answers['storage.get'] = get
    await tabs.reopen()
    await turns()
    expect([...texts.values()]).toEqual([gone ? '' : 'a typed'])
    expect(store.snapshot().closed).toBeNull()
  })

  it.each(['stale', 'locked', 'failed'])('keeps a tab whose save was refused %s once its draft is too, and ends the closed tab\'s word', async code => {
    const { notes, tabs, store, texts, disk, core, type } = page()
    disk.set('b.md', 'b')
    const b = await notes.open('b.md')
    const a = await notes.open('a.md')
    store.setCurrent(a)
    core.answers['storage.set'] = () => refusal('failed')
    core.answers['luoshu.write'] = () => refusal(code)
    type(a, 'a typed')
    expect(await notes.save(a)).toBe(code === 'failed' ? 'refused' : code)
    // The word of another tab's close, which the notice of a tab not in front leaves up
    store.setCurrent(b)
    store.setClosed({ path: 'c.md', name: 'c' })
    await tabs.close(a)
    expect([notes.opened.has(a), texts.get(a)]).toEqual([true, 'a typed'])
    expect(store.snapshot().notices.get(a)).toMatchObject(code === 'failed' ? { kind: 'refused' } : { kind: code, unkept: true })
    expect(store.snapshot().closed).toBeNull()
  })

  it('has the row again when the read fails only once the tab is made', async () => {
    const { tabs, store, core, closedTab, editors } = page()
    await closedTab()
    const get = core.answers['storage.get']!
    const create = editors.create
    editors.create = (instance, text, path) => {
      create(instance, text, path)
      core.answers['storage.get'] = () => refusal('failed')
    }
    await tabs.reopen()
    await turns()
    expect(store.snapshot().closed).toEqual(word)
    core.answers['storage.get'] = get
  })
})
