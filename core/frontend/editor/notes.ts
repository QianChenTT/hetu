import { later } from '../lib/later.ts'
import { HeldReplaces } from './compose-hold.ts'
import { type Draft, draftKey, draftsOf, DraftSpace, goneKey, keysMoved, offerKey, refusedRead, sameDraft } from './drafts.ts'
import type { CoreLink, Reply } from './link.ts'
import { closeKept } from './note-close.ts'
import { saveAll } from './note-quit.ts'
import { allowed, answering, type Editors, type NoteNotice, NoteRefused, type OpenNote, type Read } from './note-types.ts'
import { openClosed } from './note-reopen.ts'
import { landedDraft, StartNotes } from './note-start.ts'
import { ReadOrder } from './read-order.ts'
import { refusedNotice, tellDraft, tellOutside } from './save-notices.ts'

// The editor's open notes: each read through luoshu.read into an instance with an opaque id, saved through luoshu.write
// with the version it was read at, and kept as a draft in the window's own storage space until a save lands. A note is
// named by the path the luoshu answered with, where the note is, so two spellings are one note and a plugin's reach is
// judged on where it is. The views are the page's, reached through Editors so this runs in the tests

// A draft is kept this long after the last change
export const DRAFT_PAUSE_MS = 1000

export class Notes extends DraftSpace {
  readonly opened = new Map<string, OpenNote>()
  private readonly editors: Editors
  // With over, told only in place of that one, while it is still up. Answers whether it was told
  private readonly tell: (notice: NoteNotice, over?: NoteNotice) => boolean
  private readonly clock: () => number
  private readonly byPath = new Map<string, string>()
  // Each path a tab has been on since the page loaded, which a start opens no more
  private readonly tabbed = new Set<string>()
  private readonly opening = new Map<string, Promise<string>>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  // The notes whose last save answered locked and that no take over has started on since
  private readonly locked = new Set<string>()
  // The save last sent of each tab, which the next one waits for so it names the version that one made
  private readonly sent = new Map<string, Promise<unknown>>()
  // Each tab's draft work in turn: a write, a delete or its keys following a move, so none lands under a key the tab
  // left. A step never waits on another step of its own tab
  private readonly chains = new Map<string, Promise<unknown>>()
  // Gone tabs a move may be bringing back, until the note at its new end is read
  private readonly reviving = new Map<string, Promise<void>>()
  // The tabs about to close, each with whether the human asked for its note since, which keeps it open
  private readonly closing = new Map<string, { stays: boolean, done: Promise<unknown> }>()
  // How many moves each tab followed, so a read sent before one says nothing about where the note is now
  private readonly moves = new Map<string, number>()
  private readonly reads = new ReadOrder()
  // Clean tabs an outside save waits to replace until the human's composition in them ended
  private readonly replaceAfterComposing = new HeldReplaces(later)
  private n = 0

  constructor(link: CoreLink, editors: Editors, tell: (notice: NoteNotice, over?: NoteNotice) => boolean, clock: () => number = () => Date.now()) {
    super(link)
    this.editors = editors
    // A tab that closed has no notice
    this.tell = (notice, over) => this.opened.has(notice.instance) && tell(notice, over)
    this.clock = clock
  }

  // core.quitting comes on the shell's subscription. Once the quit's save settled, kept or not, the window says its drafts
  // are kept, so the quit goes on without waiting out its grace. A save by hetu, this window's own included, is
  // luoshu.changed and one by another program luoshu.outside. A move by hetu is luoshu.changed at the end it left, then
  // at its new end naming the one it left
  start(): void {
    this.link.on('core.quitting', () => void this.quit().then(() => null, () => null).then(() => this.link.call('editor.draftsKept')))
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

  private quit(): Promise<void> {
    return saveAll([...this.opened.values()], {
      keepAll: () => this.keepAll(), keep: note => this.keep(note), saving: note => this.sent.get(note.instance), underWay: note => this.chains.get(note.instance),
      send: note => this.send(note), dropSaved: note => this.dropSaved(note, []), unlist: paths => this.inTurn(() => this.unlist(paths)),
    })
  }

  // The instance holding the note, read into a new one the first time. Rejects with NoteRefused when it can't be read, or
  // with not-granted when reads, a plugin's open, says no to the path resolved. An open note's own path is that note with
  // no read. A note leave says yes to once read stays closed, and an open that waited on that one reads it again
  open(path: string, reads?: (resolved: string) => Promise<boolean>, leave: (read: Read) => Promise<boolean> = async () => false): Promise<string> {
    const known = this.byPath.get(path)
    if (known !== undefined) return this.held(known, path, reads, leave)
    const pending = this.opening.get(path)
    if (pending !== undefined) {
      return pending.then(instance => this.held(instance, this.opened.get(instance)?.path ?? path, reads, leave), (err: unknown) => (err === landedDraft ? this.open(path, reads) : Promise.reject(err)))
    }
    const opening = (async () => {
      const read = await this.read(path)
      await allowed(read.path, reads)
      if (await leave(read)) throw landedDraft
      const [key, gone] = await Promise.all([draftKey(read.path), goneKey(read.path)])
      // Another spelling of the note may have opened it while this one read
      const held = this.byPath.get(read.path)
      if (held !== undefined) return held
      const note = this.add(read, key, gone)
      this.byPath.set(read.path, note.instance)
      // In the tab's turn, so a reopen offers the tab nothing until this ended
      await this.step(note, () => this.offerDraft(note, read.text))
      return note.instance
    })().finally(() => this.opening.delete(path))
    this.opening.set(path, opening)
    return opening
  }

  // The open tab answering an open of its path. One about to close stays when the human asks, who gives no reads. Any other
  // open waits that close out and opens the note in a tab of its own
  private async held(instance: string, path: string, reads?: (resolved: string) => Promise<boolean>, leave?: (read: Read) => Promise<boolean>): Promise<string> {
    if (reads === undefined) this.wanted(instance, true)
    await allowed(path, reads)
    if (reads !== undefined) await this.closing.get(instance)?.done
    return this.opened.has(instance) ? instance : this.open(path, reads, leave)
  }

  private add(read: Read, key: string, goneKey: string): OpenNote {
    const instance = `n${++this.n}`
    this.editors.create(instance, read.text, read.path)
    this.tabbed.add(read.path)
    const note: OpenNote = {
      instance, path: read.path, key, goneKey, version: read.version, told: null, dirty: false, changes: 0, kept: 0, reloads: 0, changedAt: 0, edits: new Set(), draft: null, saving: null,
      draftFrom: null, loose: false, stored: null, left: [], notSaved: null, changedOutside: null, unkept: null, unsaid: null, answers: [], apart: true, gone: false,
    }
    this.opened.set(instance, note)
    return note
  }

  // Each note holding a draft opened with it offered, as a page that loads does
  openDrafts(shown: (instance: string, late: boolean) => void): Promise<void> {
    return new StartNotes({
      later: run => this.link.on('core.security', run),
      // A name no plugin can have, so a plugin's end refuses none of these
      turn: cost => this.link.turn(' start', cost),
      list: () => this.inTurn(() => this.list()),
      keptFor: path => this.keptFor(path),
      unlist: path => this.inTurn(() => this.unlist([path])),
      offerOpen: async path => {
        const held = this.byPath.get(path)
        if (held !== undefined) await this.offerUnread(this.opened.get(held)!)
        return this.tabbed.has(path)
      },
      open: (path, here, leave) => this.open(path, here, leave),
      openGone: path => this.openGone(path),
      dropLanded: (path, text) => this.dropLanded(path, text),
    }).openDrafts(shown)
  }

  // Offers a draft on a tab whose own key couldn't be read and that offers none. Unsaved text is left to its keeping,
  // which offers once the text is kept
  private offerUnread(note: OpenNote): Promise<void> {
    return this.step(note, async () => {
      if (!note.apart || note.dirty || note.draft !== null || note.draftFrom !== null) return
      await this.offerDraft(note, this.editors.text(note.instance))
    })
  }

  private holds(path: string): boolean {
    return [...this.opened.values()].some(note => note.path === path)
  }

  // A tab on the path of a note that left it, empty until its draft is restored. Its version is none a note has, so no
  // move brings the empty tab to life as the note. With beside, one more next to an open tab of the path
  private async openGone(path: string, beside = false): Promise<string | null> {
    const key = await goneKey(path)
    if (!beside && this.holds(path)) return null
    const note = this.add({ text: '', version: '', path }, key, key)
    note.gone = true
    await this.offerDraft(note)
    return note.instance
  }

  // The note of a tab that closed, with the draft it closed with offered
  openClosed(closed: OpenNote): Promise<string> {
    return openClosed({
      named: path => this.byPath.has(path), open: (path, here) => this.open(path, here), openBeside: path => this.openGone(path, true),
      note: instance => this.opened.get(instance), step: (note, work) => this.step(note, work), keptAt: (key, path) => this.keptAt(key, path),
      offerOver: (note, over) => this.offerOver(note, over), offer: note => this.offer(note),
    }, closed)
  }

  // The tab closed once nothing typed in it can be lost. go takes it from the page in the moment the notes forget it.
  // False when it stays, its text unkept or its note asked for since, or closed already
  close(instance: string, go: (note: OpenNote) => void): Promise<boolean> {
    const note = this.opened.get(instance)
    if (note === undefined || this.closing.has(instance)) return Promise.resolve(false)
    const closing = { stays: false, done: Promise.resolve() as Promise<unknown> }
    this.closing.set(instance, closing)
    const closed = closeKept(note, {
      isOpen: each => this.opened.get(instance) === each,
      stays: () => closing.stays,
      underWay: ({ saving }) => (saving !== null ? this.sent : this.reviving).get(instance) ?? this.chains.get(instance),
      keep: each => this.keepToClose(each).catch(() => {
        this.refused(each, 'failed', undefined)
        return false
      }),
      forget: each => this.forget(each),
    }, go).finally(() => this.closing.delete(instance))
    closing.done = closed.catch(() => { /* told to whoever closed it */ })
    return closed
  }

  // The human asked for the note of a tab about to close, or to close it once more. The last one holds
  wanted(instance: string, stays: boolean): void {
    const closing = this.closing.get(instance)
    if (closing !== undefined) closing.stays = stays
  }

  // On disk, as a listed draft that a start opens, and the text only its offer holds beside it
  private async keepToClose(note: OpenNote): Promise<boolean> {
    if (note.draft !== null && note.loose && !await this.step(note, async () => note.draft === null || this.offerOver(note, note.draft))) return false
    if (!note.dirty) return true
    if (!await this.keep(note)) return false
    if (!note.dirty || await this.inTurn(() => this.enlist([note.path]))) return true
    this.refused(note, 'failed', undefined)
    return false
  }

  private forget({ instance, path }: OpenNote): void {
    clearTimeout(this.timers.get(instance))
    if (this.byPath.get(path) === instance) this.byPath.delete(path)
    this.replaceAfterComposing.release(instance)
    for (const held of [this.opened, this.timers, this.locked, this.sent, this.moves]) held.delete(instance)
  }

  // The human typed, a plugin edited or the text is no longer the note's on disk: the note is dirty and a draft is kept a
  // pause after the last change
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
    // Beside another it would be refused as stale over hetu's own save. What is typed while it waits goes with it
    while (note.saving !== null) await this.sent.get(instance)
    if (note.gone) {
      if (!note.dirty || await this.keepNow(note)) this.tellGone(note)
      return 'gone'
    }
    const [reloads, moves] = [note.reloads, this.moves.get(instance)]
    // The pause of the draft goes on meanwhile, so the text of a save never answered is kept. It keeps nothing once saved
    const written = await this.send(note)
    // A note that left its path while the save was on its way keeps its draft
    if (written.ok && note.gone) return 'gone'
    if (written.ok) {
      // An offer not answered stays, its notice again
      await this.dropSaved(note, [note.path])
      this.offer(note)
      // The refused save's notice goes, so a draft of text typed since that was refused is told on its own
      if (note.dirty && note.told === null && note.unsaid !== null) this.tell(note.unsaid)
      note.unsaid = null
      return 'saved'
    }
    const code = written.refusal?.code ?? 'failed'
    // A lock names no holder. A Reload since took the file's text, so the answer says nothing of what is in the tab. Nor
    // does one about a path hetu moved the note from since, so the text is sent again to where the note is
    if (code === 'stale' || code === 'locked') {
      if (note.reloads !== reloads) return code
      if (this.moves.get(instance) !== moves) return this.save(instance)
      if (code === 'locked') this.locked.add(instance)
      // The notice says whether the text is kept, so a clean one is unsaved now. A replace held for composing is dropped
      this.replaceAfterComposing.release(instance)
      if (!note.dirty) this.changed(instance)
      const kept = await this.keepNow(note)
      note.notSaved = { kind: code, instance, path: note.path, ...kept ? {} : { unkept: true } }
      this.tell(note.notSaved)
      return code
    }
    const notSaved = note.notSaved = refusedNotice(note, written.refusal)
    this.tell(notSaved)
    // A draft that can't be kept is told after it. One found meanwhile is offered once this notice is dismissed
    const offered = note.draft
    if (note.dirty && note.kept !== note.changes && await this.keepNow(note) && note.draft !== offered && note.told === null) this.tell(notSaved)
    return 'refused'
  }

  // Kept without waiting out the pause. One still running goes on for a text that was refused or typed since
  private async keepNow(note: OpenNote): Promise<boolean> {
    const { changes } = note
    const kept = await this.keep(note)
    if (kept && note.changes === changes) this.endPause(note.instance)
    return kept
  }

  private endPause(instance: string): void {
    clearTimeout(this.timers.get(instance))
    this.timers.delete(instance)
  }

  // The note's text sent to its path over the version it holds
  private async send(note: OpenNote): Promise<Reply> {
    // A tab that closed while the save waited has no text left to send, and its own is saved or a draft
    if (this.opened.get(note.instance) !== note) return refusedRead
    const text = this.editors.text(note.instance)
    const changes = note.changes
    const edits = [...note.edits].sort()
    const base = note.version
    note.saving = { text, base }
    const number = this.reads.next()
    const sent = this.link.call(
      'luoshu.write',
      { path: note.path, text, baseVersion: base },
      edits.length > 0 ? { onBehalf: edits.join(',') } : {},
    )
    this.sent.set(note.instance, sent)
    const written = await sent
    note.saving = null
    if (!written.ok || note.gone) return written
    this.reads.landed(note.instance)
    const newest = this.reads.handled(note.instance, number)
    // Landed over the version the tab holds, so the outside save a replace was held for is gone
    this.replaceAfterComposing.release(note.instance)
    // Keep mine took another version while the save was on its way, which stays the base. A base the file no longer holds
    // only has the next save refused
    if (newest || note.version === base) note.version = (written.result as { version: string }).version
    if (newest) note.told = null
    // Changes made while the save was on its way keep the note dirty and their plugins named
    if (note.changes === changes) {
      note.dirty = false
      note.edits.clear()
    }
    return written
  }

  // The draft of a saved text goes, that of one changed since stays, as does whatever is under the key of a tab that
  // closed, a newer tab's by now. The paths leave the list after it
  private dropSaved(note: OpenNote, paths: readonly string[]): Promise<void> {
    return this.step(note, () => this.inTurn(async () => {
      if (!note.apart && !note.dirty && this.opened.has(note.instance)) await this.link.call('storage.delete', { key: note.key })
      await this.unlist(paths)
    }))
  }

  // The human keeps their text over the version the outside notice told last, so the next save, a quit's too, is made over
  // that version. The file changed again since is another version, which the core refuses as stale. A save answered
  // meanwhile was made before that version, so the text is unsaved still
  keepMine(instance: string): void {
    const note = this.opened.get(instance)
    if (note === undefined || note.told === null) return
    note.version = note.told
    note.told = null
    if (!note.dirty || note.saving !== null) this.changed(instance)
  }

  // The human takes a locked note over: the window clears the lock on that note alone, whoever holds it, then saves
  // again. No Confirm, the human is the policy. Once per locked answer: a second click saves nothing and answers null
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

  // Each in its tab's turn, so a quit keeps none under a path its note left. The list takes them all in one write before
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
    const { note, draft, reloads } = taken
    const { text, edits, base } = draft
    const over = note.dirty && this.editors.text(instance) !== text ? this.textOf(note) : null
    if (note.version === '') note.version = base
    this.editors.replace(instance, text, false)
    note.stored = draft
    note.dirty = true
    note.changes++
    note.changedAt = this.clock()
    for (const plugin of edits) note.edits.add(plugin)
    void this.step(note, async () => {
      const from = note.draftFrom
      // Again, as a write under way at the Restore may have ended since
      note.stored = draft
      // The draft restored from its own key is the tab's text now, unless another tab's or one a Reload kept can be there
      if (from === note.key && note.reloads === reloads) note.apart = note.gone || this.ofAnother(note, draft)
      note.draft = note.draftFrom = null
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
      note.draft = note.draftFrom = null
      await this.offerDraft(note)
      if (note.gone && note.draft === null) this.tellGone(note)
    })
  }

  // The draft offered on the tab, offered there no more, nor is another until the answer's step ran (answering)
  private takeOffer(instance: string): { note: OpenNote, draft: Draft, reloads: number } | null {
    const note = this.opened.get(instance)
    if (note?.draft == null) return null
    const { draft } = note
    note.draft = null
    note.loose = false
    note.answers.push(draft)
    return { note, draft, reloads: note.reloads }
  }

  // The text a Restore took the place of, kept aside and offered. When it can't be, it is offered all the same, said to
  // be unkept, and what is under the tab's key is written over by nothing
  private async offerOver(note: OpenNote, over: Draft): Promise<boolean> {
    const set = await this.inTurn(async () => {
      await this.enlist([over.path])
      return this.setAside(offerKey(note.key), [over])
    })
    note.draft = over
    note.draftFrom = offerKey(note.key)
    note.loose = !set.ok
    this.offer(note)
    if (!set.ok) {
      note.apart = true
      this.refused(note, set.refusal?.code ?? 'failed', set.refusal?.reason)
    }
    return set.ok
  }

  // Reads the note again over the buffer, after a stale save or an outside change, its unsaved text kept as a draft before
  // and offered. Nothing changes when it can't be kept. Read again when a newer read or save was handled meanwhile, the
  // note moved, text typed or restored is in no draft, or the read may hold the text hetu's own save replaces: one landed
  // since it was sent or is on its way over the version read. Judged and taken in one step, so no answer comes between
  async reload(instance: string): Promise<void> {
    const note = this.opened.get(instance)
    while (note !== undefined && !note.gone && await this.keep(note)) {
      const [moves, number] = [this.moves.get(instance), this.reads.next()]
      const read = await this.read(note.path).catch((err: NoteRefused) => err)
      // A tab that closed while the note was read keeps the draft it closed with
      if (this.opened.get(instance) !== note) return
      if (note.gone || this.moves.get(instance) !== moves) continue
      if (read instanceof NoteRefused) return void this.refused(note, read.code, read.reason)
      const older = this.reads.crossed(instance, number) || note.saving?.base === read.version
      if (older || (note.dirty && note.kept !== note.changes) || !this.reads.handled(instance, number)) {
        await this.sent.get(instance)
        continue
      }
      note.version = read.version
      note.told = null
      this.editors.replace(instance, read.text, true)
      note.reloads++
      note.dirty = false
      note.edits.clear()
      // Its key holds the text the reload took over, the tab's no more
      note.stored = null
      note.apart = true
      return this.step(note, async () => {
        // The text only the offer holds goes to disk before another takes its place, else the offer stays
        if (note.draft !== null && note.loose && !await this.offerOver(note, note.draft)) return
        await this.offerDraft(note)
      })
    }
  }

  // A save of an open note by anyone. A clean buffer takes the new text, a dirty one keeps the human's and says so. The
  // window's own save, whose event can come before its reply, changes nothing. A note no longer found at its path left
  // it, as a move or a remove by hetu does. A read the tab followed a move during, back to this path included, is
  // older than the move's own events, which say where the note is, as one sent before a read or save the tab handled is,
  // not-found too. A clean buffer composed in with an input method takes nothing until compositionEnded
  async outside(path: string): Promise<void> {
    const instance = this.byPath.get(path)
    const note = instance === undefined ? undefined : this.opened.get(instance)
    if (note === undefined) return
    const moves = this.moves.get(note.instance)
    const sent = this.reads.next()
    let read: Read
    try {
      read = await this.read(path)
    } catch (err) {
      const here = this.byPath.get(path) === note.instance && this.moves.get(note.instance) === moves
      if ((err as NoteRefused).code === 'not-found' && here && this.reads.handled(note.instance, sent)) await this.markGone(note)
      return
    }
    const here = this.byPath.get(path) === note.instance && this.moves.get(note.instance) === moves && !note.gone
    if (!here || !this.reads.handled(note.instance, sent)) return
    // Back at the tab's version, so a replace held for another has nothing to take, nor has Keep mine
    if (read.version === note.version) {
      note.told = null
      return this.replaceAfterComposing.release(note.instance)
    }
    if (read.text === note.saving?.text) return
    // It may be the text a save landed since replaced, hetu's own, so what the file holds now is asked
    if (this.reads.crossed(note.instance, sent)) return this.outside(path)
    if (note.dirty || note.saving !== null) {
      // Told now, so a replace held for an older version isn't told after it
      this.replaceAfterComposing.release(note.instance)
      note.told = read.version
      tellOutside(note, false, this.tell)
      // A text whose save is on its way is told unsaved too, so it stays so once that save lands
      return note.saving === null ? undefined : this.changed(note.instance)
    }
    const composing = this.editors.composing(note.instance)
    if (composing === null) return
    if (composing) return this.holdReplace(note, read.version)
    note.version = read.version
    note.told = null
    this.editors.replace(note.instance, read.text, true)
  }

  // Timing: a replace held HELD_MS is dropped and the tab told outside with its text kept. The human's button decides, and
  // the composition's end, its click's too, replaces nothing. A clean text is no longer the note's on disk, so from then it
  // is unsaved text like any other, to a save, a quit, a failed Reload or a remove too. clean picks the notice's words
  private holdReplace(note: OpenNote, version: string): void {
    this.replaceAfterComposing.hold(note.instance, version, last => {
      if (this.opened.get(note.instance) !== note || note.gone) return
      const clean = !note.dirty
      if (clean) this.changed(note.instance)
      note.told = last
      tellOutside(note, clean, this.tell)
    })
  }

  // The composition in the instance ended or its view went, as the page tells the held edits. An outside save waiting on
  // it reads the note again, judged then as the note may have turned dirty, moved or closed. One composing again waits on
  compositionEnded(instance: string): void {
    if (!this.replaceAfterComposing.holds(instance)) return
    const composing = this.editors.composing(instance)
    if (composing === true) return
    this.replaceAfterComposing.release(instance)
    const note = this.opened.get(instance)
    if (composing === null || note === undefined) return
    void this.outside(note.path)
  }

  // The note left its path: the path is no longer its own, nor its lock, a dirty text is kept as a draft under a key of
  // the tab's own at once, the one kept under its old key deleted, and the human told. A draft that can't be kept is told
  // as refused instead. A move brought to light meanwhile takes the tab and its draft on, and nothing is told
  private async markGone(note: OpenNote): Promise<void> {
    const path = note.path
    const still = () => note.gone && note.path === path
    note.gone = true
    note.told = null
    this.byPath.delete(path)
    this.locked.delete(note.instance)
    this.replaceAfterComposing.release(note.instance)
    this.endPause(note.instance)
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
    // An offer not answered goes with the tab, once it is on disk. One answered since is left to its answer's step
    await this.step(note, async () => {
      if (!still() || (note.draft !== null && note.loose && !await this.offerOver(note, note.draft))) return
      if (note.draft !== null) note.draft = note.draftFrom = null
      if (note.draftFrom === null) await this.offerDraft(note)
      if (note.draft === null && still()) this.tellGone(note)
    })
  }

  // A tab whose note left its path, with the draft offered there when there is one
  private tellGone(note: OpenNote): void {
    if (note.draft !== null) this.offer(note)
    else this.tell({ kind: 'gone', instance: note.instance, path: note.path, kept: note.dirty })
  }

  // hetu moved the note at from to the path to. A live tab at from is named by the new path before anything awaits, so a
  // read of from answering not-found after leaves it live. A tab already gone from there is brought back once the note at
  // to reads as the version the tab holds, so a note made at from since and moved is never taken for it. A lock answer and
  // a gone notice no longer hold. False when no tab was at from, or another is at to already, a change at to then
  private follow(from: string, to: string): boolean {
    if (this.byPath.has(to)) return false
    const live = this.byPath.get(from)
    if (live !== undefined) {
      this.moved(this.opened.get(live)!, from, to)
      return true
    }
    const gone = [...this.opened.values()].reverse().find(open => open.gone && open.path === from)
    if (gone === undefined) return false
    // A move asked since may have ended first, and a close with it
    const reviving = this.read(to).then(read => {
      if (this.opened.has(gone.instance) && gone.gone && gone.path === from && !this.byPath.has(to) && read.path === to && read.version === gone.version) this.moved(gone, from, to)
    }, () => {}).finally(() => {
      if (this.reviving.get(gone.instance) === reviving) this.reviving.delete(gone.instance)
    })
    this.reviving.set(gone.instance, reviving)
    return true
  }

  private moved(note: OpenNote, from: string, to: string): void {
    this.moves.set(note.instance, (this.moves.get(note.instance) ?? 0) + 1)
    this.byPath.delete(from)
    this.byPath.set(to, note.instance)
    this.tabbed.add(to)
    note.path = to
    note.left.push(from)
    const wasGone = note.gone
    note.gone = false
    this.locked.delete(note.instance)
    this.editors.moved(note.instance, to)
    if (wasGone) this.offer(note)
    void this.step(note, async () => {})
  }

  // The tab's draft keys for the path it is at, each draft under a key it left (keysMoved) rewritten under the new one,
  // those kept aside joining any there. A key holding another open tab's text stays that tab's. The list takes the new
  // path before and lets the ones left go after. Asked first by each step, write and offer, as a move can come in one
  private async rekeyed(note: OpenNote): Promise<void> {
    const path = note.path
    const [key, gone, own] = await Promise.all([draftKey(path), goneKey(path), draftKey(note.left[0]!)])
    if (note.path !== path) return
    const left = note.left.splice(0)
    const moves = keysMoved(note, own, key, gone)
    note.key = key
    note.goneKey = gone
    if (note.draftFrom !== null) note.draftFrom = moves.get(note.draftFrom) ?? note.draftFrom
    if (note.draft !== null) note.draft = { ...note.draft, path }
    const done = await this.inTurn(async () => {
      for (const [old, now] of moves) {
        if (old === now) continue
        // What is under the new key already, such as another tab's text, is written over by neither the draft nor this tab
        const there = await this.keptAt(now, path)
        if (now === key && there?.length !== 0) note.apart = true
        const got = await this.link.call('storage.get', { key: old })
        const drafts = got.ok ? draftsOf(got.result).map(draft => ({ ...draft, path })) : []
        if (drafts.length === 0 || drafts.some(draft => this.ofAnother(note, draft))) continue
        await this.enlist([path])
        const to = Array.isArray(got.result) || there?.length === 0 ? now : offerKey(now)
        const set = to !== now || Array.isArray(got.result) ? await this.setAside(to, drafts) : await this.link.call('storage.set', { key: now, value: drafts[0] })
        if (!set.ok) {
          this.refused(note, set.refusal?.code ?? 'failed', set.refusal?.reason)
          return false
        }
        if (note.draftFrom === now) note.draftFrom = to
        await this.link.call('storage.delete', { key: old })
      }
      await this.unlist(left)
      return true
    })
    if (done && note.dirty) await this.write(note)
  }

  // work in the tab's turn, after every step asked before it and with its draft keys those of the path it is at
  private step<T>(note: OpenNote, work: () => Promise<T>): Promise<T> {
    const run = (this.chains.get(note.instance) ?? Promise.resolve()).then(async () => {
      while (note.left.length > 0) await this.rekeyed(note)
      return work()
    })
    // A step that failed already answered whoever asked it, so the turn only goes on to the next
    const turn = run.catch(() => {}).then(() => {
      if (this.chains.get(note.instance) === turn) this.chains.delete(note.instance)
    })
    this.chains.set(note.instance, turn)
    return run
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
    while (note.left.length > 0) await this.rekeyed(note)
    if (!note.dirty || !this.opened.has(note.instance)) return true
    const value = this.textOf(note)
    const { changes, stored, reloads } = note
    await this.inTurn(() => this.enlist([value.path]))
    const send = async () => {
      const { apart } = note
      const held = apart ? (await this.keptAt(note.key, value.path))?.filter(each => stored === null || !sameDraft(each, stored) || this.ofAnother(note, each)) : []
      if (held === undefined) return refusedRead
      if (held.length > 0) {
        const set = await this.setAside(offerKey(note.key), held)
        if (!set.ok) return set
        if (note.draftFrom === note.key) note.draftFrom = offerKey(note.key)
      }
      const set = await this.link.call('storage.set', { key: note.key, value })
      if (!set.ok) return set
      // A Reload since left this text under the key as a draft of its own
      if (note.reloads === reloads) {
        note.stored = value
        // Tabs whose note left one path share a key, so a tab on it looks before its next write too
        note.apart = note.key === note.goneKey
      }
      // Its text from before, which another tab or a move kept aside
      if (apart && stored !== null) await this.answered(note, stored, offerKey(note.key))
      return set
    }
    // The keys of a note at its path are its one tab's, so it keeps a draft aside beside the others. Tabs whose note left
    // one path share theirs
    const kept = await (note.gone ? this.inTurn(send) : this.beside(send))
    if (kept.ok) note.kept = changes
    tellDraft(note, kept, this.tell)
    return kept.ok
  }

  // The text in the tab as a draft
  private textOf(note: OpenNote): Draft {
    return { path: note.path, base: note.version, text: this.editors.text(note.instance), at: note.changedAt, edits: [...note.edits].sort() }
  }

  // The newest by its time of the drafts under the note's own key, the one a tab kept when a note left this path and those
  // kept aside for each, its own left out while it holds the text in its tab. A gone tab's key is shared, so it is always
  // read. The list takes the path, as a draft can be older than the list. With the text the note was just read with, its
  // own draft of that text is none. With an answer to one waiting it moves nothing, as that answer's step looks again
  private async offerDraft(note: OpenNote, read?: string): Promise<void> {
    while (note.left.length > 0) await this.rekeyed(note)
    if (answering(note)) return
    const { path } = note
    if (note.gone) await this.takeOwn(path, note.goneKey, () => this.byPath.has(path))
    let newest: { draft: Draft, key: string } | null = null
    for (const key of [note.key, offerKey(note.key), note.goneKey, offerKey(note.goneKey)]) {
      if (key === note.key && !note.apart) continue
      let kept = await this.keptAt(key, path)
      if (key === note.key && read !== undefined && kept?.[0]?.text === read && await this.dropLanded(path, read)) kept = []
      if (key === note.key) note.apart = note.gone || kept?.length !== 0
      // Text unsaved in an open tab is offered to a note at its path, once
      const open = (each: Draft) => (note.gone ? this.ofAnother(null, each) : this.ofAnother(note, each) && note.answers.some(one => sameDraft(one, each)))
      const draft = kept?.filter(each => !open(each)).at(-1)
      if (draft !== undefined && draft.at > (newest?.draft.at ?? -Infinity)) newest = { draft, key }
    }
    if (newest === null || answering(note)) return
    note.draft = newest.draft
    note.draftFrom = newest.key
    note.loose = false
    void this.inTurn(() => this.enlist([note.path]))
    this.offer(note)
  }

  // The offer not answered, once the notice up went. offer() leaves up an outside change's, which is answered first
  offerAgain(instance: string): void {
    const note = this.opened.get(instance)
    if (note === undefined) return
    note.told = null
    this.offer(note)
  }

  private offer(note: OpenNote): void {
    if (note.draft === null || note.told !== null) return
    this.tell({
      kind: 'draft', instance: note.instance, path: note.path, at: note.draft.at, changedSince: note.draft.base !== note.version,
      ...note.gone ? { gone: true as const } : {}, ...note.answers.length > 0 ? { another: true as const } : {},
    })
  }

  private refused(note: OpenNote, code: string, reason: string | undefined): null {
    this.tell(refusedNotice(note, { code, ...reason === undefined ? {} : { reason } }))
    return null
  }
}
