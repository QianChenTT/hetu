import { FewAtOnce } from '../lib/few-at-once.ts'
import { later, within } from '../lib/later.ts'
import { HeldReplaces } from './compose-hold.ts'
import { type Draft, draftKey, goneKey, offerKey, type NotePlace, sameDraft } from './drafts.ts'
import type { CoreLink, Reply } from './link.ts'
import { type ClosedTab, type Editors, type NoteNotice, NoteRefused, type OpenNote, type SaveRefusedNotice } from './note-types.ts'
import { MOVE_WAIT_MS } from './old-drafts.ts'
import { ReadOrder } from './read-order.ts'
import { TabDrafts } from './tab-drafts.ts'

// The editor's open notes: each read through luoshu.read into an instance with an opaque id, saved through luoshu.write
// with the version it was read at, and kept as a draft in the window's own storage space until a save lands. A quit
// saves each whose unsaved text holds no plugin's edits. A note is named by the path the luoshu answered the read with,
// where the note is, so a note opened under two spellings is one note and a plugin's reach to it is judged on where it
// is. As another notes folder is picked every tab is saved or kept as a draft and closed, and none opens until
// NotesFolder says so. A draft is kept with the folder its tab was opened in, so no other folder's notes see it. The views themselves are the page's, reached through Editors so this runs in the tests

// A draft is kept this long after the last change
export const DRAFT_PAUSE_MS = 1000

// The notes opened at once at a start, few of the window's calls under way, which are capped
const OPENS = 4

// Why a start leaves a note unopened: its draft is the note's own text
const landedDraft = new NoteRefused('landed')

type Read = { text: string, version: string, path: string }
type Keys = Pick<OpenNote, 'folder' | 'key' | 'goneKey'>

export class Notes extends TabDrafts {
  readonly opened = new Map<string, OpenNote>()
  private readonly byPath = new Map<string, string>()
  private readonly opening = new Map<string, Promise<string>>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  // The notes whose last save answered locked and that no take over has started on since
  private readonly locked = new Set<string>()
  // The save last sent of each tab, which the next one waits for so it names the version that one made
  private readonly sent = new Map<string, Promise<unknown>>()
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
  // starting until the notes folder's id was first read, which an open waits for. leaving while the notes are saved for
  // a pick of another folder. left from the tabs' close until the id was read again, when no call reaches a note. Only
  // here does a note open and a save, a take over or a change from outside begin
  private phase: 'starting' | 'here' | 'leaving' | 'left' = 'here'
  private began = Promise.withResolvers<void>()
  // The id of the folder the tabs not left behind are in, null while none could be read
  private id: string | null = null
  // Asks for that id again, which comes to named
  private askId: () => void = () => {}
  // The drafts kept before they named a folder moved to this one's, or as far as they got
  private broughtIn: Promise<boolean> = Promise.resolve(true)
  // How many times the folder was left, so what was asked before opens nothing after
  private visit = 0
  // What the last reopen tries again on the next core.security
  private tryAgain: () => void = () => {}

  // end hears of a notice that no longer holds, with nothing to say in its place
  constructor(link: CoreLink, editors: Editors, tell: (notice: NoteNotice, over?: NoteNotice) => void, clock: () => number = () => Date.now(), end: (notice: NoteNotice) => void = () => {}) {
    super(link, editors, tell, clock, end)
  }

  // The core refuses the window every note as unavailable while the folder goes, though one is picked
  protected override refused(note: OpenNote, code: string, reason: string | undefined): void {
    if (code === 'folder-unknown') this.askId()
    super.refused(note, code === 'unavailable' && this.phase !== 'here' ? 'folder-leaving' : code, reason)
  }

  protected liveAt({ folder, path }: NotePlace): boolean {
    return folder === this.id && this.byPath.has(path)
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
        // It may be the folder picked that changed, and the tabs are about to close
        if (this.phase !== 'here') return
        if (event.path !== undefined && event.from !== undefined && this.follow(event.from, event.path)) return
        if (event.path !== undefined) void this.outside(event.path)
        else for (const note of this.opened.values()) void this.outside(note.path)
      })
    }
    this.link.on('core.security', () => this.tryAgain())
    void this.link.subscribe(['luoshu.changed', 'luoshu.outside'])
  }

  // Before anything opens: each open waits for arrive. askId is asked while the id could not be read
  awaitFolder(askId: () => void): void {
    this.phase = 'starting'
    this.askId = askId
  }

  // Another notes folder is being picked. Every text is saved and kept as a draft as at a quit, once each save, take over
  // and draft under way ended, since one sent after the tabs closed could land in the folder picked. Then the tabs close
  // with no await between the last look and the close. Answers those closed, in their order. A tab with a text that could
  // be neither saved nor kept stays, or the text would be lost, its own or one a Restore took the place of. Nothing is
  // sent for it until arrive says what becomes of it
  async leave(): Promise<ClosedTab[]> {
    if (this.phase === 'left') return []
    if (this.phase === 'starting') this.began.resolve()
    this.phase = 'leaving'
    this.visit++
    this.opening.clear()
    this.tryAgain = () => {}
    // The change count each tab whose texts couldn't be kept was refused at, so only one typed in since is tried again
    const refused = new Map<OpenNote, number>()
    const unkept = () => [...this.opened.values()].filter(note => this.ownUnkept(note) || note.unstored.length > 0)
    for (;;) {
      // What failed is looked for below, in each text still unsaved and unkept
      await this.saveAll().catch(() => {})
      while (this.working.size > 0) await Promise.allSettled([...this.working])
      const more = unkept().filter(note => refused.get(note) !== note.changes)
      if (more.length === 0) break
      await Promise.all(more.map(async note => {
        const { changes } = note
        if (!await this.keep(note).catch(() => false) || note.unstored.length > 0) refused.set(note, changes)
      }))
    }
    this.phase = 'left'
    const stays = new Set(unkept())
    const closed = [...this.opened.values()].filter(note => !stays.has(note))
    for (const note of closed) this.close(note)
    return closed.map(({ instance, path, gone }) => ({ instance, path, gone }))
  }

  // The tab's own text is unsaved and no draft holds it
  private ownUnkept(note: OpenNote): boolean {
    return note.dirty && note.kept !== note.changes
  }

  private close({ instance, path }: OpenNote): void {
    clearTimeout(this.timers.get(instance))
    this.replaceAfterComposing.release(instance)
    if (this.byPath.get(path) === instance) this.byPath.delete(path)
    this.locked.delete(instance)
    for (const held of [this.opened, this.timers, this.sent, this.chains, this.reviving, this.moves]) held.delete(instance)
    this.editors.destroy(instance)
  }

  // The id of the notes folder was read, null for none, so notes open again. same says it is the folder the tabs were
  // closed in. A tab that stayed then goes on, else it is gone for good, its drafts still its own folder's: no version is
  // its own, so no move brings it back
  arrive(same: boolean, id: string | null): void {
    this.phase = 'here'
    this.id = id
    this.began.resolve()
    for (const note of this.opened.values()) {
      if (note.left) continue
      if (same) {
        void this.outside(note.path)
        continue
      }
      if (this.byPath.get(note.path) === note.instance) this.byPath.delete(note.path)
      Object.assign(note, { left: true, gone: true, version: '', told: null, key: note.goneKey, apart: true })
      const { draft } = note
      if (draft !== null && note.unstored.some(each => sameDraft(each, draft))) note.draftFrom = offerKey(note.key)
      if (this.ownUnkept(note)) this.tellLeft(note, true)
      else this.tellGone(note)
    }
    // Last, so no tab left behind takes the id of the folder picked
    this.named(id)
  }

  // The id of the folder the notes are in, read as it was picked or once it could be. A tab opened before that has its
  // drafts looked for and kept from now on
  named(id: string | null): void {
    this.id = id
    if (id === null) return
    this.broughtIn = this.old.bringIn(id).catch(() => false)
    for (const note of this.opened.values()) {
      if (note.left || note.folder !== null) continue
      void this.step(note, async () => {
        const { folder, key: own, goneKey } = await this.keysOf(() => note.path)
        const key = note.gone ? goneKey : own
        Object.assign(note, { folder, key, goneKey, keyPath: note.path, apart: true, draftFrom: note.draft === null ? null : offerKey(key) })
      }).then(async () => {
        if (note.dirty) return this.keep(note)
        // Not before the drafts of before are where it looks
        await this.broughtTo(note.path)
        await this.offerUnread(note)
      })
    }
  }

  // The keys of the note at the path in the folder as it is by then
  private async keysOf(at: () => string): Promise<Keys> {
    for (;;) {
      const place = { folder: this.id, path: at() }
      const [key, gone] = await Promise.all([draftKey(place), goneKey(place)])
      if (place.folder === this.id && place.path === at()) return { folder: place.folder, key, goneKey: gone }
    }
  }

  // Waits for the drafts kept before they named a folder to move, the note's own too if it was on no list, so its tab
  // finds them. No longer than MOVE_WAIT_MS: those still to move then are offered from where they are
  private async broughtTo(path: string): Promise<void> {
    await within((async () => {
      await this.broughtIn
      const place = { folder: this.id, path }
      if (this.old.mayHold(place)) await this.inTurn(() => this.old.lookFor(place))
    })(), MOVE_WAIT_MS)
  }

  // Whether plugins reach the tab, which they don't once its folder is being left, so none edits a text that is being saved
  served(instance: string): boolean {
    return this.phase === 'here' && this.opened.get(instance)?.left !== true
  }

  // Throws once the folder an open was asked in was left
  private stillIn(visit: number): void {
    if (this.phase !== 'here' || visit !== this.visit) throw new NoteRefused('folder-leaving')
  }

  // The instance holding the note, read into a new one the first time. Rejects with NoteRefused when it can't be read,
  // or with not-granted when reads, a plugin's open, says no to the path the luoshu resolved. A path an open note is
  // named by is that note with no read. A note leave says yes to once it is read stays closed, and an open that waited on
  // that one reads it again. Refused folder-leaving, whoever asks, once the notes folder it was asked in is being left
  open(path: string, reads?: (resolved: string) => Promise<boolean>, leave: (read: Read) => Promise<boolean> = async () => false): Promise<string> {
    if (this.phase === 'starting') return this.began.promise.then(() => this.open(path, reads, leave))
    if (this.phase !== 'here') return Promise.reject(new NoteRefused('folder-leaving'))
    if (this.id === null) this.askId()
    const { visit } = this
    const known = this.byPath.get(path)
    if (known !== undefined) return this.allowed(path, reads).then(() => known)
    const pending = this.opening.get(path)
    if (pending !== undefined) {
      return pending.then(async instance => {
        await this.allowed(this.opened.get(instance)?.path ?? path, reads)
        return instance
      }, (err: unknown) => {
        if (err !== landedDraft) throw err
        this.stillIn(visit)
        return this.open(path, reads)
      })
    }
    const opening = (async () => {
      const read = await this.read(path)
      await this.allowed(read.path, reads)
      this.stillIn(visit)
      if (await leave(read)) throw landedDraft
      await this.broughtTo(read.path)
      const keys = await this.keysOf(() => read.path)
      // Another spelling of the note may have opened it while this one read
      const held = this.byPath.get(read.path)
      if (held !== undefined) return held
      this.stillIn(visit)
      const note = this.add(read, keys)
      this.byPath.set(read.path, note.instance)
      // In the tab's turn, so a reopen offers the tab nothing until this ended. It may wait for a turn after the drafts
      // still moving, and is offered late then
      await within(this.step(note, () => this.offerDraft(note, read.text)), MOVE_WAIT_MS)
      return note.instance
    })().finally(() => {
      if (this.opening.get(path) === opening) this.opening.delete(path)
    })
    this.opening.set(path, opening)
    return opening
  }

  private add(read: Read, keys: Keys): OpenNote {
    const instance = `n${++this.n}`
    this.editors.create(instance, read.text, read.path)
    const note: OpenNote = {
      instance, path: read.path, keyPath: read.path, ...keys, version: read.version, told: null, dirty: false, changes: 0, kept: 0, changedAt: 0, edits: new Set(), draft: null, saving: null,
      draftFrom: null, stored: null, unkept: null, restored: null, answers: [], unstored: [], offersUnkept: [], apart: true, gone: false, left: false,
    }
    this.opened.set(instance, note)
    return note
  }

  // Each note holding a draft opened with it offered, as a page that loads does. shown hears of the one kept last of
  // those opened and whether a later core.security pass opened it. A path refused with no word on where its note is
  // keeps its entry and is tried once more on the next core.security, as is a list refused here. The folder's own drafts
  // alone, so none while its id couldn't be read
  async reopen(shown: (instance: string, late: boolean) => void): Promise<void> {
    const { visit, id } = this
    if (this.phase !== 'here' || id === null) return
    const late = (instance: string) => shown(instance, true)
    const refused: string[] = []
    const read = () => this.inTurn(() => this.listedIn(id))
    // With those that couldn't be moved, which the list may have had no room for
    const all = (paths: readonly string[] | null) => [...new Set([...paths ?? [], ...this.old.waiting(id)])]
    const brought = await this.broughtIn
    const listed = await read()
    if (visit !== this.visit) return
    let unread = listed === null || !brought
    this.tryAgain = () => {
      const again = refused.splice(0)
      if (again.length > 0) void this.reopenEach(again, [], late)
      if (!unread) return
      unread = false
      this.broughtIn = this.old.bringIn(id).catch(() => false)
      void this.broughtIn.then(read).then(paths => {
        if (visit === this.visit) void this.reopenEach(all(paths), refused, late)
      })
    }
    await this.reopenEach(all(listed), refused, instance => shown(instance, false))
  }

  // The draft kept last first, a few at once, so one slow read holds no other back. A path with no draft leaves the list
  private async reopenEach(paths: readonly string[], refused: string[], shown: (instance: string) => void): Promise<void> {
    const { visit, id: folder } = this
    const found: { path: string, kept: Draft[], at: number }[] = []
    await Promise.all(paths.map(path => this.opens.run(async () => {
      const kept = await this.keptFor({ folder, path })
      if (kept === null) refused.push(path)
      else if (kept.length === 0) await this.inTurn(() => this.unlist([{ folder, path }]))
      else found.push({ path, kept, at: Math.max(...kept.map(draft => draft.at)) })
    })))
    found.sort((a, b) => b.at - a.at)
    // What each came to, null for one not opened. The first opened is shown once none before it is under way
    const opened: (string | null | undefined)[] = found.map(() => undefined)
    let told = false
    await Promise.all(found.map(({ path, kept }, n) => this.opens.run(async () => {
      opened[n] = visit === this.visit ? await this.reopenOne(path, kept, refused) : null
      const last = opened.find(instance => instance !== null)
      if (told || last == null) return
      told = true
      shown(last)
    })))
  }

  // A path open already is left to its tab, which is offered a draft it couldn't read. One whose only draft is the
  // note's own text stays closed and one whose note is not there opens as a gone tab
  private async reopenOne(path: string, kept: readonly Draft[], refused: string[]): Promise<string | null> {
    const { visit, id: folder } = this
    const held = this.byPath.get(path)
    if (held !== undefined) await this.offerUnread(this.opened.get(held)!)
    if (visit !== this.visit || this.holds(path)) return null
    // A path that resolves to another one is no longer where the note is
    let elsewhere = false
    const here = async (resolved: string) => !(elsewhere = resolved !== path)
    const leave = async ({ text }: Read) => kept.length === 1 && kept[0]!.text === text && this.dropLanded({ folder, path }, text)
    return this.open(path, here, leave).catch((err: unknown) => {
      if (err === landedDraft) return null
      if (elsewhere || (err as NoteRefused).code === 'not-found') return this.openGone(path, visit)
      refused.push(path)
      return null
    })
  }

  // The tabs closed for a pick that came to nothing, opened again in their order, each draft offered. Answers the new
  // instance by the one it was. A gone tab, or a note that can't be read now, comes with its draft from reopen, if it
  // has one
  async openAgain(tabs: readonly ClosedTab[]): Promise<Map<string, string>> {
    const { visit } = this
    const opened = new Map<string, string>()
    for (const { instance, path, gone } of tabs) {
      if (gone) continue
      const now = await this.open(path).catch(() => null)
      if (visit !== this.visit) break
      if (now !== null) opened.set(instance, now)
    }
    return opened
  }

  // Whether a tab of the folder is on the path, its note there or gone
  private holds(path: string): boolean {
    return [...this.opened.values()].some(note => note.path === path && !note.left)
  }

  // A tab on the path of a note that left it, empty until its draft is restored. Its version is none a note has, so no
  // move brings the empty tab to life as the note
  private async openGone(path: string, visit: number): Promise<string | null> {
    await this.broughtTo(path)
    const keys = await this.keysOf(() => path)
    if (this.phase !== 'here' || visit !== this.visit || this.holds(path)) return null
    const note = this.add({ text: '', version: '', path }, { ...keys, key: keys.goneKey })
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

  // None begins once the folder is being left, which saves the text itself
  async save(instance: string): Promise<'saved' | 'stale' | 'locked' | 'refused' | 'gone'> {
    return this.phase === 'here' ? this.underWay(this.saveNow(instance)) : 'refused'
  }

  private async saveNow(instance: string): Promise<'saved' | 'stale' | 'locked' | 'refused' | 'gone'> {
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
    const written = await this.send(note)
    // A note that left its path while the save was on its way keeps its draft
    if (written.ok && note.gone) return 'gone'
    if (written.ok) {
      // An offer not answered stays, its notice again in place of any but an outside change's, which is answered first
      await this.dropSaved(note, [note])
      if (note.told === null) this.offer(note)
      return 'saved'
    }
    const code = written.refusal?.code ?? 'failed'
    // A lock answers with no holder, so the notice names none
    if (code === 'stale' || code === 'locked') {
      if (code === 'locked') this.locked.add(instance)
      // The notice says whether the text is kept as a draft, so a clean one is unsaved from now, and an outside save's
      // replace held for the composition's end is dropped
      this.replaceAfterComposing.release(instance)
      if (!note.dirty) this.changed(instance)
      const kept = await this.keep(note)
      const notice: SaveRefusedNotice = { kind: code, instance, path: note.path, ...kept ? {} : { unkept: true } }
      note.unkept = kept ? null : notice
      this.tell(notice)
      return code
    }
    this.refused(note, code, written.refusal?.reason)
    return 'refused'
  }

  // The note's text sent to its path over the version it holds. Nothing goes for a tab that closed, whose text is empty,
  // nor once the folder was left
  private async send(note: OpenNote): Promise<Reply> {
    if (this.phase === 'left' || !this.opened.has(note.instance)) return { ok: false, refusal: { code: 'unavailable' } }
    const text = this.editors.text(note.instance)
    const changes = note.changes
    const edits = [...note.edits].sort()
    note.saving = text
    const base = note.version
    const number = this.reads.next()
    const sent = this.link.call(
      'luoshu.write',
      { path: note.path, text, baseVersion: base },
      edits.length > 0 ? { onBehalf: edits.join(',') } : {},
    ).finally(() => {
      note.saving = null
    })
    this.sent.set(note.instance, sent)
    const written = await sent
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
  private dropSaved(note: OpenNote, places: readonly NotePlace[]): Promise<void> {
    return this.step(note, () => this.inTurn(async () => {
      if (!note.apart && !note.dirty) await this.link.call('storage.delete', { key: note.key })
      if (!note.dirty) await this.letRestoredGo(note, true)
      await this.unlist(places)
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
    if (this.phase !== 'here' || note === undefined || !this.locked.delete(instance)) return null
    return this.underWay(this.clearAndSave(note))
  }

  private async clearAndSave(note: OpenNote): ReturnType<Notes['saveNow']> {
    const cleared = await this.link.call('lock.clear', { paths: [note.path] })
    if (!cleared.ok) {
      this.refused(note, cleared.refusal?.code ?? 'failed', cleared.refusal?.reason)
      return 'refused'
    }
    return this.saveNow(note.instance)
  }

  // Each in its tab's turn, after the keys of a move before it, so a quit keeps none under the path the note left. The
  // list takes them all in one write before
  async keepAll(): Promise<void> {
    const unsaved = [...this.opened.values()].filter(note => note.dirty || note.unstored.length > 0)
    if (unsaved.length > 0) void this.inTurn(() => this.enlist(unsaved))
    await Promise.all(unsaved.map(note => this.keep(note)))
  }

  // What a quit does: keepAll, each note saved as soon as its own draft is kept. No draft is deleted before every one is
  // kept, so none waits on another note's, and the list lets go of the paths saved in one write. Whatever the end cuts
  // off is still a draft, which the next start offers or finds to be the note's own text. It ends once every note's save
  // and every draft settled, so one that fails cuts no other short, and then rejects with the first failure
  private saveAll(): Promise<void> {
    return this.underWay(this.saveEach())
  }

  private async saveEach(): Promise<void> {
    const dirty = [...this.opened.values()].filter(note => note.dirty)
    const kept = this.keepAll()
    // Its failure is read below once every save settled, so it is no unhandled rejection while they run
    kept.catch(() => {})
    const saved = await Promise.allSettled(dirty.map(async note => {
      const { folder, path } = note
      await this.chains.get(note.instance)
      if (!await this.saveKept(note) || note.path !== path) return []
      await kept
      await this.dropSaved(note, [])
      return [{ folder, path }]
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
    while (note.dirty && !note.gone && note.edits.size === 0 && this.opened.has(note.instance)) {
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

  // Reads the note again over the buffer, after a stale save or an outside change, and offers a draft still kept. A
  // dirty buffer is kept as a draft first, and stays as it is when that fails, so nothing typed is lost
  async reload(instance: string): Promise<void> {
    const note = this.opened.get(instance)
    if (note === undefined || note.gone) return
    if (!await this.keep(note)) return
    let read: Read
    try {
      read = await this.readNewest(note)
    } catch (err) {
      return this.refused(note, (err as NoteRefused).code, (err as NoteRefused).reason)
    }
    if (!this.opened.has(instance)) return
    note.version = read.version
    note.told = null
    this.editors.replace(instance, read.text, true)
    note.dirty = false
    note.edits.clear()
    await this.step(note, () => {
      // Its key holds the text the reload took over, the tab's no more
      note.stored = null
      note.apart = true
      return this.offerDraft(note)
    })
  }

  // The note read for a reload, read again while a read or save the tab handled meanwhile is newer, unless it closed
  private async readNewest(note: OpenNote): Promise<Read> {
    for (;;) {
      const sent = this.reads.next()
      const read = await this.read(note.path)
      if (!this.opened.has(note.instance) || this.reads.handled(note.instance, sent)) return read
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
    if (read.text === note.saving) return
    // It may be the text a save landed since replaced, hetu's own, so what the file holds now is asked
    if (this.reads.crossed(note.instance, sent)) return this.outside(path)
    if (note.dirty || note.saving !== null) {
      // A clean text whose save is on its way is told unsaved too, so it is
      if (!note.dirty) this.changed(note.instance)
      // Told now, so a replace held for an older version isn't told after it
      this.replaceAfterComposing.release(note.instance)
      note.told = read.version
      return this.tell({ kind: 'outside', instance: note.instance, path })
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
      this.tell({ kind: 'outside', instance: note.instance, path: note.path, ...clean ? { clean: true } : {} })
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
    const still = () => note.gone && note.path === path && this.opened.has(note.instance)
    note.gone = true
    note.told = null
    this.byPath.delete(path)
    this.locked.delete(note.instance)
    this.replaceAfterComposing.release(note.instance)
    clearTimeout(this.timers.get(note.instance))
    this.timers.delete(note.instance)
    const kept = await this.step(note, async () => {
      if (!still()) return false
      const { key: left, stored } = note
      note.key = note.goneKey
      note.apart = true
      if (!note.dirty) return true
      const written = await this.write(note)
      // The tab's own text alone, as another draft may be there since, one of a note at the path now too. By the path it was
      // kept at, as a move may bring the tab back before this turn
      if (written && stored !== null) await this.inTurn(() => this.answered(note, stored, left, { folder: note.folder, path }))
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

  // hetu moved the note at from to the path to. A live tab at from is named by the new path before anything awaits, so
  // a read of from that answers not-found after finds the path no longer the tab's and leaves it live. A tab already
  // gone from there is brought back once the note at to reads as the version the tab holds, so a note made at from
  // since and moved is never taken for it. One left behind in the folder before never is. Whatever the tab held at from no longer holds: a lock answer and a gone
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
      if (this.phase === 'here' && this.opened.has(gone.instance) && gone.gone && !gone.left && gone.path === from && !this.byPath.has(to) && read.path === to && read.version === gone.version) this.moved(gone, from, to)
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

  private async read(path: string): Promise<Read> {
    const got = await this.link.call('luoshu.read', { path })
    if (!got.ok) throw new NoteRefused(got.refusal?.code ?? 'failed', got.refusal?.reason)
    const read = got.result as Read
    // With no path the window couldn't say where the note is
    if (typeof read.path !== 'string') throw new NoteRefused('failed')
    return read
  }
}
