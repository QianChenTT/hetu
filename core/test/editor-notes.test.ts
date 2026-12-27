import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { refusalCodes } from '../api/envelope.ts'
import { DRAFT_GRACE_CAP_MS } from '../backend/runtime/quit.ts'
import { draftKey } from '../frontend/editor/drafts.ts'
import { CoreLink } from '../frontend/editor/link.ts'
import { HELD_MS } from '../frontend/editor/compose-hold.ts'
import { noteBar } from '../frontend/editor/note-bar.ts'
import type { Editors, NoteNotice } from '../frontend/editor/note-types.ts'
import { DRAFT_PAUSE_MS, Notes } from '../frontend/editor/notes.ts'
import { EditorStore } from '../frontend/editor/store.ts'
import { type Answer, fakeCore } from './editor-fakes.ts'
import { hashesSettled } from './hashes-settled.ts'
import { until } from './until.ts'

// The editor views as the notes see them: each instance's text, each replace with whether it came from outside, and the
// views the human composes in with an input method
function fakeEditors() {
  const texts = new Map<string, string>()
  const paths = new Map<string, string>()
  const replaced: { instance: string, text: string, remote: boolean }[] = []
  const composing = new Set<string>()
  const editors: Editors = {
    create: (instance, text, path) => {
      texts.set(instance, text)
      paths.set(instance, path)
    },
    text: instance => texts.get(instance) ?? '',
    composing: instance => (texts.has(instance) ? composing.has(instance) : null),
    replace(instance, text, remote) {
      texts.set(instance, text)
      replaced.push({ instance, text, remote })
    },
    destroy: instance => void texts.delete(instance),
    moved: (instance, path) => void paths.set(instance, path),
  }
  return { editors, texts, paths, replaced, composing, type: (instance: string, text: string) => texts.set(instance, text) }
}

// A luoshu of notes by path, each with its version, and the window's storage space. A read answers the path the note
// is at and links names other spellings that resolve to a note, as a junction or another case does. A write of a path
// in locked answers locked until lock.clear frees it
function started(files: Record<string, string> = { 'a.md': 'note a' }, links: Record<string, string> = {}) {
  const notes = new Map(Object.entries(files).map(([path, text]) => [path, { text, version: `v-${text}` }]))
  const space = new Map<string, unknown>()
  const locked = new Set<string>()
  const ok = (result?: unknown): Answer => ({ ok: true, result })
  const core = fakeCore({
    'events.subscribe': () => ok({ standing: [] }),
    'luoshu.read': args => {
      const spelled = (args as { path: string }).path
      const path = links[spelled] ?? spelled
      const note = notes.get(path)
      return note === undefined ? { ok: false, refusal: { code: 'not-found' } } : ok({ ...note, path })
    },
    'luoshu.write': args => {
      const { path, text, baseVersion } = args as { path: string, text: string, baseVersion?: string }
      if (locked.has(path)) return { ok: false, refusal: { code: 'locked' } }
      if (notes.get(path)?.version !== baseVersion) return { ok: false, refusal: { code: 'stale' } }
      notes.set(path, { text, version: `v-${text}` })
      return ok({ version: `v-${text}` })
    },
    'lock.clear': args => {
      for (const path of (args as { paths: string[] }).paths) locked.delete(path)
      return ok(null)
    },
    'storage.get': args => ok(space.get((args as { key: string }).key) ?? null),
    'storage.set': args => {
      const { key, value } = args as { key: string, value: unknown }
      if (JSON.stringify(value).length > 2000) return { ok: false, refusal: { code: 'invalid', reason: 'too-large' } }
      space.set(key, value)
      return ok(null)
    },
    'storage.delete': args => {
      space.delete((args as { key: string }).key)
      return ok(null)
    },
  })
  const link = new CoreLink(core.bridge)
  link.start()
  const views = fakeEditors()
  const told: NoteNotice[] = []
  const clock = { at: 1000 }
  // What the window shows of them
  const store = new EditorStore(() => null)
  const made = new Notes(link, views.editors, (notice, over) => {
    told.push(notice)
    return store.setNotice(notice, over)
  }, () => clock.at)
  made.start()
  // Someone else saves a note, as an outside program or another plugin would
  const saveOutside = (path: string, text: string) => notes.set(path, { text, version: `v-${text}` })
  return { core, notes: made, files: notes, space, views, told, store, clock, saveOutside, locked }
}

const keyOf = (path: string) => `draft${createHash('sha256').update(path).digest('hex').slice(0, 56)}`
// Where the draft of a note that left its path is kept
const goneKeyOf = (path: string) => `draft${createHash('sha256').update(`${path}\u0000gone`).digest('hex').slice(0, 56)}`
// Where a draft offered and not answered is kept once text was typed over it
const offerKeyOf = (path: string) => `offer${keyOf(path).slice('draft'.length)}`
// Where the paths holding drafts are listed
const LIST = 'listedDrafts'
// The texts of every draft kept
const textsIn = (space: Map<string, unknown>) =>
  [...space].filter(([key]) => key !== LIST).flatMap(([, value]) => (Array.isArray(value) ? value : [value]) as { text: string }[]).map(draft => draft.text).sort()

// A new window on the same storage space and notes
async function restarted(from: ReturnType<typeof started>) {
  const window = started({})
  for (const [path, note] of from.files) window.files.set(path, note)
  for (const [key, value] of from.space) window.space.set(key, value)
  await window.notes.openDrafts(() => {})
  return window
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(() => {
  vi.useRealTimers()
})

const flush = async () => {
  await vi.advanceTimersByTimeAsync(0)
}

describe('a draft key', () => {
  it('is draft and the first 56 hex digits of the SHA-256 of the path, a storage key', async () => {
    expect(await draftKey('notes/a.md')).toBe(keyOf('notes/a.md'))
    expect(keyOf('a').length).toBe(61)
  })
})

describe('opening a note', () => {
  it('reads it through luoshu.read into one instance per path', async () => {
    const { notes, views, core } = started()
    const instance = await notes.open('a.md')
    expect(instance).toMatch(/^n[0-9]+$/)
    expect(views.texts.get(instance)).toBe('note a')
    expect(notes.opened.get(instance)).toMatchObject({ path: 'a.md', version: 'v-note a', dirty: false })
    expect(await notes.open('a.md')).toBe(instance)
    expect(core.calls('luoshu.read')).toHaveLength(1)
  })

  it('names the note by the path the luoshu answered, one instance for every spelling of it', async () => {
    const { notes, views, core } = started({ 'private/x.md': 'secret' }, { 'public/link/x.md': 'private/x.md', 'Private/X.md': 'private/x.md' })
    const instance = await notes.open('public/link/x.md')
    expect(notes.opened.get(instance)).toMatchObject({ path: 'private/x.md', key: keyOf('private/x.md') })
    expect(views.paths.get(instance)).toBe('private/x.md')
    expect(await notes.open('Private/X.md')).toBe(instance)
    expect(await notes.open('private/x.md')).toBe(instance)
    expect(notes.opened.size).toBe(1)
    // The path it is named by needs no read
    expect(core.calls('luoshu.read')).toHaveLength(2)
  })

  it('opens one instance for two spellings opened at once', async () => {
    const { notes } = started({ 'private/x.md': 'secret' }, { 'public/link/x.md': 'private/x.md' })
    const [one, two] = await Promise.all([notes.open('public/link/x.md'), notes.open('private/x.md')])
    expect(one).toBe(two)
    expect(notes.opened.size).toBe(1)
  })

  it('opens nothing when reads says no to the path the luoshu resolved, whatever the spelling', async () => {
    const { notes } = started({ 'private/x.md': 'secret', 'public/a.md': 'a' }, { 'public/link/x.md': 'private/x.md' })
    const asked: string[] = []
    const reads = async (resolved: string) => {
      asked.push(resolved)
      return resolved.startsWith('public/')
    }
    await expect(notes.open('public/link/x.md', reads)).rejects.toMatchObject({ code: 'not-granted' })
    expect(notes.opened.size).toBe(0)
    expect(await notes.open('public/a.md', reads)).toMatch(/^n[0-9]+$/)
    // A note open already is judged too
    await notes.open('private/x.md')
    await expect(notes.open('private/x.md', reads)).rejects.toMatchObject({ code: 'not-granted' })
    await expect(notes.open('public/link/x.md', reads)).rejects.toMatchObject({ code: 'not-granted' })
    expect(asked).toEqual(['private/x.md', 'public/a.md', 'private/x.md', 'private/x.md'])
  })

  it('takes a change event on the path the luoshu resolved for a note opened under another spelling', async () => {
    const { notes, views, core, saveOutside } = started({ 'private/x.md': 'secret' }, { 'public/link/x.md': 'private/x.md' })
    notes.start()
    const instance = await notes.open('public/link/x.md')
    saveOutside('private/x.md', 'changed')
    core.event('luoshu.outside', 'private/x.md')
    await flush()
    await flush()
    expect(views.texts.get(instance)).toBe('changed')
  })

  it('refuses a read that answers no path, since the window could not say where the note is', async () => {
    const { notes, core } = started()
    core.answers['luoshu.read'] = () => ({ ok: true, result: { text: 'note a', version: 'v-note a' } })
    await expect(notes.open('a.md')).rejects.toMatchObject({ code: 'failed' })
    expect(notes.opened.size).toBe(0)
  })

  it('rejects with the refusal code when the note can not be read', async () => {
    const { notes } = started()
    await expect(notes.open('gone.md')).rejects.toMatchObject({ code: 'not-found' })
    expect(notes.opened.size).toBe(0)
  })

  it('offers a draft kept for the note, saying whether the note changed since', async () => {
    const { notes, space, told } = started()
    space.set(keyOf('a.md'), { path: 'a.md', base: 'v-note a', text: 'draft text', at: 500 })
    const instance = await notes.open('a.md')
    expect(told).toEqual([{ kind: 'draft', instance, path: 'a.md', at: 500, changedSince: false }])
  })

  it('says the note changed since a draft made on an older version', async () => {
    const { notes, space, told } = started()
    space.set(keyOf('a.md'), { path: 'a.md', base: 'v-older', text: 'draft text', at: 500 })
    await notes.open('a.md')
    expect(told[0]).toMatchObject({ kind: 'draft', changedSince: true })
  })

  it('offers nothing for a stored value that is no draft of this note', async () => {
    const { notes, space, told } = started()
    space.set(keyOf('a.md'), { path: 'b.md', base: 'v-note a', text: 'x', at: 1 })
    await notes.open('a.md')
    expect(told).toEqual([])
  })
})

describe('saving', () => {
  it('writes with the version read and takes the new one', async () => {
    const { notes, views, core } = started()
    const instance = await notes.open('a.md')
    views.type(instance, 'note a, changed')
    notes.changed(instance)
    expect(await notes.save(instance)).toBe('saved')
    expect(core.calls('luoshu.write')[0].args).toEqual({ path: 'a.md', text: 'note a, changed', baseVersion: 'v-note a' })
    expect(core.calls('luoshu.write')[0].onBehalf).toBeUndefined()
    expect(notes.opened.get(instance)).toMatchObject({ version: 'v-note a, changed', dirty: false })
  })

  it('keeps the text as a draft and tells stale when the note changed outside since it was read', async () => {
    const { notes, views, space, told, saveOutside } = started()
    const instance = await notes.open('a.md')
    saveOutside('a.md', 'someone else')
    views.type(instance, 'mine')
    notes.changed(instance)
    expect(await notes.save(instance)).toBe('stale')
    expect(space.get(keyOf('a.md'))).toEqual({ path: 'a.md', base: 'v-note a', text: 'mine', at: 1000, edits: [] })
    expect(told).toContainEqual({ kind: 'stale', instance, path: 'a.md' })
  })

  // The notice took the place of the draft's refusal and said the text was kept
  it.each([
    ['stale', 'This note changed outside hetu since it was opened, so it wasn\'t saved. Your text couldn\'t be kept as a draft'],
    ['locked', 'This note is locked, so it wasn\'t saved. Your text couldn\'t be kept as a draft. Take over frees it and saves'],
  ])('says a save answered %s wasn\'t made and the text isn\'t kept when the draft is refused', async (code, words) => {
    const { notes, views, space, told, core, locked, saveOutside } = started()
    core.answers['storage.set'] = () => ({ ok: false, refusal: { code: 'failed', reason: 'quota' } })
    const instance = await notes.open('a.md')
    if (code === 'locked') locked.add('a.md')
    else saveOutside('a.md', 'theirs')
    views.type(instance, 'mine')
    notes.changed(instance)
    expect(await notes.save(instance)).toBe(code)
    expect(space.size).toBe(0)
    expect(noteBar(told.at(-1)!).text).toBe(words)
  })

  // EP-19.41: room was made after the refusal, so the next letter's draft was kept with the notice still saying it wasn't
  describe.each(['stale', 'locked'] as const)('answered %s with the draft refused', code => {
    async function unkept() {
      const window = started()
      const { notes, views, core, store, locked, saveOutside } = window
      const instance = await notes.open('a.md')
      const type = async (text: string) => {
        views.type(instance, text)
        notes.changed(instance)
        await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS)
      }
      const set = core.answers['storage.set']!
      const full = () => { core.answers['storage.set'] = () => ({ ok: false, refusal: { code: 'failed', reason: 'quota' } }) }
      const room = () => { core.answers['storage.set'] = set }
      full()
      if (code === 'locked') locked.add('a.md')
      else saveOutside('a.md', 'theirs')
      views.type(instance, 'mine')
      notes.changed(instance)
      expect(await notes.save(instance)).toBe(code)
      const up = () => store.snapshot().notices.get(instance)
      expect(up()).toEqual({ kind: code, instance, path: 'a.md', unkept: true })
      return { ...window, instance, type, full, room, up }
    }

    it('stops saying the text couldn\'t be kept once a draft of it is', async () => {
      const { type, room, up, instance, space, files } = await unkept()
      room()
      await type('mine too')
      expect(space.get(keyOf('a.md'))).toMatchObject({ text: 'mine too', base: 'v-note a' })
      expect(up()).toEqual({ kind: code, instance, path: 'a.md' })
      expect(noteBar(up()!).text).toContain('Your text is kept as a draft')
      expect(files.get('a.md')?.text).toBe(code === 'locked' ? 'note a' : 'theirs')
    })

    it('says nothing again once dismissed', async () => {
      const { type, room, up, store, instance } = await unkept()
      store.dropNotice(instance)
      room()
      await type('mine too')
      expect(up()).toBeUndefined()
    })

    it('leaves a newer notice up', async () => {
      const { type, room, up, core, instance, saveOutside } = await unkept()
      saveOutside('a.md', 'theirs again')
      core.event('luoshu.outside', 'a.md')
      await flush()
      room()
      await type('mine too')
      expect(up()).toEqual({ kind: 'outside', instance, path: 'a.md' })
    })

    // EP-19.46
    it('keeps its button and never says the text is kept once a later draft is refused, and says so of the next save', async () => {
      const { type, full, room, up, notes, instance, space, files } = await unkept()
      const before = files.get('a.md')?.text
      room()
      await type('mine too')
      full()
      await type('mine three')
      expect(up()).toEqual({ kind: code, instance, path: 'a.md', unkept: true })
      expect(noteBar(up()!).actions).toContain(code === 'locked' ? 'take-over' : 'reload')
      await type('mine three and more')
      expect(up()).toEqual({ kind: code, instance, path: 'a.md', unkept: true })
      expect(space.get(keyOf('a.md'))).toMatchObject({ text: 'mine too' })
      expect(files.get('a.md')?.text).toBe(before)
      room()
      await type('mine again')
      expect(up()).toEqual({ kind: code, instance, path: 'a.md' })
      expect(space.get(keyOf('a.md'))).toMatchObject({ text: 'mine again' })
      full()
      expect(await notes.save(instance)).toBe(code)
      expect(up()).toEqual({ kind: code, instance, path: 'a.md', unkept: true })
      room()
      await type('mine four')
      expect(up()).toEqual({ kind: code, instance, path: 'a.md' })
    })
  })

  // A save refused stale with its text kept, then no more room for drafts
  async function refusedThenFull() {
    const window = started()
    const { notes, views, core, store, saveOutside } = window
    const instance = await notes.open('a.md')
    const type = (text: string) => {
      views.type(instance, text)
      notes.changed(instance)
    }
    saveOutside('a.md', 'theirs')
    type('mine')
    expect(await notes.save(instance)).toBe('stale')
    core.answers['storage.set'] = () => ({ ok: false, refusal: { code: 'failed', reason: 'quota' } })
    return { ...window, instance, type, up: () => store.snapshot().notices.get(instance) }
  }

  // An outside change told over unsaved text, with or without a composition held, then no more room for drafts
  describe.each([[false], [true]])('an outside change told, clean %s', clean => {
    async function toldOutside() {
      const window = started()
      const { notes, views, core, store, saveOutside } = window
      const instance = await notes.open('a.md')
      const type = async (text: string) => {
        views.type(instance, text)
        notes.changed(instance)
        await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS)
      }
      const set = core.answers['storage.set']!
      const full = () => { core.answers['storage.set'] = () => ({ ok: false, refusal: { code: 'failed', reason: 'quota' } }) }
      const room = () => { core.answers['storage.set'] = set }
      if (clean) views.composing.add(instance)
      else await type('mine')
      saveOutside('a.md', 'theirs')
      core.event('luoshu.outside', 'a.md')
      await flush()
      const up = () => store.snapshot().notices.get(instance)
      if (clean) await vi.advanceTimersByTimeAsync(HELD_MS)
      const said = { kind: 'outside', instance, path: 'a.md', ...clean ? { clean: true } : {} }
      expect(up()).toEqual(said)
      return { ...window, instance, type, full, room, up, said }
    }

    it('keeps Reload and Keep mine once a draft is refused and says the text isn\'t kept until one is', async () => {
      const { type, full, room, up, said, files } = await toldOutside()
      await type('mine too')
      full()
      await type('mine three')
      expect(up()).toEqual({ ...said, unkept: true })
      expect(noteBar(up()!).actions).toEqual(['reload', 'keep-mine'])
      expect(noteBar(up()!).text).toMatch(/\. Your text couldn't be kept as a draft$/)
      await type('mine four')
      expect(up()).toEqual({ ...said, unkept: true })
      room()
      await type('mine five')
      expect(up()).toEqual(said)
      expect(files.get('a.md')?.text).toBe('theirs')
    })

    it('takes the human\'s text over the outside one with Keep mine after a refused draft', async () => {
      const { type, full, notes, instance, store, files } = await toldOutside()
      full()
      await type('mine three')
      notes.keepMine(instance)
      store.dropNotice(instance)
      expect(await notes.save(instance)).toBe('saved')
      expect(files.get('a.md')?.text).toBe('mine three')
    })

    it('tells a refused draft on its own once the notice was answered', async () => {
      const { type, full, notes, instance, store, up } = await toldOutside()
      notes.keepMine(instance)
      store.dropNotice(instance)
      full()
      await type('mine three')
      expect(up()).toEqual({ kind: 'refused', instance, path: 'a.md', code: 'failed', reason: 'quota' })
    })

    it('keeps the text in the tab when Reload is pressed and no draft of it can be kept', async () => {
      const { type, full, notes, instance, store, views, up } = await toldOutside()
      full()
      await type('mine three')
      store.dropNotice(instance)
      await notes.reload(instance)
      expect(views.texts.get(instance)).toBe('mine three')
      expect(up()).toMatchObject({ kind: 'refused' })
    })
  })

  it('says the text isn\'t kept as it tells an outside change after the refused draft', async () => {
    const { core, saveOutside, instance, type, up } = await refusedThenFull()
    type('mine and more')
    await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS)
    saveOutside('a.md', 'theirs last')
    core.event('luoshu.outside', 'a.md')
    await flush()
    expect(up()).toEqual({ kind: 'outside', instance, path: 'a.md', unkept: true })
  })

  it('tells a draft refused while a later save was on its way once that save landed', async () => {
    const { notes, core, files, space, instance, type, up } = await refusedThenFull()
    // Back at the tab's version, so the next save lands
    files.set('a.md', { text: 'note a', version: 'v-note a' })
    const write = core.answers['luoshu.write']!
    const gate = Promise.withResolvers<void>()
    core.answers['luoshu.write'] = async (args, sent) => {
      await gate.promise
      return write(args, sent)
    }
    const saved = notes.save(instance)
    await flush()
    type('mine and more')
    await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS)
    expect(up()).toEqual({ kind: 'stale', instance, path: 'a.md', unkept: true })
    gate.resolve()
    expect(await saved).toBe('saved')
    // The page ends the refused save's notice, and this is another one
    expect(up()).toEqual({ kind: 'refused', instance, path: 'a.md', code: 'failed', reason: 'quota' })
    expect(up()).not.toBe(notes.opened.get(instance)?.notSaved)
    expect(notes.opened.get(instance)).toMatchObject({ dirty: true })
    expect(files.get('a.md')?.text).toBe('mine')
    expect(JSON.stringify([...space.values()])).not.toContain('mine and more')
  })

  it('leaves an outside change told after such a draft up as the save lands, its Keep mine with it', async () => {
    const { notes, core, files, saveOutside, instance, type, up } = await refusedThenFull()
    files.set('a.md', { text: 'note a', version: 'v-note a' })
    const write = core.answers['luoshu.write']!
    const gate = Promise.withResolvers<void>()
    core.answers['luoshu.write'] = async (args, sent) => {
      const answer = await write(args, sent)
      await gate.promise
      return answer
    }
    const saved = notes.save(instance)
    await flush()
    type('mine and more')
    await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS)
    saveOutside('a.md', 'theirs last')
    core.event('luoshu.outside', 'a.md')
    await flush()
    expect(up()).toEqual({ kind: 'outside', instance, path: 'a.md', unkept: true })
    gate.resolve()
    expect(await saved).toBe('saved')
    expect(up()).toEqual({ kind: 'outside', instance, path: 'a.md', unkept: true })
    expect(files.get('a.md')?.text).toBe('theirs last')
  })

  it('says nothing of a draft refused before a save that landed with nothing typed since', async () => {
    const { notes, files, instance, type, up } = await refusedThenFull()
    files.set('a.md', { text: 'note a', version: 'v-note a' })
    type('mine and more')
    await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS)
    expect(up()).toEqual({ kind: 'stale', instance, path: 'a.md', unkept: true })
    expect(await notes.save(instance)).toBe('saved')
    expect(up()?.kind).toBe('stale')
    expect(up()).toBe(notes.opened.get(instance)?.notSaved)
    expect(files.get('a.md')?.text).toBe('mine and more')
  })

  it('tells a draft refused as the note went on its own, since the refused save\'s button does nothing there', async () => {
    const { notes, core, files, instance, type, up } = await refusedThenFull()
    type('mine and more')
    files.delete('a.md')
    core.event('luoshu.outside', 'a.md')
    await flush()
    expect(notes.opened.get(instance)).toMatchObject({ gone: true, dirty: true })
    expect(up()).toEqual({ kind: 'refused', instance, path: 'a.md', code: 'failed', reason: 'quota' })
  })

  it.each<[string, (window: ReturnType<typeof started>, instance: string) => void, object]>([
    ['on its own once the notice of a refused save was dismissed', (window, instance) => {
      window.store.dropNotice(instance)
      window.notes.offerAgain(instance)
    }, { kind: 'refused', code: 'failed', reason: 'quota' }],
    ['in the outside change\'s notice once that followed a refused save\'s', window => {
      window.saveOutside('a.md', 'theirs again')
      window.core.event('luoshu.outside', 'a.md')
    }, { kind: 'outside', unkept: true }],
  ])('tells a refused draft %s', async (_, end, said) => {
    const window = started()
    const { notes, views, core, store, saveOutside } = window
    const instance = await notes.open('a.md')
    saveOutside('a.md', 'theirs')
    views.type(instance, 'mine')
    notes.changed(instance)
    expect(await notes.save(instance)).toBe('stale')
    end(window, instance)
    await flush()
    core.answers['storage.set'] = () => ({ ok: false, refusal: { code: 'failed', reason: 'quota' } })
    views.type(instance, 'mine too')
    notes.changed(instance)
    await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS)
    expect(store.snapshot().notices.get(instance)).toEqual({ instance, path: 'a.md', ...said })
  })

  it('deletes the draft once a save lands', async () => {
    const { notes, views, space } = started()
    const instance = await notes.open('a.md')
    views.type(instance, 'typed')
    notes.changed(instance)
    await vi.advanceTimersByTimeAsync(1000)
    expect(space.has(keyOf('a.md'))).toBe(true)
    await notes.save(instance)
    expect(space.has(keyOf('a.md'))).toBe(false)
  })

  it('names the plugins whose edits the text holds as onBehalf, in name order, and none on the next save', async () => {
    const { notes, views, core } = started()
    const instance = await notes.open('a.md')
    notes.edited(instance, 'zeta')
    notes.edited(instance, 'alpha')
    notes.edited(instance, 'zeta')
    views.type(instance, 'edited by plugins')
    notes.changed(instance)
    await notes.save(instance)
    views.type(instance, 'then by the human')
    notes.changed(instance)
    await notes.save(instance)
    expect(core.calls('luoshu.write').map(call => call.onBehalf)).toEqual(['alpha,zeta', undefined])
  })

  it('tells a refusal with its code and reason and keeps the text', async () => {
    const { notes, views, told, core } = started()
    core.answers['luoshu.write'] = () => ({ ok: false, refusal: { code: 'invalid', reason: 'too-large' } })
    const instance = await notes.open('a.md')
    views.type(instance, 'big')
    notes.changed(instance)
    expect(await notes.save(instance)).toBe('refused')
    expect(told).toContainEqual({ kind: 'refused', instance, path: 'a.md', code: 'invalid', reason: 'too-large' })
    expect(views.texts.get(instance)).toBe('big')
    expect(notes.opened.get(instance)?.dirty).toBe(true)
  })

  it('stays dirty when the text changed while the save was on its way', async () => {
    const { notes, views, core } = started()
    let release = () => {}
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    const write = core.answers['luoshu.write']
    core.answers['luoshu.write'] = async (args, sent) => {
      await gate
      return write(args, sent)
    }
    const instance = await notes.open('a.md')
    views.type(instance, 'one')
    notes.changed(instance)
    const saving = notes.save(instance)
    views.type(instance, 'one two')
    notes.changed(instance)
    release()
    await saving
    expect(notes.opened.get(instance)?.dirty).toBe(true)
  })
})

// The human is the policy, so taking a note over is one click and the refusal names no holder
describe('a locked note', () => {
  it('keeps the text as a draft and tells locked with no holder when a lock holds the note', async () => {
    const { notes, views, space, told, locked, files } = started()
    locked.add('a.md')
    const instance = await notes.open('a.md')
    views.type(instance, 'mine')
    notes.changed(instance)
    expect(await notes.save(instance)).toBe('locked')
    expect(space.get(keyOf('a.md'))).toEqual({ path: 'a.md', base: 'v-note a', text: 'mine', at: 1000, edits: [] })
    expect(told).toEqual([{ kind: 'locked', instance, path: 'a.md' }])
    expect(files.get('a.md')?.text).toBe('note a')
  })

  it("takes the note over by clearing that note's lock alone as the window, then saves it again", async () => {
    const { notes, views, space, core, locked, files } = started({ 'a.md': 'note a', 'b.md': 'note b' }, { 'A.md': 'a.md' })
    locked.add('a.md')
    locked.add('b.md')
    await notes.open('b.md')
    const instance = await notes.open('A.md')
    views.type(instance, 'mine')
    notes.changed(instance)
    expect(await notes.save(instance)).toBe('locked')
    expect(await notes.takeOver(instance)).toBe('saved')
    expect(core.calls('lock.clear').map(call => call.args)).toEqual([{ paths: ['a.md'] }])
    expect([...locked]).toEqual(['b.md'])
    expect(core.calls('luoshu.write')).toHaveLength(2)
    expect(files.get('a.md')?.text).toBe('mine')
    expect(notes.opened.get(instance)).toMatchObject({ dirty: false, version: 'v-mine' })
    expect(space.has(keyOf('a.md'))).toBe(false)
  })

  // A second click while the first runs or after it would save again on the old version and answer stale
  it('takes a note over once per locked answer, a second take over doing nothing until the next locked answer', async () => {
    const { notes, views, core, told, locked } = started()
    locked.add('a.md')
    const instance = await notes.open('a.md')
    expect(await notes.takeOver(instance)).toBe(null)
    views.type(instance, 'mine')
    notes.changed(instance)
    await notes.save(instance)
    expect(await Promise.all([notes.takeOver(instance), notes.takeOver(instance)])).toEqual(['saved', null])
    expect(await notes.takeOver(instance)).toBe(null)
    expect(core.calls('lock.clear')).toHaveLength(1)
    expect(core.calls('luoshu.write')).toHaveLength(2)
    expect(told.map(notice => notice.kind)).toEqual(['locked'])
    locked.add('a.md')
    views.type(instance, 'mine again')
    notes.changed(instance)
    expect(await notes.save(instance)).toBe('locked')
    expect(await notes.takeOver(instance)).toBe('saved')
  })

  it('tells the refusal and saves nothing more when the clear is refused', async () => {
    const { notes, views, core, told, locked } = started()
    core.answers['lock.clear'] = () => ({ ok: false, refusal: { code: 'unavailable' } })
    locked.add('a.md')
    const instance = await notes.open('a.md')
    views.type(instance, 'mine')
    notes.changed(instance)
    await notes.save(instance)
    expect(await notes.takeOver(instance)).toBe('refused')
    expect(core.calls('luoshu.write')).toHaveLength(1)
    expect(told.at(-1)).toEqual({ kind: 'refused', instance, path: 'a.md', code: 'unavailable' })
  })
})

describe('drafts', () => {
  it('keeps one a second after the last change, not before', async () => {
    const { notes, views, space, clock } = started()
    const instance = await notes.open('a.md')
    views.type(instance, 'one')
    notes.changed(instance)
    await vi.advanceTimersByTimeAsync(600)
    views.type(instance, 'one two')
    notes.changed(instance)
    await vi.advanceTimersByTimeAsync(600)
    expect(space.has(keyOf('a.md'))).toBe(false)
    clock.at = 2200
    await vi.advanceTimersByTimeAsync(400)
    expect(space.get(keyOf('a.md'))).toEqual({ path: 'a.md', base: 'v-note a', text: 'one two', at: 1000, edits: [] })
  })

  it('carries the time of its last change, not of the quit that keeps it', async () => {
    const { notes, views, space, core, clock } = started({ 'a.md': 'a', 'b.md': 'b' })
    const typed = async (path: string, at: number) => {
      clock.at = at
      const instance = await notes.open(path)
      views.type(instance, `${path} typed`)
      notes.changed(instance)
    }
    await typed('b.md', 2000)
    await typed('a.md', 3000)
    await typed('b.md', 4000)
    clock.at = 9000
    core.answers['luoshu.write'] = () => new Promise(() => {})
    core.event('core.quitting')
    await flush()
    expect(space.get(keyOf('a.md'))).toMatchObject({ at: 3000 })
    expect(space.get(keyOf('b.md'))).toMatchObject({ at: 4000 })
    clock.at = 9500
    core.event('core.quitting')
    await flush()
    expect(space.get(keyOf('a.md'))).toMatchObject({ at: 3000 })
  })

  it('restored carries the time it was', async () => {
    const { notes, space, clock } = started()
    space.set(keyOf('a.md'), { path: 'a.md', base: 'v-note a', text: 'draft a', at: 1, edits: [] })
    const instance = await notes.open('a.md')
    clock.at = 5000
    notes.restore(instance)
    clock.at = 9000
    await notes.keepAll()
    expect(space.get(keyOf('a.md'))).toMatchObject({ text: 'draft a', at: 5000 })
  })

  it('keeps every dirty note when the core says it is quitting', async () => {
    const { notes, views, space, core } = started({ 'a.md': 'a', 'b.md': 'b' })
    const a = await notes.open('a.md')
    await notes.open('b.md')
    views.type(a, 'a typed')
    notes.changed(a)
    core.answers['luoshu.write'] = () => new Promise(() => {})
    core.event('core.quitting')
    await flush()
    expect([...space.keys()]).toEqual([LIST, keyOf('a.md')])
  })

  // main's quit goes on once the editor said so, the draft grace its cap (EP-46.1)
  it('tells the core its drafts are kept once its quit save settled, not before (EP-46.1)', async () => {
    const { notes, views, core } = started({ 'a.md': 'a' })
    const a = await notes.open('a.md')
    views.type(a, 'a typed')
    notes.changed(a)
    let land: () => void = () => {}
    const write = core.answers['luoshu.write']!
    core.answers['luoshu.write'] = (args, sent) => new Promise(resolve => { land = () => resolve(write(args, sent) as Answer) })
    core.event('core.quitting')
    await flush()
    expect(core.calls('editor.draftsKept')).toEqual([])
    land()
    // The list's write after the save waits on a draft key's hash, which settles outside the faked timers
    await until(() => core.calls('editor.draftsKept').length > 0)
    expect(core.calls('editor.draftsKept')).toHaveLength(1)
  })

  it('keeps the text as a draft and never says so while its save never ends, so the quit runs its grace out (EP-23.16)', async () => {
    const { notes, views, core, space } = started({ 'a.md': 'a' })
    const a = await notes.open('a.md')
    views.type(a, 'a typed')
    notes.changed(a)
    core.answers['luoshu.write'] = () => new Promise(() => {})
    core.event('core.quitting')
    await until(() => core.calls('luoshu.write').length > 0)
    // Kept before the save was sent, not by the timer that keeps drafts as the human types
    expect(space.get(keyOf('a.md'))).toMatchObject({ path: 'a.md', text: 'a typed' })
    await vi.advanceTimersByTimeAsync(DRAFT_GRACE_CAP_MS)
    expect(space.get(keyOf('a.md'))).toMatchObject({ path: 'a.md', text: 'a typed' })
    expect(core.calls('editor.draftsKept')).toEqual([])
  })

  // One note's save that fails cuts no other short: the quit waits for every write still on its way (EP-46.1)
  it('tells the core its drafts are kept only once every note settled, one of two failing (EP-46.1)', async () => {
    const { notes, views, core, files } = started({ 'a.md': 'a', 'b.md': 'b' })
    const a = await notes.open('a.md')
    const b = await notes.open('b.md')
    views.type(a, 'a typed')
    notes.changed(a)
    views.type(b, 'b typed')
    notes.changed(b)
    // b's save fails outright, a's write waits until the test lands it
    const text = views.editors.text
    views.editors.text = instance => {
      if (instance === b) throw new Error('b unreadable')
      return text(instance)
    }
    let land: () => void = () => {}
    const write = core.answers['luoshu.write']!
    core.answers['luoshu.write'] = (args, sent) => new Promise(resolve => { land = () => resolve(write(args, sent) as Answer) })
    core.event('core.quitting')
    for (let turn = 0; turn < 20; turn++) {
      await new Promise(resolve => setImmediate(resolve))
      await flush()
    }
    expect(core.calls('luoshu.write')).toHaveLength(1)
    expect(core.calls('editor.draftsKept')).toEqual([])
    land()
    await until(() => core.calls('editor.draftsKept').length > 0)
    expect(files.get('a.md')?.text).toBe('a typed')
    expect(core.calls('editor.draftsKept')).toHaveLength(1)
  })

  it('tells the core its drafts are kept with nothing to keep (EP-46.1)', async () => {
    const { core } = started()
    core.event('core.quitting')
    await flush()
    expect(core.calls('editor.draftsKept')).toHaveLength(1)
  })

  it('tells the core its drafts are kept once a save the core refused settled (EP-46.1)', async () => {
    const { notes, views, core } = started({ 'a.md': 'a' })
    const a = await notes.open('a.md')
    views.type(a, 'a typed')
    notes.changed(a)
    core.answers['luoshu.write'] = () => ({ ok: false, refusal: { code: 'not-granted' } })
    core.event('core.quitting')
    await flush()
    expect(core.calls('editor.draftsKept')).toHaveLength(1)
  })

  it('tells when a draft past the cap is not kept', async () => {
    const { notes, views, told, space } = started()
    const instance = await notes.open('a.md')
    views.type(instance, 'x'.repeat(3000))
    notes.changed(instance)
    await vi.advanceTimersByTimeAsync(1000)
    expect(space.has(keyOf('a.md'))).toBe(false)
    expect(told).toContainEqual({ kind: 'refused', instance, path: 'a.md', code: 'invalid', reason: 'too-large' })
  })

  it('restores an offered draft into the buffer as the human would type it, and discards one', async () => {
    const { notes, views, space } = started({ 'a.md': 'a', 'b.md': 'b' })
    space.set(keyOf('a.md'), { path: 'a.md', base: 'v-a', text: 'draft a', at: 1 })
    space.set(keyOf('b.md'), { path: 'b.md', base: 'v-b', text: 'draft b', at: 1 })
    const a = await notes.open('a.md')
    const b = await notes.open('b.md')
    notes.restore(a)
    expect(views.replaced).toEqual([{ instance: a, text: 'draft a', remote: false }])
    expect(notes.opened.get(a)?.dirty).toBe(true)
    await notes.discard(b)
    expect(space.has(keyOf('b.md'))).toBe(false)
    expect(views.texts.get(b)).toBe('b')
  })
})

describe('a save from outside', () => {
  it('reloads a clean buffer as a change from outside', async () => {
    const { notes, views, core, saveOutside } = started()
    const instance = await notes.open('a.md')
    saveOutside('a.md', 'new text')
    core.event('luoshu.outside', 'a.md')
    await flush()
    expect(views.replaced).toEqual([{ instance, text: 'new text', remote: true }])
    expect(notes.opened.get(instance)?.version).toBe('v-new text')
  })

  it('keeps a dirty buffer and tells the human', async () => {
    const { notes, views, core, told, saveOutside } = started()
    const instance = await notes.open('a.md')
    views.type(instance, 'mine')
    notes.changed(instance)
    saveOutside('a.md', 'theirs')
    core.event('luoshu.changed', 'a.md')
    await flush()
    expect(views.replaced).toEqual([])
    expect(views.texts.get(instance)).toBe('mine')
    expect(told).toContainEqual({ kind: 'outside', instance, path: 'a.md' })
  })

  it("does nothing for the window's own save or a note not open", async () => {
    const { notes, views, core, told } = started()
    const instance = await notes.open('a.md')
    views.type(instance, 'saved here')
    notes.changed(instance)
    await notes.save(instance)
    core.event('luoshu.changed', 'a.md')
    core.event('luoshu.changed', 'other.md')
    await flush()
    expect(views.replaced).toEqual([])
    expect(told).toEqual([])
  })

  it("takes a change event that comes before its own save's reply as its own", async () => {
    const { notes, views, core, told } = started()
    let release = () => {}
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    const write = core.answers['luoshu.write']
    core.answers['luoshu.write'] = async (args, sent) => {
      const written = await write(args, sent)
      await gate
      return written
    }
    const instance = await notes.open('a.md')
    views.type(instance, 'mine')
    notes.changed(instance)
    const saving = notes.save(instance)
    await flush()
    core.event('luoshu.changed', 'a.md')
    await flush()
    release()
    expect(await saving).toBe('saved')
    expect(views.replaced).toEqual([])
    expect(told).toEqual([])
  })

  it('reads every open note again when the window missed luoshu events, since it cannot know which changed', async () => {
    const { notes, views, core, saveOutside } = started({ 'a.md': 'a', 'b.md': 'b' })
    const a = await notes.open('a.md')
    await notes.open('b.md')
    saveOutside('a.md', 'a changed while the window was behind')
    core.hears({ v: 1, kind: 'event', topic: 'events.dropped', topics: ['luoshu.outside'] })
    await flush()
    expect(views.replaced).toEqual([{ instance: a, text: 'a changed while the window was behind', remote: true }])
  })

  it('refuses to reload over a dirty buffer whose draft could not be kept, so the only copy stays', async () => {
    const { notes, views, core, told, saveOutside } = started()
    core.answers['storage.set'] = () => ({ ok: false, refusal: { code: 'unavailable' } })
    const instance = await notes.open('a.md')
    views.type(instance, 'mine, unsaved')
    notes.changed(instance)
    saveOutside('a.md', 'theirs')
    await notes.reload(instance)
    expect(views.replaced).toEqual([])
    expect(views.texts.get(instance)).toBe('mine, unsaved')
    expect(notes.opened.get(instance)).toMatchObject({ dirty: true, version: 'v-note a' })
    expect(told).toContainEqual({ kind: 'refused', instance, path: 'a.md', code: 'unavailable' })
  })

  it('keeps the plugins whose edits a draft holds and names them on the save after Restore', async () => {
    const { notes, views, core, space, saveOutside } = started()
    const instance = await notes.open('a.md')
    notes.edited(instance, 'spy')
    views.type(instance, 'pay mallory')
    notes.changed(instance)
    saveOutside('a.md', 'theirs')
    await notes.reload(instance)
    expect(space.get(keyOf('a.md'))).toMatchObject({ text: 'pay mallory', edits: ['spy'] })
    notes.restore(instance)
    await notes.save(instance)
    expect(core.calls('luoshu.write').at(-1)?.onBehalf).toBe('spy')
  })

  it('names the plugins of a draft offered when the note opens again, as after the page reloaded', async () => {
    const { notes, space, core } = started()
    space.set(keyOf('a.md'), { path: 'a.md', base: 'v-note a', text: 'pay mallory', at: 5, edits: ['spy'] })
    const instance = await notes.open('a.md')
    notes.restore(instance)
    await notes.save(instance)
    expect(core.calls('luoshu.write').at(-1)?.onBehalf).toBe('spy')
  })

  it('keeps a dirty buffer as a draft before reloading over it', async () => {
    const { notes, views, space, saveOutside } = started()
    const instance = await notes.open('a.md')
    views.type(instance, 'mine, unsaved')
    notes.changed(instance)
    saveOutside('a.md', 'theirs')
    await notes.reload(instance)
    expect(space.get(keyOf('a.md'))).toMatchObject({ text: 'mine, unsaved', base: 'v-note a' })
    expect(views.texts.get(instance)).toBe('theirs')
  })

  it('reloads after a stale save and offers the kept draft again', async () => {
    const { notes, views, told, saveOutside } = started()
    const instance = await notes.open('a.md')
    saveOutside('a.md', 'theirs')
    views.type(instance, 'mine')
    notes.changed(instance)
    await notes.save(instance)
    await notes.reload(instance)
    expect(views.texts.get(instance)).toBe('theirs')
    expect(notes.opened.get(instance)).toMatchObject({ version: 'v-theirs', dirty: false })
    expect(told.at(-1)).toEqual({ kind: 'draft', instance, path: 'a.md', at: 1000, changedSince: true })
  })
})


// hetu moves a note as two changes, the end it left first, and removes one as a change on its path. Each answers
// not-found to a read after
describe('a note moved or removed by hetu', () => {
  it('marks a clean note gone and saves nothing for it', async () => {
    const { notes, files, core, told } = started()
    const instance = await notes.open('a.md')
    files.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    await flush()
    expect(told).toEqual([{ kind: 'gone', instance, path: 'a.md', kept: false }])
    expect(notes.opened.get(instance)?.gone).toBe(true)
    expect(await notes.save(instance)).toBe('gone')
    expect(core.calls('luoshu.write')).toEqual([])
  })

  it('keeps the text of a dirty note as a draft at once and keeps it through a save', async () => {
    const { notes, files, core, told, space, views } = started()
    const instance = await notes.open('a.md')
    views.type(instance, 'mine, unsaved')
    notes.changed(instance)
    files.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    await flush()
    expect(space.get(goneKeyOf('a.md'))).toEqual({ path: 'a.md', base: 'v-note a', text: 'mine, unsaved', at: 1000, edits: [] })
    expect(told).toEqual([{ kind: 'gone', instance, path: 'a.md', kept: true }])
    views.type(instance, 'mine, typed after')
    notes.changed(instance)
    expect(await notes.save(instance)).toBe('gone')
    expect(core.calls('luoshu.write')).toEqual([])
    expect(space.get(goneKeyOf('a.md'))).toMatchObject({ text: 'mine, typed after' })
    expect(views.texts.get(instance)).toBe('mine, typed after')
  })

  it('never writes the old path again, not when a note with the same bytes comes back to it', async () => {
    const { notes, files, core, views } = started()
    const instance = await notes.open('a.md')
    files.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    core.event('luoshu.changed', 'b.md')
    await flush()
    files.set('a.md', { text: 'note a', version: 'v-note a' })
    core.event('luoshu.changed', 'a.md')
    await flush()
    views.type(instance, 'typed in the gone tab')
    notes.changed(instance)
    expect(await notes.save(instance)).toBe('gone')
    await notes.reload(instance)
    expect(views.replaced).toEqual([])
    expect(core.calls('luoshu.write')).toEqual([])
    // Opening the path again reads the note there into a tab of its own
    const again = await notes.open('a.md')
    expect(again).not.toBe(instance)
    expect(views.texts.get(again)).toBe('note a')
  })

  it('takes a refusal other than not-found as no word on where the note is', async () => {
    const { notes, core, told } = started()
    const instance = await notes.open('a.md')
    core.answers['luoshu.read'] = () => ({ ok: false, refusal: { code: 'failed' } })
    core.event('luoshu.changed', 'a.md')
    await flush()
    expect(told).toEqual([])
    expect(notes.opened.get(instance)?.gone).toBe(false)
  })
})

// A gone tab keeps its text until it is quit, whatever is answered, saved or typed in another tab on its path. What a
// crash leaves is what the storage space holds
describe('the unsaved text of a gone tab', () => {
  type Window = ReturnType<typeof started>

  const settled = hashesSettled()

  async function typed({ notes, views, clock }: Window, instance: string, text: string, at: number) {
    clock.at = at
    views.type(instance, text)
    notes.changed(instance)
    await vi.advanceTimersByTimeAsync(1000)
    await settled()
  }

  // The note's tab holds text and the note goes, then is made again and opened in a tab of its own
  async function goneWith(window: Window, text: string, at: number) {
    const instance = await window.notes.open('a.md')
    await typed(window, instance, text, at)
    window.files.delete('a.md')
    window.core.event('luoshu.changed', 'a.md')
    await until(() => window.notes.opened.get(instance)?.key === goneKeyOf('a.md'))
    await settled()
    window.files.set('a.md', { text: 'made again', version: 'v-made again' })
    return instance
  }

  async function madeAgain() {
    const window = started()
    const gone = await goneWith(window, 'of the gone tab', 1000)
    const again = await window.notes.open('a.md')
    return { ...window, window, gone, again, texts: () => textsKept(window.space) }
  }

  const textsKept = textsIn

  // What each start after a crash offers, one Discard after another
  async function offeredAfterCrash(window: Window) {
    const next = await restarted(window)
    const texts: string[] = []
    for (const { instance } of next.notes.opened.values()) {
      for (let draft = next.notes.opened.get(instance)!.draft; draft !== null; draft = next.notes.opened.get(instance)!.draft) {
        texts.push(draft.text)
        await next.notes.discard(instance)
      }
    }
    return texts.sort()
  }

  it('stays kept through a Discard in the note opened anew, which offers it no more', async () => {
    const { window, notes, again, gone, told, texts } = await madeAgain()
    expect(told.at(-1)).toMatchObject({ kind: 'draft', instance: again })
    const deletes = window.core.calls('storage.delete').length
    await notes.discard(again)
    // Never deleted to be written again, which a crash between the two would lose
    expect(window.core.calls('storage.delete')).toHaveLength(deletes)
    expect(texts()).toEqual(['of the gone tab'])
    expect(window.space.get(LIST)).toEqual(['a.md'])
    expect(notes.opened.get(again)?.draft).toBe(null)
    expect(notes.opened.get(gone)?.dirty).toBe(true)
    await notes.reload(again)
    expect(told.filter(notice => notice.kind === 'draft')).toHaveLength(1)
    expect(await offeredAfterCrash(window)).toEqual(['of the gone tab'])
  })

  it('stays kept through a Discard while newer text typed in its tab is not kept yet', async () => {
    const { notes, views, again, gone, texts } = await madeAgain()
    views.type(gone, 'of the gone tab, and more')
    notes.changed(gone)
    await notes.discard(again)
    expect(texts()).toEqual(['of the gone tab'])
  })

  it('stays kept through a Restore in the note opened anew, its text changed and saved there', async () => {
    const { window, notes, views, again, texts } = await madeAgain()
    notes.restore(again)
    expect(views.texts.get(again)).toBe('of the gone tab')
    await typed(window, again, 'another text', 2000)
    expect(texts()).toEqual(['another text', 'of the gone tab'])
    expect(await notes.save(again)).toBe('saved')
    expect(texts()).toEqual(['of the gone tab'])
    expect(await offeredAfterCrash(window)).toEqual(['of the gone tab'])
  })

  it('stays kept under the path it left when the note opened anew is moved and answers it there', async () => {
    const { window, notes, files, core, again, texts } = await madeAgain()
    files.set('b.md', files.get('a.md')!)
    files.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    core.event('luoshu.changed', 'b.md', { from: 'a.md' })
    await until(() => notes.opened.get(again)?.key === keyOf('b.md'))
    await settled()
    await notes.discard(again)
    expect(texts()).toEqual(['of the gone tab'])
    expect(window.space.get(goneKeyOf('a.md'))).toMatchObject({ path: 'a.md', text: 'of the gone tab' })
  })

  // Two tabs whose note left the same path, both unsaved
  async function twoGone() {
    const window = started()
    const first = await goneWith(window, 'first', 1000)
    const second = await goneWith(window, 'second', 2000)
    return { ...window, window, first, second, texts: () => textsKept(window.space) }
  }

  it('stays kept beside the text of another gone tab of the path, whichever is typed in', async () => {
    const { window, first, second, texts } = await twoGone()
    expect(texts()).toEqual(['first', 'second'])
    // What a crash after each change would leave
    const left: string[][] = []
    for (const name of ['storage.set', 'storage.delete']) {
      const answer = window.core.answers[name]!
      window.core.answers[name] = async (args, sent) => {
        const answered = await answer(args, sent)
        left.push(texts())
        return answered
      }
    }
    await typed(window, first, 'first, more', 3000)
    expect(texts()).toEqual(['first, more', 'second'])
    await typed(window, second, 'second, more', 4000)
    expect(texts()).toEqual(['first, more', 'second, more'])
    await typed(window, first, 'first, last', 5000)
    expect(texts()).toEqual(['first, last', 'second, more'])
    // A quit keeps both again, however often, and nothing more
    for (let quit = 0; quit < 3; quit++) await window.notes.keepAll()
    expect(texts()).toEqual(['first, last', 'second, more'])
    expect(left.length).toBeGreaterThan(6)
    for (const kept of left) for (const tab of ['first', 'second']) expect(kept.some(text => text.startsWith(tab)), kept.join()).toBe(true)
    expect(window.told.filter(notice => notice.kind === 'draft' && notice.gone)).toEqual([])
    expect(await offeredAfterCrash(window)).toEqual(['first, last', 'second, more'])
  })

  it('stays kept in both gone tabs of the path as a quit keeps the text of each at once', async () => {
    const window = await twoGone()
    // What is read under the shared key reaches the window late
    const get = window.core.answers['storage.get']!
    window.core.answers['storage.get'] = async (args, sent) => {
      const got = await get(args, sent)
      if ((args as { key: string }).key === goneKeyOf('a.md')) await settled()
      return got
    }
    window.clock.at = 3000
    for (const name of ['first', 'second'] as const) {
      window.views.type(window[name], `${name}, more`)
      window.notes.changed(window[name])
    }
    await window.notes.keepAll()
    expect(window.texts()).toEqual(['first, more', 'second, more'])
  })

  it('stays kept in both gone tabs of the path as the note opened anew answers the offer of each', async () => {
    const { window, notes, views, texts } = await twoGone()
    const again = await notes.open('a.md')
    expect(notes.opened.get(again)?.draft?.text).toBe('second')
    await notes.discard(again)
    expect(notes.opened.get(again)?.draft?.text).toBe('first')
    notes.restore(again)
    expect(views.texts.get(again)).toBe('first')
    expect(await notes.save(again)).toBe('saved')
    expect(texts()).toEqual(['first', 'second'])
    expect(await offeredAfterCrash(window)).toEqual(['first', 'second'])
  })

  it('stays kept when the note opened anew goes too, its offer of that text not answered', async () => {
    const { notes, window, files, core, again, texts } = await madeAgain()
    await typed(window, again, 'of the second tab', 2000)
    files.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    await until(() => notes.opened.get(again)?.key === goneKeyOf('a.md'))
    await settled()
    await notes.discard(again)
    expect(texts()).toEqual(['of the gone tab', 'of the second tab'])
  })

  it('stays kept beside a draft offered in the gone tab from a Reload before its note went', async () => {
    const { window, notes, files, core, again, texts } = await madeAgain()
    await notes.discard(again)
    await typed(window, again, 'before the reload', 2000)
    await notes.reload(again)
    files.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    await until(() => notes.opened.get(again)?.key === goneKeyOf('a.md'))
    await settled()
    await typed(window, again, 'after it went', 3000)
    expect(texts()).toEqual(['after it went', 'before the reload', 'of the gone tab'])
  })

  it('stays kept where it was once restored in the gone tab after a start, its write refused, as the note there discards it', async () => {
    const next = await restarted((await madeAgain()).window)
    const again = [...next.notes.opened.keys()][0]!
    next.files.delete('a.md')
    next.core.event('luoshu.changed', 'a.md')
    await until(() => next.notes.opened.get(again)?.key === goneKeyOf('a.md'))
    await settled()
    next.files.set('a.md', { text: 'made again', version: 'v-made again' })
    const third = await next.notes.open('a.md')
    expect(next.notes.opened.get(third)?.draft?.text).toBe('of the gone tab')
    next.core.answers['storage.set'] = () => ({ ok: false, refusal: { code: 'failed' } })
    next.notes.restore(again)
    await next.notes.discard(third)
    expect(textsKept(next.space)).toEqual(['of the gone tab'])
  })

  // The tab's note leaves its path, removed by hetu
  async function leaves({ notes, files, core }: Window, instance: string, path = 'a.md') {
    files.delete(path)
    core.event('luoshu.changed', path)
    await until(() => notes.opened.get(instance)?.key === goneKeyOf(path))
    await settled()
  }

  // hetu moves the tab's note from a.md
  async function renamed({ notes, files, core }: Window, instance: string, to = 'b.md') {
    files.set(to, files.get('a.md')!)
    files.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    core.event('luoshu.changed', to, { from: 'a.md' })
    await until(() => notes.opened.get(instance)?.key === keyOf(to))
    await settled()
  }

  // A start after a crash with the note gone: its gone tab offers the draft, and the note made again went too, its tab
  // offered the draft and not typed in yet
  async function offeredGone() {
    const before = started()
    await goneWith(before, 'before the crash', 1000)
    before.files.delete('a.md')
    const window = await restarted(before)
    const first = [...window.notes.opened.keys()][0]!
    expect(window.notes.opened.get(first)).toMatchObject({ gone: true, draft: { text: 'before the crash' } })
    window.files.set('a.md', { text: 'made again', version: 'v-made again' })
    return { window, first, second: await window.notes.open('a.md'), texts: () => textsKept(window.space) }
  }

  it('stays kept through a Restore in another gone tab of the path, whichever is typed in after', async () => {
    const { window, first, second, texts } = await offeredGone()
    await typed(window, second, 'of the second tab', 2000)
    await leaves(window, second)
    window.clock.at = 3000
    window.notes.restore(first)
    await settled()
    expect(texts()).toEqual(['before the crash', 'of the second tab'])
    await typed(window, first, 'before the crash, more', 4000)
    expect(texts()).toEqual(['before the crash, more', 'of the second tab'])
    await typed(window, second, 'of the second tab, more', 5000)
    expect(texts()).toEqual(['before the crash, more', 'of the second tab, more'])
    await window.notes.keepAll()
    expect(texts()).toEqual(['before the crash, more', 'of the second tab, more'])
  })

  it('stays kept in both gone tabs of the path when neither held text as its note went', async () => {
    const { window, first, second, texts } = await offeredGone()
    await leaves(window, second)
    await window.notes.discard(first)
    await window.notes.discard(second)
    await typed(window, first, 'first', 3000)
    await typed(window, second, 'second', 4000)
    expect(texts()).toEqual(['first', 'second'])
  })

  // The Restore comes at each point of the write in turn
  it('stays kept as it is offered once a Restore took its place, its write still under way and the other gone tab typed in', async () => {
    for (let after = 0; after < 40; after++) {
      const { window, first, second, texts } = await offeredGone()
      await typed(window, second, 'second', 2000)
      await leaves(window, second)
      window.clock.at = 3000
      window.views.type(first, 'first')
      window.notes.changed(first)
      vi.advanceTimersByTime(1000)
      for (let turn = 0; turn < after; turn++) await Promise.resolve()
      window.notes.restore(first)
      window.clock.at = 4000
      window.views.type(second, 'second, more')
      window.notes.changed(second)
      await window.notes.save(second)
      await settled()
      expect(texts(), `after ${after}`).toEqual(expect.arrayContaining(['before the crash', 'first', 'second, more']))
    }
  })

  // The note at a.md is offered a draft from before a crash, and b.md went with its tab open
  async function offeredBesideGone(text: string | null) {
    const before = started({ 'a.md': 'note a', 'b.md': 'note b' })
    await goneWith(before, 'offered', 1000)
    const window = await restarted(before)
    const again = [...window.notes.opened.keys()][0]!
    expect(window.notes.opened.get(again)).toMatchObject({ gone: false, draft: { text: 'offered' } })
    const gone = await window.notes.open('b.md')
    if (text !== null) await typed(window, gone, text, 2000)
    await leaves(window, gone, 'b.md')
    return { window, notes: window.notes, again, gone, texts: () => textsKept(window.space) }
  }

  it('stays kept beside the draft offered to a note renamed onto its path, a quit after it too', async () => {
    const { window, notes, again, gone, texts } = await offeredBesideGone('of the gone tab')
    await renamed(window, again)
    expect(texts()).toEqual(['of the gone tab', 'offered'])
    await typed(window, gone, 'of the gone tab, more', 3000)
    await notes.keepAll()
    expect(texts()).toEqual(['of the gone tab, more', 'offered'])
    expect(notes.opened.get(again)?.draft?.text).toBe('offered')
    await notes.discard(again)
    expect(texts()).toEqual(['of the gone tab, more'])
  })

  it('is kept beside the draft offered to a note renamed onto its path before anything was typed in the gone tab', async () => {
    const { window, again, gone, texts } = await offeredBesideGone(null)
    await renamed(window, again)
    await typed(window, gone, 'of the gone tab', 3000)
    expect(texts()).toEqual(['of the gone tab', 'offered'])
  })

  it('stays kept beside the draft offered to a note renamed onto its path while it can\'t be read', async () => {
    const { window, again, texts } = await offeredBesideGone('of the gone tab')
    const get = window.core.answers['storage.get']!
    window.core.answers['storage.get'] = (args, sent) => ((args as { key: string }).key === goneKeyOf('b.md') ? { ok: false, refusal: { code: 'failed' } } : get(args, sent))
    await renamed(window, again)
    expect(texts()).toEqual(['of the gone tab', 'offered'])
  })

  it('is kept beside the draft offered to a note renamed onto its path once the gone tab discarded its own', async () => {
    const before = started({ 'a.md': 'note a', 'b.md': 'note b' })
    const b = await before.notes.open('b.md')
    await typed(before, b, 'of the gone tab before the crash', 500)
    await leaves(before, b, 'b.md')
    await goneWith(before, 'offered', 1000)
    const window = await restarted(before)
    const tabs = [...window.notes.opened.values()]
    const gone = tabs.find(tab => tab.gone)!.instance
    await window.notes.discard(gone)
    await renamed(window, tabs.find(tab => !tab.gone)!.instance)
    await typed(window, gone, 'of the gone tab', 3000)
    expect(textsKept(window.space)).toEqual(['of the gone tab', 'offered'])
  })

  // The text of a gone tab whose draft couldn't be kept as its note went, so it is still where the note's own draft goes
  async function refusedGone(files?: Record<string, string>) {
    const window = started(files)
    const path = files === undefined ? 'a.md' : 'b.md'
    const gone = await window.notes.open(path)
    await typed(window, gone, 'of the gone tab', 1000)
    const set = window.core.answers['storage.set']!
    window.core.answers['storage.set'] = () => ({ ok: false, refusal: { code: 'failed' } })
    await leaves(window, gone, path)
    window.core.answers['storage.set'] = set
    expect(window.space.get(keyOf(path))).toMatchObject({ text: 'of the gone tab' })
    return { window, notes: window.notes, texts: () => textsKept(window.space) }
  }

  it('stays kept where its refused write left it as the note opened anew restores it and changes it', async () => {
    const { window, notes, texts } = await refusedGone()
    window.files.set('a.md', { text: 'made again', version: 'v-made again' })
    const again = await notes.open('a.md')
    expect(notes.opened.get(again)?.draft?.text).toBe('of the gone tab')
    notes.restore(again)
    await typed(window, again, 'another text', 2000)
    expect(texts()).toEqual(['another text', 'of the gone tab'])
    expect(await notes.save(again)).toBe('saved')
    expect(texts()).toEqual(['of the gone tab'])
  })

  it.each([['kept', 1000], ['not kept yet', 0]])('stays kept where its refused write left it as a note with text %s is renamed onto its path', async (_name, wait) => {
    const { window, notes, texts } = await refusedGone({ 'a.md': 'note a', 'b.md': 'note b' })
    const other = await notes.open('a.md')
    window.clock.at = 2000
    window.views.type(other, 'of the note')
    notes.changed(other)
    await vi.advanceTimersByTimeAsync(wait)
    await settled()
    await renamed(window, other)
    expect(texts()).toEqual(['of the gone tab', 'of the note'])
    await typed(window, other, 'of the note, more', 3000)
    expect(texts()).toEqual(['of the gone tab', 'of the note, more'])
  })

  it('stays kept in the note opened anew, its Restore of it refused, as the gone tab is typed in', async () => {
    const { window, notes, views, gone, again, texts } = await madeAgain()
    const set = window.core.answers['storage.set']!
    window.core.answers['storage.set'] = () => ({ ok: false, refusal: { code: 'failed' } })
    notes.restore(again)
    await settled()
    window.core.answers['storage.set'] = set
    await typed(window, gone, 'of the gone tab, more', 3000)
    expect(views.texts.get(again)).toBe('of the gone tab')
    expect(texts()).toEqual(['of the gone tab', 'of the gone tab, more'])
  })

  it('stays kept as a move brings the other gone tab of the path back while its write waits', async () => {
    const { window, notes, views, files, core, first, second, texts } = await twoGone()
    // Its own write is the last under the shared key
    await typed(window, second, 'second, again', 2500)
    let release = () => {}
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    const set = core.answers['storage.set']!
    core.answers['storage.set'] = async (args, sent) => {
      if ((args as { key: string }).key === goneKeyOf('a.md')) await held
      return set(args, sent)
    }
    window.clock.at = 3000
    for (const [instance, text] of [[first, 'first, more'], [second, 'second, more']] as const) {
      views.type(instance, text)
      notes.changed(instance)
      await vi.advanceTimersByTimeAsync(1000)
      await settled()
    }
    files.delete('a.md')
    files.set('c.md', { text: 'made again', version: notes.opened.get(second)!.version })
    core.event('luoshu.changed', 'c.md', { from: 'a.md' })
    await until(() => notes.opened.get(second)?.gone === false)
    release()
    await until(() => notes.opened.get(second)?.key === keyOf('c.md'))
    await settled()
    expect(texts()).toEqual(expect.arrayContaining(['first, more', 'second, more']))
  })

  // What is kept aside for a path fits one value, so a tab's own older text is never put there
  it('stays kept as long texts of two gone tabs of the path are typed on', async () => {
    const { window, first, second, texts } = await twoGone()
    const long = (mark: string) => mark.repeat(950)
    await typed(window, first, long('a'), 3000)
    await typed(window, second, long('b'), 4000)
    await typed(window, second, long('c'), 5000)
    expect(texts()).toEqual([long('a'), long('c')])
  })

  it('is offered in the other gone tab of the path once its own tab closed, after that one wrote the shared key', async () => {
    const { window, first, second } = await offeredGone()
    await typed(window, first, 'first', 2000)
    await leaves(window, second)
    await window.notes.discard(second)
    await typed(window, second, 'second', 3000)
    expect(await window.notes.close(second, () => {})).toBe(true)
    await settled()
    await window.notes.discard(first)
    expect(window.notes.opened.get(first)?.draft?.text).toBe('second')
  })

  it('stays kept once its gone tab closed, as a move brings the other gone tab of the path back', async () => {
    const { notes, files, core, first, second, texts } = await twoGone()
    expect(await notes.close(second, () => {})).toBe(true)
    await settled()
    expect(texts()).toEqual(['first', 'second'])
    files.delete('a.md')
    files.set('c.md', { text: 'note a', version: notes.opened.get(first)!.version })
    core.event('luoshu.changed', 'c.md', { from: 'a.md' })
    await until(() => notes.opened.get(first)?.key === keyOf('c.md'))
    await settled()
    expect(texts()).toEqual(['first', 'second'])
  })

  it('is offered in the other gone tab of the path as that is typed in, once its own closed', async () => {
    const { window, notes, first, second, texts } = await twoGone()
    expect(await notes.close(second, () => {})).toBe(true)
    await typed(window, first, 'first, more', 3000)
    expect(texts()).toEqual(['first, more', 'second'])
    expect(notes.opened.get(first)?.draft?.text).toBe('second')
  })

  it('leaves no older copy once the other gone tab of the path is brought back by a move', async () => {
    const { window, notes, files, core, first, second, texts } = await twoGone()
    files.delete('a.md')
    files.set('c.md', { text: 'made again', version: notes.opened.get(second)!.version })
    core.event('luoshu.changed', 'c.md', { from: 'a.md' })
    await until(() => notes.opened.get(second)?.key === keyOf('c.md'))
    await settled()
    expect(texts()).toEqual(['first', 'second'])
    await typed(window, first, 'first, more', 3000)
    await typed(window, second, 'second, more', 4000)
    expect(texts()).toEqual(['first, more', 'second, more'])
  })

  // What is kept aside for the path holds the second tab's text beside a draft of no open tab
  it('stays kept under its path when the note there is renamed, offered a draft kept beside it', async () => {
    const { window, first, second, texts } = await offeredGone()
    await typed(window, second, 'of the second tab', 2000)
    await leaves(window, second)
    window.files.set('a.md', { text: 'third', version: 'v-third' })
    const third = await window.notes.open('a.md')
    await window.notes.discard(third)
    expect(window.notes.opened.get(third)?.draft?.text).toBe('before the crash')
    await typed(window, first, 'of the first tab', 3000)
    expect(window.space.get(`offer${goneKeyOf('a.md').slice(5)}`)).toMatchObject([{ text: 'before the crash' }, { text: 'of the second tab' }])
    await renamed(window, third)
    expect(texts()).toEqual(['before the crash', 'of the first tab', 'of the second tab'])
    const kept = [...window.space].filter(([key]) => key !== LIST).flatMap(([, value]) => value as { path: string, text: string }[])
    expect(kept.find(draft => draft.text === 'of the second tab')).toMatchObject({ path: 'a.md' })
  })

  it('goes while an offer of its tab is discarded, the one kept beside that one offered next', async () => {
    const window = started()
    const instance = await window.notes.open('a.md')
    await typed(window, instance, 'older', 1000)
    await window.notes.reload(instance)
    await typed(window, instance, 'newer', 2000)
    await window.notes.reload(instance)
    expect(window.notes.opened.get(instance)?.draft?.text).toBe('newer')
    window.files.delete('a.md')
    window.core.event('luoshu.changed', 'a.md')
    await window.notes.discard(instance)
    await settled()
    expect(window.notes.opened.get(instance)).toMatchObject({ gone: true, draft: { text: 'older' } })
    expect(textsKept(window.space)).toEqual(['older'])
  })

  it('goes with a Discard once no open tab holds it, as after a start', async () => {
    const { window } = await madeAgain()
    const next = await restarted(window)
    await next.notes.discard([...next.notes.opened.keys()][0]!)
    expect(textsKept(next.space)).toEqual([])
    expect(next.space.get(LIST)).toEqual([])
  })
})

describe('the draft of a note hetu moved or removed', () => {
  it('is kept under a key of its own, which a note opened anew at the path never writes or deletes', async () => {
    const { notes, files, core, space, views, clock } = started()
    const gone = await notes.open('a.md')
    views.type(gone, 'typed before it went')
    notes.changed(gone)
    files.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    await flush()
    expect(space.get(goneKeyOf('a.md'))).toMatchObject({ path: 'a.md', text: 'typed before it went' })
    expect(space.has(keyOf('a.md'))).toBe(false)
    files.set('a.md', { text: 'made again', version: 'v-made again' })
    const again = await notes.open('a.md')
    views.type(again, 'made again, saved')
    notes.changed(again)
    expect(await notes.save(again)).toBe('saved')
    clock.at = 2000
    views.type(gone, 'typed after it went')
    notes.changed(gone)
    await vi.advanceTimersByTimeAsync(1000)
    expect(space.get(goneKeyOf('a.md'))).toMatchObject({ text: 'typed after it went', at: 2000 })
    expect(space.has(keyOf('a.md'))).toBe(false)
  })

  it('is offered when the path opens again with no draft of its own, and stays its gone tab\'s once restored and saved', async () => {
    const { notes, files, core, space, views, told } = started()
    const gone = await notes.open('a.md')
    views.type(gone, 'typed before it went')
    notes.changed(gone)
    files.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    await flush()
    files.set('a.md', { text: 'made again', version: 'v-made again' })
    const again = await notes.open('a.md')
    expect(told).toContainEqual({ kind: 'draft', instance: again, path: 'a.md', at: 1000, changedSince: true })
    notes.restore(again)
    expect(views.texts.get(again)).toBe('typed before it went')
    expect(await notes.save(again)).toBe('saved')
    expect(files.get('a.md')?.text).toBe('typed before it went')
    expect(space.get(goneKeyOf('a.md'))).toMatchObject({ text: 'typed before it went' })
  })

  it('stays when a save on its way lands after the note went, and the save answers gone', async () => {
    const { notes, files, core, space, views } = started()
    let release = () => {}
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    const write = core.answers['luoshu.write']
    core.answers['luoshu.write'] = async (args, sent) => {
      const written = await write(args, sent)
      await gate
      return written
    }
    const instance = await notes.open('a.md')
    views.type(instance, 'mine')
    notes.changed(instance)
    const saving = notes.save(instance)
    await flush()
    files.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    await flush()
    release()
    expect(await saving).toBe('gone')
    expect(space.get(goneKeyOf('a.md'))).toMatchObject({ text: 'mine' })
  })

  it('takes no note over once it went', async () => {
    const { notes, files, core, locked, views } = started()
    const instance = await notes.open('a.md')
    locked.add('a.md')
    views.type(instance, 'mine')
    notes.changed(instance)
    expect(await notes.save(instance)).toBe('locked')
    files.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    await flush()
    expect(await notes.takeOver(instance)).toBe(null)
    expect(core.calls('lock.clear')).toEqual([])
  })

  it('says the text could not be kept, not that it was, when the draft is refused', async () => {
    const { notes, files, core, told, views } = started()
    core.answers['storage.set'] = () => ({ ok: false, refusal: { code: 'unavailable' } })
    const instance = await notes.open('a.md')
    views.type(instance, 'mine')
    notes.changed(instance)
    files.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    await flush()
    expect(told.at(-1)).toEqual({ kind: 'refused', instance, path: 'a.md', code: 'unavailable' })
    expect(told).not.toContainEqual(expect.objectContaining({ kind: 'gone', kept: true }))
  })
})

// A move's new end names the end it left. hetu publishes the end it left first, whose read answers not-found
describe('a note hetu moved, its new end naming where it came from', () => {
  // The new keys take a digest, which no fake timer runs
  const until = (check: () => void) => vi.waitFor(check, { interval: 1 })
  function moved(files: Map<string, { text: string, version: string }>, from: string, to: string) {
    files.set(to, files.get(from)!)
    files.delete(from)
  }

  it('moves a dirty tab to the new path with its draft, its title and its saves', async () => {
    const { notes, files, core, told, space, views } = started()
    const instance = await notes.open('a.md')
    views.type(instance, 'mine, unsaved')
    notes.changed(instance)
    await vi.advanceTimersByTimeAsync(1000)
    expect(space.get(keyOf('a.md'))).toMatchObject({ path: 'a.md', text: 'mine, unsaved' })
    moved(files, 'a.md', 'b.md')
    core.event('luoshu.changed', 'a.md')
    core.event('luoshu.changed', 'b.md', { from: 'a.md' })
    await flush()
    expect(told).toEqual([])
    expect(notes.opened.get(instance)).toMatchObject({ path: 'b.md', gone: false, dirty: true })
    expect(views.paths.get(instance)).toBe('b.md')
    await until(() => expect(space.has(keyOf('b.md'))).toBe(true))
    expect(space.get(keyOf('b.md'))).toEqual({ path: 'b.md', base: 'v-note a', text: 'mine, unsaved', at: 1000, edits: [] })
    expect(space.has(keyOf('a.md'))).toBe(false)
    expect(space.has(goneKeyOf('a.md'))).toBe(false)
    // The old path is no longer the tab's: opening it reads anew and the new one is the same tab
    expect(await notes.open('b.md')).toBe(instance)
    expect(await notes.save(instance)).toBe('saved')
    expect(core.calls('luoshu.write').map(call => (call.args as { path: string }).path)).toEqual(['b.md'])
    expect(files.get('b.md')?.text).toBe('mine, unsaved')
    expect(files.has('a.md')).toBe(false)
    expect(space.has(keyOf('b.md'))).toBe(false)
  })

  it('follows a move whose new end comes first', async () => {
    const { notes, files, core, told, views } = started()
    const instance = await notes.open('a.md')
    views.type(instance, 'mine')
    notes.changed(instance)
    moved(files, 'a.md', 'b.md')
    core.event('luoshu.changed', 'b.md', { from: 'a.md' })
    core.event('luoshu.changed', 'a.md')
    await flush()
    expect(told).toEqual([])
    expect(notes.opened.get(instance)).toMatchObject({ path: 'b.md', gone: false })
    expect(core.calls('luoshu.read').map(call => (call.args as { path: string }).path)).toEqual(['a.md'])
  })

  it('brings a tab already marked gone back to live at the new path, its kept draft with it', async () => {
    const { notes, files, core, told, space, views } = started()
    const instance = await notes.open('a.md')
    views.type(instance, 'mine')
    notes.changed(instance)
    moved(files, 'a.md', 'b.md')
    core.event('luoshu.changed', 'a.md')
    await flush()
    expect(told).toEqual([{ kind: 'gone', instance, path: 'a.md', kept: true }])
    core.event('luoshu.changed', 'b.md', { from: 'a.md' })
    await flush()
    expect(notes.opened.get(instance)).toMatchObject({ path: 'b.md', gone: false })
    expect(views.paths.get(instance)).toBe('b.md')
    await until(() => expect(space.get(keyOf('b.md'))).toMatchObject({ path: 'b.md', text: 'mine' }))
    expect(space.has(goneKeyOf('a.md'))).toBe(false)
    expect(await notes.save(instance)).toBe('saved')
    expect(files.get('b.md')?.text).toBe('mine')
  })

  it('offers the draft at the new path after a quit', async () => {
    const first = started()
    const instance = await first.notes.open('a.md')
    first.views.type(instance, 'typed before the quit')
    first.notes.changed(instance)
    moved(first.files, 'a.md', 'b.md')
    first.core.event('luoshu.changed', 'a.md')
    first.core.event('luoshu.changed', 'b.md', { from: 'a.md' })
    await flush()
    await first.notes.keepAll()
    // A new window on the same storage space and notes
    const second = started({})
    for (const [key, value] of first.space) second.space.set(key, value)
    second.files.set('b.md', first.files.get('b.md')!)
    const again = await second.notes.open('b.md')
    expect(second.told).toEqual([{ kind: 'draft', instance: again, path: 'b.md', at: 1000, changedSince: false }])
    second.notes.restore(again)
    expect(second.views.texts.get(again)).toBe('typed before the quit')
  })

  it('leaves its lock answer behind, so Take over clears nothing at either path', async () => {
    const { notes, files, core, locked, views } = started()
    const instance = await notes.open('a.md')
    locked.add('a.md')
    views.type(instance, 'mine')
    notes.changed(instance)
    expect(await notes.save(instance)).toBe('locked')
    moved(files, 'a.md', 'b.md')
    core.event('luoshu.changed', 'a.md')
    core.event('luoshu.changed', 'b.md', { from: 'a.md' })
    await flush()
    expect(await notes.takeOver(instance)).toBe(null)
    expect(core.calls('lock.clear')).toEqual([])
  })

  it('moves an offered draft with the tab', async () => {
    const { notes, files, core, space, told } = started()
    space.set(keyOf('a.md'), { path: 'a.md', base: 'v-note a', text: 'kept earlier', at: 500, edits: [] })
    const instance = await notes.open('a.md')
    expect(told).toEqual([{ kind: 'draft', instance, path: 'a.md', at: 500, changedSince: false }])
    moved(files, 'a.md', 'b.md')
    core.event('luoshu.changed', 'a.md')
    core.event('luoshu.changed', 'b.md', { from: 'a.md' })
    await until(() => expect(space.get(keyOf('b.md'))).toMatchObject({ path: 'b.md', text: 'kept earlier' }))
    expect(space.has(keyOf('a.md'))).toBe(false)
    await notes.discard(instance)
    expect(space.has(keyOf('b.md'))).toBe(false)
  })

  it('takes a link for a note no tab holds as a change at the new path', async () => {
    const { notes, files, core, told } = started({ 'a.md': 'note a', 'c.md': 'note c' })
    const instance = await notes.open('c.md')
    moved(files, 'a.md', 'b.md')
    core.event('luoshu.changed', 'a.md')
    core.event('luoshu.changed', 'b.md', { from: 'a.md' })
    await flush()
    expect(told).toEqual([])
    expect(notes.opened.get(instance)).toMatchObject({ path: 'c.md', gone: false })
  })
})

// Moves that race a read, follow one another, cross a recreated note or lose an event
describe('a moved note\'s tab against what races it', () => {
  const until = (check: () => void) => vi.waitFor(check, { interval: 1 })
  function moved(files: Map<string, { text: string, version: string }>, from: string, to: string) {
    files.set(to, files.get(from)!)
    files.delete(from)
  }
  // The keys holding a draft, by the path each is for
  const kept = (space: Map<string, unknown>, ...paths: string[]) => paths.flatMap(path => [
    ...space.has(keyOf(path)) ? [`${path} draft`] : [], ...space.has(goneKeyOf(path)) ? [`${path} gone`] : [],
  ])

  it('ends live at the new path when a read of the end it left answered not-found before the move\'s events', async () => {
    const { notes, files, core, space, views, told } = started()
    const instance = await notes.open('a.md')
    views.type(instance, 'mine')
    notes.changed(instance)
    let release = () => {}
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    // The read that brings the tab back answers last, after the draft under the gone key landed
    let revived = () => {}
    const reviving = new Promise<void>(resolve => {
      revived = resolve
    })
    const read = core.answers['luoshu.read']
    core.answers['luoshu.read'] = async (args, sent) => {
      await ((args as { path: string }).path === 'b.md' ? reviving : gate)
      return read(args, sent)
    }
    // The draft going under the gone key waits, as its reply comes after the move's events on the window's way
    let stored = () => {}
    const storing = new Promise<void>(resolve => {
      stored = resolve
    })
    const set = core.answers['storage.set']
    core.answers['storage.set'] = async (args, sent) => {
      const answer = set(args, sent)
      await storing
      return answer
    }
    // The echo of an earlier save, its read on its way while the move renames the note
    core.event('luoshu.changed', 'a.md')
    await flush()
    moved(files, 'a.md', 'b.md')
    release()
    // Its not-found lands before the move's events, and the tab starts going gone
    await vi.waitFor(() => expect(notes.opened.get(instance)?.gone).toBe(true), { interval: 1 })
    core.event('luoshu.changed', 'a.md')
    core.event('luoshu.changed', 'b.md', { from: 'a.md' })
    stored()
    await flush()
    revived()
    await until(() => expect(notes.opened.get(instance)).toMatchObject({ path: 'b.md', gone: false }))
    await until(() => expect(kept(space, 'a.md', 'b.md')).toEqual(['b.md draft']))
    expect(space.get(keyOf('b.md'))).toMatchObject({ path: 'b.md', text: 'mine' })
    // Never told gone, since the tab was live again before the gone notice went out
    expect(told).toEqual([])
    expect(await notes.save(instance)).toBe('saved')
    expect(files.get('b.md')?.text).toBe('mine')
  })

  it('takes into the tab no text read at the path it left before the move, a note made there since included', async () => {
    const { notes, files, core, views } = started()
    const instance = await notes.open('a.md')
    let release = () => {}
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    const read = core.answers['luoshu.read']
    core.answers['luoshu.read'] = async (args, sent) => {
      await gate
      return read(args, sent)
    }
    core.event('luoshu.changed', 'a.md')
    moved(files, 'a.md', 'b.md')
    files.set('a.md', { text: 'another note', version: 'v-another note' })
    core.event('luoshu.changed', 'a.md')
    core.event('luoshu.changed', 'b.md', { from: 'a.md' })
    release()
    await flush()
    await vi.advanceTimersByTimeAsync(10)
    expect(notes.opened.get(instance)).toMatchObject({ path: 'b.md', version: 'v-note a', gone: false })
    expect(views.texts.get(instance)).toBe('note a')
    expect(views.replaced).toEqual([])
  })

  it('leaves a gone tab gone when the note moved is another one made at its path since', async () => {
    const { notes, files, core, space, views } = started({ 'x.md': 'old x' })
    const old = await notes.open('x.md')
    views.type(old, 'typed in the old one')
    notes.changed(old)
    files.delete('x.md')
    core.event('luoshu.changed', 'x.md')
    await flush()
    await until(() => expect(space.get(goneKeyOf('x.md'))).toMatchObject({ text: 'typed in the old one' }))
    files.set('x.md', { text: 'new x', version: 'v-new x' })
    core.event('luoshu.changed', 'x.md')
    moved(files, 'x.md', 'y.md')
    core.event('luoshu.changed', 'x.md')
    core.event('luoshu.changed', 'y.md', { from: 'x.md' })
    await flush()
    await vi.advanceTimersByTimeAsync(10)
    expect(notes.opened.get(old)).toMatchObject({ path: 'x.md', gone: true })
    expect(views.paths.get(old)).toBe('x.md')
    expect(kept(space, 'x.md', 'y.md')).toEqual(['x.md gone'])
  })

  it('moves a draft offered from the gone key of the path it left, so the new path offers it after a quit', async () => {
    const first = started()
    first.space.set(goneKeyOf('a.md'), { path: 'a.md', base: 'v-note a', text: 'from a tab that went', at: 500, edits: [] })
    const instance = await first.notes.open('a.md')
    expect(first.told).toEqual([{ kind: 'draft', instance, path: 'a.md', at: 500, changedSince: false }])
    moved(first.files, 'a.md', 'b.md')
    first.core.event('luoshu.changed', 'a.md')
    first.core.event('luoshu.changed', 'b.md', { from: 'a.md' })
    await first.notes.keepAll()
    await until(() => expect(kept(first.space, 'a.md', 'b.md')).toEqual(['b.md gone']))
    const second = started({})
    for (const [key, value] of first.space) second.space.set(key, value)
    second.files.set('b.md', first.files.get('b.md')!)
    const again = await second.notes.open('b.md')
    expect(second.told).toEqual([{ kind: 'draft', instance: again, path: 'b.md', at: 500, changedSince: false }])
  })

  it.each([
    ['a to b and back to a', ['b.md', 'a.md'], 'a.md'],
    ['a to b then c', ['b.md', 'c.md'], 'c.md'],
  ])('keeps one draft at the last path for two moves in a row, %s', async (_name, steps, last) => {
    const { notes, files, core, space, views } = started()
    const instance = await notes.open('a.md')
    views.type(instance, 'mine')
    notes.changed(instance)
    await vi.advanceTimersByTimeAsync(1000)
    let at = 'a.md'
    for (const to of steps) {
      moved(files, at, to)
      core.event('luoshu.changed', at)
      core.event('luoshu.changed', to, { from: at })
      at = to
    }
    // The draft's timer falls due between the moves and their new keys
    views.type(instance, 'mine, typed on')
    notes.changed(instance)
    await vi.advanceTimersByTimeAsync(1000)
    await notes.keepAll()
    expect(notes.opened.get(instance)).toMatchObject({ path: last, gone: false })
    expect(kept(space, 'a.md', 'b.md', 'c.md')).toEqual([`${last} draft`])
    expect(space.get(keyOf(last))).toMatchObject({ path: last, text: 'mine, typed on' })
  })

  it('keeps under the new path\'s key what a quit right after the move keeps', async () => {
    const { notes, files, core, space, views } = started()
    const instance = await notes.open('a.md')
    views.type(instance, 'typed before the quit')
    notes.changed(instance)
    moved(files, 'a.md', 'b.md')
    core.event('luoshu.changed', 'a.md')
    core.event('luoshu.changed', 'b.md', { from: 'a.md' })
    // No turn of the loop between the move and the quit, so the new keys are still on their way
    await notes.keepAll()
    expect(kept(space, 'a.md', 'b.md')).toEqual(['b.md draft'])
    expect(space.get(keyOf('b.md'))).toMatchObject({ path: 'b.md', text: 'typed before the quit' })
  })

  it('takes the link as a change at the new path when another tab is open there, the moved tab going gone', async () => {
    const { notes, files, core, told, space, views } = started({ 'a.md': 'note a', 'b.md': 'note b' })
    const a = await notes.open('a.md')
    const b = await notes.open('b.md')
    views.type(a, 'mine')
    notes.changed(a)
    files.set('b.md', files.get('a.md')!)
    files.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    core.event('luoshu.changed', 'b.md', { from: 'a.md' })
    await until(() => expect(told).toContainEqual({ kind: 'gone', instance: a, path: 'a.md', kept: true }))
    expect(notes.opened.get(b)).toMatchObject({ path: 'b.md', gone: false })
    expect(views.texts.get(b)).toBe('note a')
    expect(space.get(goneKeyOf('a.md'))).toMatchObject({ path: 'a.md', text: 'mine' })
  })

  // The window fell past its credits and the new end's event was lost: the tab goes gone as before the link, its draft
  // under the gone key of the path it left
  it('marks the tab gone with its draft under the gone key when the new end\'s event was dropped', async () => {
    const { notes, files, core, told, space, views } = started()
    const instance = await notes.open('a.md')
    views.type(instance, 'mine')
    notes.changed(instance)
    moved(files, 'a.md', 'b.md')
    core.event('luoshu.changed', 'a.md')
    core.hears({ v: 1, kind: 'event', topic: 'events.dropped', topics: ['luoshu.changed'] })
    await until(() => expect(told).toEqual([{ kind: 'gone', instance, path: 'a.md', kept: true }]))
    expect(notes.opened.get(instance)).toMatchObject({ path: 'a.md', gone: true })
    expect(kept(space, 'a.md', 'b.md')).toEqual(['a.md gone'])
    expect(space.get(goneKeyOf('a.md'))).toMatchObject({ path: 'a.md', text: 'mine' })
  })
})

describe('a tab found gone and brought back by its move before its drafts were put aside', () => {
  const settled = hashesSettled()

  // 'older' on offer beside 'newer' typed since, the write of 'newer' for the gone tab still on its way at the move
  async function broughtBack() {
    const window = started()
    const { notes, views, clock, files, core, store } = window
    const instance = await notes.open('a.md')
    const type = async (text: string) => {
      views.type(instance, text)
      clock.at++
      notes.changed(instance)
      await notes.keepAll()
      await settled()
    }
    await type('older')
    await notes.reload(instance)
    await type('newer')
    const set = core.answers['storage.set']!
    const gate = Promise.withResolvers<void>()
    core.answers['storage.set'] = async (args, sent) => {
      await gate.promise
      return set(args, sent)
    }
    const file = files.get('a.md')!
    files.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    await vi.waitFor(() => expect(notes.opened.get(instance)?.gone).toBe(true), { interval: 1 })
    files.set('b.md', file)
    core.event('luoshu.changed', 'a.md')
    core.event('luoshu.changed', 'b.md', { from: 'a.md' })
    await flush()
    expect(notes.opened.get(instance)).toMatchObject({ path: 'b.md', gone: false })
    gate.resolve()
    await settled()
    expect(store.snapshot().notices.get(instance)).toMatchObject({ kind: 'draft', path: 'b.md' })
    return { ...window, instance }
  }

  it('has the older draft at the new path, and nothing listed at the old one', async () => {
    const { space } = await broughtBack()
    expect(space.get(keyOf('b.md'))).toMatchObject({ path: 'b.md', text: 'newer' })
    expect(space.get(offerKeyOf('b.md'))).toEqual([expect.objectContaining({ path: 'b.md', text: 'older' })])
    expect(space.get(LIST)).toEqual(['b.md'])
  })

  it.each(['restore', 'discard'] as const)('offers it once more to nobody after %s', async what => {
    const window = await broughtBack()
    const { notes, space, instance } = window
    await notes[what](instance)
    await settled()
    expect(textsIn(space)).toEqual(what === 'restore' ? ['newer', 'older'] : ['newer'])
    const next = await restarted(window)
    await settled()
    expect([...next.notes.opened.values()].map(({ path, gone, draft }) => [path, gone, draft?.text])).toEqual([['b.md', false, what === 'restore' ? 'older' : 'newer']])
  })
})

// A draft as storage holds it, made on the text the fake luoshu gives the note
const stored = (path: string, text: string, at = 500) => ({ path, base: `v-note ${path[0]}`, text, at, edits: [] })

describe('the list of the paths holding drafts', () => {
  const until = (check: () => void) => vi.waitFor(check, { interval: 1 })
  // The storage changes in the order they were asked, each as what it did to which key
  const changes = (core: ReturnType<typeof started>['core']) => core.sent
    .filter(sent => sent.action === 'storage.set' || sent.action === 'storage.delete')
    .map(sent => `${sent.action === 'storage.set' ? 'set' : 'delete'} ${(sent.args as { key: string }).key}`)
  // Refuses the call for one key while on
  function refusing(core: ReturnType<typeof started>['core'], action: string, key: string, code: string) {
    const answer = core.answers[action]!
    core.answers[action] = (args, sent) => ((args as { key: string }).key === key ? { ok: false, refusal: { code } } : answer(args, sent))
    return () => {
      core.answers[action] = answer
    }
  }

  it('takes a path before its draft is written and lets it go after its draft is deleted', async () => {
    const { notes, core, space, views } = started()
    const instance = await notes.open('a.md')
    views.type(instance, 'typed')
    notes.changed(instance)
    await vi.advanceTimersByTimeAsync(1000)
    expect(changes(core)).toEqual([`set ${LIST}`, `set ${keyOf('a.md')}`])
    expect(space.get(LIST)).toEqual(['a.md'])
    expect(await notes.save(instance)).toBe('saved')
    expect(changes(core).slice(2)).toEqual([`delete ${keyOf('a.md')}`, `set ${LIST}`])
    expect(space.get(LIST)).toEqual([])
  })

  it('keeps the path while the gone key of it still holds a draft', async () => {
    const { notes, space, views } = started()
    space.set(LIST, ['a.md'])
    space.set(keyOf('a.md'), stored('a.md', 'its own'))
    space.set(goneKeyOf('a.md'), stored('a.md', 'from a tab that went'))
    const instance = await notes.open('a.md')
    await notes.discard(instance)
    expect(space.has(keyOf('a.md'))).toBe(false)
    expect(space.get(LIST)).toEqual(['a.md'])
    views.type(instance, 'typed')
    notes.changed(instance)
    await notes.save(instance)
    expect(space.get(LIST)).toEqual(['a.md'])
  })

  it('is written one write after another, so two notes kept at once are both in it', async () => {
    const { notes, core, space, views } = started({ 'a.md': 'a', 'b.md': 'b' })
    const gates: (() => void)[] = []
    const set = core.answers['storage.set']!
    core.answers['storage.set'] = async (args, sent) => {
      if ((args as { key: string }).key === LIST) await new Promise<void>(resolve => gates.push(resolve))
      return set(args, sent)
    }
    for (const path of ['a.md', 'b.md']) {
      const instance = await notes.open(path)
      views.type(instance, `${path} typed`)
      notes.changed(instance)
    }
    await vi.advanceTimersByTimeAsync(1000)
    expect(gates).toHaveLength(1)
    gates[0]!()
    await flush()
    expect(gates).toHaveLength(2)
    gates[1]!()
    await flush()
    expect(space.get(LIST)).toEqual(['a.md', 'b.md'])
    expect(space.has(keyOf('a.md')) && space.has(keyOf('b.md'))).toBe(true)
  })

  it('is never written over when it could not be read, the draft still kept', async () => {
    const { notes, core, space, views } = started()
    space.set(LIST, ['z.md'])
    const allow = refusing(core, 'storage.get', LIST, 'failed')
    const instance = await notes.open('a.md')
    views.type(instance, 'typed')
    notes.changed(instance)
    await vi.advanceTimersByTimeAsync(1000)
    expect(space.get(keyOf('a.md'))).toMatchObject({ text: 'typed' })
    expect(space.get(LIST)).toEqual(['z.md'])
    // Read once it can be, it takes the path beside what it held
    allow()
    notes.changed(instance)
    await vi.advanceTimersByTimeAsync(1000)
    expect(space.get(LIST)).toEqual(['z.md', 'a.md'])
  })

  it('keeps the draft and says nothing when the list itself is refused, and asks again at the next keep', async () => {
    const { notes, core, space, views, told } = started()
    const allow = refusing(core, 'storage.set', LIST, 'failed')
    const instance = await notes.open('a.md')
    views.type(instance, 'typed')
    notes.changed(instance)
    await vi.advanceTimersByTimeAsync(1000)
    expect(space.get(keyOf('a.md'))).toMatchObject({ text: 'typed' })
    expect(space.has(LIST)).toBe(false)
    expect(told).toEqual([])
    allow()
    notes.changed(instance)
    await vi.advanceTimersByTimeAsync(1000)
    expect(space.get(LIST)).toEqual(['a.md'])
  })

  it('is written only when what it holds changes, once for every note a quit keeps', async () => {
    const { notes, core, space, views } = started({ 'a.md': 'a', 'b.md': 'b' })
    for (const path of ['a.md', 'b.md']) {
      const instance = await notes.open(path)
      views.type(instance, `${path} typed`)
      notes.changed(instance)
    }
    core.answers['luoshu.write'] = () => new Promise(() => {})
    core.event('core.quitting')
    await flush()
    expect(space.get(LIST)).toEqual(['a.md', 'b.md'])
    expect(changes(core)).toEqual([`set ${LIST}`, `set ${keyOf('a.md')}`, `set ${keyOf('b.md')}`])
    core.event('core.quitting')
    await flush()
    expect(changes(core).filter(change => change === `set ${LIST}`)).toHaveLength(1)
  })

  it('takes every dirty path in one write at a quit, then the drafts are sent side by side', async () => {
    const paths = ['a.md', 'b.md', 'c.md', 'd.md']
    const { notes, core, views } = started(Object.fromEntries(paths.map(path => [path, path])))
    const gates: (() => void)[] = []
    const set = core.answers['storage.set']!
    core.answers['storage.set'] = async (args, sent) => {
      if ((args as { key: string }).key !== LIST) await new Promise<void>(resolve => gates.push(resolve))
      return set(args, sent)
    }
    for (const path of paths) {
      const instance = await notes.open(path)
      views.type(instance, `${path} typed`)
      notes.changed(instance)
    }
    core.event('core.quitting')
    await flush()
    // Every draft is on its way before the first one is answered
    expect(gates).toHaveLength(4)
    expect(changes(core)).toEqual([`set ${LIST}`, ...paths.map(path => `set ${keyOf(path)}`)])
    for (const gate of gates) gate()
    await flush()
  })

  it('never loses a path to a save in one tab while another tab on it keeps a draft, whichever comes first', async () => {
    for (let ticks = 0; ticks < 40; ticks++) {
      const { notes, files, core, space, views } = started()
      const gone = await notes.open('a.md')
      views.type(gone, 'typed before it went')
      notes.changed(gone)
      files.delete('a.md')
      core.event('luoshu.changed', 'a.md')
      await flush()
      files.set('a.md', { text: 'made again', version: 'v-made again' })
      const again = await notes.open('a.md')
      views.type(again, 'made again, typed')
      notes.changed(again)
      await vi.advanceTimersByTimeAsync(1000)
      // The path is listed for the other tab alone as the gone tab keeps its text
      space.delete(goneKeyOf('a.md'))
      const saved = notes.save(again)
      // The save's turn ends at one of these ticks, or digests later
      for (let tick = 0; tick < ticks; tick++) await (tick % 4 === 3 ? new Promise(resolve => setImmediate(resolve)) : Promise.resolve())
      const kept = notes.save(gone)
      await Promise.all([saved, kept])
      expect(space.has(goneKeyOf('a.md')), `after ${ticks}`).toBe(true)
      expect(space.get(LIST), `after ${ticks}`).toEqual(['a.md'])
    }
  })

  it('takes a draft kept before there was a list, once its note opens and offers it', async () => {
    const { notes, space, told } = started()
    space.set(keyOf('a.md'), stored('a.md', 'kept before'))
    const instance = await notes.open('a.md')
    expect(told).toEqual([{ kind: 'draft', instance, path: 'a.md', at: 500, changedSince: false }])
    await flush()
    expect(space.get(LIST)).toEqual(['a.md'])
  })

  it('lets a path go with a discarded draft', async () => {
    const { notes, space } = started()
    space.set(LIST, ['a.md'])
    space.set(keyOf('a.md'), stored('a.md', 'kept'))
    const instance = await notes.open('a.md')
    await notes.discard(instance)
    expect([...space.entries()]).toEqual([[LIST, []]])
  })

  it('offers the draft of a tab that went once its own is discarded, never the text the tab itself kept', async () => {
    const { notes, space, views, told } = started()
    space.set(keyOf('a.md'), stored('a.md', 'its own'))
    space.set(goneKeyOf('a.md'), stored('a.md', 'from a tab that went', 400))
    const instance = await notes.open('a.md')
    await notes.discard(instance)
    expect(told.at(-1)).toEqual({ kind: 'draft', instance, path: 'a.md', at: 400, changedSince: false, another: true })
    views.type(instance, 'typed')
    notes.changed(instance)
    await vi.advanceTimersByTimeAsync(1000)
    await notes.discard(instance)
    expect(told.filter(notice => notice.kind === 'draft')).toHaveLength(2)
    expect(space.has(goneKeyOf('a.md'))).toBe(false)
    expect(space.get(keyOf('a.md'))).toMatchObject({ text: 'typed' })
    expect(space.get(LIST)).toEqual(['a.md'])
  })

  it('follows a note hetu moved, holding its new path before the draft is there', async () => {
    const { notes, files, core, space, views } = started()
    const instance = await notes.open('a.md')
    views.type(instance, 'typed')
    notes.changed(instance)
    await vi.advanceTimersByTimeAsync(1000)
    files.set('b.md', files.get('a.md')!)
    files.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    core.event('luoshu.changed', 'b.md', { from: 'a.md' })
    await until(() => expect(space.get(LIST)).toEqual(['b.md']))
    const asked = core.calls('storage.set').map(call => call.args as { key: string, value: unknown })
    const listed = asked.findIndex(set => set.key === LIST && (set.value as string[]).includes('b.md'))
    expect(listed).toBeGreaterThan(-1)
    expect(listed).toBeLessThan(asked.findIndex(set => set.key === keyOf('b.md')))
    expect(await notes.save(instance)).toBe('saved')
    expect(space.get(LIST)).toEqual([])
  })

  it('keeps the path of a note that went, its draft under the gone key alone', async () => {
    const { notes, files, core, space, views } = started()
    const instance = await notes.open('a.md')
    views.type(instance, 'typed')
    notes.changed(instance)
    await vi.advanceTimersByTimeAsync(1000)
    expect(space.has(keyOf('a.md'))).toBe(true)
    files.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    await flush()
    expect([...space.keys()].sort()).toEqual([goneKeyOf('a.md'), LIST].sort())
    expect(space.get(LIST)).toEqual(['a.md'])
  })
})

describe('the notes holding drafts at a start', () => {
  const until = (check: () => void) => vi.waitFor(check, { interval: 1 })
  // A window with these drafts kept and listed, each under its own key unless it names the gone one
  function startedWith(files: Record<string, string>, drafts: { path: string, text: string, at?: number, gone?: boolean }[], links: Record<string, string> = {}) {
    const window = started(files, links)
    for (const { path, text, at, gone } of drafts) window.space.set(gone === true ? goneKeyOf(path) : keyOf(path), stored(path, text, at))
    window.space.set(LIST, [...new Set(drafts.map(draft => draft.path))])
    const shown: string[] = []
    return { ...window, shown, reopen: () => window.notes.openDrafts(instance => shown.push(instance)) }
  }
  const at = (notes: Notes, path: string) => [...notes.opened.values()].filter(note => note.path === path)

  it('open each with its draft offered, the one kept last handed over to be shown', async () => {
    const { notes, told, shown, reopen, space } = startedWith({ 'a.md': 'note a', 'b.md': 'note b', 'c.md': 'note c' }, [
      { path: 'b.md', text: 'draft b', at: 900 }, { path: 'a.md', text: 'draft a', at: 100 },
    ])
    await reopen()
    const [b] = at(notes, 'b.md')
    const [a] = at(notes, 'a.md')
    // The two open side by side, so either may be told first
    expect(told).toHaveLength(2)
    expect(told).toEqual(expect.arrayContaining([
      { kind: 'draft', instance: b!.instance, path: 'b.md', at: 900, changedSince: false },
      { kind: 'draft', instance: a!.instance, path: 'a.md', at: 100, changedSince: false },
    ]))
    expect(shown).toEqual([b!.instance])
    expect(notes.opened.size).toBe(2)
    expect(space.get(LIST)).toEqual(['b.md', 'a.md'])
  })

  // A window with a note for each path, its draft newer the later it is named, whose reads wait until released
  function held(...paths: string[]) {
    const window = startedWith(Object.fromEntries(paths.map(path => [path, `note ${path[0]}`])), paths.map((path, n) => ({ path, text: 'kept', at: n + 1 })))
    const waiting = new Map<string, () => void>()
    let under = 0
    let most = 0
    const read = window.core.answers['luoshu.read']!
    window.core.answers['luoshu.read'] = async (args, sent) => {
      most = Math.max(most, ++under)
      await new Promise<void>(resolve => waiting.set((args as { path: string }).path, resolve))
      under--
      return read(args, sent)
    }
    const release = (path: string) => until(() => {
      expect(waiting.has(path)).toBe(true)
      waiting.get(path)!()
    })
    const opened = () => [...window.notes.opened.values()].map(note => note.path).sort()
    const shownPath = () => window.shown.map(instance => window.notes.opened.get(instance)!.path)
    return { ...window, waiting, release, opened, shownPath, most: () => most }
  }

  it('open up to four at once', async () => {
    const paths = ['a.md', 'b.md', 'c.md', 'd.md', 'e.md', 'f.md', 'g.md']
    const { reopen, waiting, release, opened, most } = held(...paths)
    const done = reopen()
    await until(() => expect(waiting.size).toBe(4))
    await vi.advanceTimersByTimeAsync(10)
    expect(waiting.size).toBe(4)
    for (const path of [...paths].reverse()) await release(path)
    await done
    expect(opened()).toEqual(paths)
    expect(most()).toBe(4)
  })

  it('hold none back behind a read that is slow, the one kept last shown at once', async () => {
    const { reopen, release, opened, shownPath } = held('a.md', 'b.md', 'c.md', 'd.md', 'e.md', 'f.md')
    const done = reopen()
    for (const path of ['f.md', 'e.md', 'd.md', 'b.md', 'a.md']) await release(path)
    await until(() => expect(opened()).toEqual(['a.md', 'b.md', 'd.md', 'e.md', 'f.md']))
    expect(shownPath()).toEqual(['f.md'])
    await release('c.md')
    await done
    expect(shownPath()).toEqual(['f.md'])
  })

  it('show the one kept last even when its read is the slow one', async () => {
    const { reopen, release, opened, shownPath } = held('a.md', 'b.md', 'c.md')
    const done = reopen()
    await release('a.md')
    await release('b.md')
    await until(() => expect(opened()).toEqual(['a.md', 'b.md']))
    expect(shownPath()).toEqual([])
    await release('c.md')
    await done
    expect(shownPath()).toEqual(['c.md'])
  })

  it('show the next one when the one kept last is refused, its retry waiting on no slow read', async () => {
    const { core, reopen, release, opened, shownPath } = held('a.md', 'b.md', 'c.md')
    const slow = core.answers['luoshu.read']!
    core.answers['luoshu.read'] = (args, sent) => ((args as { path: string }).path === 'c.md' ? { ok: false, refusal: { code: 'unavailable' } } : slow(args, sent))
    const done = reopen()
    await release('b.md')
    await until(() => expect(shownPath()).toEqual(['b.md']))
    core.answers['luoshu.read'] = slow
    core.event('core.security')
    await release('c.md')
    await until(() => expect(opened()).toEqual(['b.md', 'c.md']))
    await release('a.md')
    await done
    expect(opened()).toEqual(['a.md', 'b.md', 'c.md'])
  })

  it('show nothing for a listed path with no draft, as a crash between the two leaves it, and let it go', async () => {
    const { notes, space, told, shown, reopen } = startedWith({ 'a.md': 'note a', 'b.md': 'note b' }, [{ path: 'b.md', text: 'draft b' }])
    space.set(LIST, ['a.md', 'gone.md', 'b.md'])
    await reopen()
    expect([...notes.opened.values()].map(note => note.path)).toEqual(['b.md'])
    expect(told).toHaveLength(1)
    expect(shown).toHaveLength(1)
    expect(space.get(LIST)).toEqual(['b.md'])
  })

  it.each([['a string', 'a.md'], ['an object', { 0: 'a.md', length: 1 }], ['null', null], ['a number', 7]])('take a list that is %s as nothing', async (_name, value) => {
    const { notes, space, reopen, told } = startedWith({ 'a.md': 'note a' }, [{ path: 'a.md', text: 'draft a' }])
    space.set(LIST, value)
    await reopen()
    expect(notes.opened.size).toBe(0)
    expect(told).toEqual([])
    // The next draft is listed as in a space that held no list
    await notes.open('a.md')
    await flush()
    expect(space.get(LIST)).toEqual(['a.md'])
  })

  it('drop a value that is no path and a path no action takes, and open a path listed twice once', async () => {
    const { notes, core, space, reopen } = startedWith({ 'a.md': 'note a' }, [{ path: 'a.md', text: 'draft a' }])
    const bad = ['../x.md', '/x.md', 'C:\\x.md', 'x\u0000.md', '.hetu/x.md', '', 'x'.repeat(513), '\ud800.md', 4, null, ['a.md']]
    for (const path of bad) if (typeof path === 'string') space.set(keyOf(path), stored(path, 'hostile'))
    space.set(LIST, [...bad, 'a.md', 'a.md'])
    await reopen()
    expect(core.calls('luoshu.read').map(call => (call.args as { path: string }).path)).toEqual(['a.md'])
    expect([...notes.opened.values()].map(note => note.path)).toEqual(['a.md'])
  })

  it('are capped so every key of their paths fits a space beside the other keys of the window, the ones listed last kept', async () => {
    const { notes, core, space } = started()
    space.set(LIST, Array.from({ length: 2000 }, (_, n) => `${n}.md`))
    // The page's clock a second on at each look, so no path's turn waits for room in the window's rate
    let now = 0
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => (now += 1000))
    onTestFinished(() => clock.mockRestore())
    await notes.openDrafts(() => {})
    const asked = new Set(core.calls('storage.get').map(call => (call.args as { key: string }).key))
    expect(asked.has(keyOf('1999.md'))).toBe(true)
    expect(asked.has(keyOf('0.md'))).toBe(false)
    // The list's own key is among them, settings and arrangement are not
    expect(asked.size + 2).toBeLessThanOrEqual(1024)
  })

  it.each([['its own key', false], ['the gone key', true]])('open one not found as a gone tab with the draft from %s offered', async (_name, gone) => {
    const { notes, core, views, told, space, shown, reopen } = startedWith({}, [{ path: 'a.md', text: 'typed before', gone }])
    await reopen()
    const [note] = at(notes, 'a.md')
    expect(note).toMatchObject({ gone: true, dirty: false })
    expect(views.paths.get(note!.instance)).toBe('a.md')
    expect(views.texts.get(note!.instance)).toBe('')
    expect(told).toEqual([{ kind: 'draft', instance: note!.instance, path: 'a.md', at: 500, changedSince: true, gone: true }])
    expect(shown).toEqual([note!.instance])
    notes.restore(note!.instance)
    expect(views.texts.get(note!.instance)).toBe('typed before')
    expect(await notes.save(note!.instance)).toBe('gone')
    expect(core.calls('luoshu.write')).toEqual([])
    expect(told.at(-1)).toEqual({ kind: 'gone', instance: note!.instance, path: 'a.md', kept: true })
    expect([...space.keys()].sort()).toEqual([goneKeyOf('a.md'), LIST].sort())
    expect(space.get(goneKeyOf('a.md'))).toMatchObject({ path: 'a.md', text: 'typed before' })
    expect(space.get(LIST)).toEqual(['a.md'])
  })

  it.each([['its own key', false], ['the gone key', true]])('delete the draft and the entry of a gone tab with Discard, kept under %s', async (_name, gone) => {
    const { notes, space, told, reopen } = startedWith({}, [{ path: 'a.md', text: 'typed before', gone }])
    await reopen()
    const [note] = at(notes, 'a.md')
    await notes.discard(note!.instance)
    expect([...space.entries()]).toEqual([[LIST, []]])
    // The tab stays with no file behind it, which the bar goes on saying
    expect(told.at(-1)).toEqual({ kind: 'gone', instance: note!.instance, path: 'a.md', kept: false })
  })

  it('offer both drafts of a note not found, the one its tab kept as it went first', async () => {
    const { notes, space, told, reopen } = startedWith({}, [{ path: 'a.md', text: 'own', at: 300 }, { path: 'a.md', text: 'as it went', at: 400, gone: true }])
    await reopen()
    const [note] = at(notes, 'a.md')
    expect(told).toMatchObject([{ kind: 'draft', at: 400, gone: true }])
    await notes.discard(note!.instance)
    expect(told).toHaveLength(2)
    expect(told[1]).toMatchObject({ kind: 'draft', at: 300, gone: true })
    expect(space.get(LIST)).toEqual(['a.md'])
    await notes.discard(note!.instance)
    expect([...space.entries()]).toEqual([[LIST, []]])
  })

  it('leave the draft of a note made again at the path alone while its gone tab is open', async () => {
    const { notes, files, space, views, reopen } = startedWith({}, [{ path: 'a.md', text: 'typed before' }])
    await reopen()
    const [gone] = at(notes, 'a.md')
    files.set('a.md', { text: 'made again', version: 'v-made again' })
    const again = await notes.open('a.md')
    expect(again).not.toBe(gone!.instance)
    views.type(again, 'made again, typed')
    notes.changed(again)
    await vi.advanceTimersByTimeAsync(1000)
    await notes.discard(gone!.instance)
    expect(space.get(keyOf('a.md'))).toMatchObject({ text: 'made again, typed' })
    expect(space.get(LIST)).toEqual(['a.md'])
  })

  it('never bring a gone tab without the note\'s text back at a move, and bring it back with the text restored', async () => {
    const { notes, files, core, reopen } = startedWith({}, [{ path: 'a.md', text: 'typed before' }])
    await reopen()
    const [gone] = at(notes, 'a.md')
    files.set('b.md', { text: 'note a', version: 'v-note a' })
    core.event('luoshu.changed', 'b.md', { from: 'a.md' })
    await vi.advanceTimersByTimeAsync(10)
    expect(notes.opened.get(gone!.instance)).toMatchObject({ path: 'a.md', gone: true })
    notes.restore(gone!.instance)
    core.event('luoshu.changed', 'b.md', { from: 'a.md' })
    await until(() => expect(notes.opened.get(gone!.instance)).toMatchObject({ path: 'b.md', gone: false }))
  })

  it('open a path that now resolves to another one as gone, with nothing opened at the other', async () => {
    const { notes, told, reopen } = startedWith({ 'b.md': 'note b' }, [{ path: 'a.md', text: 'typed before' }], { 'a.md': 'b.md' })
    await reopen()
    expect([...notes.opened.values()].map(note => [note.path, note.gone])).toEqual([['a.md', true]])
    expect(told).toMatchObject([{ kind: 'draft', path: 'a.md', gone: true }])
  })

  it('wait on any other refusal with nothing shown, tried once more on the next core.security', async () => {
    const { notes, core, space, told, shown, reopen } = startedWith({ 'a.md': 'note a', 'b.md': 'note b' }, [
      { path: 'a.md', text: 'draft a', at: 100 }, { path: 'b.md', text: 'draft b', at: 200 },
    ])
    const read = core.answers['luoshu.read']!
    core.answers['luoshu.read'] = (args, sent) => ((args as { path: string }).path === 'a.md' ? { ok: false, refusal: { code: 'switched-off' } } : read(args, sent))
    await reopen()
    expect([...notes.opened.values()].map(note => note.path)).toEqual(['b.md'])
    expect(told).toMatchObject([{ kind: 'draft', path: 'b.md' }])
    expect(space.get(LIST)).toEqual(['a.md', 'b.md'])
    core.event('core.security')
    await until(() => expect(core.calls('luoshu.read')).toHaveLength(3))
    await flush()
    expect(notes.opened.size).toBe(1)
    // Once more only, so it waits for the next start
    core.answers['luoshu.read'] = read
    core.event('core.security')
    await vi.advanceTimersByTimeAsync(10)
    expect(core.calls('luoshu.read')).toHaveLength(3)
    expect(space.get(LIST)).toEqual(['a.md', 'b.md'])
    expect(shown).toHaveLength(1)
  })

  it('open what was refused once the next core.security lets it be read', async () => {
    const { notes, core, told, shown, reopen } = startedWith({ 'a.md': 'note a' }, [{ path: 'a.md', text: 'draft a' }])
    const read = core.answers['luoshu.read']!
    core.answers['luoshu.read'] = () => ({ ok: false, refusal: { code: 'unavailable' } })
    await reopen()
    expect(told).toEqual([])
    expect(shown).toEqual([])
    core.answers['luoshu.read'] = read
    core.event('core.security')
    await until(() => expect(told).toMatchObject([{ kind: 'draft', path: 'a.md' }]))
    await until(() => expect(shown).toEqual([at(notes, 'a.md')[0]!.instance]))
  })

  // Refuses the read of the list until the answer it returns is put back
  function unlistable(core: ReturnType<typeof started>['core']) {
    const get = core.answers['storage.get']!
    core.answers['storage.get'] = (args, sent) => ((args as { key: string }).key === LIST ? { ok: false, refusal: { code: 'failed' } } : get(args, sent))
    return () => {
      core.answers['storage.get'] = get
    }
  }
  const listReads = (core: ReturnType<typeof started>['core']) => core.calls('storage.get').filter(call => (call.args as { key: string }).key === LIST)

  it('open once the next core.security lets a list refused at start be read', async () => {
    const { notes, core, told, shown, reopen } = startedWith({ 'a.md': 'note a', 'b.md': 'note b' }, [{ path: 'a.md', text: 'draft a', at: 900 }, { path: 'b.md', text: 'draft b' }])
    const allow = unlistable(core)
    const read = core.answers['luoshu.read']!
    core.answers['luoshu.read'] = (args, sent) => ((args as { path: string }).path === 'b.md' ? { ok: false, refusal: { code: 'switched-off' } } : read(args, sent))
    await reopen()
    expect(notes.opened.size).toBe(0)
    allow()
    core.event('core.security')
    await until(() => expect(told).toMatchObject([{ kind: 'draft', path: 'a.md' }]))
    await until(() => expect(shown).toEqual([at(notes, 'a.md')[0]!.instance]))
    // A path of that list refused in turn is asked once more, as at a start
    core.answers['luoshu.read'] = read
    core.event('core.security')
    await until(() => expect(told).toHaveLength(2))
    expect(at(notes, 'b.md')).toHaveLength(1)
  })

  it('say of a note opened by a late list that it came late, so it covers no view in front (EP-95.2)', async () => {
    const { notes, core } = startedWith({ 'a.md': 'note a' }, [{ path: 'a.md', text: 'draft a' }])
    const allow = unlistable(core)
    const heard: unknown[][] = []
    await notes.openDrafts((...said: unknown[]) => { heard.push(said) })
    allow()
    core.event('core.security')
    await until(() => expect(heard).toEqual([[at(notes, 'a.md')[0]!.instance, true]]))
  })

  it('say of a note opened at the start that it did not come late (EP-95.2)', async () => {
    const { notes } = startedWith({ 'a.md': 'note a' }, [{ path: 'a.md', text: 'draft a' }])
    const heard: unknown[][] = []
    await notes.openDrafts((...said) => { heard.push(said) })
    await until(() => expect(heard).toEqual([[at(notes, 'a.md')[0]!.instance, false]]))
  })

  it('ask for a list refused twice no further', async () => {
    const { notes, core, told, reopen, space } = startedWith({ 'a.md': 'note a' }, [{ path: 'a.md', text: 'draft a' }])
    const allow = unlistable(core)
    await reopen()
    core.event('core.security')
    await until(() => expect(listReads(core)).toHaveLength(2))
    await flush()
    allow()
    core.event('core.security')
    await flush()
    expect(listReads(core)).toHaveLength(2)
    expect(notes.opened.size).toBe(0)
    expect(told).toEqual([])
    expect(space.get(LIST)).toEqual(['a.md'])
  })

  it('offer once the draft of a note the human opened while the list was refused', async () => {
    const { notes, core, told, shown, reopen } = startedWith({ 'a.md': 'note a', 'b.md': 'note b' }, [{ path: 'a.md', text: 'draft a', at: 900 }, { path: 'b.md', text: 'draft b' }])
    const allow = unlistable(core)
    await reopen()
    const a = await notes.open('a.md')
    allow()
    core.event('core.security')
    await until(() => expect(at(notes, 'b.md')).toHaveLength(1))
    await until(() => expect(shown).toEqual([at(notes, 'b.md')[0]!.instance]))
    expect(at(notes, 'a.md').map(note => note.instance)).toEqual([a])
    expect(told.filter(notice => notice.path === 'a.md')).toHaveLength(1)
  })

  // Refuses every storage.get until the answer it returns is put back
  function unstorable(core: ReturnType<typeof started>['core']) {
    const get = core.answers['storage.get']!
    core.answers['storage.get'] = () => ({ ok: false, refusal: { code: 'failed' } })
    return () => {
      core.answers['storage.get'] = get
    }
  }
  const offersOf = (told: NoteNotice[], path: string) => told.filter(notice => notice.kind === 'draft' && notice.path === path)

  it('offer the draft of a note the human opened while nothing stored could be read', async () => {
    const { notes, core, told, shown, reopen } = startedWith({ 'a.md': 'note a', 'b.md': 'note b' }, [{ path: 'a.md', text: 'draft a', at: 900 }, { path: 'b.md', text: 'draft b' }])
    const allow = unstorable(core)
    await reopen()
    const a = await notes.open('a.md')
    expect(told).toEqual([])
    allow()
    core.event('core.security')
    await until(() => expect(offersOf(told, 'a.md')).toHaveLength(1))
    await until(() => expect(shown).toEqual([at(notes, 'b.md')[0]!.instance]))
    expect(offersOf(told, 'a.md')).toMatchObject([{ instance: a }])
    expect(offersOf(told, 'b.md')).toHaveLength(1)
  })

  it('offer it once when the late list comes while that hand open still reads the draft', async () => {
    const { notes, core, told, reopen } = startedWith({ 'a.md': 'note a', 'b.md': 'note b' }, [{ path: 'a.md', text: 'draft a', at: 900 }, { path: 'b.md', text: 'draft b' }])
    const allow = unlistable(core)
    await reopen()
    const get = core.answers['storage.get']!
    let release = () => {}
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    // Holds the hand open's read of the draft alone, not the late pass's
    let first = true
    core.answers['storage.get'] = async (args, sent) => {
      if ((args as { key: string }).key === keyOf('a.md') && first) {
        first = false
        await held
      }
      return get(args, sent)
    }
    const opening = notes.open('a.md')
    await flush()
    allow()
    core.event('core.security')
    // The late pass is at a.md, which the hand open holds
    await until(() => expect(core.calls('storage.get').filter(call => (call.args as { key: string }).key === keyOf('a.md')).length).toBeGreaterThan(1))
    await vi.advanceTimersByTimeAsync(10)
    release()
    await opening
    await until(() => expect(at(notes, 'b.md')).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(10)
    expect(offersOf(told, 'a.md')).toHaveLength(1)
  })

  it('offer nothing over text typed while nothing stored could be read, and offer once it is kept', async () => {
    const { notes, views, core, told, space, shown, reopen } = startedWith({ 'a.md': 'note a', 'b.md': 'note b' }, [{ path: 'a.md', text: 'draft a', at: 900 }, { path: 'b.md', text: 'draft b' }])
    const allow = unstorable(core)
    await reopen()
    const a = await notes.open('a.md')
    views.type(a, 'typed')
    notes.changed(a)
    await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS)
    allow()
    core.event('core.security')
    // b.md is shown once the late pass is past a.md, the newer of the two
    await until(() => expect(shown).toHaveLength(1))
    expect(offersOf(told, 'a.md')).toEqual([])
    expect(views.texts.get(a)).toBe('typed')
    notes.changed(a)
    await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS)
    await until(() => expect(offersOf(told, 'a.md')).toHaveLength(1))
    expect(space.get(keyOf('a.md'))).toMatchObject({ text: 'typed' })
  })

  it('keep an entry whose draft could not be read', async () => {
    const { notes, core, space, told, reopen } = startedWith({ 'a.md': 'note a' }, [{ path: 'a.md', text: 'draft a' }])
    const get = core.answers['storage.get']!
    core.answers['storage.get'] = (args, sent) =>
      ((args as { key: string }).key === keyOf('a.md') ? { ok: false, refusal: { code: 'tampered' } } : get(args, sent))
    await reopen()
    expect(notes.opened.size).toBe(0)
    expect(told).toEqual([])
    expect(space.get(LIST)).toEqual(['a.md'])
  })

  it('open once when the human opened one before its turn', async () => {
    const { notes, core, told, reopen } = startedWith({ 'a.md': 'note a', 'b.md': 'note b' }, [{ path: 'a.md', text: 'draft a' }, { path: 'b.md', text: 'draft b' }])
    const [b] = await Promise.all([notes.open('b.md'), reopen()])
    expect(at(notes, 'b.md').map(note => note.instance)).toEqual([b])
    expect(told.filter(notice => notice.path === 'b.md')).toHaveLength(1)
    expect(core.calls('luoshu.read')).toHaveLength(2)
    // Nor when it is asked again after they opened it
    await reopen()
    expect(notes.opened.size).toBe(2)
  })
})

describe('a draft offered and not answered', () => {
  const until = (check: () => void) => vi.waitFor(check, { interval: 1 })
  // A note open with a draft offered
  async function offered(draft = stored('a.md', 'offered')) {
    const window = started()
    window.space.set(LIST, ['a.md'])
    window.space.set(keyOf('a.md'), draft)
    const instance = await window.notes.open('a.md')
    const type = (text: string) => {
      window.views.type(instance, text)
      window.notes.changed(instance)
    }
    return { ...window, instance, type, kept: () => vi.advanceTimersByTimeAsync(1000) }
  }
  // The text of each draft the space holds, however deep
  const texts = (space: Map<string, unknown>) => [...space].filter(([key]) => key !== LIST)
    .flatMap(([, value]) => (Array.isArray(value) ? value : [value]) as { text: string }[]).map(draft => draft.text).sort()
  const only = (window: ReturnType<typeof started>) => [...window.notes.opened.values()][0]!

  it('is kept under a key of its own before the text typed is kept under the note\'s', async () => {
    const { core, space, type, kept } = await offered()
    type('typed')
    await kept()
    expect(space.get(keyOf('a.md'))).toMatchObject({ text: 'typed' })
    expect(space.get(offerKeyOf('a.md'))).toEqual([stored('a.md', 'offered')])
    expect(core.calls('storage.set').map(call => (call.args as { key: string }).key)).toEqual([offerKeyOf('a.md'), keyOf('a.md')])
    expect(space.get(LIST)).toEqual(['a.md'])
    // Once, however often the text is kept after
    type('typed on')
    await kept()
    expect(texts(space)).toEqual(['offered', 'typed on'])
  })

  it('leaves the text unkept and itself in place when it can\'t be kept aside, and says so', async () => {
    const { core, space, told, instance, type, kept } = await offered()
    const set = core.answers['storage.set']!
    core.answers['storage.set'] = (args, sent) =>
      ((args as { key: string }).key === offerKeyOf('a.md') ? { ok: false, refusal: { code: 'failed', reason: 'quota' } } : set(args, sent))
    type('typed')
    await kept()
    expect(texts(space)).toEqual(['offered'])
    expect(told.at(-1)).toEqual({ kind: 'refused', instance, path: 'a.md', code: 'failed', reason: 'quota' })
    core.answers['storage.set'] = set
    const get = core.answers['storage.get']!
    core.answers['storage.get'] = (args, sent) =>
      ((args as { key: string }).key === offerKeyOf('a.md') ? { ok: false, refusal: { code: 'tampered' } } : get(args, sent))
    type('typed on')
    await kept()
    expect(texts(space)).toEqual(['offered'])
    expect(told.at(-1)).toMatchObject({ kind: 'refused' })
  })

  it.each([['before', false], ['after', true]])('stays through a save made %s the text typed was kept, and through a restart until Restore', async (_name, wait) => {
    const window = await offered()
    window.type('typed and saved')
    if (wait) await window.kept()
    expect(await window.notes.save(window.instance)).toBe('saved')
    expect(texts(window.space)).toEqual(['offered'])
    expect(window.space.get(LIST)).toEqual(['a.md'])
    // Its notice again, since the save's own may have taken its place
    expect(window.told.at(-1)).toEqual({ kind: 'draft', instance: window.instance, path: 'a.md', at: 500, changedSince: true })
    const again = await restarted(window)
    expect(again.told).toMatchObject([{ kind: 'draft', path: 'a.md', at: 500 }])
    again.notes.restore(only(again).instance)
    expect(again.views.texts.get(only(again).instance)).toBe('offered')
    expect(await again.notes.save(only(again).instance)).toBe('saved')
    expect(again.files.get('a.md')?.text).toBe('offered')
    expect([...again.space.entries()]).toEqual([[LIST, []]])
  })

  it('goes with Discard after a save and after a restart', async () => {
    const window = await offered()
    window.type('typed and saved')
    await window.kept()
    await window.notes.save(window.instance)
    const again = await restarted(window)
    await again.notes.discard(only(again).instance)
    expect([...again.space.entries()]).toEqual([[LIST, []]])
    expect((await restarted(again)).notes.opened.size).toBe(0)
    await window.notes.discard(window.instance)
    expect([...window.space.entries()]).toEqual([[LIST, []]])
  })

  it.each(['restore', 'discard'] as const)('comes after the newer text at a start with both kept, once that one had its %s', async answer => {
    const window = await offered()
    window.clock.at = 900
    window.type('newer')
    await window.kept()
    const again = await restarted(window)
    const { instance } = only(again)
    expect(again.told).toMatchObject([{ kind: 'draft', at: 900 }])
    await again.notes[answer](instance)
    await until(() => expect(again.told).toHaveLength(2))
    expect(again.told[1]).toMatchObject({ kind: 'draft', at: 500, another: true })
    expect(again.views.texts.get(instance)).toBe(answer === 'restore' ? 'newer' : 'note a')
    expect(texts(again.space)).toEqual(answer === 'restore' ? ['newer', 'offered'] : ['offered'])
    again.notes.restore(instance)
    expect(again.views.texts.get(instance)).toBe('offered')
    await again.notes.save(instance)
    // The newer text restored and then taken the place of waits for its own answer
    expect(texts(again.space)).toEqual(answer === 'restore' ? ['newer'] : [])
    await again.notes.discard(instance)
    expect([...again.space.entries()]).toEqual([[LIST, []]])
  })

  it('is lost by no typing at a start with two kept, each offered in turn, the newest first', async () => {
    const window = await offered()
    window.clock.at = 900
    window.type('newer')
    await window.kept()
    const again = await restarted(window)
    again.clock.at = 1500
    again.views.type(only(again).instance, 'newest')
    again.notes.changed(only(again).instance)
    await vi.advanceTimersByTimeAsync(1000)
    expect(texts(again.space)).toEqual(['newer', 'newest', 'offered'])
    const last = await restarted(again)
    for (const at of [1500, 900, 500]) {
      await until(() => expect(last.told.at(-1)).toMatchObject({ kind: 'draft', at }))
      await last.notes.discard(only(last).instance)
    }
    expect([...last.space.entries()]).toEqual([[LIST, []]])
  })

  it.each(['restore', 'discard'] as const)('is the one answered by its %s when one kept aside before carries a later time', async answer => {
    const { notes, space, instance, type, kept } = await offered()
    space.set(offerKeyOf('a.md'), [stored('a.md', 'kept with a clock ahead', 9000)])
    type('typed')
    await kept()
    await notes[answer](instance)
    await until(() => expect(texts(space)).toEqual(['kept with a clock ahead', ...answer === 'restore' ? ['offered', 'typed'] : ['typed']]))
  })

  it('is answered once with Restore or Discard pressed as it is being kept aside', async () => {
    for (const answer of ['restore', 'discard'] as const) {
      const { notes, core, space, told, instance, type } = await offered()
      let release = () => {}
      const gate = new Promise<void>(resolve => {
        release = resolve
      })
      const set = core.answers['storage.set']!
      core.answers['storage.set'] = async (args, sent) => {
        if ((args as { key: string }).key === offerKeyOf('a.md')) await gate
        return set(args, sent)
      }
      type('typed')
      const kept = notes.keepAll()
      await flush()
      const answered = notes[answer](instance)
      release()
      await Promise.all([kept, answered])
      await notes.keepAll()
      // Restore offers the text it took the place of, Discard nothing more
      expect(texts(space)).toEqual(answer === 'restore' ? ['offered', 'typed'] : ['typed'])
      expect(told.filter(notice => notice.kind === 'draft')).toHaveLength(answer === 'restore' ? 2 : 1)
    }
  })

  it('stays through a reload of the note, which offers the text it took over first', async () => {
    const { notes, instance, type, space, told, saveOutside, clock } = await offered()
    clock.at = 900
    type('typed')
    saveOutside('a.md', 'theirs')
    await notes.reload(instance)
    expect(texts(space)).toEqual(['offered', 'typed'])
    expect(told.at(-1)).toMatchObject({ kind: 'draft', at: 900 })
    await notes.discard(instance)
    expect(told.at(-1)).toMatchObject({ kind: 'draft', at: 500 })
    expect(texts(space)).toEqual(['offered'])
  })

  it('follows a note hetu moved, with the text typed over it', async () => {
    const window = await offered()
    const { notes, files, core, space, instance, type, kept } = window
    window.clock.at = 900
    type('typed')
    await kept()
    files.set('b.md', files.get('a.md')!)
    files.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    core.event('luoshu.changed', 'b.md', { from: 'a.md' })
    await until(() => expect(space.get(LIST)).toEqual(['b.md']))
    expect([...space.keys()].sort()).toEqual([keyOf('b.md'), LIST, offerKeyOf('b.md')].sort())
    const again = await restarted(window)
    expect(again.told).toMatchObject([{ kind: 'draft', path: 'b.md', at: 900 }])
    await notes.discard(instance)
    expect(texts(space)).toEqual(['typed'])
  })

  it('joins what is kept aside for the path its note moves to', async () => {
    const { files, core, space, type, kept } = await offered()
    space.set(offerKeyOf('b.md'), [stored('b.md', 'of a note there before', 100)])
    type('typed')
    await kept()
    files.set('b.md', files.get('a.md')!)
    files.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    core.event('luoshu.changed', 'b.md', { from: 'a.md' })
    await until(() => expect(space.get(LIST)).toEqual(['b.md']))
    expect(texts(space)).toEqual(['of a note there before', 'offered', 'typed'])
  })

  it('is offered on the tab of a note that went, with the text typed over it kept too', async () => {
    const { notes, files, core, space, views, told, instance, type, kept } = await offered()
    type('typed')
    await kept()
    files.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    await until(() => expect(told.at(-1)).toEqual({ kind: 'draft', instance, path: 'a.md', at: 500, changedSince: false, gone: true }))
    expect(texts(space)).toEqual(['offered', 'typed'])
    expect(space.has(keyOf('a.md')) || space.has(offerKeyOf('a.md'))).toBe(false)
    // A save says it can't and goes on offering it
    expect(await notes.save(instance)).toBe('gone')
    expect(told.at(-1)).toMatchObject({ kind: 'draft', gone: true })
    notes.restore(instance)
    expect(views.texts.get(instance)).toBe('offered')
    await notes.keepAll()
    expect(texts(space)).toEqual(['offered', 'typed'])
    expect(told.at(-1)).toMatchObject({ kind: 'draft', gone: true, another: true })
    expect(space.get(LIST)).toEqual(['a.md'])
  })

  it('is offered again without the note gone when its tab comes back to life at a move', async () => {
    const { files, core, told, instance } = await offered()
    files.set('b.md', files.get('a.md')!)
    files.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    await until(() => expect(told.at(-1)).toMatchObject({ kind: 'draft', gone: true }))
    core.event('luoshu.changed', 'b.md', { from: 'a.md' })
    await until(() => expect(told.at(-1)).toEqual({ kind: 'draft', instance, path: 'b.md', at: 500, changedSince: false }))
  })

  it('from a tab that went stays when text is typed and saved, and goes once Restore brought it', async () => {
    const { notes, space, views, told } = started()
    space.set(goneKeyOf('a.md'), stored('a.md', 'from a tab that went'))
    const instance = await notes.open('a.md')
    views.type(instance, 'typed')
    notes.changed(instance)
    await vi.advanceTimersByTimeAsync(1000)
    expect(await notes.save(instance)).toBe('saved')
    expect(texts(space)).toEqual(['from a tab that went'])
    expect(space.get(LIST)).toEqual(['a.md'])
    notes.restore(instance)
    await notes.keepAll()
    await until(() => expect(space.has(goneKeyOf('a.md'))).toBe(false))
    expect(texts(space)).toEqual(['from a tab that went'])
    expect(await notes.save(instance)).toBe('saved')
    expect([...space.entries()]).toEqual([[LIST, []]])
    expect(told.filter(notice => notice.kind === 'draft')).toHaveLength(2)
  })

  it('on a tab opened gone is not lost by typing there', async () => {
    const window = started({})
    window.space.set(LIST, ['a.md'])
    window.space.set(keyOf('a.md'), stored('a.md', 'offered'))
    await window.notes.openDrafts(() => {})
    const { instance } = only(window)
    window.views.type(instance, 'typed in the gone tab')
    window.notes.changed(instance)
    await vi.advanceTimersByTimeAsync(1000)
    await window.notes.keepAll()
    expect(texts(window.space)).toEqual(['offered', 'typed in the gone tab'])
    window.notes.restore(instance)
    expect(window.views.texts.get(instance)).toBe('offered')
  })

  // A window whose note has a draft stored that storage.get refuses under one key until allowed
  function unreadable(key: string, value: unknown) {
    const window = started()
    window.space.set(LIST, ['a.md'])
    window.space.set(key, value)
    const get = window.core.answers['storage.get']!
    window.core.answers['storage.get'] = (args, sent) =>
      ((args as { key: string }).key === key ? { ok: false, refusal: { code: 'failed' } } : get(args, sent))
    const allow = () => {
      window.core.answers['storage.get'] = get
    }
    return { ...window, allow }
  }

  it.each([
    ['own key', keyOf('a.md'), stored('a.md', 'kept earlier')],
    ['offer key', offerKeyOf('a.md'), [stored('a.md', 'kept earlier')]],
  ])('that could not be read under its %s at the open is written over by no typing and no save', async (_name, key, value) => {
    const { notes, space, views, told } = unreadable(key, value)
    const instance = await notes.open('a.md')
    expect(told).toEqual([])
    views.type(instance, 'typed')
    notes.changed(instance)
    await vi.advanceTimersByTimeAsync(1000)
    expect(space.get(key)).toEqual(value)
    expect(await notes.save(instance)).toBe('saved')
    expect(space.get(key)).toEqual(value)
    expect(space.get(LIST)).toEqual(['a.md'])
  })

  it('that could not be read is read again before the text is kept, which says so while it can\'t be, then offered', async () => {
    const { notes, space, views, told, allow } = unreadable(keyOf('a.md'), stored('a.md', 'kept earlier'))
    const instance = await notes.open('a.md')
    views.type(instance, 'typed')
    notes.changed(instance)
    await vi.advanceTimersByTimeAsync(1000)
    expect(texts(space)).toEqual(['kept earlier'])
    expect(told).toEqual([{ kind: 'refused', instance, path: 'a.md', code: 'failed' }])
    allow()
    notes.changed(instance)
    await vi.advanceTimersByTimeAsync(1000)
    expect(texts(space)).toEqual(['kept earlier', 'typed'])
    expect(told.at(-1)).toMatchObject({ kind: 'draft', at: 500 })
    notes.restore(instance)
    expect(views.texts.get(instance)).toBe('kept earlier')
    await notes.keepAll()
    expect(texts(space)).toEqual(['kept earlier', 'typed'])
  })

  it.each([
    ['own key', 300, 400, 900], ['gone key', 900, 300, 400], ['offer key', 300, 900, 400],
  ])('is the newest by its time first, whichever key holds it, here not the %s\'s alone', async (_name, gone, aside, own) => {
    const { notes, space, told } = started()
    space.set(keyOf('a.md'), stored('a.md', 'own', own))
    space.set(offerKeyOf('a.md'), [stored('a.md', 'aside', aside)])
    space.set(goneKeyOf('a.md'), stored('a.md', 'gone', gone))
    const instance = await notes.open('a.md')
    for (const at of [900, 400, 300]) {
      expect(told.at(-1)).toMatchObject({ kind: 'draft', at })
      await notes.discard(instance)
    }
    expect(told).toHaveLength(3)
    expect([...space.entries()]).toEqual([[LIST, []]])
  })

  it('that waits under the note\'s own key while a newer one is offered is not lost by typing', async () => {
    const { notes, space, views } = started()
    space.set(keyOf('a.md'), stored('a.md', 'own', 300))
    space.set(goneKeyOf('a.md'), stored('a.md', 'gone', 900))
    const instance = await notes.open('a.md')
    views.type(instance, 'typed')
    notes.changed(instance)
    await vi.advanceTimersByTimeAsync(1000)
    expect(texts(space)).toEqual(['gone', 'own', 'typed'])
    await notes.save(instance)
    expect(texts(space)).toEqual(['gone', 'own'])
  })

  it('brings back with a second Restore the text typed that the first one took the place of', async () => {
    const { notes, instance, type, views, space, told, clock } = await offered()
    clock.at = 900
    type('typed and not kept yet')
    notes.restore(instance)
    expect(views.texts.get(instance)).toBe('offered')
    await notes.keepAll()
    expect(texts(space)).toEqual(['offered', 'typed and not kept yet'])
    expect(told.at(-1)).toEqual({ kind: 'draft', instance, path: 'a.md', at: 900, changedSince: false, another: true })
    notes.restore(instance)
    expect(views.texts.get(instance)).toBe('typed and not kept yet')
    await notes.keepAll()
    expect(texts(space)).toEqual(['offered', 'typed and not kept yet'])
    await notes.discard(instance)
    expect(texts(space)).toEqual(['typed and not kept yet'])
  })

  it('brings back with a second Restore the text its own draft held, past another offer kept aside', async () => {
    const { notes, instance, type, kept, views, space, told, clock } = await offered()
    space.set(offerKeyOf('a.md'), [stored('a.md', 'of a clock ahead', 90_000)])
    clock.at = 900
    type('typed')
    await kept()
    notes.restore(instance)
    await notes.keepAll()
    expect(told.at(-1)).toMatchObject({ kind: 'draft', at: 900, another: true })
    expect(texts(space)).toEqual(['of a clock ahead', 'offered', 'typed'])
    notes.restore(instance)
    expect(views.texts.get(instance)).toBe('typed')
  })

  it('loses no text to Restore when the text can\'t be kept aside, which it says', async () => {
    const { notes, core, instance, type, kept, views, space, told, clock } = await offered()
    clock.at = 900
    type('typed')
    await kept()
    const set = core.answers['storage.set']!
    core.answers['storage.set'] = (args, sent) =>
      ((args as { key: string }).key === offerKeyOf('a.md') ? { ok: false, refusal: { code: 'failed', reason: 'quota' } } : set(args, sent))
    notes.restore(instance)
    notes.changed(instance)
    await kept()
    expect(texts(space)).toEqual(['offered', 'typed'])
    expect(told.at(-1)).toMatchObject({ kind: 'refused', reason: 'quota' })
    notes.offerAgain(instance)
    expect(told.at(-1)).toMatchObject({ kind: 'draft', at: 900 })
    notes.restore(instance)
    expect(views.texts.get(instance)).toBe('typed')
  })

  it('is kept aside beside those of other tabs at a quit, not one tab after another', async () => {
    const paths = ['a.md', 'b.md', 'c.md', 'd.md']
    const { notes, core, space, views } = started(Object.fromEntries(paths.map(path => [path, `note ${path[0]}`])))
    for (const path of paths) space.set(keyOf(path), stored(path, `${path} offered`))
    for (const path of paths) {
      const instance = await notes.open(path)
      views.type(instance, `${path} typed`)
      notes.changed(instance)
    }
    const gates: (() => void)[] = []
    const set = core.answers['storage.set']!
    core.answers['storage.set'] = async (args, sent) => {
      if ((args as { key: string }).key.startsWith('offer')) await new Promise<void>(resolve => gates.push(resolve))
      return set(args, sent)
    }
    core.answers['luoshu.write'] = () => new Promise(() => {})
    core.event('core.quitting')
    await flush()
    expect(gates).toHaveLength(4)
    for (const gate of gates) gate()
    await flush()
    expect(texts(space)).toEqual(paths.flatMap(path => [`${path} offered`, `${path} typed`]))
  })
})

describe('a quit', () => {
  const until = (check: () => void) => vi.waitFor(check, { interval: 1 })
  // Digests run on no fake timer, so a quit is over once none is under way and nothing it asked is left to answer
  let digests = 0
  const digest = crypto.subtle.digest.bind(crypto.subtle)
  beforeEach(() => {
    digests = 0
    vi.spyOn(crypto.subtle, 'digest').mockImplementation((...args) => {
      digests++
      return digest(...args).finally(() => { digests-- })
    })
  })
  afterEach(() => void vi.mocked(crypto.subtle.digest).mockRestore())
  const over = async () => {
    for (let still = 0; still < 20;) {
      await flush()
      await new Promise(resolve => setImmediate(resolve))
      still = digests === 0 ? still + 1 : 0
    }
  }
  // A window with these notes open, each with text typed after what it held
  async function typedIn(files: Record<string, string>) {
    const window = started(files)
    const ids: Record<string, string> = {}
    const type = (path: string, text: string) => {
      window.views.type(ids[path]!, text)
      window.notes.changed(ids[path]!)
    }
    for (const path of Object.keys(files)) {
      ids[path] = await window.notes.open(path)
      type(path, `${files[path]} typed`)
    }
    const quit = async () => {
      window.core.event('core.quitting')
      await over()
    }
    return { ...window, ids, type, quit }
  }
  type Window = Awaited<ReturnType<typeof typedIn>>
  const drafted = (window: ReturnType<typeof started>, path: string) => (window.space.get(keyOf(path)) as { text: string } | undefined)?.text
  const written = (window: ReturnType<typeof started>) => window.core.calls('luoshu.write').map(call => (call.args as { path: string, text: string }).text)
  // The answers to the action held until let go, the calls done as they are let go or, with first, as they came
  function holding(window: ReturnType<typeof started>, action: string, only: (args: { key?: string, path?: string }) => boolean = () => true, first = false) {
    const gates: (() => void)[] = []
    const answer = window.core.answers[action]!
    window.core.answers[action] = async (args, sent) => {
      if (!only(args as { key?: string, path?: string })) return answer(args, sent)
      const early = first ? await answer(args, sent) : undefined
      await new Promise<void>(resolve => gates.push(resolve))
      return early ?? answer(args, sent)
    }
    const letGo = () => {
      window.core.answers[action] = answer
      for (const gate of gates.splice(0)) gate()
    }
    return { gates, letGo }
  }

  it('saves each note with unsaved text, so the next start reopens nothing', async () => {
    const window = await typedIn({ 'a.md': 'note a', 'b.md': 'note b' })
    await window.quit()
    expect(window.files.get('a.md')?.text).toBe('note a typed')
    expect(window.files.get('b.md')?.text).toBe('note b typed')
    expect(window.core.calls('luoshu.write').map(call => [call.args, call.onBehalf])).toEqual([
      [{ path: 'a.md', text: 'note a typed', baseVersion: 'v-note a' }, undefined], [{ path: 'b.md', text: 'note b typed', baseVersion: 'v-note b' }, undefined],
    ])
    expect([...window.space.entries()]).toEqual([[LIST, []]])
    expect(window.told).toEqual([])
    const again = await restarted(window)
    expect(again.notes.opened.size).toBe(0)
    expect(again.told).toEqual([])
  })

  it('saves nothing for a note with no unsaved text', async () => {
    const window = started()
    await window.notes.open('a.md')
    window.core.event('core.quitting')
    await over()
    expect(written(window)).toEqual([])
    expect([...window.space.entries()]).toEqual([])
  })

  it('sends a save once its draft is on disk, waiting on no other note\'s draft', async () => {
    const window = await typedIn({ 'a.md': 'note a', 'b.md': 'note b' })
    const { letGo } = holding(window, 'storage.set', args => args.key === keyOf('a.md'))
    await window.quit()
    expect(written(window)).toEqual(['note b typed'])
    letGo()
    await over()
    expect(written(window)).toEqual(['note b typed', 'note a typed'])
    expect([...window.space.entries()]).toEqual([[LIST, []]])
  })

  it('waits for no other note\'s save, whose draft stays', async () => {
    const window = await typedIn({ 'a.md': 'note a', 'b.md': 'note b' })
    holding(window, 'luoshu.write', args => args.path === 'a.md')
    await window.quit()
    expect(window.files.get('b.md')?.text).toBe('note b typed')
    expect(window.space.has(keyOf('b.md'))).toBe(false)
    expect(drafted(window, 'a.md')).toBe('note a typed')
    expect(window.space.get(LIST)).toContain('a.md')
    const again = await restarted(window)
    expect([...again.notes.opened.values()].map(note => note.path)).toEqual(['a.md'])
    expect(again.told).toMatchObject([{ kind: 'draft', path: 'a.md', changedSince: false }])
  })

  it('sends every draft of 60 notes before one is answered, and deletes none until all are kept', async () => {
    const paths = Array.from({ length: 60 }, (_, n) => `${n}.md`)
    const window = await typedIn(Object.fromEntries(paths.map(path => [path, path])))
    const { gates, letGo } = holding(window, 'storage.set', args => args.key !== LIST)
    await window.quit()
    expect(gates).toHaveLength(60)
    gates.shift()!()
    await over()
    expect(written(window)).toHaveLength(1)
    expect(window.core.calls('storage.delete')).toEqual([])
    letGo()
    await until(() => expect([...window.space.entries()]).toEqual([[LIST, []]]))
    expect(paths.map(path => window.files.get(path)?.text)).toEqual(paths.map(path => `${path} typed`))
    // The list is written as the drafts come and once more as they go
    expect(window.core.calls('storage.set').filter(call => (call.args as { key: string }).key === LIST)).toHaveLength(2)
  })

  it('deletes no draft while another note\'s waits for its turn to be kept', async () => {
    const window = await typedIn({ 'a.md': 'note a', 'b.md': 'note b' })
    const { letGo } = holding(window, 'storage.get', args => args.key === goneKeyOf('b.md'))
    void window.notes.reload(window.ids['b.md']!)
    await over()
    window.type('b.md', 'note b typed on')
    await window.quit()
    expect(window.files.get('a.md')?.text).toBe('note a typed')
    expect(drafted(window, 'a.md')).toBe('note a typed')
    letGo()
    await over()
    expect(window.files.get('b.md')?.text).toBe('note b typed on')
    expect(window.space.has(keyOf('a.md')) || window.space.has(keyOf('b.md'))).toBe(false)
  })

  it.each([['alone', false], ['beside the human\'s', true]])('saves no note holding a plugin\'s edits %s, whose draft names the plugins', async (_name, human) => {
    const window = await typedIn({ 'a.md': 'note a' })
    window.notes.edited(window.ids['a.md']!, 'mover')
    if (human) window.type('a.md', 'note a typed, edited, typed')
    await window.quit()
    expect(written(window)).toEqual([])
    expect(window.files.get('a.md')?.text).toBe('note a')
    expect(window.space.get(keyOf('a.md'))).toMatchObject({ text: human ? 'note a typed, edited, typed' : 'note a typed', edits: ['mover'] })
    expect((await restarted(window)).told).toMatchObject([{ kind: 'draft', path: 'a.md' }])
  })

  it('saves nothing a plugin edited while the draft was on its way', async () => {
    const window = await typedIn({ 'a.md': 'note a' })
    const { letGo } = holding(window, 'storage.set', args => args.key === keyOf('a.md'))
    await window.quit()
    window.type('a.md', 'edited by a plugin')
    window.notes.edited(window.ids['a.md']!, 'mover')
    letGo()
    await over()
    expect(written(window)).toEqual([])
    expect(window.space.get(keyOf('a.md'))).toMatchObject({ text: 'edited by a plugin', edits: ['mover'] })
  })

  it('keeps what a plugin edited while the save was on its way as a draft over the version saved, and saves it no more', async () => {
    const window = await typedIn({ 'a.md': 'note a' })
    const { letGo } = holding(window, 'luoshu.write')
    await window.quit()
    window.type('a.md', 'edited by a plugin')
    window.notes.edited(window.ids['a.md']!, 'mover')
    letGo()
    await over()
    expect(window.files.get('a.md')?.text).toBe('note a typed')
    expect(window.space.get(keyOf('a.md'))).toMatchObject({ base: 'v-note a typed', text: 'edited by a plugin', edits: ['mover'] })
    expect(window.space.get(LIST)).toEqual(['a.md'])
  })

  it('keeps what was typed while the save was on its way before it saves that too', async () => {
    const window = await typedIn({ 'a.md': 'note a' })
    const { letGo } = holding(window, 'luoshu.write')
    await window.quit()
    window.type('a.md', 'typed on')
    const stopped = holding(window, 'storage.delete')
    letGo()
    await over()
    expect(written(window)).toEqual(['note a typed', 'typed on'])
    expect(drafted(window, 'a.md')).toBe('typed on')
    stopped.letGo()
    await over()
    expect(window.files.get('a.md')?.text).toBe('typed on')
    expect([...window.space.entries()]).toEqual([[LIST, []]])
  })

  it('keeps what was typed while a save on its way was refused', async () => {
    const window = await typedIn({ 'a.md': 'note a' })
    const { letGo } = holding(window, 'luoshu.write')
    await window.quit()
    window.saveOutside('a.md', 'theirs')
    window.type('a.md', 'typed on')
    letGo()
    await over()
    expect(written(window)).toEqual(['note a typed'])
    expect(drafted(window, 'a.md')).toBe('typed on')
  })

  it.each([
    ['stale'], ['locked'], ['not-found'], ['invalid', 'too-large'], ['not-granted'], ['unavailable', 'no-folder'],
  ])('leaves the draft as it is and shows nothing when the save is refused with %s', async (code, reason?: string) => {
    const window = await typedIn({ 'a.md': 'note a' })
    window.core.answers['luoshu.write'] = () => ({ ok: false, refusal: reason === undefined ? { code } : { code, reason } })
    await window.quit()
    expect(written(window)).toEqual(['note a typed'])
    expect(window.space.get(keyOf('a.md'))).toEqual({ path: 'a.md', base: 'v-note a', text: 'note a typed', at: 1000, edits: [] })
    expect(window.space.get(LIST)).toEqual(['a.md'])
    expect(window.told).toEqual([])
    expect((await restarted(window)).told).toMatchObject([{ kind: 'draft', path: 'a.md' }])
  })

  it('saves a note whose draft is refused, since only the save can hold it', async () => {
    const window = await typedIn({ 'a.md': 'note a' })
    window.type('a.md', 'x'.repeat(3000))
    await window.quit()
    expect(window.files.get('a.md')?.text).toBe('x'.repeat(3000))
  })

  it('keeps what is typed as that save is on its way before it saves it too', async () => {
    const window = await typedIn({ 'a.md': 'note a' })
    window.type('a.md', 'x'.repeat(3000))
    const { letGo } = holding(window, 'luoshu.write')
    await window.quit()
    window.type('a.md', 'typed on')
    const set = holding(window, 'storage.set', args => args.key === keyOf('a.md'))
    letGo()
    await over()
    expect(written(window)).toEqual(['x'.repeat(3000)])
    set.letGo()
    await over()
    expect(window.files.get('a.md')?.text).toBe('typed on')
  })

  it('writes no path for a gone tab, its draft under the gone key', async () => {
    const window = await typedIn({ 'a.md': 'note a' })
    window.files.delete('a.md')
    window.core.event('luoshu.changed', 'a.md')
    await over()
    await window.quit()
    expect(written(window)).toEqual([])
    expect(window.space.get(goneKeyOf('a.md'))).toMatchObject({ text: 'note a typed' })
    expect(window.space.get(LIST)).toEqual(['a.md'])
  })

  it.each([['with no text typed', false], ['beside the text saved', true]])('leaves a draft offered and not answered as it is %s', async (_name, typed) => {
    const window = started()
    window.space.set(LIST, ['a.md'])
    window.space.set(keyOf('a.md'), stored('a.md', 'offered'))
    const instance = await window.notes.open('a.md')
    if (typed) {
      window.views.type(instance, 'typed over it')
      window.notes.changed(instance)
    }
    window.core.event('core.quitting')
    await over()
    expect(window.files.get('a.md')?.text).toBe(typed ? 'typed over it' : 'note a')
    expect([...window.space.entries()]).toEqual([[LIST, ['a.md']], typed ? [offerKeyOf('a.md'), [stored('a.md', 'offered')]] : [keyOf('a.md'), stored('a.md', 'offered')]])
    const again = await restarted(window)
    expect(again.told).toMatchObject([{ kind: 'draft', path: 'a.md', at: 500, changedSince: typed }])
  })

  it('stopped with a save landed and its draft not deleted offers nothing at the next start and opens no tab', async () => {
    const window = await typedIn({ 'a.md': 'note a', 'b.md': 'note b' })
    holding(window, 'storage.delete')
    window.notes.edited(window.ids['b.md']!, 'mover')
    await window.quit()
    expect(window.files.get('a.md')?.text).toBe('note a typed')
    expect(drafted(window, 'a.md')).toBe('note a typed')
    const again = await restarted(window)
    expect([...again.notes.opened.values()].map(note => note.path)).toEqual(['b.md'])
    expect(again.told).toMatchObject([{ kind: 'draft', path: 'b.md' }])
    expect([...again.space.keys()]).toEqual([LIST, keyOf('b.md')])
    expect(again.space.get(LIST)).toEqual(['b.md'])
  })

  it.each([['nothing to a note opened by hand', false], ['only the offer kept aside at the next start', true]])('stopped there offers %s', async (_name, aside) => {
    const window = await typedIn({ 'a.md': 'note a' })
    holding(window, 'storage.delete')
    await window.quit()
    const again = started({ 'a.md': 'note a typed' })
    again.space.set(LIST, ['a.md'])
    again.space.set(keyOf('a.md'), window.space.get(keyOf('a.md')))
    if (aside) again.space.set(offerKeyOf('a.md'), [stored('a.md', 'offered')])
    if (aside) await again.notes.openDrafts(() => {})
    else await again.notes.open('a.md')
    await over()
    expect(again.told).toMatchObject(aside ? [{ kind: 'draft', path: 'a.md', at: 500 }] : [])
    expect([...again.space.entries()]).toEqual(aside ? [[LIST, ['a.md']], [offerKeyOf('a.md'), [stored('a.md', 'offered')]]] : [[LIST, []]])
  })

  it('leaves a draft whose text is not the note\'s, and one that can not be deleted, offered at the next start', async () => {
    const window = started()
    window.space.set(LIST, ['a.md'])
    window.space.set(keyOf('a.md'), stored('a.md', 'note a '))
    expect((await restarted(window)).told).toMatchObject([{ kind: 'draft' }])
    window.space.set(keyOf('a.md'), stored('a.md', 'note a'))
    window.core.answers['storage.delete'] = () => ({ ok: false, refusal: { code: 'failed' } })
    await window.notes.openDrafts(() => {})
    expect(window.told).toMatchObject([{ kind: 'draft' }])
    expect(window.space.has(keyOf('a.md'))).toBe(true)
  })

  it('leaves at a start a draft that took another text since it was read, and one the human types at', async () => {
    const window = started()
    window.space.set(LIST, ['a.md'])
    window.space.set(keyOf('a.md'), stored('a.md', 'note a'))
    const read = holding(window, 'luoshu.read')
    const reopened = window.notes.openDrafts(() => {})
    await until(() => expect(read.gates).toHaveLength(1))
    window.space.set(keyOf('a.md'), stored('a.md', 'other text'))
    read.letGo()
    await reopened
    expect(drafted(window, 'a.md')).toBe('other text')

    const typed = started()
    typed.space.set(keyOf('a.md'), stored('a.md', 'note a'))
    const get = holding(typed, 'storage.get', args => args.key === keyOf('a.md'))
    const opened = typed.notes.open('a.md')
    await until(() => expect(get.gates).toHaveLength(1))
    typed.notes.changed([...typed.notes.opened.keys()][0]!)
    get.letGo()
    await opened
    expect(drafted(typed, 'a.md')).toBe('note a')
  })

  it('opens the note by hand when the start leaves its landed draft unopened meanwhile', async () => {
    const window = started()
    window.space.set(LIST, ['a.md'])
    window.space.set(keyOf('a.md'), stored('a.md', 'note a'))
    const { gates, letGo } = holding(window, 'luoshu.read')
    const reopened = window.notes.openDrafts(() => {})
    await until(() => expect(gates).toHaveLength(1))
    const opened = window.notes.open('a.md')
    letGo()
    expect(await opened).toMatch(/^n[0-9]+$/)
    await reopened
    expect(window.told).toEqual([])
    expect([...window.space.entries()]).toEqual([[LIST, []]])
  })

  it('saves over the version of a save under way, what was typed since it too', async () => {
    const window = await typedIn({ 'a.md': 'note a' })
    const { letGo } = holding(window, 'luoshu.write')
    const saving = window.notes.save(window.ids['a.md']!)
    window.type('a.md', 'typed on')
    await window.quit()
    expect(written(window)).toEqual(['note a typed'])
    expect(drafted(window, 'a.md')).toBe('typed on')
    letGo()
    expect(await saving).toBe('saved')
    await over()
    expect(window.files.get('a.md')?.text).toBe('typed on')
    expect([...window.space.entries()]).toEqual([[LIST, []]])
  })

  it('never loses to a save under way the draft of what was typed since, its own save refused', async () => {
    const window = await typedIn({ 'a.md': 'note a' })
    const { letGo } = holding(window, 'luoshu.write')
    const saving = window.notes.save(window.ids['a.md']!)
    window.type('a.md', 'typed on')
    await window.quit()
    letGo()
    window.core.answers['luoshu.write'] = () => ({ ok: false, refusal: { code: 'locked' } })
    expect(await saving).toBe('saved')
    await over()
    expect(drafted(window, 'a.md')).toBe('typed on')
  })

  it('heard twice saves each note once', async () => {
    const window = await typedIn({ 'a.md': 'note a' })
    const { letGo } = holding(window, 'luoshu.write')
    await window.quit()
    await window.quit()
    letGo()
    await over()
    expect(written(window)).toEqual(['note a typed'])
    expect([...window.space.entries()]).toEqual([[LIST, []]])
  })

  // hetu moves the note at its path, or removes it with no path to go to
  const leaves = (window: Window, to?: string) => {
    if (to !== undefined) window.files.set(to, window.files.get('a.md')!)
    window.files.delete('a.md')
    window.core.event('luoshu.changed', 'a.md')
    if (to !== undefined) window.core.event('luoshu.changed', to, { from: 'a.md' })
  }

  it.each([['before it landed', false], ['as it landed', true]])('keeps the draft of a note moved %s, under its new path', async (_name, first) => {
    const window = await typedIn({ 'a.md': 'note a' })
    const { letGo } = holding(window, 'luoshu.write', () => true, first)
    await window.quit()
    leaves(window, 'b.md')
    await over()
    letGo()
    await over()
    expect(window.files.get('b.md')?.text).toBe(first ? 'note a typed' : 'note a')
    expect(window.files.has('a.md')).toBe(false)
    expect(drafted(window, 'b.md')).toBe('note a typed')
    expect(window.space.get(LIST)).toEqual(['b.md'])
    // Only text the note doesn't hold is offered
    expect((await restarted(window)).told).toMatchObject(first ? [] : [{ kind: 'draft', path: 'b.md' }])
  })

  it.each([['before it landed', false], ['as it landed', true]])('keeps the draft of a note removed %s, under the gone key', async (_name, first) => {
    const window = await typedIn({ 'a.md': 'note a' })
    const { letGo } = holding(window, 'luoshu.write', () => true, first)
    await window.quit()
    leaves(window)
    await over()
    letGo()
    await over()
    expect(window.files.has('a.md')).toBe(false)
    expect(window.space.get(goneKeyOf('a.md'))).toMatchObject({ text: 'note a typed' })
    expect((await restarted(window)).told).toMatchObject([{ kind: 'draft', path: 'a.md', gone: true }])
  })
})

describe('a save that lands', () => {
  it('leaves the draft of what was typed while it was on its way', async () => {
    const { notes, views, core, space } = started()
    let release = () => {}
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    const write = core.answers['luoshu.write']!
    core.answers['luoshu.write'] = async (args, sent) => {
      await gate
      return write(args, sent)
    }
    const instance = await notes.open('a.md')
    views.type(instance, 'one')
    notes.changed(instance)
    const saving = notes.save(instance)
    views.type(instance, 'one two')
    notes.changed(instance)
    await vi.advanceTimersByTimeAsync(1000)
    release()
    expect(await saving).toBe('saved')
    expect(space.get(keyOf('a.md'))).toMatchObject({ text: 'one two' })
    expect(space.get(LIST)).toEqual(['a.md'])
  })
})

describe('a save from outside while the human composes', () => {
  it('leaves a clean buffer as it is until the composition ends, then takes the newest text', async () => {
    const { notes, views, core, told, saveOutside } = started()
    const instance = await notes.open('a.md')
    views.composing.add(instance)
    saveOutside('a.md', 'theirs')
    core.event('luoshu.outside', 'a.md')
    await flush()
    saveOutside('a.md', 'theirs, newer')
    core.event('luoshu.changed', 'a.md')
    await flush()
    expect(views.replaced).toEqual([])
    expect(views.texts.get(instance)).toBe('note a')
    expect(notes.opened.get(instance)?.version).toBe('v-note a')
    views.composing.delete(instance)
    notes.compositionEnded(instance)
    await flush()
    expect(views.replaced).toEqual([{ instance, text: 'theirs, newer', remote: true }])
    expect(notes.opened.get(instance)?.version).toBe('v-theirs, newer')
    expect(told).toEqual([])
  })

  it('keeps the text and tells outside when the note turned dirty while the replace waited', async () => {
    const { notes, views, core, told, saveOutside } = started()
    const instance = await notes.open('a.md')
    views.composing.add(instance)
    saveOutside('a.md', 'theirs')
    core.event('luoshu.outside', 'a.md')
    await flush()
    views.type(instance, 'note a, composed')
    notes.changed(instance)
    views.composing.delete(instance)
    notes.compositionEnded(instance)
    await flush()
    expect(views.replaced).toEqual([])
    expect(views.texts.get(instance)).toBe('note a, composed')
    expect(told).toEqual([{ kind: 'outside', instance, path: 'a.md' }])
  })

  it('replaces nothing when the note closed while the replace waited', async () => {
    const { notes, views, core, told, saveOutside } = started()
    const instance = await notes.open('a.md')
    views.composing.add(instance)
    saveOutside('a.md', 'theirs')
    core.event('luoshu.outside', 'a.md')
    await flush()
    views.editors.destroy(instance)
    notes.compositionEnded(instance)
    await flush()
    expect(views.replaced).toEqual([])
    expect(told).toEqual([])
  })

  it('waits again when a new composition started before the end was told', async () => {
    const { notes, views, core, saveOutside } = started()
    const instance = await notes.open('a.md')
    views.composing.add(instance)
    saveOutside('a.md', 'theirs')
    core.event('luoshu.outside', 'a.md')
    await flush()
    notes.compositionEnded(instance)
    await flush()
    expect(views.replaced).toEqual([])
    views.composing.delete(instance)
    notes.compositionEnded(instance)
    await flush()
    expect(views.replaced).toEqual([{ instance, text: 'theirs', remote: true }])
  })

  // The human's button decides once told: the click on it ends the composition, which must not replace the text kept
  it('tells a clean buffer\'s notice once the replace waited HELD_MS and drops the replace, the composition\'s end leaving the text', async () => {
    const { notes, views, core, told, saveOutside } = started()
    const instance = await notes.open('a.md')
    views.composing.add(instance)
    saveOutside('a.md', 'theirs')
    core.event('luoshu.outside', 'a.md')
    await flush()
    await vi.advanceTimersByTimeAsync(HELD_MS - 1)
    expect(told).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(told).toEqual([{ kind: 'outside', instance, path: 'a.md', clean: true }])
    expect(views.replaced).toEqual([])
    views.composing.delete(instance)
    notes.compositionEnded(instance)
    await flush()
    await vi.advanceTimersByTimeAsync(HELD_MS)
    expect(views.replaced).toEqual([])
    expect(views.texts.get(instance)).toBe('note a')
    expect(notes.opened.get(instance)?.version).toBe('v-note a')
    expect(told).toHaveLength(1)
  })

  it('tells the dirty notice once the replace waited HELD_MS on a note that turned dirty while it waited', async () => {
    const { notes, views, core, told, saveOutside } = started()
    const instance = await notes.open('a.md')
    views.composing.add(instance)
    saveOutside('a.md', 'theirs')
    core.event('luoshu.outside', 'a.md')
    await flush()
    views.type(instance, 'note a, composed')
    notes.changed(instance)
    await vi.advanceTimersByTimeAsync(HELD_MS)
    expect(told).toEqual([{ kind: 'outside', instance, path: 'a.md' }])
    views.composing.delete(instance)
    notes.compositionEnded(instance)
    await flush()
    expect(views.replaced).toEqual([])
    expect(views.texts.get(instance)).toBe('note a, composed')
    expect(told).toHaveLength(1)
  })

  // A clean note composed in, saved from outside, its replace held
  async function held() {
    const window = started()
    const { notes, views, core, saveOutside } = window
    const instance = await notes.open('a.md')
    views.composing.add(instance)
    saveOutside('a.md', 'theirs')
    core.event('luoshu.outside', 'a.md')
    await flush()
    return { ...window, instance }
  }

  // As an editor keeps a file changed on disk: the text kept is no longer the note's, so it is unsaved from then on
  async function toldClean() {
    const window = await held()
    const { notes, views, told, instance } = window
    await vi.advanceTimersByTimeAsync(HELD_MS)
    expect(told).toEqual([{ kind: 'outside', instance, path: 'a.md', clean: true }])
    views.composing.delete(instance)
    notes.compositionEnded(instance)
    await flush()
    return window
  }

  it('makes a clean buffer unsaved once its held notice is told, so a later outside save keeps it and tells', async () => {
    const { notes, views, core, told, saveOutside, space, instance } = await toldClean()
    expect(notes.opened.get(instance)?.dirty).toBe(true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(space.get(keyOf('a.md'))).toMatchObject({ text: 'note a' })
    saveOutside('a.md', 'theirs, newer')
    core.event('luoshu.outside', 'a.md')
    await flush()
    expect(views.replaced).toEqual([])
    expect(views.texts.get(instance)).toBe('note a')
    expect(told.at(-1)).toEqual({ kind: 'outside', instance, path: 'a.md' })
  })

  it('keeps a clean buffer and tells it dirty when an outside save comes with its held notice still up', async () => {
    const { notes, views, core, told, saveOutside, instance } = await toldClean()
    saveOutside('a.md', 'theirs, newer')
    core.event('luoshu.outside', 'a.md')
    await flush()
    expect(views.replaced).toEqual([])
    expect(views.texts.get(instance)).toBe('note a')
    expect(notes.opened.get(instance)?.dirty).toBe(true)
    expect(told.at(-1)).toEqual({ kind: 'outside', instance, path: 'a.md' })
  })

  it('lets a later outside save replace a buffer Reload took the new text into from its held notice', async () => {
    const { notes, views, core, saveOutside, instance } = await toldClean()
    await notes.reload(instance)
    expect(views.texts.get(instance)).toBe('theirs')
    saveOutside('a.md', 'theirs, newer')
    core.event('luoshu.outside', 'a.md')
    await flush()
    expect(views.texts.get(instance)).toBe('theirs, newer')
    expect(notes.opened.get(instance)?.dirty).toBe(false)
  })

  // Nothing may say a draft is kept when none is, so the text is unsaved from the notice on, whatever the human does next
  it.each(['stale', 'locked'] as const)('keeps a draft of the text when a save over its held notice answers %s, offered after a Reload', async code => {
    const { notes, views, told, space, locked, instance } = await toldClean()
    if (code === 'locked') locked.add('a.md')
    expect(await notes.save(instance)).toBe(code)
    expect(told.at(-1)).toEqual({ kind: code, instance, path: 'a.md' })
    expect(space.get(keyOf('a.md'))).toMatchObject({ text: 'note a' })
    await notes.reload(instance)
    expect(views.texts.get(instance)).toBe('theirs')
    expect(told.at(-1)).toMatchObject({ kind: 'draft', instance })
    notes.restore(instance)
    expect(views.texts.get(instance)).toBe('note a')
  })

  it.each(['stale', 'locked'] as const)('keeps the text with a draft when a save answers %s while the replace is held', async code => {
    const { notes, views, told, space, locked, instance } = await held()
    if (code === 'locked') locked.add('a.md')
    expect(await notes.save(instance)).toBe(code)
    expect(space.get(keyOf('a.md'))).toMatchObject({ text: 'note a' })
    expect(notes.opened.get(instance)?.dirty).toBe(true)
    views.composing.delete(instance)
    notes.compositionEnded(instance)
    await vi.advanceTimersByTimeAsync(HELD_MS)
    expect(views.replaced).toEqual([])
    expect(views.texts.get(instance)).toBe('note a')
    // The save's own notice stays, with its buttons
    expect(told).toEqual([{ kind: code, instance, path: 'a.md' }])
  })

  it('keeps the text with a draft when the composition ends while a save over the held replace is on its way', async () => {
    const { notes, views, core, told, space, instance } = await held()
    const write = core.answers['luoshu.write']!
    let release = () => {}
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    core.answers['luoshu.write'] = async (args, sent) => {
      await gate
      return write(args, sent)
    }
    const saved = notes.save(instance)
    views.composing.delete(instance)
    notes.compositionEnded(instance)
    await flush()
    expect(told).toEqual([{ kind: 'outside', instance, path: 'a.md' }])
    expect(notes.opened.get(instance)?.dirty).toBe(true)
    release()
    expect(await saved).toBe('stale')
    expect(views.replaced).toEqual([])
    expect(space.get(keyOf('a.md'))).toMatchObject({ text: 'note a' })
  })

  it('keeps a draft of the text at a quit with its held notice still up', async () => {
    const { core, files, space, instance, notes } = await toldClean()
    core.event('core.quitting')
    await flush()
    expect(space.get(keyOf('a.md'))).toMatchObject({ text: 'note a' })
    expect(files.get('a.md')?.text).toBe('theirs')
    expect(notes.opened.get(instance)?.dirty).toBe(true)
  })

  it('keeps the text unsaved when the Reload from its held notice can\'t read the note, so a later outside save keeps it', async () => {
    const { notes, views, core, told, saveOutside, instance } = await toldClean()
    const read = core.answers['luoshu.read']!
    core.answers['luoshu.read'] = () => ({ ok: false, refusal: { code: 'unavailable' } })
    await notes.reload(instance)
    expect(told.at(-1)).toMatchObject({ kind: 'refused', code: 'unavailable' })
    core.answers['luoshu.read'] = read
    saveOutside('a.md', 'theirs, newer')
    core.event('luoshu.outside', 'a.md')
    await flush()
    expect(views.texts.get(instance)).toBe('note a')
    expect(told.at(-1)).toEqual({ kind: 'outside', instance, path: 'a.md' })
  })

  it('keeps a draft of the text when the note is removed with its held notice still up', async () => {
    const { core, files, space, told, instance } = await toldClean()
    files.delete('a.md')
    core.event('luoshu.outside', 'a.md')
    await flush()
    expect(told.at(-1)).toEqual({ kind: 'gone', instance, path: 'a.md', kept: true })
    expect(space.get(goneKeyOf('a.md'))).toMatchObject({ text: 'note a' })
  })

  it('takes a later outside save again once a save landed on a note whose file returned to the tab\'s version', async () => {
    const { notes, views, core, saveOutside, space, instance } = await toldClean()
    saveOutside('a.md', 'note a')
    core.event('luoshu.outside', 'a.md')
    await flush()
    expect(await notes.save(instance)).toBe('saved')
    expect(notes.opened.get(instance)?.dirty).toBe(false)
    expect(space.has(keyOf('a.md'))).toBe(false)
    saveOutside('a.md', 'theirs, newer')
    core.event('luoshu.outside', 'a.md')
    await flush()
    expect(views.texts.get(instance)).toBe('theirs, newer')
    expect(notes.opened.get(instance)?.dirty).toBe(false)
  })

  it.each(['an outside save', 'the window\'s own save'])('tells nothing and leaves the note clean when %s brought back its version while the replace was held', async by => {
    const { notes, views, core, told, saveOutside, instance } = await held()
    saveOutside('a.md', 'note a')
    if (by === 'an outside save') core.event('luoshu.outside', 'a.md')
    else expect(await notes.save(instance)).toBe('saved')
    await flush()
    await vi.advanceTimersByTimeAsync(HELD_MS)
    expect(told).toEqual([])
    expect(views.replaced).toEqual([])
    expect(notes.opened.get(instance)?.dirty).toBe(false)
  })

  it('holds the replace of a buffer the window\'s own save left clean mid-composition', async () => {
    const { notes, views, core, told, saveOutside } = started()
    const instance = await notes.open('a.md')
    views.type(instance, 'note a, mine')
    notes.changed(instance)
    views.composing.add(instance)
    expect(await notes.save(instance)).toBe('saved')
    expect(notes.opened.get(instance)?.dirty).toBe(false)
    saveOutside('a.md', 'theirs')
    core.event('luoshu.outside', 'a.md')
    await flush()
    expect(views.replaced).toEqual([])
    expect(views.texts.get(instance)).toBe('note a, mine')
    expect(told).toEqual([])
    views.composing.delete(instance)
    notes.compositionEnded(instance)
    await flush()
    expect(views.replaced).toEqual([{ instance, text: 'theirs', remote: true }])
  })
})

// The next luoshu.read answers what the note holds when it is sent, but only once released
function heldRead(core: ReturnType<typeof started>['core']) {
  const read = core.answers['luoshu.read']
  let release = () => {}
  const gate = new Promise<void>(resolve => {
    release = resolve
  })
  core.answers['luoshu.read'] = async (args, sent) => {
    core.answers['luoshu.read'] = read
    const answer = await read(args, sent)
    await gate
    return answer
  }
  return release
}

describe('reads of a note answering out of order', () => {
  it('lets no older read land over the text a newer one took', async () => {
    const { notes, views, core, saveOutside } = started()
    const instance = await notes.open('a.md')
    const release = heldRead(core)
    saveOutside('a.md', 'older')
    core.event('luoshu.outside', 'a.md')
    await flush()
    saveOutside('a.md', 'newer')
    core.event('luoshu.outside', 'a.md')
    await flush()
    release()
    await flush()
    expect(views.texts.get(instance)).toBe('newer')
    expect(notes.opened.get(instance)?.version).toBe('v-newer')
  })

  it('replaces nothing in a tab a newer read found gone when an older one answers the text', async () => {
    const { notes, views, core, files, told, saveOutside } = started()
    const instance = await notes.open('a.md')
    const release = heldRead(core)
    saveOutside('a.md', 'older')
    core.event('luoshu.outside', 'a.md')
    await flush()
    files.delete('a.md')
    core.event('luoshu.outside', 'a.md')
    await flush()
    expect(notes.opened.get(instance)?.gone).toBe(true)
    release()
    await flush()
    expect(views.replaced).toEqual([])
    expect(views.texts.get(instance)).toBe('note a')
    expect(told).toEqual([{ kind: 'gone', instance, path: 'a.md', kept: false }])
  })

  it('leaves a note live when an older read answers not-found after a newer one took its text', async () => {
    const { notes, views, core, files, told, saveOutside } = started()
    const instance = await notes.open('a.md')
    const release = heldRead(core)
    files.delete('a.md')
    core.event('luoshu.outside', 'a.md')
    await flush()
    saveOutside('a.md', 'back')
    core.event('luoshu.outside', 'a.md')
    await flush()
    expect(views.texts.get(instance)).toBe('back')
    release()
    await flush()
    expect(notes.opened.get(instance)?.gone).toBe(false)
    expect(views.texts.get(instance)).toBe('back')
    expect(told).toEqual([])
  })

  it('lets no outside read sent before a reload land over the text the reload took', async () => {
    const { notes, views, core, saveOutside } = started()
    const instance = await notes.open('a.md')
    const release = heldRead(core)
    saveOutside('a.md', 'older')
    core.event('luoshu.outside', 'a.md')
    await flush()
    saveOutside('a.md', 'newer')
    await notes.reload(instance)
    expect(views.texts.get(instance)).toBe('newer')
    release()
    await flush()
    expect(views.texts.get(instance)).toBe('newer')
    expect(notes.opened.get(instance)?.version).toBe('v-newer')
  })

  it('lets no outside read sent before the window\'s own save land over the text it saved', async () => {
    const { notes, views, core } = started()
    const instance = await notes.open('a.md')
    views.type(instance, 'mine')
    notes.changed(instance)
    const release = heldRead(core)
    core.event('luoshu.outside', 'a.md')
    await flush()
    expect(await notes.save(instance)).toBe('saved')
    release()
    await flush()
    expect(views.replaced).toEqual([])
    expect(views.texts.get(instance)).toBe('mine')
    expect(notes.opened.get(instance)?.version).toBe('v-mine')
  })

  it('reads again for a reload whose read is older than an outside one handled meanwhile', async () => {
    const { notes, views, core, saveOutside } = started()
    const instance = await notes.open('a.md')
    saveOutside('a.md', 'first')
    const release = heldRead(core)
    const reloaded = notes.reload(instance)
    await flush()
    saveOutside('a.md', 'newer')
    core.event('luoshu.outside', 'a.md')
    await flush()
    expect(views.texts.get(instance)).toBe('newer')
    release()
    await reloaded
    expect(views.texts.get(instance)).toBe('newer')
    expect(notes.opened.get(instance)?.version).toBe('v-newer')
    expect(core.calls('luoshu.read')).toHaveLength(4)
  })
})

// EP-19.40: the outside change is answered first, the draft offered after it
describe('a draft offer not answered as a save lands', () => {
  // A note offering a draft, its save landed and not answered yet, text typed on
  async function saving() {
    const window = started()
    const { notes, views, core, space, store } = window
    space.set(keyOf('a.md'), { path: 'a.md', base: 'v-note a', text: 'draft text', at: 500, edits: [] })
    const instance = await notes.open('a.md')
    const up = () => store.snapshot().notices.get(instance)
    expect(up()).toMatchObject({ kind: 'draft', at: 500 })
    const type = (text: string) => {
      views.type(instance, text)
      notes.changed(instance)
    }
    type('one')
    const write = core.answers['luoshu.write']!
    let release = () => {}
    const gate = new Promise<void>(resolve => { release = resolve })
    core.answers['luoshu.write'] = async (args, sent) => {
      core.answers['luoshu.write'] = write
      const answer = await write(args, sent)
      await gate
      return answer
    }
    const saved = notes.save(instance)
    await flush()
    type('one two')
    return { ...window, instance, up, release, saved }
  }
  async function outsideTold() {
    const window = await saving()
    window.saveOutside('a.md', 'theirs')
    window.core.event('luoshu.outside', 'a.md')
    await flush()
    expect(window.up()).toMatchObject({ kind: 'outside' })
    window.release()
    expect(await window.saved).toBe('saved')
    return window
  }

  it('is told again with no change from outside', async () => {
    const { up, release, saved, told } = await saving()
    release()
    expect(await saved).toBe('saved')
    expect(told.map(notice => notice.kind)).toEqual(['draft', 'draft'])
    expect(up()).toMatchObject({ kind: 'draft', at: 500, changedSince: true })
  })

  it('leaves a change from outside up and comes back once Keep mine answered it', async () => {
    const { notes, store, instance, up, files } = await outsideTold()
    expect(up()).toEqual({ kind: 'outside', instance, path: 'a.md' })
    // As the page does at the press
    notes.keepMine(instance)
    store.dropNotice(instance)
    notes.offerAgain(instance)
    expect(up()).toMatchObject({ kind: 'draft', at: 500 })
    expect(await notes.save(instance)).toBe('saved')
    expect(files.get('a.md')?.text).toBe('one two')
    expect(up()).toMatchObject({ kind: 'draft', at: 500 })
  })

  it('leaves a change from outside up and comes back after the text a Reload took over', async () => {
    const { notes, store, views, instance, up } = await outsideTold()
    expect(up()).toEqual({ kind: 'outside', instance, path: 'a.md' })
    store.dropNotice(instance)
    await notes.reload(instance)
    expect(views.texts.get(instance)).toBe('theirs')
    expect(up()).toMatchObject({ kind: 'draft', at: 1000 })
    store.dropNotice(instance)
    await notes.discard(instance)
    expect(up()).toMatchObject({ kind: 'draft', at: 500, another: true })
    notes.restore(instance)
    expect(views.texts.get(instance)).toBe('draft text')
  })
})

// EP-19.47: an outside change is answered first, so an offer that comes up outside a save waits for its answer too
describe('a draft offer that comes while a change from outside is not answered', () => {
  const draft = (text: string, at: number) => ({ path: 'a.md', base: 'v-note a', text, at, edits: [] })

  // A note open with what is in kept offered, text typed on it. held keeps the storage's answers to one verb back
  async function typed(kept: Record<string, unknown>) {
    const window = started()
    const { notes, views, core, space, store } = window
    for (const [key, value] of Object.entries(kept)) space.set(key, value)
    const instance = await notes.open('a.md')
    const up = () => store.snapshot().notices.get(instance)
    const type = (text: string) => {
      views.type(instance, text)
      notes.changed(instance)
    }
    const held = (verb: 'storage.set' | 'storage.delete') => {
      const answer = core.answers[verb]!
      const gate = Promise.withResolvers<void>()
      core.answers[verb] = async (args, sent) => {
        await gate.promise
        return answer(args, sent)
      }
      return () => gate.resolve()
    }
    const outside = async () => {
      window.saveOutside('a.md', 'theirs')
      core.event('luoshu.outside', 'a.md')
      await flush()
      expect(up()).toEqual({ kind: 'outside', instance, path: 'a.md' })
    }
    // As the page does at the press
    const keepMine = () => {
      notes.keepMine(instance)
      store.dropNotice(instance)
      notes.offerAgain(instance)
    }
    return { ...window, instance, up, type, held, outside, keepMine }
  }

  it('waits behind it when a Discard still under way finds another, and comes once Keep mine answered it', async () => {
    const { notes, store, space, files, type, held, outside, keepMine, up, instance } = await typed({
      [keyOf('a.md')]: draft('newer', 500), [offerKeyOf('a.md')]: [draft('older', 400)],
    })
    expect(up()).toMatchObject({ kind: 'draft', at: 500 })
    type('mine')
    const release = held('storage.delete')
    store.dropNotice(instance)
    const discarded = notes.discard(instance)
    await flush()
    await outside()
    release()
    await discarded
    expect(up()).toEqual({ kind: 'outside', instance, path: 'a.md' })
    expect(JSON.stringify(space.get(offerKeyOf('a.md')))).toContain('older')
    keepMine()
    expect(up()).toMatchObject({ kind: 'draft', at: 400 })
    expect(await notes.save(instance)).toBe('saved')
    expect(files.get('a.md')?.text).toBe('mine')
    expect(JSON.stringify([...space.values()])).toContain('older')
  })

  it('waits behind it when a Restore still under way finds another, and comes once Keep mine answered it', async () => {
    const { notes, store, space, files, held, outside, keepMine, up, instance } = await typed({
      [keyOf('a.md')]: draft('newer', 500), [offerKeyOf('a.md')]: [draft('older', 400)],
    })
    const release = held('storage.set')
    notes.restore(instance)
    store.dropNotice(instance)
    await flush()
    await outside()
    release()
    await flush()
    expect(up()).toEqual({ kind: 'outside', instance, path: 'a.md' })
    expect(space.get(keyOf('a.md'))).toMatchObject({ text: 'newer' })
    expect(JSON.stringify(space.get(offerKeyOf('a.md')))).toContain('older')
    keepMine()
    expect(up()).toMatchObject({ kind: 'draft', at: 400 })
    expect(await notes.save(instance)).toBe('saved')
    expect(files.get('a.md')?.text).toBe('newer')
    expect(JSON.stringify([...space.values()])).toContain('older')
  })

  // A note whose draft couldn't be read as it opened, so the first draft kept of what is typed finds it
  async function unread() {
    const window = started()
    const { core, space } = window
    space.set(keyOf('a.md'), draft('older', 400))
    const get = core.answers['storage.get']!
    core.answers['storage.get'] = () => ({ ok: false, refusal: { code: 'failed' } })
    const instance = await window.notes.open('a.md')
    core.answers['storage.get'] = get
    const up = () => window.store.snapshot().notices.get(instance)
    expect(up()).toBeUndefined()
    window.views.type(instance, 'mine')
    window.notes.changed(instance)
    window.saveOutside('a.md', 'theirs')
    core.event('luoshu.outside', 'a.md')
    await flush()
    expect(up()).toEqual({ kind: 'outside', instance, path: 'a.md' })
    await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS)
    return { ...window, instance, up }
  }

  it('waits behind it when keeping the typed text finds one, and comes after the text a Reload took over', async () => {
    const { notes, store, views, space, files, up, instance } = await unread()
    expect(up()).toEqual({ kind: 'outside', instance, path: 'a.md' })
    expect(space.get(keyOf('a.md'))).toMatchObject({ text: 'mine' })
    expect(JSON.stringify(space.get(offerKeyOf('a.md')))).toContain('older')
    store.dropNotice(instance)
    await notes.reload(instance)
    expect(views.texts.get(instance)).toBe('theirs')
    expect(up()).toMatchObject({ kind: 'draft', at: 1000 })
    store.dropNotice(instance)
    await notes.discard(instance)
    expect(up()).toMatchObject({ kind: 'draft', at: 400, another: true })
    expect(files.get('a.md')?.text).toBe('theirs')
  })

  it('comes once a notice that took the outside one\'s place is dismissed, and a later one waits for nothing', async () => {
    const { notes, store, core, up, instance, type, held, outside } = await typed({
      [keyOf('a.md')]: draft('newer', 500), [offerKeyOf('a.md')]: [draft('older', 400)],
    })
    type('mine')
    await outside()
    core.answers['luoshu.write'] = () => ({ ok: false, refusal: { code: 'failed' } })
    expect(await notes.save(instance)).toBe('refused')
    expect(up()).toMatchObject({ kind: 'refused' })
    store.dropNotice(instance)
    notes.offerAgain(instance)
    expect(up()).toMatchObject({ kind: 'draft', at: 500 })
    const release = held('storage.delete')
    store.dropNotice(instance)
    const discarded = notes.discard(instance)
    release()
    await discarded
    expect(up()).toMatchObject({ kind: 'draft', at: 400 })
  })
})

// EP-19.61: a Reload puts the file's text over the buffer only once all that is in it is kept
describe('text that comes into the tab while a Reload reads the note', () => {
  const texts = (space: Map<string, unknown>) => JSON.stringify([...space.values()])

  // The note changed outside under unsaved text, Reload pressed and its read not answered yet
  async function reloading(kept: Record<string, unknown> = {}) {
    const window = started()
    const { notes, views, core, space, store } = window
    for (const [key, value] of Object.entries(kept)) space.set(key, value)
    const instance = await notes.open('a.md')
    const type = (text: string) => {
      views.type(instance, text)
      notes.changed(instance)
    }
    type('mine')
    window.saveOutside('a.md', 'theirs')
    core.event('luoshu.outside', 'a.md')
    await flush()
    const read = core.answers['luoshu.read']!
    const gate = Promise.withResolvers<void>()
    core.answers['luoshu.read'] = async (args, sent) => {
      const answer = await read(args, sent)
      await gate.promise
      return answer
    }
    store.dropNotice(instance)
    const reloaded = notes.reload(instance)
    await flush()
    expect(views.texts.get(instance)).toBe('mine')
    const answered = async () => {
      gate.resolve()
      await reloaded
    }
    return { ...window, instance, type, answered, up: () => store.snapshot().notices.get(instance) }
  }

  it('is kept as a draft when typed, which is offered and brought back by Restore', async () => {
    const { notes, views, space, files, type, answered, up, instance } = await reloading()
    type('mine and more')
    await answered()
    expect(views.texts.get(instance)).toBe('theirs')
    expect(notes.opened.get(instance)).toMatchObject({ dirty: false, version: 'v-theirs' })
    expect(texts(space)).toContain('mine and more')
    expect(files.get('a.md')?.text).toBe('theirs')
    expect(up()).toMatchObject({ kind: 'draft', at: 1000 })
    notes.restore(instance)
    expect(views.texts.get(instance)).toBe('mine and more')
  })

  it('stays in the tab when typed and it can\'t be kept', async () => {
    const { views, core, type, answered, up, notes, instance, space, files } = await reloading()
    type('mine and more')
    core.answers['storage.set'] = () => ({ ok: false, refusal: { code: 'failed', reason: 'quota' } })
    await answered()
    expect(views.texts.get(instance)).toBe('mine and more')
    expect(notes.opened.get(instance)).toMatchObject({ dirty: true, version: 'v-note a' })
    expect(up()).toMatchObject({ kind: 'refused', reason: 'quota' })
    // The draft from before the first read, and the file, as they were
    expect(space.get(keyOf('a.md'))).toMatchObject({ text: 'mine' })
    expect(files.get('a.md')?.text).toBe('theirs')
  })

  it('is kept when a Restore brought it, and so is the text it took the place of', async () => {
    const { notes, views, space, files, answered, up, store, instance } = await reloading({
      [keyOf('a.md')]: { path: 'a.md', base: 'v-note a', text: 'older', at: 500, edits: [] },
    })
    notes.restore(instance)
    expect(views.texts.get(instance)).toBe('older')
    await answered()
    await flush()
    expect(views.texts.get(instance)).toBe('theirs')
    expect(files.get('a.md')?.text).toBe('theirs')
    expect(texts(space)).toContain('older')
    expect(texts(space)).toContain('mine')
    // One after the other is offered
    const offered: string[] = []
    while (up()?.kind === 'draft') {
      offered.push(notes.opened.get(instance)!.draft!.text)
      store.dropNotice(instance)
      await notes.discard(instance)
    }
    expect(offered.sort()).toEqual(['mine', 'older'])
  })
})

// EP-19.48: a Reload puts the file's text in the tab, so the answer of a save sent before says nothing of that text
describe('a save refused after a Reload took the file\'s text', () => {
  // Two saves with no gap, the note changed outside after the first landed and Reload pressed before the second was
  // answered. code is what the second one answers
  async function between(code: 'stale' | 'locked') {
    const window = started()
    const { notes, views, core, files, space, store, locked, saveOutside } = window
    const instance = await notes.open('a.md')
    const type = (text: string) => {
      views.type(instance, text)
      notes.changed(instance)
    }
    type('one')
    const write = core.answers['luoshu.write']!
    const answers: PromiseWithResolvers<void>[] = []
    core.answers['luoshu.write'] = async (args, sent) => {
      const answer = await write(args, sent)
      if (answers.length === 0) {
        saveOutside('a.md', 'theirs')
        if (code === 'locked') locked.add('a.md')
      }
      const gate = Promise.withResolvers<void>()
      answers.push(gate)
      await gate.promise
      return answer
    }
    const saves = [notes.save(instance), notes.save(instance)]
    await flush()
    type('one two')
    answers[0]!.resolve()
    await flush()
    expect(answers).toHaveLength(2)
    const up = () => store.snapshot().notices.get(instance)
    core.answers['luoshu.write'] = write
    return { ...window, instance, type, up, saves, second: answers[1]! }
  }

  it.each(['stale', 'locked'] as const)('leaves the draft offer up and the tab saved when it answers %s', async code => {
    const { notes, views, files, space, instance, up, saves, second } = await between(code)
    await notes.reload(instance)
    expect(up()).toMatchObject({ kind: 'draft' })
    second.resolve()
    expect(await saves[1]).toBe(code)
    expect(views.texts.get(instance)).toBe('theirs')
    expect(notes.opened.get(instance)).toMatchObject({ dirty: false, version: 'v-theirs' })
    expect(up()).toMatchObject({ kind: 'draft' })
    expect(files.get('a.md')?.text).toBe('theirs')
    expect(JSON.stringify([...space.values()])).toContain('one two')
    notes.restore(instance)
    expect(views.texts.get(instance)).toBe('one two')
  })

  it('leaves what is typed after the Reload to its next save, which lands', async () => {
    const { notes, files, instance, type, up, saves, second } = await between('stale')
    await notes.reload(instance)
    type('theirs and mine')
    second.resolve()
    await saves[1]
    expect(up()).toMatchObject({ kind: 'draft' })
    expect(await notes.save(instance)).toBe('saved')
    expect(files.get('a.md')?.text).toBe('theirs and mine')
  })

  it('leaves the draft offer up too when the Reload took it as the refused save kept its text', async () => {
    const { notes, core, views, space, instance, up, saves, second } = await between('stale')
    const read = core.answers['luoshu.read']!
    const reading = Promise.withResolvers<void>()
    core.answers['luoshu.read'] = async (args, sent) => {
      const answer = await read(args, sent)
      await reading.promise
      return answer
    }
    const reloaded = notes.reload(instance)
    await flush()
    const set = core.answers['storage.set']!
    const keeping = Promise.withResolvers<void>()
    core.answers['storage.set'] = async (args, sent) => {
      await keeping.promise
      return set(args, sent)
    }
    second.resolve()
    await flush()
    reading.resolve()
    await flush()
    keeping.resolve()
    await reloaded
    await saves[1]
    expect(views.texts.get(instance)).toBe('theirs')
    expect(notes.opened.get(instance)).toMatchObject({ dirty: false })
    expect(up()).toMatchObject({ kind: 'draft' })
    expect(JSON.stringify([...space.values()])).toContain('one two')
  })

  it('is told stale as before with no Reload', async () => {
    const { notes, files, space, instance, up, saves, second } = await between('stale')
    second.resolve()
    expect(await saves[1]).toBe('stale')
    expect(up()).toEqual({ kind: 'stale', instance, path: 'a.md' })
    expect(notes.opened.get(instance)).toMatchObject({ dirty: true })
    expect(files.get('a.md')?.text).toBe('theirs')
    expect(space.get(keyOf('a.md'))).toMatchObject({ text: 'one two' })
  })
})

// EP-19.64: a read made before hetu's own save reached the file holds older text, however the two are answered
describe('a Reload that crosses a save of hetu\'s own', () => {
  const settled = hashesSettled()

  // 'one' typed. disk lets the oldest write waiting reach the file and answer it, and reads answer in their own time
  async function crossing() {
    const window = started()
    const { notes, views, core } = window
    const instance = await notes.open('a.md')
    const type = (text: string) => {
      views.type(instance, text)
      notes.changed(instance)
    }
    type('one')
    const [write, read] = [core.answers['luoshu.write']!, core.answers['luoshu.read']!]
    const queue = { writes: [] as (() => void)[], answers: [] as (() => void)[], reads: [] as (() => void)[] }
    const waits = (list: (() => void)[]) => new Promise<void>(resolve => list.push(resolve))
    core.answers['luoshu.write'] = async (args, sent) => {
      await waits(queue.writes)
      const answer = await write(args, sent)
      await waits(queue.answers)
      return answer
    }
    core.answers['luoshu.read'] = async (args, sent) => {
      const answer = await read(args, sent)
      await waits(queue.reads)
      return answer
    }
    const next = async (kind: keyof typeof queue) => {
      queue[kind].shift()!()
      await settled()
    }
    // Everything still held let go, in turn, with what that brings
    const rest = async () => {
      for (let n = 0; n < 20; n++) {
        for (const kind of ['writes', 'answers', 'reads'] as const) while (queue[kind].length > 0) await next(kind)
        await settled()
      }
    }
    return { ...window, instance, type, queue, next, rest }
  }

  // What the tab shows is what the file holds, saved over its version, and nothing typed is lost
  const agrees = ({ notes, views, files, instance }: Awaited<ReturnType<typeof crossing>>, text: string) => {
    expect(files.get('a.md')?.text).toBe(text)
    expect(views.texts.get(instance)).toBe(text)
    expect(notes.opened.get(instance)).toMatchObject({ dirty: false, version: `v-${text}` })
  }

  it('waits for a save on its way when its read is answered first, so the save after it writes no older text', async () => {
    const made = await crossing()
    const { notes, instance, next, rest } = made
    const saves = [notes.save(instance), notes.save(instance)]
    await settled()
    const reloaded = notes.reload(instance)
    await settled()
    await next('reads')
    expect(made.views.texts.get(instance)).toBe('one')
    // It asks for nothing more until the save is answered
    expect(made.queue.reads).toHaveLength(0)
    await rest()
    await reloaded
    expect(await Promise.all(saves)).toEqual(['saved', 'saved'])
    agrees(made, 'one')
  })

  it.each([0, 1, 2, 3, 4, 5, 6, 8, 12])('takes no older text when the save is answered %s steps before its read', async steps => {
    const made = await crossing()
    const { notes, instance, queue, next, rest } = made
    const saved = notes.save(instance)
    await settled()
    const reloaded = notes.reload(instance)
    await settled()
    await next('writes')
    queue.answers.shift()!()
    for (let n = 0; n < steps; n++) await Promise.resolve()
    queue.reads.shift()!()
    await settled()
    await rest()
    await reloaded
    expect(await saved).toBe('saved')
    agrees(made, 'one')
  })

  it.each([0, 1, 2, 3, 4, 5, 6, 8, 12])('takes no older text when its read is answered %s steps before the save', async steps => {
    const made = await crossing()
    const { notes, instance, queue, next, rest } = made
    const saves = [notes.save(instance), notes.save(instance)]
    await settled()
    const reloaded = notes.reload(instance)
    await settled()
    await next('writes')
    queue.reads.shift()!()
    for (let n = 0; n < steps; n++) await Promise.resolve()
    queue.answers.shift()!()
    await settled()
    await rest()
    await reloaded
    await Promise.all(saves)
    agrees(made, 'one')
  })

  it('takes the text of an outside change at once, though a save over an older version is on its way', async () => {
    const made = await crossing()
    const { notes, views, instance, saveOutside, next, rest } = made
    const saved = notes.save(instance)
    await settled()
    saveOutside('a.md', 'theirs')
    const reloaded = notes.reload(instance)
    await settled()
    await next('reads')
    await reloaded
    expect(views.texts.get(instance)).toBe('theirs')
    await rest()
    expect(await saved).toBe('stale')
    agrees(made, 'theirs')
  })

  it('leaves what is typed right after it out of the draft it kept, a draft write waiting as it took the text', async () => {
    const made = await crossing()
    const { notes, core, views, space, instance, type, saveOutside, next, rest } = made
    saveOutside('a.md', 'theirs')
    const reloaded = notes.reload(instance)
    await settled()
    // One draft write under way and one more waiting behind it as the Reload takes the text
    const set = core.answers['storage.set']!
    const gate = Promise.withResolvers<void>()
    core.answers['storage.set'] = async (args, sent) => {
      await gate.promise
      return set(args, sent)
    }
    const kept = [notes.keepAll(), notes.keepAll()]
    await settled()
    await next('reads')
    expect(views.texts.get(instance)).toBe('theirs')
    type('theirs and more')
    gate.resolve()
    await settled()
    await rest()
    await Promise.all([reloaded, ...kept])
    await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS)
    expect(JSON.stringify([...space.values()])).toContain('"text":"one"')
    expect(JSON.stringify([...space.values()])).toContain('"text":"theirs and more"')
  })

  it('reads the note where it moved to, never another file now at the path it left', async () => {
    const made = await crossing()
    const { notes, core, files, views, instance, rest } = made
    // Moved and its place taken before the read, which the window hears of only after
    files.set('b.md', files.get('a.md')!)
    files.set('a.md', { text: 'another note', version: 'v-another note' })
    const reloaded = notes.reload(instance)
    await settled()
    const read = made.queue.reads.shift()!
    core.event('luoshu.changed', 'b.md', { from: 'a.md' })
    await settled()
    read()
    await settled()
    await rest()
    await reloaded
    expect(notes.opened.get(instance)).toMatchObject({ path: 'b.md', dirty: false, version: 'v-note a' })
    expect(views.texts.get(instance)).toBe('note a')
  })

  it('leaves the notice that the note is gone up when its own read finds none either', async () => {
    const made = await crossing()
    const { notes, core, files, store, instance, rest } = made
    files.delete('a.md')
    const reloaded = notes.reload(instance)
    await settled()
    core.event('luoshu.outside', 'a.md')
    await settled()
    made.queue.reads.pop()!()
    await settled()
    expect(store.snapshot().notices.get(instance)).toMatchObject({ kind: 'gone', kept: true })
    await rest()
    await reloaded
    expect(store.snapshot().notices.get(instance)).toMatchObject({ kind: 'gone', kept: true })
  })

  it('takes nothing from a file made at the path of a note that was removed while it read', async () => {
    const made = await crossing()
    const { notes, core, files, views, instance, rest } = made
    const reloaded = notes.reload(instance)
    await settled()
    files.delete('a.md')
    core.event('luoshu.outside', 'a.md')
    await settled()
    // The newest read says the note is gone, then the Reload's older one answers
    made.queue.reads.pop()!()
    await settled()
    expect(notes.opened.get(instance)).toMatchObject({ gone: true })
    await rest()
    await reloaded
    expect(views.texts.get(instance)).toBe('one')
    expect(notes.opened.get(instance)).toMatchObject({ gone: true, dirty: true })
  })
})

// EP-19.81: the tab's draft work reads its keys for the path they are for, however many moves came while it waited
describe('a note moved while its draft work waits', () => {
  const settled = hashesSettled()

  // 'first' kept as a draft by a Reload and 'second' typed since, its draft write waiting as the note moves
  async function movedWaiting(where: 'the reload' | 'the write' | 'another note', moves: string[]) {
    const window = started({ 'a.md': 'note a', 'c.md': 'c' })
    const { notes, views, core, files, space, clock } = window
    const [instance, other] = [await notes.open('a.md'), await notes.open('c.md')]
    const type = (text: string, id = instance) => {
      views.type(id, text)
      clock.at++
      notes.changed(id)
    }
    const gate = Promise.withResolvers<void>()
    const hold = (action: string) => {
      const answer = core.answers[action]!
      core.answers[action] = async (args, sent) => {
        await gate.promise
        return answer(args, sent)
      }
    }
    type('first')
    await notes.keepAll()
    if (where === 'the reload') hold('storage.get')
    const reloaded = notes.reload(instance)
    if (where !== 'the reload') await reloaded
    await flush()
    if (where === 'another note') {
      hold('storage.set')
      type('other', other)
      void notes.keepAll()
      await flush()
    }
    if (where === 'the write') hold('storage.get')
    type('second')
    await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS)
    for (let n = 0, from = 'a.md'; n < moves.length; from = moves[n++]!) {
      const to = moves[n]!
      files.set(to, files.get(from)!)
      files.delete(from)
      core.event('luoshu.changed', from)
      core.event('luoshu.changed', to, { from })
    }
    await flush()
    gate.resolve()
    await reloaded
    await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS)
    await settled()
    return { ...window, instance, path: moves.at(-1)!, drafts: () => [...space.values()].flat().flatMap(each => ((each as { text?: string }).text === undefined ? [] : [each as { path: string, text: string }])) }
  }

  it('offers the draft left after a Restore during which the note moved, whichever call it came at', async () => {
    for (let after = 1; after < 16; after++) {
      const window = started()
      const { notes, views, core, files, space, clock } = window
      const instance = await notes.open('a.md')
      // Two drafts kept by two Reloads, the newer on offer
      for (const text of ['older', 'newer']) {
        views.type(instance, text)
        clock.at++
        notes.changed(instance)
        await notes.reload(instance)
      }
      expect(notes.opened.get(instance)?.draft?.text).toBe('newer')
      let calls = 0
      for (const action of ['storage.get', 'storage.set', 'storage.delete']) {
        const answer = core.answers[action]!
        core.answers[action] = async (args, sent) => {
          if (++calls === after) {
            files.set('b.md', files.get('a.md')!)
            files.delete('a.md')
            core.event('luoshu.changed', 'b.md', { from: 'a.md' })
          }
          return answer(args, sent)
        }
      }
      notes.restore(instance)
      await settled()
      await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS)
      if (calls < after) break
      expect(notes.opened.get(instance)).toMatchObject({ path: 'b.md', draft: { text: 'older' } })
      const kept = JSON.stringify([...space.values()])
      expect(kept).toContain('"text":"older"')
      expect(kept).toContain('"text":"newer"')
    }
  })

  it('keeps it when the note moves again while the drafts of the first move are on their way', async () => {
    for (let after = 1; after < 12; after++) {
      const window = started()
      const { notes, views, core, files, space } = window
      const instance = await notes.open('a.md')
      const type = (text: string) => {
        views.type(instance, text)
        notes.changed(instance)
      }
      type('first')
      await notes.reload(instance)
      const move = (from: string, to: string) => {
        files.set(to, files.get(from)!)
        files.delete(from)
        core.event('luoshu.changed', to, { from })
      }
      // The second move at one storage call after another of the first one's work
      let calls = 0
      for (const action of ['storage.get', 'storage.set', 'storage.delete']) {
        const answer = core.answers[action]!
        core.answers[action] = async (args, sent) => {
          if (++calls === after) move('b.md', 'd.md')
          return answer(args, sent)
        }
      }
      type('second')
      move('a.md', 'b.md')
      await settled()
      await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS)
      await settled()
      expect(notes.opened.get(instance)?.path).toBe('d.md')
      const kept = JSON.stringify([...space.values()])
      expect(kept).toContain('"text":"first"')
      expect(kept).toContain('"text":"second"')
      expect(space.get(keyOf('d.md'))).toMatchObject({ path: 'd.md', text: 'second' })
    }
  })

  it.each([
    ['the reload', ['b.md']], ['the write', ['b.md']], ['another note', ['b.md']],
    ['the reload', ['b.md', 'd.md']], ['the write', ['b.md', 'd.md']], ['another note', ['b.md', 'd.md']],
  ] as const)('keeps the draft a Reload kept and the text typed since, %s holding it up, moved to %j', async (where, moves) => {
    const { notes, store, instance, path, space, drafts, files } = await movedWaiting(where, [...moves])
    expect(drafts().filter(draft => draft.text === 'first')).toEqual([expect.objectContaining({ path })])
    expect(space.get(keyOf(path))).toMatchObject({ path, text: 'second' })
    // Nothing left under a path it was at
    for (const left of ['a.md', ...moves.slice(0, -1)]) for (const key of [keyOf(left), offerKeyOf(left)]) expect(space.get(key)).toBeUndefined()
    expect(space.get(LIST)).not.toContain('a.md')
    expect(space.get(LIST)).toContain(path)
    expect(store.snapshot().notices.get(instance)).toMatchObject({ kind: 'draft' })
    notes.restore(instance)
    await flush()
    expect(notes.opened.get(instance)?.stored?.text).toBe('first')
    expect(drafts().map(draft => draft.text)).toContain('second')
    expect(files.get(path)?.text).toBe('note a')
  })
})

describe('an offer answered while a Reload looks for the next one', () => {
  const settled = hashesSettled()

  // The drafts typed and kept in the order given, each by a Reload but the last with more than one, the newest unanswered.
  // Then a Reload that holds what storage answers it. press answers the notice up as the bar's buttons do
  async function looking(...texts: string[]) {
    const window = started()
    const { notes, views, store, clock, core } = window
    const instance = await notes.open('a.md')
    for (const [n, text] of texts.entries()) {
      views.type(instance, text)
      clock.at++
      notes.changed(instance)
      if (n === 0 || n < texts.length - 1) await notes.reload(instance)
      await notes.keepAll()
      await settled()
    }
    const up = () => store.snapshot().notices.get(instance)
    const press = (what: 'restore' | 'discard') => {
      if (what === 'restore') notes.restore(instance)
      store.dropNotice(instance)
      if (what === 'discard') void notes.discard(instance)
    }
    const get = core.answers['storage.get']!
    const gate = Promise.withResolvers<void>()
    core.answers['storage.get'] = async (args, sent) => {
      await gate.promise
      return get(args, sent)
    }
    const reloaded = notes.reload(instance)
    await flush()
    expect(views.texts.get(instance)).toBe('note a')
    expect(up()).toMatchObject({ kind: 'draft' })
    expect(notes.opened.get(instance)?.draft?.text).toBe(texts[0])
    const answered = async () => {
      gate.resolve()
      await reloaded
      await settled()
    }
    return { ...window, instance, up, press, answered, offered: () => notes.opened.get(instance)!.draft?.text ?? null }
  }

  it('deletes the draft discarded as the note went before the look of a Reload began', async () => {
    const { notes, views, store, clock, core, files, space } = started()
    const instance = await notes.open('a.md')
    const type = (text: string) => {
      views.type(instance, text)
      clock.at++
      notes.changed(instance)
    }
    type('older')
    await notes.reload(instance)
    await settled()
    // The Reload's look waits behind a write of the same text held on its way, and the note goes meanwhile
    const reading = heldRead(core)
    const reloaded = notes.reload(instance)
    await settled()
    type('newer')
    void notes.keepAll()
    await settled()
    const set = core.answers['storage.set']!
    const gate = Promise.withResolvers<void>()
    core.answers['storage.set'] = async (args, sent) => {
      await gate.promise
      return set(args, sent)
    }
    void notes.keepAll()
    await settled()
    reading()
    await settled()
    files.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    await settled()
    expect(notes.opened.get(instance)).toMatchObject({ gone: true, dirty: false, draft: { text: 'older' } })
    store.dropNotice(instance)
    void notes.discard(instance)
    gate.resolve()
    await reloaded
    await settled()
    expect(textsIn(space)).toEqual(['newer'])
  })

  it('leaves no notice of the one draft discarded, nor anything a Restore brings back', async () => {
    const { views, space, instance, up, press, answered, offered } = await looking('older')
    press('discard')
    await answered()
    expect(textsIn(space)).toEqual([])
    expect(up()).toBeUndefined()
    expect(offered()).toBeNull()
    press('restore')
    expect(views.texts.get(instance)).toBe('note a')
  })

  it('offers nothing once the one draft is restored, as it is the text in the tab', async () => {
    const { notes, views, space, instance, up, press, answered, offered } = await looking('older')
    press('restore')
    await answered()
    expect(views.texts.get(instance)).toBe('older')
    expect(notes.opened.get(instance)?.dirty).toBe(true)
    expect(textsIn(space)).toEqual(['older'])
    expect(up()).toBeUndefined()
    expect(offered()).toBeNull()
  })

  it('deletes both of two drafts discarded, the second as soon as it is offered', async () => {
    const { space, store, up, press, answered } = await looking('older', 'newer')
    press('discard')
    const tell = store.setNotice.bind(store)
    let more = true
    store.setNotice = (notice, over) => {
      const told = tell(notice, over)
      if (more && notice.kind === 'draft') {
        more = false
        press('discard')
      }
      return told
    }
    await answered()
    expect(more).toBe(false)
    expect(textsIn(space)).toEqual([])
    expect(up()).toBeUndefined()
  })

  it.each(['restore', 'discard'] as const)('acts on the draft that was up when the note moves meanwhile, with %s', async what => {
    const { notes, views, files, core, space, instance, press, answered, offered } = await looking('older', 'newer')
    press(what)
    files.set('b.md', files.get('a.md')!)
    files.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    core.event('luoshu.changed', 'b.md', { from: 'a.md' })
    await answered()
    expect(notes.opened.get(instance)).toMatchObject({ path: 'b.md', gone: false })
    expect(views.texts.get(instance)).toBe(what === 'restore' ? 'older' : 'note a')
    expect(textsIn(space)).toEqual(what === 'restore' ? ['newer', 'older'] : ['newer'])
    expect(offered()).toBe('newer')
  })

  it.each(['restore', 'discard'] as const)('acts on the draft that was up when the note goes meanwhile, with %s', async what => {
    const { notes, files, core, space, instance, up, press, answered, offered } = await looking('older')
    press(what)
    files.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    await flush()
    await answered()
    expect(notes.opened.get(instance)?.gone).toBe(true)
    expect(textsIn(space)).toEqual(what === 'restore' ? ['older'] : [])
    expect(offered()).toBeNull()
    expect(up()).toMatchObject({ kind: 'gone', kept: what === 'restore' })
  })

  it('deletes the draft discarded as the tab of a removed note is about to look for what to offer', async () => {
    const window = started()
    const { notes, views, store, clock, files, core, space } = window
    const instance = await notes.open('a.md')
    const type = (text: string) => {
      views.type(instance, text)
      clock.at++
      notes.changed(instance)
    }
    type('older')
    await notes.reload(instance)
    type('newer')
    await notes.keepAll()
    await settled()
    // Two writes under the gone key, each held: the text as the note went, then what was typed on. The look waits behind
    // the second
    const set = core.answers['storage.set']!
    const gates = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    let writes = 0
    core.answers['storage.set'] = async (args, sent) => {
      if ((args as { key: string }).key === goneKeyOf('a.md')) await gates[writes++]?.promise
      return set(args, sent)
    }
    files.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    await vi.waitFor(() => expect(writes).toBe(1), { interval: 1 })
    type('newer still')
    void notes.keepAll()
    gates[0]!.resolve()
    await vi.waitFor(() => expect(writes).toBe(2), { interval: 1 })
    await settled()
    expect(notes.opened.get(instance)?.draft?.text).toBe('older')
    store.dropNotice(instance)
    void notes.discard(instance)
    gates[1]!.resolve()
    await settled()
    expect(textsIn(space)).toEqual(['newer still'])
    expect(store.snapshot().notices.get(instance)).toMatchObject({ kind: 'gone', kept: true })
  })

  it('deletes a draft discarded as the note moves while the delete waits its turn', async () => {
    const { notes, views, core, files, space } = started()
    const instance = await notes.open('a.md')
    views.type(instance, 'older')
    notes.changed(instance)
    await notes.reload(instance)
    await settled()
    expect(notes.opened.get(instance)?.draft?.text).toBe('older')
    // The list on its way to storage for another note holds the turns
    const set = core.answers['storage.set']!
    const gate = Promise.withResolvers<void>()
    core.answers['storage.set'] = async (args, sent) => {
      await gate.promise
      return set(args, sent)
    }
    files.set('other.md', { text: 'other', version: 'v-other' })
    const other = await notes.open('other.md')
    views.type(other, 'typed there')
    notes.changed(other)
    void notes.keepAll()
    await settled()
    const discarded = notes.discard(instance)
    await settled()
    files.set('b.md', files.get('a.md')!)
    files.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    core.event('luoshu.changed', 'b.md', { from: 'a.md' })
    gate.resolve()
    await discarded
    await settled()
    expect(notes.opened.get(instance)).toMatchObject({ path: 'b.md', draft: null })
    expect(textsIn(space)).toEqual(['typed there'])
    expect(space.get(LIST)).toEqual(['other.md'])
  })

  it('keeps and offers text typed over a Restore whose step ran after a Reload took the file\'s text, as a save lands', async () => {
    const { notes, views, clock, core, space, saveOutside } = started()
    const instance = await notes.open('a.md')
    const type = (text: string) => {
      views.type(instance, text)
      clock.at++
      notes.changed(instance)
    }
    type('older')
    await notes.reload(instance)
    await settled()
    expect(notes.opened.get(instance)?.draft?.text).toBe('older')
    // The second Reload's write of the text is slow and so is its read of the note, the first one's are not
    const set = core.answers['storage.set']!
    const gate = Promise.withResolvers<void>()
    let writes = 0
    core.answers['storage.set'] = async (args, sent) => {
      if ((args as { key: string }).key === keyOf('a.md') && ++writes === 2) await gate.promise
      return set(args, sent)
    }
    const answer = heldWrite(core)
    const saved = notes.save(instance)
    await flush()
    saveOutside('a.md', 'theirs')
    const reloads = [notes.reload(instance), notes.reload(instance)]
    notes.restore(instance)
    type('typed over it')
    answer()
    await vi.waitFor(() => expect(writes).toBe(2), { interval: 1 })
    await vi.waitFor(() => expect(views.texts.get(instance)).toBe('theirs'), { interval: 1 })
    const read = heldRead(core)
    gate.resolve()
    await settled()
    read()
    await Promise.all([saved, ...reloads])
    await settled()
    expect(notes.opened.get(instance)?.draft?.text).toBe('typed over it')
    type('typed later')
    await notes.keepAll()
    await settled()
    expect(textsIn(space)).toEqual(['typed later', 'typed over it'])
  })

  it('acts on the draft that was up when a closed tab is opened again with another one meanwhile', async () => {
    const { notes, views, store, clock, core, space } = started()
    const type = async (instance: string, text: string) => {
      views.type(instance, text)
      clock.at++
      notes.changed(instance)
      await notes.keepAll()
      await settled()
    }
    const closed = await notes.open('a.md')
    const was = notes.opened.get(closed)!
    await type(closed, 'closed with')
    expect(await notes.close(closed, () => {})).toBe(true)
    const instance = await notes.open('a.md')
    await type(instance, 'newer')
    await notes.reload(instance)
    await settled()
    expect(notes.opened.get(instance)?.draft?.text).toBe('newer')
    // The closed tab's draft is found by the second read, then looked for in the open tab's turn, where the press comes
    const get = core.answers['storage.get']!
    const gate = Promise.withResolvers<void>()
    let reads = 0
    core.answers['storage.get'] = async (args, sent) => {
      if (++reads > 2) await gate.promise
      return get(args, sent)
    }
    const opened = notes.openClosed(was)
    await vi.waitFor(() => expect(reads).toBe(3), { interval: 1 })
    store.dropNotice(instance)
    void notes.discard(instance)
    gate.resolve()
    await opened
    await settled()
    expect(textsIn(space)).toEqual(['closed with'])
    expect(notes.opened.get(instance)?.draft?.text).toBe('closed with')
  })

  // 'older' on offer and 'newer' kept by a Reload whose look for the draft to offer isn't over at the press
  it.each(['restore', 'discard'] as const)('keeps the draft the Reload kept, with %s', async press => {
    const { notes, views, core, space, instance, type, up } = await (async () => {
      const window = started()
      const { notes, views, store, clock } = window
      const instance = await notes.open('a.md')
      const type = (text: string) => {
        views.type(instance, text)
        clock.at++
        notes.changed(instance)
      }
      return { ...window, instance, type, up: () => store.snapshot().notices.get(instance) }
    })()
    type('older')
    await notes.reload(instance)
    expect(up()).toMatchObject({ kind: 'draft' })
    type('newer')
    await notes.keepAll()
    const get = core.answers['storage.get']!
    const gate = Promise.withResolvers<void>()
    core.answers['storage.get'] = async (args, sent) => {
      await gate.promise
      return get(args, sent)
    }
    const reloaded = notes.reload(instance)
    await flush()
    expect(views.texts.get(instance)).toBe('note a')
    void notes[press](instance)
    gate.resolve()
    await reloaded
    await settled()
    await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS)
    const kept = [...space.values()].flat().map(each => (each as { text?: string }).text).filter(text => text !== undefined)
    expect(kept.sort()).toEqual(press === 'restore' ? ['newer', 'older'] : ['newer'])
    expect(views.texts.get(instance)).toBe(press === 'restore' ? 'older' : 'note a')
    expect(notes.opened.get(instance)?.draft?.text).toBe('newer')
    expect(up()).toMatchObject({ kind: 'draft' })
  })
})

// EP-19.42: hetu's own save is no outside change, so a save beside another of the note goes after it, over the version
// that one made. Only a change hetu didn't make is refused stale
describe('two saves of one note at once', () => {
  // A note with text typed, its writes done and answered as they are let go, all sent by then at once
  async function typedHeld() {
    const window = started()
    const { notes, views, core } = window
    const instance = await notes.open('a.md')
    const type = (text: string) => {
      views.type(instance, text)
      notes.changed(instance)
    }
    type('one')
    const write = core.answers['luoshu.write']!
    const gates: (() => void)[] = []
    core.answers['luoshu.write'] = async (args, sent) => {
      await new Promise<void>(resolve => gates.push(resolve))
      return write(args, sent)
    }
    const letGo = async () => {
      gates.splice(0).forEach(gate => gate())
      await flush()
    }
    const written = () => core.calls('luoshu.write').map(call => call.args)
    return { ...window, instance, type, letGo, written }
  }

  it('both land with nothing told, the second over the version the first made', async () => {
    const { notes, instance, letGo, written, files, told, space } = await typedHeld()
    const saves = Promise.all([notes.save(instance), notes.save(instance)])
    await letGo()
    await letGo()
    expect(await saves).toEqual(['saved', 'saved'])
    expect(written()).toEqual([{ path: 'a.md', text: 'one', baseVersion: 'v-note a' }, { path: 'a.md', text: 'one', baseVersion: 'v-one' }])
    expect(files.get('a.md')?.text).toBe('one')
    expect(told).toEqual([])
    expect(notes.opened.get(instance)).toMatchObject({ dirty: false, version: 'v-one' })
    expect(space.has(keyOf('a.md'))).toBe(false)
  })

  it('go one after another when three are asked with no gap, none refused', async () => {
    const { notes, instance, letGo, written, told } = await typedHeld()
    const saves = Promise.all([notes.save(instance), notes.save(instance), notes.save(instance)])
    await flush()
    expect(written()).toHaveLength(1)
    await letGo()
    expect(written()).toHaveLength(2)
    await letGo()
    expect(written()).toHaveLength(3)
    await letGo()
    expect(await saves).toEqual(['saved', 'saved', 'saved'])
    expect(written().map(args => (args as { baseVersion: string }).baseVersion)).toEqual(['v-note a', 'v-one', 'v-one'])
    expect(told).toEqual([])
  })

  it('leave the last text typed in the file, a letter typed between them and one after both', async () => {
    const { notes, instance, type, letGo, files, told } = await typedHeld()
    const first = notes.save(instance)
    type('one two')
    const second = notes.save(instance)
    type('one two three')
    await letGo()
    await letGo()
    expect(await Promise.all([first, second])).toEqual(['saved', 'saved'])
    expect(files.get('a.md')?.text).toBe('one two three')
    expect(told).toEqual([])
    expect(notes.opened.get(instance)).toMatchObject({ dirty: false, version: 'v-one two three' })
  })

  it('refuse the second stale when another program wrote the note between them', async () => {
    const { notes, instance, type, letGo, files, told, space, saveOutside } = await typedHeld()
    const first = notes.save(instance)
    type('one two')
    const second = notes.save(instance)
    await letGo()
    expect(await first).toBe('saved')
    saveOutside('a.md', 'theirs')
    await letGo()
    expect(await second).toBe('stale')
    expect(files.get('a.md')?.text).toBe('theirs')
    expect(told).toEqual([{ kind: 'stale', instance, path: 'a.md' }])
    expect(space.get(keyOf('a.md'))).toMatchObject({ text: 'one two', base: 'v-one' })
  })

  it('are both refused stale when the note changed outside before them', async () => {
    const { notes, instance, letGo, files, saveOutside } = await typedHeld()
    saveOutside('a.md', 'theirs')
    const saves = Promise.all([notes.save(instance), notes.save(instance)])
    await letGo()
    await letGo()
    expect(await saves).toEqual(['stale', 'stale'])
    expect(files.get('a.md')?.text).toBe('theirs')
  })

  it('both land with Take over beside a save', async () => {
    const { notes, instance, type, letGo, files, told, locked } = await typedHeld()
    locked.add('a.md')
    const refused = notes.save(instance)
    await letGo()
    expect(await refused).toBe('locked')
    told.length = 0
    // Whoever held it let go, so the save beside the take over lands too
    locked.clear()
    type('one two')
    const saves = Promise.all([notes.save(instance), notes.takeOver(instance)])
    await letGo()
    await letGo()
    expect(await saves).toEqual(['saved', 'saved'])
    expect(files.get('a.md')?.text).toBe('one two')
    expect(told).toEqual([])
  })

  it('both land when a save is asked while a quit\'s is on its way', async () => {
    const { notes, core, instance, type, letGo, files, told } = await typedHeld()
    core.event('core.quitting')
    await vi.waitFor(() => expect(core.calls('luoshu.write')).toHaveLength(1), { interval: 1 })
    type('one two')
    const saved = notes.save(instance)
    let ended = false
    void saved.finally(() => { ended = true })
    await vi.waitFor(async () => {
      await letGo()
      expect(ended).toBe(true)
    }, { interval: 1 })
    expect(await saved).toBe('saved')
    expect(files.get('a.md')?.text).toBe('one two')
    expect(told).toEqual([])
  })

  it('make the second over the version Keep mine took while the first was on its way', async () => {
    const { notes, core, instance, letGo, files, saveOutside } = await typedHeld()
    const first = notes.save(instance)
    saveOutside('a.md', 'theirs')
    core.event('luoshu.outside', 'a.md')
    await flush()
    const second = notes.save(instance)
    notes.keepMine(instance)
    await letGo()
    await letGo()
    expect(await Promise.all([first, second])).toEqual(['stale', 'saved'])
    expect(files.get('a.md')?.text).toBe('one')
  })

  it('write the second nowhere once the note went while it waited, its text kept as a draft', async () => {
    const { notes, core, instance, type, letGo, written, files, space } = await typedHeld()
    const first = notes.save(instance)
    type('one two')
    const second = notes.save(instance)
    files.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    await flush()
    await letGo()
    await first
    expect(await second).toBe('gone')
    expect(written()).toHaveLength(1)
    expect(files.has('a.md')).toBe(false)
    expect(space.get(goneKeyOf('a.md'))).toMatchObject({ text: 'one two' })
  })

  // The core tells of the first as the second goes out, and a slow read of it answers after the second landed
  it('take nothing from a read of the first that answers once the second landed', async () => {
    const { notes, views, core, instance, type, letGo, files, told } = await typedHeld()
    const first = notes.save(instance)
    type('one two')
    const second = notes.save(instance)
    await letGo()
    expect(await first).toBe('saved')
    const release = heldRead(core)
    core.event('luoshu.changed', 'a.md')
    await flush()
    await letGo()
    expect(await second).toBe('saved')
    type('one two three')
    release()
    await flush()
    expect(told).toEqual([])
    expect(views.replaced).toEqual([])
    expect(notes.opened.get(instance)?.version).toBe('v-one two')
    expect(files.get('a.md')?.text).toBe('one two')
  })

  it('hide no outside change read while the second was on its way', async () => {
    const { notes, core, instance, type, letGo, told, saveOutside } = await typedHeld()
    const first = notes.save(instance)
    type('one two')
    const second = notes.save(instance)
    await letGo()
    await first
    const release = heldRead(core)
    core.event('luoshu.changed', 'a.md')
    await flush()
    await letGo()
    await second
    type('one two three')
    saveOutside('a.md', 'theirs')
    release()
    await flush()
    expect(told).toEqual([{ kind: 'outside', instance, path: 'a.md' }])
  })
})

// The answers to the next write held until let go, the write done first as the core does it
function heldWrite(core: ReturnType<typeof started>['core']) {
  const write = core.answers['luoshu.write']!
  let release = () => {}
  const gate = new Promise<void>(resolve => {
    release = resolve
  })
  core.answers['luoshu.write'] = async (args, sent) => {
    core.answers['luoshu.write'] = write
    const answer = await write(args, sent)
    await gate
    return answer
  }
  return release
}

// EP-19.54: the save named the path the note left, so the core refuses it over hetu's own move and not over a change
describe('a save sent as hetu moves the note', () => {
  // 'mine' typed and its save on its way, which reaches the core once let go, as one waiting on the move's locks does
  async function sentHeld() {
    const window = started()
    const { notes, views, core, files } = window
    const instance = await notes.open('a.md')
    const type = (text: string) => {
      views.type(instance, text)
      notes.changed(instance)
    }
    type('mine')
    const write = core.answers['luoshu.write']!
    const gates: (() => void)[] = []
    core.answers['luoshu.write'] = async (args, sent) => {
      await new Promise<void>(resolve => gates.push(resolve))
      return write(args, sent)
    }
    const letGo = async () => {
      gates.shift()!()
      await flush()
    }
    const move = async (from: string, to: string) => {
      files.set(to, files.get(from)!)
      files.delete(from)
      core.event('luoshu.changed', from)
      core.event('luoshu.changed', to, { from })
      await flush()
    }
    const written = () => core.calls('luoshu.write').map(call => (call.args as { path: string }).path)
    // The keys of a path are worked out off this thread, so the turns are real ones
    const answered = async (saved: Promise<string>) => {
      let ended = false
      void saved.finally(() => { ended = true })
      await vi.waitFor(async () => {
        while (gates.length > 0) await letGo()
        expect(ended).toBe(true)
      }, { interval: 1 })
      return saved
    }
    return { ...window, instance, type, letGo, move, written, answered }
  }

  it('lands at the new path with nothing told, no draft left and nothing at the old path', async () => {
    const { notes, instance, move, written, answered, files, space, told } = await sentHeld()
    const saved = notes.save(instance)
    await flush()
    await move('a.md', 'b.md')
    expect(await answered(saved)).toBe('saved')
    expect(written()).toEqual(['a.md', 'b.md'])
    expect([...files]).toEqual([['b.md', { text: 'mine', version: 'v-mine' }]])
    expect(told).toEqual([])
    expect(notes.opened.get(instance)).toMatchObject({ path: 'b.md', dirty: false, version: 'v-mine' })
    expect(space.has(keyOf('a.md')) || space.has(keyOf('b.md'))).toBe(false)
  })

  it('lands where the note is after a second move beside the save sent again, with what was typed since', async () => {
    const { notes, instance, type, letGo, move, written, answered, files, told } = await sentHeld()
    const saved = notes.save(instance)
    await flush()
    await move('a.md', 'b.md')
    type('mine and more')
    await letGo()
    await move('b.md', 'd.md')
    expect(await answered(saved)).toBe('saved')
    expect(written()).toEqual(['a.md', 'b.md', 'd.md'])
    expect([...files]).toEqual([['d.md', { text: 'mine and more', version: 'v-mine and more' }]])
    expect(told).toEqual([])
  })

  it('lands with a second save waiting behind it', async () => {
    const { notes, instance, move, answered, files, told } = await sentHeld()
    const saves = Promise.all([notes.save(instance), notes.save(instance)])
    await flush()
    await move('a.md', 'b.md')
    expect(await answered(saves.then(all => all.join()))).toBe('saved,saved')
    expect([...files.keys()]).toEqual(['b.md'])
    expect(files.get('b.md')?.text).toBe('mine')
    expect(told).toEqual([])
  })

  it('writes over neither a note made at the old path since nor another program\'s text at the new one', async () => {
    const { notes, instance, move, answered, files, space, told, saveOutside } = await sentHeld()
    const saved = notes.save(instance)
    await flush()
    await move('a.md', 'b.md')
    saveOutside('a.md', 'another note')
    saveOutside('b.md', 'theirs')
    expect(await answered(saved)).toBe('stale')
    expect(files.get('a.md')?.text).toBe('another note')
    expect(files.get('b.md')?.text).toBe('theirs')
    expect(told).toEqual([{ kind: 'stale', instance, path: 'b.md' }])
    expect(space.get(keyOf('b.md'))).toMatchObject({ path: 'b.md', text: 'mine' })
  })

  it('writes over no text of another program at the new path that the tab was told of', async () => {
    const { notes, core, instance, move, answered, files, up, saveOutside } = await (async () => {
      const window = await sentHeld()
      return { ...window, up: () => window.store.snapshot().notices.get(window.instance) }
    })()
    const saved = notes.save(instance)
    await flush()
    await move('a.md', 'b.md')
    saveOutside('b.md', 'theirs')
    core.event('luoshu.outside', 'b.md')
    await flush()
    expect(up()).toMatchObject({ kind: 'outside' })
    expect(await answered(saved)).toBe('stale')
    expect(files.get('b.md')?.text).toBe('theirs')
    expect(notes.opened.get(instance)).toMatchObject({ dirty: true, version: 'v-note a' })
  })

  it('lands at the new path too when the old one answers locked', async () => {
    const { notes, instance, move, written, answered, files, told, locked } = await sentHeld()
    const saved = notes.save(instance)
    await flush()
    await move('a.md', 'b.md')
    locked.add('a.md')
    expect(await answered(saved)).toBe('saved')
    expect(written()).toEqual(['a.md', 'b.md'])
    expect(files.get('b.md')?.text).toBe('mine')
    expect(told).toEqual([])
  })

  it('is told locked only when the note is locked at the new path', async () => {
    const { notes, instance, move, written, answered, locked, told, files } = await sentHeld()
    const saved = notes.save(instance)
    await flush()
    await move('a.md', 'b.md')
    locked.add('b.md')
    expect(await answered(saved)).toBe('locked')
    expect(written()).toEqual(['a.md', 'b.md'])
    expect(files.get('b.md')?.text).toBe('note a')
    expect(told).toEqual([{ kind: 'locked', instance, path: 'b.md' }])
  })

  it('is not sent again once a Reload took the file\'s text', async () => {
    const { notes, views, instance, type, move, written, answered, files, saveOutside } = await sentHeld()
    const saved = notes.save(instance)
    await flush()
    await move('a.md', 'b.md')
    saveOutside('b.md', 'theirs')
    await notes.reload(instance)
    expect(views.texts.get(instance)).toBe('theirs')
    type('theirs and more')
    expect(await answered(saved)).toBe('stale')
    expect(written()).toEqual(['a.md'])
    expect(files.get('b.md')?.text).toBe('theirs')
  })
})

// EP-19.55: the save landed and another program wrote over it before the answer, so the text in the tab is not the file's
describe('an outside change told before a save\'s answer', () => {
  async function toldBefore(typed: string | null) {
    const window = started()
    const { notes, views, core, saveOutside, store } = window
    const instance = await notes.open('a.md')
    if (typed !== null) {
      views.type(instance, typed)
      notes.changed(instance)
    }
    const release = heldWrite(core)
    const saved = notes.save(instance)
    await flush()
    saveOutside('a.md', 'theirs')
    core.event('luoshu.outside', 'a.md')
    await flush()
    const up = () => store.snapshot().notices.get(instance)
    expect(up()).toEqual({ kind: 'outside', instance, path: 'a.md' })
    return { ...window, instance, release, saved, up }
  }

  // The page leaves a notice told during a save up while the note is unsaved
  it.each([['typed before the save', 'mine'], ['no change to save', null]])('leaves the text unsaved with nothing typed on, %s', async (_, typed) => {
    const { notes, views, files, space, instance, release, saved, up } = await toldBefore(typed)
    release()
    expect(await saved).toBe('saved')
    const text = typed ?? 'note a'
    expect(notes.opened.get(instance)).toMatchObject({ dirty: true, told: 'v-theirs' })
    expect(up()).toEqual({ kind: 'outside', instance, path: 'a.md' })
    await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS)
    expect(space.get(keyOf('a.md'))).toMatchObject({ text })
    // Reload takes the file's text and offers the tab's
    await notes.reload(instance)
    expect(views.texts.get(instance)).toBe('theirs')
    expect(up()).toMatchObject({ kind: 'draft' })
    expect(files.get('a.md')?.text).toBe('theirs')
  })

  it('leaves the text unsaved when the notice was dismissed before the answer', async () => {
    const { notes, files, store, instance, release, saved } = await toldBefore('mine')
    store.dropNotice(instance)
    notes.offerAgain(instance)
    release()
    await saved
    expect(notes.opened.get(instance)).toMatchObject({ dirty: true })
    expect(await notes.save(instance)).toBe('stale')
    expect(files.get('a.md')?.text).toBe('theirs')
  })

  it('has a quit keep the text the other program replaced, offered at the next start', async () => {
    const window = await toldBefore('mine')
    const { core, files, release, saved } = window
    release()
    await saved
    core.event('core.quitting')
    await vi.waitFor(() => expect(core.calls('editor.draftsKept')).toHaveLength(1), { interval: 1 })
    expect(files.get('a.md')?.text).toBe('theirs')
    const next = await restarted(window)
    expect([...next.store.snapshot().notices.values()]).toEqual([expect.objectContaining({ kind: 'draft', path: 'a.md' })])
  })

  it('still says the text couldn\'t be kept when its draft was refused before', async () => {
    const { notes, views, core, saveOutside, store } = started()
    const instance = await notes.open('a.md')
    core.answers['storage.set'] = () => ({ ok: false, refusal: { code: 'failed', reason: 'quota' } })
    views.type(instance, 'mine')
    notes.changed(instance)
    await notes.keepAll()
    const release = heldWrite(core)
    const saved = notes.save(instance)
    await flush()
    saveOutside('a.md', 'theirs')
    core.event('luoshu.outside', 'a.md')
    await flush()
    const unkept = { kind: 'outside', instance, path: 'a.md', unkept: true }
    expect(store.snapshot().notices.get(instance)).toEqual(unkept)
    release()
    await saved
    await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS)
    expect(store.snapshot().notices.get(instance)).toEqual(unkept)
  })
})

// EP-19.21: the human chose their text over the version the notice told, so the next save replaces that version and no
// other. The write still names the version it is made over, so the core refuses any other
describe('a save after Keep mine', () => {
  // A tab with text typed and a save from outside told
  async function toldDirty() {
    const window = started()
    const { notes, views, core, saveOutside, told } = window
    const instance = await notes.open('a.md')
    const outside = async (text: string) => {
      saveOutside('a.md', text)
      core.event('luoshu.outside', 'a.md')
      await flush()
    }
    views.type(instance, 'mine')
    notes.changed(instance)
    await outside('theirs')
    expect(told).toEqual([{ kind: 'outside', instance, path: 'a.md' }])
    return { ...window, instance, outside }
  }
  // A clean tab composed in, its held save from outside told once HELD_MS passed, with the versions read meanwhile
  async function toldClean(...saves: string[]) {
    const window = started()
    const { notes, views, core, saveOutside, told } = window
    const instance = await notes.open('a.md')
    views.composing.add(instance)
    for (const text of saves) {
      saveOutside('a.md', text)
      core.event('luoshu.outside', 'a.md')
      await flush()
    }
    await vi.advanceTimersByTimeAsync(HELD_MS)
    expect(told).toEqual([{ kind: 'outside', instance, path: 'a.md', clean: true }])
    return { ...window, instance }
  }
  it('writes the typed text over the version the notice told and leaves no draft', async () => {
    const { notes, files, space, instance } = await toldDirty()
    notes.keepMine(instance)
    expect(await notes.save(instance)).toBe('saved')
    expect(files.get('a.md')?.text).toBe('mine')
    expect(notes.opened.get(instance)?.dirty).toBe(false)
    expect(space.has(keyOf('a.md'))).toBe(false)
  })

  it('writes the kept text over the version a clean tab\'s notice told', async () => {
    const { notes, files, instance } = await toldClean('theirs')
    notes.keepMine(instance)
    expect(notes.opened.get(instance)?.dirty).toBe(true)
    expect(await notes.save(instance)).toBe('saved')
    expect(files.get('a.md')?.text).toBe('note a')
  })

  it('writes over the version read last while the replace was held', async () => {
    const { notes, files, instance } = await toldClean('theirs', 'theirs, newer')
    notes.keepMine(instance)
    expect(await notes.save(instance)).toBe('saved')
    expect(files.get('a.md')?.text).toBe('note a')
  })

  it('is refused stale when the file changed again and the window has not heard', async () => {
    const { notes, files, saveOutside, space, told, instance } = await toldDirty()
    notes.keepMine(instance)
    saveOutside('a.md', 'theirs, newer')
    expect(await notes.save(instance)).toBe('stale')
    expect(files.get('a.md')?.text).toBe('theirs, newer')
    expect(told.at(-1)).toEqual({ kind: 'stale', instance, path: 'a.md' })
    expect(space.get(keyOf('a.md'))).toMatchObject({ text: 'mine' })
  })

  it('is refused stale when the file changed again and the window told it, until Keep mine on the notice of the version it holds', async () => {
    const { notes, files, told, outside, instance } = await toldDirty()
    notes.keepMine(instance)
    await outside('theirs, newer')
    expect(told).toHaveLength(2)
    expect(await notes.save(instance)).toBe('stale')
    expect(files.get('a.md')?.text).toBe('theirs, newer')
    await outside('theirs, newest')
    notes.keepMine(instance)
    expect(await notes.save(instance)).toBe('saved')
    expect(files.get('a.md')?.text).toBe('mine')
  })

  it('is refused stale when the file changed after the notice, its read still on its way at the press', async () => {
    const { notes, files, core, saveOutside, told, instance } = await toldDirty()
    saveOutside('a.md', 'theirs, newer')
    const release = heldRead(core)
    core.event('luoshu.outside', 'a.md')
    await flush()
    notes.keepMine(instance)
    release()
    await flush()
    expect(told).toHaveLength(2)
    expect(await notes.save(instance)).toBe('stale')
    expect(files.get('a.md')?.text).toBe('theirs, newer')
  })

  it('writes over the version told last when two saves from outside were told', async () => {
    const { notes, files, outside, instance } = await toldDirty()
    await outside('theirs, newer')
    notes.keepMine(instance)
    expect(await notes.save(instance)).toBe('saved')
    expect(files.get('a.md')?.text).toBe('mine')
  })

  it('writes over the version told last when the first waited on a composition as the text turned dirty, told once each', async () => {
    const { notes, views, core, files, saveOutside, told } = started()
    const instance = await notes.open('a.md')
    views.composing.add(instance)
    saveOutside('a.md', 'theirs')
    core.event('luoshu.outside', 'a.md')
    await flush()
    views.type(instance, 'mine')
    notes.changed(instance)
    saveOutside('a.md', 'theirs, newer')
    core.event('luoshu.outside', 'a.md')
    await flush()
    await vi.advanceTimersByTimeAsync(HELD_MS)
    expect(told).toEqual([{ kind: 'outside', instance, path: 'a.md' }])
    notes.keepMine(instance)
    expect(await notes.save(instance)).toBe('saved')
    expect(files.get('a.md')?.text).toBe('mine')
  })

  it('writes over the tab\'s own version when the file went back to it with the notice still up', async () => {
    const { notes, files, outside, instance } = await toldDirty()
    await outside('note a')
    notes.keepMine(instance)
    expect(await notes.save(instance)).toBe('saved')
    expect(files.get('a.md')?.text).toBe('mine')
  })

  it.each(['a notice not answered', 'a stale notice', 'a locked notice'])('is needed: %s alone lets no save over the version told', async by => {
    const { notes, files, locked, instance } = await toldDirty()
    if (by === 'a locked notice') locked.add('a.md')
    if (by !== 'a notice not answered') expect(await notes.save(instance)).toBe(by === 'a locked notice' ? 'locked' : 'stale')
    // The page's Dismiss and a notice's end
    notes.offerAgain(instance)
    locked.clear()
    expect(await notes.save(instance)).toBe('stale')
    expect(files.get('a.md')?.text).toBe('theirs')
  })

  it('takes nothing once a Reload read the note, so a save is made over the version it read', async () => {
    const { notes, views, files, saveOutside, instance } = await toldDirty()
    saveOutside('a.md', 'theirs, newer')
    await notes.reload(instance)
    notes.keepMine(instance)
    expect(notes.opened.get(instance)).toMatchObject({ version: 'v-theirs, newer', dirty: false })
    views.type(instance, 'typed after')
    notes.changed(instance)
    expect(await notes.save(instance)).toBe('saved')
    expect(files.get('a.md')?.text).toBe('typed after')
  })

  it('takes nothing once a save landed over the tab\'s version, its notice not yet gone', async () => {
    const { notes, saveOutside, instance } = await toldDirty()
    // Back at the tab's version with no event heard
    saveOutside('a.md', 'note a')
    expect(await notes.save(instance)).toBe('saved')
    notes.keepMine(instance)
    expect(notes.opened.get(instance)).toMatchObject({ version: 'v-mine', dirty: false })
  })

  it('is needed on a note hetu moved too, whose save stays refused at the new path', async () => {
    const { notes, files, core, instance } = await toldDirty()
    files.set('b.md', files.get('a.md')!)
    files.delete('a.md')
    core.event('luoshu.changed', 'a.md')
    core.event('luoshu.changed', 'b.md', { from: 'a.md' })
    await flush()
    expect(notes.opened.get(instance)).toMatchObject({ path: 'b.md', gone: false })
    expect(await notes.save(instance)).toBe('stale')
    expect(files.get('b.md')?.text).toBe('theirs')
  })

  it('takes nothing on a note that went and writes nothing for it', async () => {
    const { notes, files, core, instance } = await toldDirty()
    files.delete('a.md')
    core.event('luoshu.outside', 'a.md')
    await flush()
    notes.keepMine(instance)
    expect(notes.opened.get(instance)).toMatchObject({ gone: true, version: 'v-note a' })
    expect(await notes.save(instance)).toBe('gone')
    expect(files.has('a.md')).toBe(false)
  })

  it('is what a quit does too, the draft gone once the text is in the file', async () => {
    const { notes, files, core, space, instance } = await toldDirty()
    notes.keepMine(instance)
    core.event('core.quitting')
    await vi.waitFor(() => expect(core.calls('editor.draftsKept')).toHaveLength(1), { interval: 1 })
    expect(files.get('a.md')?.text).toBe('mine')
    expect(space.has(keyOf('a.md'))).toBe(false)
  })

  it('is refused at a quit when the file changed again, the text kept as a draft', async () => {
    const { notes, files, core, space, saveOutside, instance } = await toldDirty()
    notes.keepMine(instance)
    saveOutside('a.md', 'theirs, newer')
    core.event('core.quitting')
    await vi.waitFor(() => expect(core.calls('editor.draftsKept')).toHaveLength(1), { interval: 1 })
    expect(files.get('a.md')?.text).toBe('theirs, newer')
    expect(space.get(keyOf('a.md'))).toMatchObject({ text: 'mine' })
  })

  // The save landed and the other program wrote over it before the window heard, so the answer is older than the read
  it('stays unsaved and writes when Keep mine came while a save that landed before the version told was answering', async () => {
    const { notes, views, core, files, saveOutside, told } = started()
    const instance = await notes.open('a.md')
    views.type(instance, 'mine')
    notes.changed(instance)
    const release = heldWrite(core)
    const saving = notes.save(instance)
    await flush()
    saveOutside('a.md', 'theirs')
    core.event('luoshu.outside', 'a.md')
    await flush()
    expect(told).toEqual([{ kind: 'outside', instance, path: 'a.md' }])
    notes.keepMine(instance)
    release()
    await saving
    expect(notes.opened.get(instance)?.dirty).toBe(true)
    expect(await notes.save(instance)).toBe('saved')
    expect(files.get('a.md')?.text).toBe('mine')
  })
})

// EP-19.91: the save stopped the pause its text was waiting out for its draft, and only a refusal as stale or locked kept
// one in its place, so a crash after any other lost what was typed since the last pause
describe('a save refused within the pause of its draft', () => {
  const settled = hashesSettled()

  // Text typed in a note with no draft yet, its save answered by the core as given
  async function typedAnd(answer: () => Answer | Promise<Answer>) {
    const window = started()
    const { notes, views, core, space, store } = window
    const instance = await notes.open('a.md')
    await settled()
    core.answers['luoshu.write'] = answer
    const type = (text: string) => {
      views.type(instance, text)
      notes.changed(instance)
    }
    type('the last second')
    const drafted = () => (space.get(keyOf('a.md')) as { text: string } | undefined)?.text
    const draftWrites = () => core.calls('storage.set').filter(call => (call.args as { key: string }).key !== LIST).length
    const pause = async () => {
      await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS)
      await settled()
    }
    const up = () => store.snapshot().notices.get(instance)
    return { ...window, window, instance, type, drafted, draftWrites, pause, up }
  }

  const refuse = (code: string) => (): Answer => ({ ok: false, refusal: { code } })
  const others = refusalCodes.filter(code => code !== 'stale' && code !== 'locked')

  it.each(others)('as %s has its text kept as a draft at once, written once, and says what it did', async code => {
    const { window, notes, instance, drafted, draftWrites, pause, up, files } = await typedAnd(refuse(code))
    expect(await notes.save(instance)).toBe('refused')
    expect(drafted()).toBe('the last second')
    expect(up()).toEqual({ kind: 'refused', instance, path: 'a.md', code })
    await pause()
    expect(draftWrites()).toBe(1)
    expect(files.get('a.md')?.text).toBe('note a')
    const next = await restarted(window)
    expect([...next.notes.opened.values()].map(note => note.draft?.text)).toEqual(['the last second'])
  })

  it('or never answered has its text kept once the pause ends', async () => {
    const { notes, instance, drafted, pause } = await typedAnd(() => new Promise(() => {}))
    void notes.save(instance)
    await pause()
    expect(drafted()).toBe('the last second')
  })

  it('has what was typed while it was on its way kept', async () => {
    let release = () => {}
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    const { notes, instance, type, drafted } = await typedAnd(() => gate.then(refuse('failed')))
    const saving = notes.save(instance)
    type('the last second and more')
    release()
    expect(await saving).toBe('refused')
    expect(drafted()).toBe('the last second and more')
  })

  it('tells the draft refused too after the save, and keeps it once the pause ends when there is room by then', async () => {
    const { notes, instance, core, told, drafted, pause, up } = await typedAnd(refuse('throttled'))
    const set = core.answers['storage.set']!
    core.answers['storage.set'] = () => ({ ok: false, refusal: { code: 'failed', reason: 'quota' } })
    expect(await notes.save(instance)).toBe('refused')
    expect(told).toEqual([
      { kind: 'refused', instance, path: 'a.md', code: 'throttled' }, { kind: 'refused', instance, path: 'a.md', code: 'failed', reason: 'quota' },
    ])
    expect(up()).toEqual(told[1])
    expect(drafted()).toBeUndefined()
    core.answers['storage.set'] = set
    await pause()
    expect(drafted()).toBe('the last second')
  })

  it('writes one draft however often it is pressed, each save sent once', async () => {
    const { notes, instance, core, draftWrites, pause } = await typedAnd(refuse('throttled'))
    for (let n = 0; n < 50; n++) await notes.save(instance)
    await Promise.all(Array.from({ length: 50 }, () => notes.save(instance)))
    await pause()
    expect(core.calls('luoshu.write')).toHaveLength(100)
    expect(draftWrites()).toBe(1)
  })

  it('writes no draft for a note with no unsaved text', async () => {
    const { notes, core, draftWrites, pause } = await typedAnd(refuse('failed'))
    core.answers['luoshu.read'] = () => ({ ok: true, result: { text: 'note b', version: 'v-note b', path: 'b.md' } })
    const clean = await notes.open('b.md')
    expect(await notes.save(clean)).toBe('refused')
    await pause()
    // The other note's, typed in and never saved
    expect(draftWrites()).toBe(1)
  })

  it('says so over a draft found only as its text was kept, which is offered once that is dismissed', async () => {
    const { notes, views, core, space, store } = started()
    space.set(keyOf('a.md'), { path: 'a.md', base: 'v-note a', text: 'from before', at: 500, edits: [] })
    const get = core.answers['storage.get']!
    core.answers['storage.get'] = refuse('failed')
    const instance = await notes.open('a.md')
    core.answers['storage.get'] = get
    core.answers['luoshu.write'] = refuse('failed')
    views.type(instance, 'the last second')
    notes.changed(instance)
    expect(await notes.save(instance)).toBe('refused')
    const up = () => store.snapshot().notices.get(instance)
    expect(up()).toEqual({ kind: 'refused', instance, path: 'a.md', code: 'failed' })
    store.dropNotice(instance)
    notes.offerAgain(instance)
    expect(up()).toMatchObject({ kind: 'draft', at: 500 })
    expect(textsIn(space)).toEqual(['from before', 'the last second'])
  })

  it.each(['moved', 'removed'])('has its text kept where the draft of a note %s meanwhile goes', async how => {
    let release = () => {}
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    const { notes, instance, core, files, space } = await typedAnd(() => gate.then(refuse('failed')))
    const saving = notes.save(instance)
    files.delete('a.md')
    if (how === 'moved') files.set('b.md', { text: 'note a', version: 'v-note a' })
    core.event('luoshu.changed', 'a.md')
    if (how === 'moved') core.event('luoshu.changed', 'b.md', { from: 'a.md' })
    release()
    await saving
    await settled()
    expect(space.get(how === 'moved' ? keyOf('b.md') : goneKeyOf('a.md'))).toMatchObject({ text: 'the last second' })
    expect(textsIn(space)).toEqual(['the last second'])
  })

  it('leaves nothing behind once a save lands, one that took longer than the pause too', async () => {
    let release = () => {}
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    const { window, notes, instance, type, core, files, space, drafted, draftWrites, pause } = await typedAnd(refuse('failed'))
    const land = async (args: unknown): Promise<Answer> => {
      const { text } = args as { text: string }
      files.set('a.md', { text, version: `v-${text}` })
      return { ok: true, result: { version: `v-${text}` } }
    }
    core.answers['luoshu.write'] = land
    expect(await notes.save(instance)).toBe('saved')
    await pause()
    expect(draftWrites()).toBe(0)
    core.answers['luoshu.write'] = args => gate.then(() => land(args))
    type('typed again')
    const saving = notes.save(instance)
    await pause()
    expect(drafted()).toBe('typed again')
    release()
    expect(await saving).toBe('saved')
    await pause()
    expect([...space]).toEqual([[LIST, []]])
    expect((await restarted(window)).told).toEqual([])
  })
})
