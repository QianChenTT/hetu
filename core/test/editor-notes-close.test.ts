import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CoreLink } from '../frontend/editor/link.ts'
import type { Editors, NoteNotice } from '../frontend/editor/note-types.ts'
import { takesBack } from '../frontend/editor/note-close.ts'
import { DRAFT_PAUSE_MS, Notes } from '../frontend/editor/notes.ts'
import { type Answer, fakeCore } from './editor-fakes.ts'
import { until } from './until.ts'

// A tab closes once everything typed in it is saved or a draft on disk, and stays open when it can't be. The notes, the
// drafts and the window's calls are the real ones over a fake core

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
  const notes = new Notes(link, editors, notice => void told.push(notice), () => ++clock.at)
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
  return { core, notes, disk, space, texts, told, type, close, went, held }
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
    await next.notes.reopen(instance => void shown.push(instance))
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
