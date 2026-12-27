import { FewAtOnce } from '../lib/few-at-once.ts'
import { later } from '../lib/later.ts'
import { HeldReplaces } from './compose-hold.ts'
import { type Draft, draftKey, draftsOf, DraftSpace, goneKey, offerKey, refusedRead, sameDraft } from './drafts.ts'
import type { CoreLink, Reply } from './link.ts'
import { type Editors, type NoteNotice, NoteRefused, type OpenNote } from './note-types.ts'
import { ReadOrder } from './read-order.ts'
import { refusedNotice, tellDraft, tellOutside } from './save-notices.ts'

// The editor's open notes: each read through luoshu.read into an instance with an opaque id, saved through luoshu.write
// with the version it was read at, and kept as a draft in the window's own storage space until a save lands. A quit
// saves each whose unsaved text holds no plugin's edits. A note is named by the path the luoshu answered the read with,
// where the note is, so a note opened under two spellings is one note and a plugin's reach to it is judged on where it
// is. The views themselves are the page's, reached through Editors so this runs in the tests

// A draft is kept this long after the last change
export const DRAFT_PAUSE_MS = 1000

// The notes opened at once at a start, few of the window's calls under way, which are capped
const OPENS = 4

// Why a start leaves a note unopened: its draft is the note's own text
const landedDraft = new NoteRefused('landed')

type Read = { text: string, version: string, path: string }

export class Notes extends DraftSpace {
  readonly opened = new Map<string, OpenNote>()
  private readonly editors: Editors
  // With over, told only in place of that one, while it is still up. Answers whether it was told
  private readonly tell: (notice: NoteNotice, over?: NoteNotice) => boolean
  private readonly clock: () => number
  private readonly byPath = new Map<string, string>()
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
  // How many moves each tab followed, so a read sent before one says nothing about where the note is now
  private readonly moves = new Map<string, number>()
  private readonly reads = new ReadOrder()
  // Clean tabs an outside save waits to replace until the human's composition in them ended
  private readonly replaceAfterComposing = new HeldReplaces(later)
  // The opens of a start, those waiting for one of them to end too
  private readonly opens = new FewAtOnce(OPENS)
  private n = 0

  constructor(link: CoreLink, editors: Editors, tell: (notice: NoteNotice, over?: NoteNotice) => boolean, clock: () => number = () => Date.now()) {
    super(link)
    this.editors = editors
    this.tell = tell
    this.clock = clock
  }

  // core.quitting comes on the shell's subscription. Once the quit's save settled, kept or not, the window says its drafts
  // are kept, so the quit goes on without waiting out its grace. A save by hetu, this window's own included, is
  // luoshu.changed and one by another program luoshu.outside. A move by hetu is luoshu.changed at the end it left, then
  // at its new end naming the one it left
  start(): void {
    this.link.on('core.quitting', () => void this.saveAll().then(() => null, () => null).then(() => this.link.call('editor.draftsKept')))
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
  // named by is that note with no read. A note leave says yes to once it is read stays closed, and an open that waited on
  // that one reads it again
  open(path: string, reads?: (resolved: string) => Promise<boolean>, leave: (read: Read) => Promise<boolean> = async () => false): Promise<string> {
    const known = this.byPath.get(path)
    if (known !== undefined) return this.allowed(path, reads).then(() => known)
    const pending = this.opening.get(path)
    if (pending !== undefined) {
      return pending.then(async instance => {
        await this.allowed(this.opened.get(instance)?.path ?? path, reads)
        return instance
      }, (err: unknown) => (err === landedDraft ? this.open(path, reads) : Promise.reject(err)))
    }
    const opening = (async () => {
      const read = await this.read(path)
      await this.allowed(read.path, reads)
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

  private add(read: Read, key: string, goneKey: string): OpenNote {
    const instance = `n${++this.n}`
    this.editors.create(instance, read.text, read.path)
    const note: OpenNote = {
      instance, path: read.path, key, goneKey, version: read.version, told: null, dirty: false, changes: 0, kept: 0, reloads: 0, changedAt: 0, edits: new Set(), draft: null, saving: null,
      draftFrom: null, stored: null, notSaved: null, changedOutside: null, unkept: null, unsaid: null, answers: [], apart: true, gone: false,
    }
    this.opened.set(instance, note)
    return note
  }

  // Each note holding a draft opened with it offered, as a page that loads does. shown hears of the one kept last of
  // those opened and whether a later core.security pass opened it. A path refused with no word on where its note is
  // keeps its entry and is tried once more on the next core.security, as is a list refused here
  async reopen(shown: (instance: string, late: boolean) => void): Promise<void> {
    const late = (instance: string) => shown(instance, true)
    const refused: string[] = []
    const read = () => this.inTurn(() => this.list())
    const listed = await read()
    let unread = listed === null
    this.link.on('core.security', () => {
      const again = refused.splice(0)
      if (again.length > 0) void this.reopenEach(again, [], late)
      if (!unread) return
      unread = false
      void read().then(paths => this.reopenEach([...paths ?? []], refused, late))
    })
    await this.reopenEach([...listed ?? []], refused, instance => shown(instance, false))
  }

  // The draft kept last first, a few at once, so one slow read holds no other back. A path with no draft leaves the list
  private async reopenEach(paths: readonly string[], refused: string[], shown: (instance: string) => void): Promise<void> {
    const found: { path: string, kept: Draft[], at: number }[] = []
    await Promise.all(paths.map(path => this.opens.run(async () => {
      const kept = await this.keptFor(path)
      if (kept === null) refused.push(path)
      else if (kept.length === 0) await this.inTurn(() => this.unlist([path]))
      else found.push({ path, kept, at: Math.max(...kept.map(draft => draft.at)) })
    })))
    found.sort((a, b) => b.at - a.at)
    // What each came to, null for one not opened. The first opened is shown once none before it is under way
    const opened: (string | null | undefined)[] = found.map(() => undefined)
    let told = false
    await Promise.all(found.map(({ path, kept }, n) => this.opens.run(async () => {
      opened[n] = await this.reopenOne(path, kept, refused)
      const last = opened.find(instance => instance !== null)
      if (told || last == null) return
      told = true
      shown(last)
    })))
  }

  // A path open already is left to its tab, which is offered a draft it couldn't read. One whose only draft is the
  // note's own text stays closed and one whose note is not there opens as a gone tab
  private async reopenOne(path: string, kept: readonly Draft[], refused: string[]): Promise<string | null> {
    const held = this.byPath.get(path)
    if (held !== undefined) await this.offerUnread(this.opened.get(held)!)
    if (this.holds(path)) return null
    // A path that resolves to another one is no longer where the note is
    let elsewhere = false
    const here = async (resolved: string) => !(elsewhere = resolved !== path)
    const leave = async ({ text }: Read) => kept.length === 1 && kept[0]!.text === text && this.dropLanded(path, text)
    return this.open(path, here, leave).catch((err: unknown) => {
      if (err === landedDraft) return null
      if (elsewhere || (err as NoteRefused).code === 'not-found') return this.openGone(path)
      refused.push(path)
      return null
    })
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
    // Sent beside another it would name the version that one replaces and be refused as stale over hetu's own save. What
    // is typed while it waits goes with it
    while (note.saving !== null) await this.sent.get(instance)
    clearTimeout(this.timers.get(instance))
    this.timers.delete(instance)
    if (note.gone) {
      if (!note.dirty || await this.keep(note)) this.tellGone(note)
      return 'gone'
    }
    const { reloads } = note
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
    // A lock names no holder. A Reload since took the file's text, so the answer says nothing of what is in the tab
    if (code === 'stale' || code === 'locked') {
      if (note.reloads !== reloads) return code
      if (code === 'locked') this.locked.add(instance)
      // The notice says whether the text is kept as a draft, so a clean one is unsaved from now, and an outside save's
      // replace held for the composition's end is dropped
      this.replaceAfterComposing.release(instance)
      if (!note.dirty) this.changed(instance)
      const kept = await this.keep(note)
      note.notSaved = { kind: code, instance, path: note.path, ...kept ? {} : { unkept: true } }
      this.tell(note.notSaved)
      return code
    }
    note.notSaved = refusedNotice(note, written.refusal)
    this.tell(note.notSaved)
    return 'refused'
  }

  // The note's text sent to its path over the version it holds
  private async send(note: OpenNote): Promise<Reply> {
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

  // The draft of a saved text goes, that of one changed since stays. The paths leave the list after it
  private dropSaved(note: OpenNote, paths: readonly string[]): Promise<void> {
    return this.step(note, () => this.inTurn(async () => {
      if (!note.apart && !note.dirty) await this.link.call('storage.delete', { key: note.key })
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

  // What a quit does: keepAll, each note saved as soon as its own draft is kept. No draft is deleted before every one is
  // kept, so none waits on another note's, and the list lets go of the paths saved in one write. Whatever the end cuts
  // off is still a draft, which the next start offers or finds to be the note's own text. It ends once every note's save
  // and every draft settled, so one that fails cuts no other short, and then rejects with the first failure
  private async saveAll(): Promise<void> {
    const dirty = [...this.opened.values()].filter(note => note.dirty)
    const kept = this.keepAll()
    // Its failure is read below once every save settled, so it is no unhandled rejection while they run
    kept.catch(() => {})
    const saved = await Promise.allSettled(dirty.map(async note => {
      const { path } = note
      await this.chains.get(note.instance)
      if (!await this.saveKept(note) || note.path !== path) return []
      await kept
      await this.dropSaved(note, [])
      return [path]
    }))
    await Promise.allSettled([kept])
    await this.inTurn(() => this.unlist(saved.flatMap(one => (one.status === 'fulfilled' ? one.value : []))))
    const failed = saved.find(one => one.status === 'rejected')
    if (failed !== undefined) throw failed.reason
  }

  // The note's text saved, what is typed meanwhile after it, each once its draft is on disk or was refused. A text holding
  // a plugin's edits is never sent, only the human's own save sends one, and nothing is told. True once none is left
  private async saveKept(note: OpenNote): Promise<boolean> {
    let landed = false
    let refused = false
    while (note.dirty && !note.gone && note.edits.size === 0) {
      if (note.saving !== null) await this.sent.get(note.instance)
      else if (note.kept !== note.changes && !refused) refused = !await this.keep(note)
      else {
        landed = (await this.send(note)).ok
        refused = false
        if (!landed) break
      }
    }
    if (note.dirty && note.kept !== note.changes) await this.keep(note)
    return landed && !note.dirty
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
    note.stored = draft
    note.dirty = true
    note.changes++
    note.changedAt = this.clock()
    for (const plugin of edits) note.edits.add(plugin)
    void this.step(note, async () => {
      const from = note.draftFrom
      // Again, as a write under way at the Restore may have ended since
      note.stored = draft
      // The draft restored from its own key is the text in its tab now, unless another tab's text can be there
      if (from === note.key) note.apart = note.gone || this.ofAnother(note, draft)
      note.draftFrom = null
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
    note.answers.push(draft)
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

  // Reads the note again over the buffer, after a stale save or an outside change, its unsaved text kept as a draft before
  // and offered. Nothing changes when it can't be kept. Read again when a newer read or save was handled meanwhile, the
  // note moved, text typed or restored is in no draft, or the read may hold the text hetu's own save replaces: one landed
  // since it was sent or is on its way over the version read. Judged and taken in one step, so no answer comes between
  async reload(instance: string): Promise<void> {
    const note = this.opened.get(instance)
    while (note !== undefined && !note.gone && await this.keep(note)) {
      const [moves, number] = [this.moves.get(instance), this.reads.next()]
      const read = await this.read(note.path).catch((err: NoteRefused) => err)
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
      return this.step(note, () => this.offerDraft(note))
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
      // A clean text whose save is on its way is told unsaved too, so it is
      if (!note.dirty) this.changed(note.instance)
      // Told now, so a replace held for an older version isn't told after it
      this.replaceAfterComposing.release(note.instance)
      note.told = read.version
      return tellOutside(note, false, this.tell)
    }
    const composing = this.editors.composing(note.instance)
    if (composing === null) return
    if (composing) return this.holdReplace(note, read.version)
    note.version = read.version
    note.told = null
    this.editors.replace(note.instance, read.text, true)
  }

  // Timing: a replace held HELD_MS is dropped and the tab told outside with its text kept. The human's button decides, and
  // the composition's end, its click's too, replaces nothing. A clean text is no longer the note's on disk, so it is
  // unsaved from the moment it is told, as an editor keeps a file changed on disk, and a save, a quit, a failed Reload or
  // a remove keeps it as any unsaved text. clean picks the notice's words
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
  // offered from there, each with the offers kept aside for it, which join any kept aside there. A key holding another
  // open tab's text stays that tab's. Moved again while the keys were worked out, the next step does it. The list takes
  // the new path before a draft is under its key and lets the old one go after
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
      await this.unlist([from])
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
    const { changes, stored, reloads } = note
    await this.inTurn(() => this.enlist([value.path]))
    const send = async () => {
      const { apart } = note
      const held = apart ? await this.keptAt(note.key, note.path) : []
      if (held === undefined) return refusedRead
      if (held.length > 0) {
        const set = await this.setAside(offerKey(note.key), held)
        if (!set.ok) return set
        if (note.draftFrom === note.key) note.draftFrom = offerKey(note.key)
      }
      // The key is this tab's now, so another gone tab of the path keeps this text aside before it writes there
      if (note.apart) for (const tab of this.opened.values()) if (tab !== note && tab.key === note.key) tab.apart = true
      const set = await this.link.call('storage.set', { key: note.key, value })
      if (!set.ok) return set
      // A Reload since left this text under the key as a draft of its own
      if (note.reloads === reloads) {
        note.stored = value
        note.apart = false
      }
      // Its text from before, which that other tab or a move kept aside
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

  // The newest by its time of the drafts under the note's own key, the one a tab kept when a note left this path and
  // those kept aside for each. Its own is left out while it holds the text in its tab. Another tab can write a gone tab's
  // key at any time, so that one reads it before each write until one of its own is there. The list takes the path of one
  // kept before there was a list. With the text the note was just read with, its own draft of that text is none
  private async offerDraft(note: OpenNote, read?: string): Promise<void> {
    if (note.gone) await this.takeOwn(note)
    let newest: { draft: Draft, key: string } | null = null
    for (const key of [note.key, offerKey(note.key), note.goneKey, offerKey(note.goneKey)]) {
      if (key === note.key && !note.apart) continue
      let kept = await this.keptAt(key, note.path)
      if (key === note.key && read !== undefined && kept?.[0]?.text === read && await this.dropLanded(note.path, read)) kept = []
      if (key === note.key) note.apart = note.gone || kept?.length !== 0
      // Text unsaved in an open tab is offered to a note at its path, once
      const open = (each: Draft) => (note.gone ? this.ofAnother(null, each) : this.ofAnother(note, each) && note.answers.some(one => sameDraft(one, each)))
      const draft = kept?.filter(each => !open(each)).at(-1)
      if (draft !== undefined && draft.at > (newest?.draft.at ?? -Infinity)) newest = { draft, key }
    }
    if (newest === null) return
    note.draft = newest.draft
    note.draftFrom = newest.key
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

  // The drafts kept while the note was at its path go aside for the gone key, with no note at the path since, so the gone
  // tab and a note opened at the path later never share a key
  private async takeOwn(note: OpenNote): Promise<void> {
    const own = await draftKey(note.path)
    await this.inTurn(async () => {
      for (const key of [offerKey(own), own]) {
        const drafts = await this.keptAt(key, note.path) ?? []
        if (drafts.length === 0 || this.byPath.has(note.path)) continue
        const set = await this.setAside(offerKey(note.goneKey), drafts)
        if (set.ok) await this.link.call('storage.delete', { key })
      }
    })
  }

  private refused(note: OpenNote, code: string, reason: string | undefined): null {
    this.tell(refusedNotice(note, { code, ...reason === undefined ? {} : { reason } }))
    return null
  }
}
