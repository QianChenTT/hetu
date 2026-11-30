import { actionPathProblem } from '../../api/paths.ts'
import type { CoreLink, Reply } from './link.ts'

// The editor's open notes: each read through luoshu.read into an instance with an opaque id, saved through luoshu.write
// with the version it was read at, and kept as a draft in the window's own storage space until a save lands. A note is
// named by the path the luoshu answered the read with, where the note is, so a note opened under two spellings is one
// note and a plugin's reach to it is judged on where it is. The views themselves are the page's, reached through
// Editors so this runs in the tests

export type Editors = {
  create(instance: string, text: string, path: string): void
  text(instance: string): string
  // remote marks a change from outside: kept out of undo and not the human's typing
  replace(instance: string, text: string, remote: boolean): void
  destroy(instance: string): void
  // hetu moved the note: its tab is named by the new path from now on
  moved(instance: string, path: string): void
}

export type NoteNotice =
  // gone marks one offered on a tab whose note is not at its path, another one offered after an answered one
  | { kind: 'draft', instance: string, path: string, at: number, changedSince: boolean, gone?: true, another?: true }
  | { kind: 'stale' | 'outside' | 'locked', instance: string, path: string }
  // kept says whether the tab's unsaved text is kept as a draft
  | { kind: 'gone', instance: string, path: string, kept: boolean }
  | { kind: 'refused', instance: string, path: string, code: string, reason?: string }

// edits names the plugins whose edits the text holds, which the save after a Restore names as onBehalf
type Draft = { path: string, base: string, text: string, at: number, edits: string[] }

export type OpenNote = {
  readonly instance: string
  // The path the luoshu resolved, never the spelling it was opened under, the new one once hetu moved the note
  path: string
  // Where its draft is kept, worked out once and again when the note leaves its path
  key: string
  // Where its draft goes once the note leaves its path
  goneKey: string
  // The luoshu's version of the text the buffer started from or last saved, empty for a tab opened gone until a draft is
  // restored into it
  version: string
  dirty: boolean
  // Counts the human's and the plugins' changes, so a save knows whether the text moved while it was on its way
  changes: number
  // When the last of them was, which is its draft's time
  changedAt: number
  // The plugins whose edits the text holds since it was last saved
  readonly edits: Set<string>
  // A draft offered and not yet restored or discarded, and the key it is kept under, which stays until the answer took it
  // out of there
  draft: Draft | null
  draftFrom: string | null
  // A draft offered on the tab was answered, so the next one is another
  another: boolean
  // Its key may hold a draft that isn't the text in its tab: one not answered or one that couldn't be read. It is read
  // and kept aside before the text is kept there and never deleted by a save
  apart: boolean
  // The text of a save on its way, so the change event it makes isn't taken for someone else's
  saving: string | null
  // The note left its path, moved or removed. The tab keeps its text, with its draft under a key of its own, and never
  // saves to the path again. The path opens anew in a tab of its own
  gone: boolean
}

export class NoteRefused extends Error {
  readonly code: string
  readonly reason: string | undefined

  constructor(code: string, reason?: string) {
    super(`refused: ${code}${reason === undefined ? '' : ` ${reason}`}`)
    this.code = code
    this.reason = reason
  }
}

// A draft is kept this long after the last change
export const DRAFT_PAUSE_MS = 1000

// The notes opened at once at a start, few of the window's calls under way, which are capped
const OPENS = 4

// The storage key of the list of the paths holding drafts, since draft keys say nothing of them and no call lists keys
const LIST = 'listedDrafts'
// The paths the list holds at most, the ones listed last. Each can hold up to four keys, so all of theirs fit the 1024
// of a space beside the window's other keys, and the longest of them within one call
const MAX_LISTED = 240

// draft and the first 56 hex digits of the SHA-256 of the path: a storage key, one per note, that says nothing a
// listing of the space could read the path from
export async function draftKey(path: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(path)))
  return `draft${[...digest].map(byte => byte.toString(16).padStart(2, '0')).join('').slice(0, 56)}`
}

// Where the draft of a tab whose note left the path is kept, apart from the draft of a note opened at the path since
export function goneKey(path: string): Promise<string> {
  return draftKey(`${path}\u0000gone`)
}

// Where the offers not answered of the key are kept once text was typed over them, the newest last
const offerKey = (key: string) => `offer${key.slice('draft'.length)}`

// A draft as stored. One kept before drafts named their plugins reads as naming none
function draftOf(value: unknown): Draft | null {
  if (typeof value !== 'object' || value === null) return null
  const { path, base, text, at, edits } = value as Record<string, unknown>
  if (typeof path !== 'string' || typeof base !== 'string' || typeof text !== 'string' || typeof at !== 'number') return null
  const named = Array.isArray(edits) ? edits.filter((plugin): plugin is string => typeof plugin === 'string') : []
  return { path, base, text, at, edits: named }
}

// The drafts stored under a key, the newest last: one under a draft's key, any number under an offer's
function draftsOf(value: unknown): Draft[] {
  return (Array.isArray(value) ? value : [value]).map(draftOf).filter(draft => draft !== null)
}

// The list as stored: the paths an action takes, the ones listed last up to the cap. Any other value holds none
function listOf(value: unknown): Set<string> {
  if (!Array.isArray(value)) return new Set()
  const paths = value.filter((path): path is string => typeof path === 'string' && actionPathProblem(path) === null)
  return new Set(paths.slice(-MAX_LISTED))
}

// What keeping a text answers while what is stored where it would go can't be read
const refusedRead: Reply = { ok: false, refusal: { code: 'failed' } }

type Read = { text: string, version: string, path: string }

export class Notes {
  readonly opened = new Map<string, OpenNote>()
  private readonly link: CoreLink
  private readonly editors: Editors
  private readonly tell: (notice: NoteNotice) => void
  private readonly clock: () => number
  private readonly byPath = new Map<string, string>()
  private readonly opening = new Map<string, Promise<string>>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  // The notes whose last save answered locked and that no take over has started on since
  private readonly locked = new Set<string>()
  // Each tab's draft work in turn: a write, a delete or its keys following a move, so none lands under a key the tab
  // left. A step never waits on another step of its own tab
  private readonly chains = new Map<string, Promise<unknown>>()
  // Gone tabs a move may be bringing back, until the note at its new end is read
  private readonly reviving = new Map<string, Promise<void>>()
  // How many moves each tab followed, so a read sent before one says nothing about where the note is now
  private readonly moves = new Map<string, number>()
  // The list of the paths holding drafts once it was read. Its changes and the deletes of drafts run one at a time, with
  // no draft on its way to storage. Drafts go there side by side between two of them: alone ends with the last of these
  // turns, turn with the drafts since too
  private listed: Set<string> | null = null
  private alone: Promise<unknown> = Promise.resolve()
  private turn: Promise<unknown> = Promise.resolve()
  // The opens under way at a start and those waiting for one of them to end
  private opens = 0
  private readonly waiting: (() => void)[] = []
  private n = 0

  constructor(link: CoreLink, editors: Editors, tell: (notice: NoteNotice) => void, clock: () => number = () => Date.now()) {
    this.link = link
    this.editors = editors
    this.tell = tell
    this.clock = clock
  }

  // core.quitting comes on the shell's subscription. A save by hetu, this window's own included, is luoshu.changed and
  // one by another program luoshu.outside. A move by hetu is luoshu.changed at the end it left, then at its new end
  // naming the one it left
  start(): void {
    this.link.on('core.quitting', () => void this.keepAll())
    // With no path the window missed these events, so every open note is read again
    for (const topic of ['luoshu.changed', 'luoshu.outside']) {
      this.link.on(topic, event => {
        if (event.path !== undefined && event.from !== undefined && this.follow(event.from, event.path)) return
        if (event.path !== undefined) void this.outside(event.path)
        else for (const note of this.opened.values()) void this.outside(note.path)
      })
    }
    void this.link.subscribe(['luoshu.changed', 'luoshu.outside'])
  }

  // The instance holding the note, read into a new one the first time. Rejects with NoteRefused when it can't be read,
  // or with not-granted when reads, a plugin's open, says no to the path the luoshu resolved. A path an open note is
  // named by is that note with no read
  open(path: string, reads?: (resolved: string) => Promise<boolean>): Promise<string> {
    const known = this.byPath.get(path)
    if (known !== undefined) return this.allowed(path, reads).then(() => known)
    const pending = this.opening.get(path)
    if (pending !== undefined) {
      return pending.then(async instance => {
        await this.allowed(this.opened.get(instance)?.path ?? path, reads)
        return instance
      })
    }
    const opening = (async () => {
      const read = await this.read(path)
      await this.allowed(read.path, reads)
      const [key, gone] = await Promise.all([draftKey(read.path), goneKey(read.path)])
      // Another spelling of the note may have opened it while this one read
      const held = this.byPath.get(read.path)
      if (held !== undefined) return held
      const note = this.add(read, key, gone)
      this.byPath.set(read.path, note.instance)
      await this.offerDraft(note)
      return note.instance
    })().finally(() => this.opening.delete(path))
    this.opening.set(path, opening)
    return opening
  }

  private add(read: Read, key: string, goneKey: string): OpenNote {
    const instance = `n${++this.n}`
    this.editors.create(instance, read.text, read.path)
    const note: OpenNote = {
      instance, path: read.path, key, goneKey, version: read.version, dirty: false, changes: 0, changedAt: 0, edits: new Set(), draft: null, saving: null,
      draftFrom: null, another: false, apart: true, gone: false,
    }
    this.opened.set(instance, note)
    return note
  }

  // Each note holding a draft opened with it offered, as a page that loads does. shown hears of the one kept last of
  // those opened. A path refused with no word on where its note is keeps its entry and is tried once more on the next
  // core.security
  async reopen(shown: (instance: string) => void): Promise<void> {
    const refused: string[] = []
    const listed = await this.inTurn(() => this.list())
    this.link.on('core.security', () => {
      const again = refused.splice(0)
      if (again.length > 0) void this.reopenEach(again, [], shown)
    })
    await this.reopenEach([...listed ?? []], refused, shown)
  }

  // The draft kept last first, a few at once, so one slow read holds no other back. A path with no draft leaves the list
  private async reopenEach(paths: readonly string[], refused: string[], shown: (instance: string) => void): Promise<void> {
    const found: { path: string, at: number }[] = []
    await Promise.all(paths.map(path => this.amongOpens(async () => {
      const kept = await this.keptFor(path)
      if (kept === null) refused.push(path)
      else if (kept.length === 0) await this.inTurn(() => this.unlist(path))
      else found.push({ path, at: Math.max(...kept.map(draft => draft.at)) })
    })))
    found.sort((a, b) => b.at - a.at)
    // What each came to, null for one not opened. The first opened is shown once none before it is under way
    const opened: (string | null | undefined)[] = found.map(() => undefined)
    let told = false
    await Promise.all(found.map(({ path }, n) => this.amongOpens(async () => {
      opened[n] = await this.reopenOne(path, refused)
      const last = opened.find(instance => instance !== null)
      if (told || last == null) return
      told = true
      shown(last)
    })))
  }

  // A path open already is left to its tab and one whose note is not there opens as a gone tab
  private async reopenOne(path: string, refused: string[]): Promise<string | null> {
    if (this.holds(path)) return null
    // A path that resolves to another one is no longer where the note is
    let elsewhere = false
    const here = async (resolved: string) => !(elsewhere = resolved !== path)
    return this.open(path, here).catch((err: unknown) => {
      if (elsewhere || (err as NoteRefused).code === 'not-found') return this.openGone(path)
      refused.push(path)
      return null
    })
  }

  // work once fewer than OPENS are under way
  private async amongOpens(work: () => Promise<void>): Promise<void> {
    if (this.opens === OPENS) await new Promise<void>(resolve => this.waiting.push(resolve))
    else this.opens++
    await work().finally(() => {
      const next = this.waiting.shift()
      if (next === undefined) this.opens--
      else next()
    })
  }

  private holds(path: string): boolean {
    return [...this.opened.values()].some(note => note.path === path)
  }

  // A tab on the path of a note that left it, empty until its draft is restored. Its version is none a note has, so no
  // move brings the empty tab to life as the note
  private async openGone(path: string): Promise<string | null> {
    const key = await goneKey(path)
    if (this.holds(path)) return null
    const note = this.add({ text: '', version: '', path }, key, key)
    note.gone = true
    await this.offerDraft(note)
    return note.instance
  }

  private async allowed(resolved: string, reads: ((resolved: string) => Promise<boolean>) | undefined): Promise<void> {
    if (reads !== undefined && !(await reads(resolved))) throw new NoteRefused('not-granted')
  }

  // The human typed or a plugin edited: the note is dirty and a draft is kept a pause after the last change
  changed(instance: string): void {
    const note = this.opened.get(instance)
    if (note === undefined) return
    note.dirty = true
    note.changes++
    note.changedAt = this.clock()
    clearTimeout(this.timers.get(instance))
    const timer = setTimeout(() => {
      this.timers.delete(instance)
      void this.keep(note)
    }, DRAFT_PAUSE_MS)
    this.timers.set(instance, timer)
  }

  // A plugin's edit through the bridge, which the next save names as onBehalf
  edited(instance: string, plugin: string): void {
    this.opened.get(instance)?.edits.add(plugin)
  }

  async save(instance: string): Promise<'saved' | 'stale' | 'locked' | 'refused' | 'gone'> {
    const note = this.opened.get(instance)
    if (note === undefined) return 'refused'
    clearTimeout(this.timers.get(instance))
    this.timers.delete(instance)
    if (note.gone) {
      if (!note.dirty || await this.keep(note)) this.tellGone(note)
      return 'gone'
    }
    const text = this.editors.text(instance)
    const changes = note.changes
    const edits = [...note.edits].sort()
    note.saving = text
    const written = await this.link.call(
      'luoshu.write',
      { path: note.path, text, baseVersion: note.version },
      edits.length > 0 ? { onBehalf: edits.join(',') } : {},
    ).finally(() => {
      note.saving = null
    })
    // A note that left its path while the save was on its way keeps its draft
    if (written.ok && note.gone) return 'gone'
    if (written.ok) {
      note.version = (written.result as { version: string }).version
      // Changes made while the save was on its way keep the note dirty and their plugins named
      if (note.changes === changes) {
        note.dirty = false
        note.edits.clear()
      }
      // The text saved is no draft any more. An offer not answered stays, its notice again in place of any other
      await this.step(note, () => this.inTurn(async () => {
        if (!note.apart) await this.link.call('storage.delete', { key: note.key })
        await this.unlist(note.path)
      }))
      this.offer(note)
      return 'saved'
    }
    const code = written.refusal?.code ?? 'failed'
    // A lock answers with no holder, so the notice names none
    if (code === 'stale' || code === 'locked') {
      if (code === 'locked') this.locked.add(instance)
      await this.keep(note)
      this.tell({ kind: code, instance, path: note.path })
      return code
    }
    this.refused(note, code, written.refusal?.reason)
    return 'refused'
  }

  // The human takes a locked note over: the window clears the lock on that note alone, whoever holds it, then saves
  // again. No Confirm, the human is the policy. Once per locked answer, so a second click saves nothing on the old
  // version and answers null
  async takeOver(instance: string): Promise<'saved' | 'stale' | 'locked' | 'refused' | 'gone' | null> {
    const note = this.opened.get(instance)
    if (note === undefined || !this.locked.delete(instance)) return null
    const cleared = await this.link.call('lock.clear', { paths: [note.path] })
    if (!cleared.ok) {
      this.refused(note, cleared.refusal?.code ?? 'failed', cleared.refusal?.reason)
      return 'refused'
    }
    return this.save(instance)
  }

  // Each in its tab's turn, after the keys of a move before it, so a quit keeps none under the path the note left. The
  // list takes them all in one write before
  async keepAll(): Promise<void> {
    const dirty = [...this.opened.values()].filter(note => note.dirty)
    if (dirty.length > 0) void this.inTurn(() => this.enlist(dirty.map(note => note.path)))
    await Promise.all(dirty.map(note => this.keep(note)))
  }

  // The offered draft into the buffer, as the human would type it, and kept as its text at once, which the place it was
  // offered from then lets go. Unsaved text it takes the place of is kept aside before and offered next, else another
  // kept for the path is
  restore(instance: string): void {
    const taken = this.takeOffer(instance)
    if (taken === null) return
    const { note, draft } = taken
    const { text, edits, base } = draft
    const over = note.dirty && this.editors.text(instance) !== text ? this.textOf(note) : null
    if (note.version === '') note.version = base
    this.editors.replace(instance, text, false)
    note.dirty = true
    note.changes++
    note.changedAt = this.clock()
    for (const plugin of edits) note.edits.add(plugin)
    void this.step(note, async () => {
      const from = note.draftFrom
      // The draft restored from its own key is the text in its tab now
      if (from === note.key) note.apart = false
      note.draftFrom = null
      note.another = true
      if (over !== null) await this.offerOver(note, { ...over, path: note.path })
      if (!await this.write(note)) return
      if (from !== note.key) await this.inTurn(() => this.answered(note, draft, from))
      if (over === null) await this.offerDraft(note)
    })
  }

  // The offered draft deleted, and another kept for the path offered next
  async discard(instance: string): Promise<void> {
    const taken = this.takeOffer(instance)
    if (taken !== null) await this.step(taken.note, async () => {
      const { note, draft } = taken
      await this.inTurn(() => this.answered(note, draft, note.draftFrom))
      note.draftFrom = null
      note.another = true
      await this.offerDraft(note)
      if (note.gone && note.draft === null) this.tellGone(note)
    })
  }

  // The draft offered on the tab, offered there no more
  private takeOffer(instance: string): { note: OpenNote, draft: Draft } | null {
    const note = this.opened.get(instance)
    if (note?.draft == null) return null
    const { draft } = note
    note.draft = null
    return { note, draft }
  }

  // The text a Restore took the place of, kept aside and offered. When it can't be, it is offered all the same, said to
  // be unkept, and what is under the tab's key is written over by nothing
  private async offerOver(note: OpenNote, over: Draft): Promise<void> {
    const set = await this.inTurn(async () => {
      await this.enlist([over.path])
      return this.setAside(offerKey(note.key), [over])
    })
    note.draft = over
    note.draftFrom = offerKey(note.key)
    this.offer(note)
    if (set.ok) return
    note.apart = true
    this.refused(note, set.refusal?.code ?? 'failed', set.refusal?.reason)
  }

  // The draft answered goes from the key it is kept under, aside when it was answered on its way there, and no other
  // does. From a turn
  private async answered(note: OpenNote, draft: Draft, key: string | null): Promise<void> {
    const kept = key === null ? [] : await this.keptAt(key, note.path) ?? []
    const rest = kept.filter(each => each.at !== draft.at || each.text !== draft.text)
    if (rest.length === kept.length) return
    if (rest.length > 0) await this.link.call('storage.set', { key, value: rest })
    else await this.link.call('storage.delete', { key })
    await this.unlist(note.path)
  }

  // Reads the note again over the buffer, after a stale save or an outside change, and offers a draft still kept. A
  // dirty buffer is kept as a draft first, and stays as it is when that fails, so nothing typed is lost
  async reload(instance: string): Promise<void> {
    const note = this.opened.get(instance)
    if (note === undefined || note.gone) return
    if (!await this.keep(note)) return
    let read: Read
    try {
      read = await this.read(note.path)
    } catch (err) {
      return this.refused(note, (err as NoteRefused).code, (err as NoteRefused).reason)
    }
    note.version = read.version
    this.editors.replace(instance, read.text, true)
    note.dirty = false
    note.edits.clear()
    await this.step(note, () => {
      // Its key holds the text the reload took over
      note.apart = true
      return this.offerDraft(note)
    })
  }

  // A save of an open note by anyone. A clean buffer takes the new text, a dirty one keeps the human's and says so. The
  // window's own save, whose event can come before its reply, changes nothing. A note no longer found at its path left
  // it, as a move or a remove by hetu does. A read the tab followed a move during, back to this path included, is
  // older than the move's own events, which say where the note is
  async outside(path: string): Promise<void> {
    const instance = this.byPath.get(path)
    const note = instance === undefined ? undefined : this.opened.get(instance)
    if (note === undefined) return
    const moves = this.moves.get(note.instance)
    let read: Read
    try {
      read = await this.read(path)
    } catch (err) {
      const here = this.byPath.get(path) === note.instance && this.moves.get(note.instance) === moves
      if ((err as NoteRefused).code === 'not-found' && here) await this.markGone(note)
      return
    }
    if (this.moves.get(note.instance) !== moves) return
    if (read.version === note.version || read.text === note.saving) return
    if (note.dirty || note.saving !== null) return this.tell({ kind: 'outside', instance: note.instance, path })
    note.version = read.version
    this.editors.replace(note.instance, read.text, true)
  }

  // The note left its path: the path is no longer its own, nor its lock, a dirty text is kept as a draft under a key of
  // the tab's own at once, the one kept under its old key deleted, and the human told. A draft that can't be kept is told
  // as refused instead. A move brought to light meanwhile takes the tab and its draft on, and nothing is told
  private async markGone(note: OpenNote): Promise<void> {
    const path = note.path
    const still = () => note.gone && note.path === path
    note.gone = true
    this.byPath.delete(path)
    this.locked.delete(note.instance)
    clearTimeout(this.timers.get(note.instance))
    this.timers.delete(note.instance)
    const kept = await this.step(note, async () => {
      if (!still()) return false
      const { key: left, apart } = note
      note.key = note.goneKey
      note.apart = true
      if (!note.dirty) return true
      const written = await this.write(note)
      // A draft that isn't the tab's text and a note opened at the path since hold it as theirs
      if (written && !apart && !this.byPath.has(path)) await this.link.call('storage.delete', { key: left })
      return written
    })
    await this.reviving.get(note.instance)
    if (!kept || !still()) return
    if (note.draft === null) return this.tellGone(note)
    // An offer not answered goes with the tab
    await this.step(note, async () => {
      if (!still()) return
      note.draft = null
      await this.offerDraft(note)
      if (note.draft === null && still()) this.tellGone(note)
    })
  }

  // A tab whose note left its path, with the draft offered there when there is one
  private tellGone(note: OpenNote): void {
    if (note.draft !== null) this.offer(note)
    else this.tell({ kind: 'gone', instance: note.instance, path: note.path, kept: note.dirty })
  }

  // hetu moved the note at from to the path to. A live tab at from is named by the new path before anything awaits, so
  // a read of from that answers not-found after finds the path no longer the tab's and leaves it live. A tab already
  // gone from there is brought back once the note at to reads as the version the tab holds, so a note made at from
  // since and moved is never taken for it. Whatever the tab held at from no longer holds: a lock answer and a gone
  // notice. False when no tab was at from, or another tab is at to already, which then reads as a change at to
  private follow(from: string, to: string): boolean {
    if (this.byPath.has(to)) return false
    const live = this.byPath.get(from)
    if (live !== undefined) {
      this.moved(this.opened.get(live)!, from, to)
      return true
    }
    const gone = [...this.opened.values()].reverse().find(open => open.gone && open.path === from)
    if (gone === undefined) return false
    const reviving = this.read(to).then(read => {
      if (gone.gone && gone.path === from && !this.byPath.has(to) && read.path === to && read.version === gone.version) this.moved(gone, from, to)
    }, () => {}).finally(() => this.reviving.delete(gone.instance))
    this.reviving.set(gone.instance, reviving)
    return true
  }

  private moved(note: OpenNote, from: string, to: string): void {
    this.moves.set(note.instance, (this.moves.get(note.instance) ?? 0) + 1)
    this.byPath.delete(from)
    this.byPath.set(to, note.instance)
    note.path = to
    const wasGone = note.gone
    note.gone = false
    this.locked.delete(note.instance)
    this.editors.moved(note.instance, to)
    if (wasGone) this.offer(note)
    void this.step(note, () => this.rekeyed(note, from))
  }

  // The tab's draft keys for the path it is at, each draft kept under a key it left rewritten under the new one and the
  // old one deleted: its own key's, for a dirty text or an offer, and the gone key's of the path it left for a draft
  // offered from there, each with the offers kept aside for it, which join any kept aside there. Moved again while the
  // keys were worked out, the next step does it. The list takes the new path before a draft is under its key and lets the
  // old one go after
  private async rekeyed(note: OpenNote, from: string): Promise<void> {
    const path = note.path
    const [key, gone] = await Promise.all([draftKey(path), goneKey(path)])
    if (note.path !== path) return
    const moves = new Map([[note.key, key]])
    if (!moves.has(note.goneKey) && [note.goneKey, offerKey(note.goneKey)].includes(note.draftFrom ?? '')) moves.set(note.goneKey, gone)
    for (const [old, now] of [...moves]) moves.set(offerKey(old), offerKey(now))
    note.key = key
    note.goneKey = gone
    if (note.draftFrom !== null) note.draftFrom = moves.get(note.draftFrom) ?? note.draftFrom
    if (note.draft !== null) note.draft = { ...note.draft, path }
    const done = await this.inTurn(async () => {
      for (const [old, now] of moves) {
        if (old === now) continue
        const got = await this.link.call('storage.get', { key: old })
        const drafts = got.ok ? draftsOf(got.result).map(draft => ({ ...draft, path })) : []
        if (drafts.length === 0) continue
        await this.enlist([path])
        const set = Array.isArray(got.result) ? await this.setAside(now, drafts) : await this.link.call('storage.set', { key: now, value: drafts[0] })
        if (!set.ok) {
          this.refused(note, set.refusal?.code ?? 'failed', set.refusal?.reason)
          return false
        }
        await this.link.call('storage.delete', { key: old })
      }
      await this.unlist(from)
      return true
    })
    if (done && note.dirty) await this.write(note)
  }

  // work in the tab's turn, after every step asked before it
  private step<T>(note: OpenNote, work: () => Promise<T>): Promise<T> {
    const run = (this.chains.get(note.instance) ?? Promise.resolve()).then(work)
    // A step that failed already answered whoever asked it, so the turn only goes on to the next
    this.chains.set(note.instance, run.catch(() => {}))
    return run
  }

  // work in a turn of its own, after every one and every draft sent before it. It never waits on another turn or a tab's
  // step
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const run = this.turn.then(work)
    // Work that failed already answered whoever asked it, so the turn only goes on to the next
    this.alone = run.catch(() => {})
    this.turn = this.alone
    return run
  }

  // A draft sent after the last turn asked, beside the others sent since
  private beside<T>(send: () => Promise<T>): Promise<T> {
    const run = this.alone.then(send)
    this.turn = Promise.allSettled([this.turn, run])
    return run
  }

  // The list, read once, or null while it can't be, so it is never written over. This and the two below in the turn
  private async list(): Promise<Set<string> | null> {
    if (this.listed !== null) return this.listed
    const got = await this.link.call('storage.get', { key: LIST })
    if (got.ok) this.listed = listOf(got.result)
    return this.listed
  }

  // Written only with a path it doesn't hold. A refusal keeps no draft from being kept, and the next one asks again
  private async enlist(paths: readonly string[]): Promise<void> {
    const listed = await this.list()
    if (listed === null || paths.every(path => listed.has(path))) return
    await this.writeList([...new Set([...listed, ...paths])].slice(-MAX_LISTED))
  }

  // The path leaves the list once no draft is kept for it and no tab on it has text that will be, whose draft may be
  // about to be sent
  private async unlist(path: string): Promise<void> {
    const listed = await this.list()
    if (listed?.has(path) !== true || (await this.keptFor(path))?.length !== 0) return
    if ([...this.opened.values()].some(note => note.path === path && note.dirty)) return
    await this.writeList([...listed].filter(each => each !== path))
  }

  private async writeList(paths: string[]): Promise<void> {
    const set = await this.link.call('storage.set', { key: LIST, value: paths })
    if (set.ok) this.listed = new Set(paths)
  }

  // The path's drafts, its own key's and the gone key's with the offers kept aside for each, or null when none was found
  // and one couldn't be read
  private async keptFor(path: string): Promise<Draft[] | null> {
    const found = []
    for (const key of [await draftKey(path), await goneKey(path)]) found.push(await this.keptAt(key, path), await this.keptAt(offerKey(key), path))
    const drafts = found.flatMap(kept => kept ?? [])
    return drafts.length === 0 && found.includes(undefined) ? null : drafts
  }

  // The path's drafts under the key, the newest last, undefined when they couldn't be read
  private async keptAt(key: string, path: string): Promise<Draft[] | undefined> {
    const got = await this.link.call('storage.get', { key })
    return got.ok ? draftsOf(got.result).filter(draft => draft.path === path) : undefined
  }

  // The drafts with those under an offer's key, which is never written over when it couldn't be read. From a turn
  private async setAside(key: string, drafts: readonly Draft[]): Promise<Reply> {
    const held = await this.keptAt(key, drafts[0]!.path)
    if (held === undefined) return refusedRead
    return this.link.call('storage.set', { key, value: [...held, ...drafts].sort((a, b) => a.at - b.at) })
  }

  private async read(path: string): Promise<Read> {
    const got = await this.link.call('luoshu.read', { path })
    if (!got.ok) throw new NoteRefused(got.refusal?.code ?? 'failed', got.refusal?.reason)
    const read = got.result as Read
    // With no path the window couldn't say where the note is
    if (typeof read.path !== 'string') throw new NoteRefused('failed')
    return read
  }

  // A dirty note's text as its draft, in the tab's turn. False when the draft couldn't be kept, which the human is told
  private keep(note: OpenNote): Promise<boolean> {
    return this.step(note, async () => {
      const unread = note.apart && note.draftFrom === null
      const kept = await this.write(note)
      // One found there only now is offered
      if (kept && unread) await this.offerDraft(note)
      return kept
    })
  }

  // keep, from a step of the tab's own. A draft under its key that isn't its text is kept aside first, so the text is
  // never written over it, nor over one that can't be read
  private async write(note: OpenNote): Promise<boolean> {
    if (!note.dirty || !this.opened.has(note.instance)) return true
    const value = this.textOf(note)
    await this.inTurn(() => this.enlist([value.path]))
    const send = async () => {
      const held = note.apart ? await this.keptAt(note.key, note.path) : []
      if (held === undefined) return refusedRead
      if (held.length > 0) {
        const set = await this.setAside(offerKey(note.key), held)
        if (!set.ok) return set
        if (note.draftFrom === note.key) note.draftFrom = offerKey(note.key)
      }
      return this.link.call('storage.set', { key: note.key, value })
    }
    // The keys of a note at its path are its one tab's, so it keeps a draft aside beside the others. Tabs whose note left
    // one path share theirs
    const kept = await (note.gone && note.apart ? this.inTurn(send) : this.beside(send))
    if (kept.ok) note.apart = false
    if (!kept.ok) this.refused(note, kept.refusal?.code ?? 'failed', kept.refusal?.reason)
    return kept.ok
  }

  // The text in the tab as a draft
  private textOf(note: OpenNote): Draft {
    return { path: note.path, base: note.version, text: this.editors.text(note.instance), at: note.changedAt, edits: [...note.edits].sort() }
  }

  // The newest by its time of the drafts under the note's own key, the one a tab kept when a note left this path and
  // those kept aside for each. Its own is left out while it holds the text in its tab. The list takes the path of one
  // kept before there was a list
  private async offerDraft(note: OpenNote): Promise<void> {
    if (note.gone) await this.takeOwn(note)
    let newest: { draft: Draft, key: string } | null = null
    for (const key of [note.key, offerKey(note.key), note.goneKey, offerKey(note.goneKey)]) {
      if (key === note.key && !note.apart) continue
      const kept = await this.keptAt(key, note.path)
      if (key === note.key) note.apart = kept?.length !== 0
      const draft = kept?.at(-1)
      if (draft !== undefined && draft.at > (newest?.draft.at ?? -Infinity)) newest = { draft, key }
    }
    if (newest === null) return
    note.draft = newest.draft
    note.draftFrom = newest.key
    void this.inTurn(() => this.enlist([note.path]))
    this.offer(note)
  }

  // The offer not answered, once a notice that took the place of its own went
  offerAgain(instance: string): void {
    const note = this.opened.get(instance)
    if (note !== undefined) this.offer(note)
  }

  private offer(note: OpenNote): void {
    if (note.draft === null) return
    this.tell({
      kind: 'draft', instance: note.instance, path: note.path, at: note.draft.at, changedSince: note.draft.base !== note.version,
      ...note.gone ? { gone: true as const } : {}, ...note.another ? { another: true as const } : {},
    })
  }

  // The drafts kept while the note was at its path go aside for the gone key, with no note at the path since, so the gone
  // tab and a note opened at the path later never share a key
  private async takeOwn(note: OpenNote): Promise<void> {
    const own = await draftKey(note.path)
    await this.inTurn(async () => {
      for (const key of [offerKey(own), own]) {
        const drafts = await this.keptAt(key, note.path) ?? []
        if (drafts.length === 0 || this.byPath.has(note.path)) continue
        const set = await this.setAside(offerKey(note.key), drafts)
        if (set.ok) await this.link.call('storage.delete', { key })
      }
    })
  }

  private refused(note: OpenNote, code: string, reason: string | undefined): void {
    this.tell(reason === undefined
      ? { kind: 'refused', instance: note.instance, path: note.path, code }
      : { kind: 'refused', instance: note.instance, path: note.path, code, reason })
  }
}
