import { type Draft, draftKey, draftsOf, DraftSpace, goneKey, offerKey, type NotePlace, refusedNoFolder, refusedRead, sameDraft } from './drafts.ts'
import type { CoreLink, Reply } from './link.ts'
import type { Editors, NoteNotice, OpenNote, SaveRefusedNotice } from './note-types.ts'
import { OldDrafts } from './old-drafts.ts'

// Each open tab's draft: its text kept under the tab's own key, a draft found there offered and answered, the keys
// following a note that moved. Which tabs are open, what each note holds on disk and when a text is saved are the notes'
export abstract class TabDrafts extends DraftSpace {
  protected abstract override readonly opened: ReadonlyMap<string, OpenNote>
  protected readonly editors: Editors
  private readonly hears: (notice: NoteNotice, over?: NoteNotice) => void
  private readonly ends: (notice: NoteNotice) => void
  // Each tab's draft work in turn: a write, a delete or its keys following a move, so none lands under a key the tab
  // left. A step never waits on another step of its own tab
  protected readonly chains = new Map<string, Promise<unknown>>()
  // The steps, saves and take overs under way, which a close waits for
  protected readonly working = new Set<Promise<unknown>>()
  protected readonly clock: () => number
  // The drafts kept before they named a folder
  protected readonly old: OldDrafts

  constructor(link: CoreLink, editors: Editors, tell: (notice: NoteNotice, over?: NoteNotice) => void, clock: () => number, end: (notice: NoteNotice) => void) {
    super(link)
    this.editors = editors
    this.hears = tell
    this.ends = end
    this.clock = clock
    this.old = new OldDrafts(link, {
      inTurn: work => this.inTurn(work),
      enlist: (places, via) => this.enlist(places, via),
      keptAt: (key, place, via) => this.keptAt(key, place, via),
      setAside: (key, drafts, via) => this.setAside(key, drafts, via),
      isTabs: key => [...this.opened.values()].some(tab => tab.key === key),
    })
  }

  protected async unmoved(place: NotePlace): Promise<Draft[] | undefined> {
    return (await this.old.still(place))?.map(({ draft }) => draft)
  }

  // Whether an open tab is the note at the path in the folder, not one that left it
  protected abstract liveAt(place: NotePlace): boolean

  // With over, told only in place of that one, while it is still up. Nothing is told about a tab that closed
  protected tell(notice: NoteNotice, over?: NoteNotice): void {
    if (this.opened.has(notice.instance)) this.hears(notice, over)
  }

  // work counted as under way until it settled
  protected underWay<T>(work: Promise<T>): Promise<T> {
    const settled: Promise<unknown> = work.then(() => {}, () => {}).then(() => this.working.delete(settled))
    this.working.add(settled)
    return work
  }

  // work in the tab's turn, after every step asked before it
  protected step<T>(note: OpenNote, work: () => Promise<T>): Promise<T> {
    const run = (this.chains.get(note.instance) ?? Promise.resolve()).then(work)
    // A step that failed already answered whoever asked it, so the turn only goes on to the next
    this.chains.set(note.instance, run.catch(() => {}))
    return this.underWay(run)
  }

  // A dirty note's text as its draft, in the tab's turn, then what storage refused of it before. False when the draft
  // couldn't be kept, which the human is told
  protected keep(note: OpenNote): Promise<boolean> {
    return this.step(note, async () => {
      const unread = note.apart && note.draftFrom === null
      const kept = await this.write(note)
      // One found there only now is offered
      if (kept && unread) await this.offerDraft(note)
      if (note.unstored.length > 0) await this.inTurn(() => this.storeAgain(note))
      return kept
    })
  }

  // keep, from a step of the tab's own. A draft under its key that isn't its text is kept aside first, so the text is
  // never written over it, nor over one that can't be read
  protected async write(note: OpenNote): Promise<boolean> {
    if (!note.dirty || !this.opened.has(note.instance)) return true
    const value = this.textOf(note)
    const { changes, stored } = note
    await this.inTurn(() => this.enlist([value]))
    const send = async () => {
      if (note.folder === null) return refusedNoFolder
      const { apart } = note
      const held = apart ? await this.keptAt(note.key, value) : []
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
      note.stored = value
      note.apart = false
      // Its text from before, which that other tab or a move kept aside
      if (apart && stored !== null) await this.answered(note, stored, offerKey(note.key), value)
      return set
    }
    // The keys of a note at its path are its one tab's, so it keeps a draft aside beside the others. Tabs whose note left
    // one path share theirs
    const kept = await (note.gone ? this.inTurn(send) : this.beside(send))
    if (!kept.ok && note.left) this.tellLeft(note, true)
    else if (!kept.ok) this.refused(note, kept.refusal?.code ?? 'failed', kept.refusal?.reason)
    else {
      note.kept = changes
      this.endUnkept(note)
      if (note.restored !== null) await this.inTurn(() => this.letRestoredGo(note))
    }
    return kept.ok
  }

  // The notice that the text couldn't be kept no longer holds: it says the text is kept, or goes when that was all it
  // said, an offer not answered in its place
  private endUnkept(note: OpenNote): void {
    const { unkept, instance, path } = note
    note.unkept = null
    if (unkept === null) return
    if (unkept.kind === 'gone' && note.gone) this.tell({ kind: 'gone', instance, path, kept: true }, unkept)
    else if (unkept.kind !== 'refused' && unkept.kind !== 'gone') this.tell({ kind: unkept.kind, instance, path }, unkept)
    else if (note.draft !== null) this.offer(note, unkept)
    else this.ends(unkept)
  }

  // The text in the tab as a draft under its key, which a move's rekeyed takes to the note's new path
  private textOf(note: OpenNote): Draft {
    return { folder: note.folder, path: note.keyPath, base: note.version, text: this.editors.text(note.instance), at: note.changedAt, edits: [...note.edits].sort() }
  }

  // The newest by its time of the drafts under the note's own key, the one a tab kept when a note left this path and
  // those kept aside for each. Its own is left out while it holds the text in its tab. Another tab can write a gone tab's
  // key at any time, so that one reads it before each write until one of its own is there. A text storage refused is one
  // of them. The list takes the path of one kept before there was a list. With the text the note was just read with, its
  // own draft of that text is none. Nor is one restored here that is still where it was offered from. One that couldn't
  // be moved from its key of before is offered from there, read first as it may move meanwhile
  protected async offerDraft(note: OpenNote, read?: string): Promise<void> {
    if (note.gone) await this.inTurn(() => this.takeOwn(note, { folder: note.folder, path: note.path }))
    const old = await this.old.still(note) ?? []
    // Text unsaved in an open tab is offered to a note at its path, once
    const open = (each: Draft) => (note.gone ? this.ofAnother(null, each) : this.ofAnother(note, each) && note.answers.some(one => sameDraft(one, each)))
    const free = (each: Draft) => !open(each) && !(note.restored !== null && sameDraft(note.restored.draft, each))
    let newest: { draft: Draft, key: string } | null = null
    for (const draft of note.unstored) if (draft.at > (newest?.draft.at ?? -Infinity)) newest = { draft: { ...draft, folder: note.folder, path: note.path }, key: offerKey(note.key) }
    for (const key of [note.key, offerKey(note.key), note.goneKey, offerKey(note.goneKey)]) {
      if (key === note.key && !note.apart) continue
      let kept = await this.keptAt(key, note)
      if (key === note.key && read !== undefined && kept?.[0]?.text === read && await this.dropLanded(note, read)) kept = []
      if (key === note.key) note.apart = note.gone || kept?.length !== 0
      const draft = kept?.filter(free).at(-1)
      if (draft !== undefined && draft.at > (newest?.draft.at ?? -Infinity)) newest = { draft, key }
    }
    for (const each of old) if (free(each.draft) && each.draft.at > (newest?.draft.at ?? -Infinity)) newest = each
    if (newest === null) return
    note.draft = newest.draft
    note.draftFrom = newest.key
    void this.inTurn(() => this.enlist([note]))
    this.offer(note)
  }

  // The offer not answered, once a notice that took the place of its own went
  offerAgain(instance: string): void {
    const note = this.opened.get(instance)
    if (note !== undefined) this.offer(note)
  }

  protected offer(note: OpenNote, over?: NoteNotice): void {
    const { draft } = note
    if (draft === null) return
    const notice: NoteNotice = {
      kind: 'draft', instance: note.instance, path: note.path, at: draft.at, changedSince: draft.base !== note.version,
      ...note.gone ? { gone: true as const } : {}, ...note.left ? { left: true as const } : {}, ...note.answers.length > 0 ? { another: true as const } : {},
      ...note.unstored.some(each => sameDraft(each, draft)) ? { unkept: true as const } : {},
    }
    if (notice.unkept === true) note.offersUnkept = [...note.offersUnkept, notice]
    this.tell(notice, over)
  }

  // The drafts kept while the note was at its path go aside for the gone key, with no note at the path since, so the gone
  // tab and a note opened at the path later never share a key. What the tab offers or restored from there is found where it
  // went. From a turn
  private async takeOwn(note: OpenNote, place: NotePlace): Promise<void> {
    const own = await draftKey(place)
    const aside = offerKey(note.goneKey)
    for (const key of [offerKey(own), own]) {
      const drafts = await this.keptAt(key, place) ?? []
      if (drafts.length === 0 || this.liveAt(place)) continue
      const set = await this.setAside(aside, drafts)
      if (!set.ok) continue
      if (note.draftFrom === key) note.draftFrom = aside
      if (note.restored?.from === key) note.restored.from = aside
      await this.link.call('storage.delete', { key })
    }
  }

  protected refused(note: OpenNote, code: string, reason: string | undefined): void {
    const { instance, path } = note
    // Only a text refused for want of the folder's id is, and it holds until a draft of it is kept
    if (code === 'folder-unknown') {
      note.unkept = note.gone ? { kind: 'gone', instance, path, kept: false, unkept: true } : { kind: 'refused', instance, path, code }
      return this.tell(note.unkept)
    }
    this.tell(reason === undefined ? { kind: 'refused', instance, path, code } : { kind: 'refused', instance, path, code, reason })
  }

  // The draft goes from where it was offered, and from each key of before that still holds it. One offered from such a key
  // may have moved since, so it goes from the folder's keys of that note too. The key that holds the tab's own text is
  // left. From a turn
  private async letGo(note: OpenNote, draft: Draft, from: string | null): Promise<void> {
    if (this.ofAnother(note, draft)) return
    const left = this.old.movedFrom(from)
    const place = left ?? { folder: note.folder, path: note.path }
    const [own, gone] = left === null ? [] : await Promise.all([draftKey(place), goneKey(place)])
    const keys = own === undefined || gone === undefined ? [from] : [own, offerKey(own), gone, offerKey(gone)]
    for (const key of keys) if (key !== note.key || note.apart) await this.answered(note, draft, key, place)
    if (await this.old.drop(place, draft)) await this.unlist([place])
  }

  // The draft restored into the tab goes from where it was once a draft of the tab's text is kept. Once the text is only
  // saved it goes from the keys of before, no other key being emptied for a tab that couldn't write there
  protected async letRestoredGo(note: OpenNote, saved = false): Promise<void> {
    const { restored } = note
    note.restored = null
    if (restored !== null) await this.letGo(note, restored.draft, saved && this.old.movedFrom(restored.from) === null ? null : restored.from)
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
    const { stored } = note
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
      note.restored = { draft, from }
      if (over !== null) await this.offerOver(note, { ...over, path: note.path })
      if (!await this.write(note)) return
      // The tab's text kept last before is older than what the Restore took the place of, and may be aside by now
      const older = stored !== null && note.unstored.length === 0 && ![draft, over ?? draft].some(each => sameDraft(each, stored))
      if (older) await this.inTurn(() => this.answered(note, stored, offerKey(note.key), { folder: note.folder, path: note.keyPath }))
      // Still there when a save took the text before this
      if (note.restored !== null) await this.inTurn(() => this.letRestoredGo(note, from === note.key))
      if (over === null) await this.offerDraft(note)
    })
  }

  // The offered draft deleted, and another kept for the path offered next
  async discard(instance: string): Promise<void> {
    const taken = this.takeOffer(instance)
    if (taken !== null) await this.step(taken.note, async () => {
      const { note, draft } = taken
      await this.inTurn(() => this.letGo(note, draft, note.draftFrom))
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
    note.unstored = note.unstored.filter(each => !sameDraft(each, draft))
    note.answers.push(draft)
    return { note, draft }
  }

  // The text a Restore took the place of, kept aside and offered. When it can't be, it is offered all the same, said to
  // be unkept, tried again with each draft of the tab, and what is under the tab's key is written over by nothing
  private async offerOver(note: OpenNote, over: Draft): Promise<void> {
    note.unstored = [...note.unstored, over]
    const set = await this.inTurn(() => this.storeAgain(note))
    note.draft = over
    note.draftFrom = offerKey(note.key)
    this.offer(note)
    if (set.ok) return
    note.apart = true
    // A tab left behind says so in its offer
    if (!note.left) this.refused(note, set.refusal?.code ?? 'failed', set.refusal?.reason)
  }

  // The tab's texts in no storage set aside, where they are offered from. From a turn
  private async storeAgain(note: OpenNote): Promise<Reply> {
    const going = note.unstored
    await this.enlist([{ folder: note.folder, path: note.keyPath }])
    const set = await this.setAside(offerKey(note.key), going.map(draft => ({ ...draft, folder: note.folder, path: note.keyPath })))
    if (!set.ok) return set
    note.unstored = note.unstored.filter(draft => !going.includes(draft))
    // An offer still up that says its draft couldn't be kept says now that it is
    const told = note.offersUnkept
    note.offersUnkept = []
    for (const each of told) this.offer(note, each)
    return set
  }

  // Offers a draft on a tab whose own key couldn't be read and that offers none. Unsaved text is left to its keeping,
  // which offers once the text is kept
  protected offerUnread(note: OpenNote): Promise<void> {
    return this.step(note, async () => {
      if (!note.apart || note.dirty || note.draft !== null || note.draftFrom !== null) return
      await this.offerDraft(note, this.editors.text(note.instance))
    })
  }

  // A tab whose note left its path, with the draft offered there when there is one
  protected tellGone(note: OpenNote): void {
    if (note.draft !== null) this.offer(note)
    else if (note.left) this.tellLeft(note, false)
    else this.tell({ kind: 'gone', instance: note.instance, path: note.path, kept: note.dirty })
  }

  // A tab left behind as another notes folder was picked. With unkept its text is told unkept, until a draft of it is
  protected tellLeft(note: OpenNote, unkept: boolean): void {
    const notice: SaveRefusedNotice = { kind: 'left', instance: note.instance, path: note.path, ...unkept ? { unkept: true } : note.dirty ? {} : { clean: true } }
    if (unkept) note.unkept = notice
    this.tell(notice)
  }

  // The drafts from before of the path a note left move now, ahead of the others still to move, so they go on with it. What
  // the tab offers or restored from a key of before is found under the one it has moved to. From a turn
  private async bringAlong(note: OpenNote, place: NotePlace): Promise<void> {
    if (this.old.mayHold(place)) await this.old.lookFor(place)
    // A tab brought back held only the keys of its own, not what was kept while the note was at the path
    if (note.key === note.goneKey) await this.takeOwn(note, place)
    // One that can't move is answered where it is
    if (this.old.mayHold(place)) return
    const offered = note.draft ?? note.answers.at(-1)
    if (offered !== undefined && this.old.movedFrom(note.draftFrom) !== null) note.draftFrom = await this.nowUnder(place, offered) ?? note.draftFrom
    const { restored } = note
    if (restored !== null && this.old.movedFrom(restored.from) !== null) restored.from = await this.nowUnder(place, restored.draft) ?? restored.from
  }

  // The key of the note's that holds the draft
  private async nowUnder(place: NotePlace, draft: Draft): Promise<string | null> {
    const [own, gone] = await Promise.all([draftKey(place), goneKey(place)])
    for (const key of [own, offerKey(own), gone, offerKey(gone)]) if ((await this.keptAt(key, place))?.some(each => sameDraft(each, draft)) === true) return key
    return null
  }

  // The tab's draft keys for the path it is at, each draft kept under a key it left rewritten under the new one and the
  // old one deleted: its own key's, for a dirty text or an offer, and the gone key's of the path it left for a draft
  // offered from there, each with the offers kept aside for it, which join any kept aside there. A key holding another
  // open tab's text stays that tab's. Moved again while the keys were worked out, the next step does it. The list takes
  // the new path before a draft is under its key and lets the old one go after
  protected async rekeyed(note: OpenNote, from: string): Promise<void> {
    // Nothing is kept for it, and its keys are worked out with the folder's id
    if (note.folder === null) return
    await this.inTurn(() => this.bringAlong(note, { folder: note.folder, path: from }))
    const { folder, path } = note
    const [key, gone] = await Promise.all([draftKey(note), goneKey(note)])
    if (note.path !== path) return
    const moves = new Map([[note.key, key]])
    if (!moves.has(note.goneKey) && [note.goneKey, offerKey(note.goneKey)].includes(note.draftFrom ?? '')) moves.set(note.goneKey, gone)
    for (const [old, now] of [...moves]) moves.set(offerKey(old), offerKey(now))
    note.key = key
    note.goneKey = gone
    note.keyPath = path
    if (note.draftFrom !== null) note.draftFrom = moves.get(note.draftFrom) ?? note.draftFrom
    if (note.restored?.from != null) note.restored.from = moves.get(note.restored.from) ?? note.restored.from
    if (note.draft !== null) note.draft = { ...note.draft, path }
    const done = await this.inTurn(async () => {
      for (const [old, now] of moves) {
        if (old === now) continue
        // What is under the new key already, such as another tab's text, is written over by neither the draft nor this tab
        const there = await this.keptAt(now, { folder, path })
        if (now === key && there?.length !== 0) note.apart = true
        const got = await this.link.call('storage.get', { key: old })
        const drafts = (got.ok ? draftsOf(got.result, folder) ?? [] : []).map(draft => ({ ...draft, path }))
        if (drafts.length === 0 || drafts.some(draft => this.ofAnother(note, draft))) continue
        await this.enlist([{ folder, path }])
        const to = Array.isArray(got.result) || there?.length === 0 ? now : offerKey(now)
        const set = to !== now || Array.isArray(got.result) ? await this.setAside(to, drafts) : await this.link.call('storage.set', { key: now, value: drafts[0] })
        if (!set.ok) {
          this.refused(note, set.refusal?.code ?? 'failed', set.refusal?.reason)
          return false
        }
        if (note.draftFrom === now) note.draftFrom = to
        // One that isn't the tab's own text, as one from before moved there since, is kept aside before the next is written
        if (to === key && (note.stored === null || !sameDraft(drafts[0]!, note.stored))) note.apart = true
        await this.link.call('storage.delete', { key: old })
      }
      await this.unlist([{ folder, path: from }])
      return true
    })
    if (done && note.dirty) await this.write(note)
  }
}
