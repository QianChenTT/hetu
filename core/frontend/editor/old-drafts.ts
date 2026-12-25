import { actionPathProblem } from '../../api/paths.ts'
import { defaultLimits } from '../../api/limits.ts'
import { later, within } from '../lib/later.ts'
import { type Calls, type Draft, draftKey, goneKey, hashedKey, offerKey, type NotePlace, sameDraft } from './drafts.ts'
import type { CoreLink, Reply } from './link.ts'

// The drafts kept before each named its notes folder: under a key made of the path alone, their paths on a list of their
// own. They are the folder's that was picked at the first start that knew folders. That folder is written down before the
// first of them moves, so a start cut off anywhere is taken up again for that folder, whichever is picked by then. Each is
// written under its new key before it leaves the old one. A hetu from before still finds its own list and keys and reads
// none of the new ones, and what it kept meanwhile moves at the next start. One that can't be moved, as with no room for its
// new copy, is offered from where it is until it can

// The list before, of paths alone
export const OLD_LIST = 'listedDrafts'
// Whose the drafts with no folder are, and whether all those listed have moved
export const OLD_OWNER = 'unfiledDrafts'
type Owner = { folder: string, done: boolean }

// The window's messages past its rate are dropped with no reply, which many drafts at once could bring, so it rests after
// every few notes
const REST_AFTER = 10
const REST_MS = 100
// A storage reply that takes longer than the core gives a plugin's half to answer is taken as lost, and an open waits no
// longer for the drafts to move
export const MOVE_WAIT_MS = defaultLimits.heartbeatMs
// What a call of the move answers with its reply lost
const lost: Reply = { ok: false, refusal: { code: 'timeout' } }

export type DraftShelf = {
  // True once each note is on the list
  enlist(places: readonly NotePlace[], via: Calls): Promise<boolean>
  keptAt(key: string, place: NotePlace, via: Calls): Promise<Draft[] | undefined>
  setAside(key: string, drafts: readonly Draft[], via: Calls): Promise<Reply>
  // Whether an open tab keeps its text under the key, where it would write over what is put there
  isTabs(key: string): boolean
}

// Null for none written yet, undefined for a value of another shape, which is left alone with all it may be about
function ownerOf(value: unknown): Owner | null | undefined {
  if (value === null || value === undefined) return null
  const { folder, done } = value as Record<string, unknown>
  return typeof folder === 'string' && typeof done === 'boolean' ? { folder, done } : undefined
}

// The note's drafts under a key of before, one kept before drafts named their plugins naming none. Undefined when any is
// something else, which no hetu offered and which stays where it is
function oldDraftsOf(value: unknown, place: NotePlace): Draft[] | undefined {
  const drafts: Draft[] = []
  for (const each of (Array.isArray(value) ? value : [value]) as unknown[]) {
    const { folder, path, base, text, at, edits } = (each ?? {}) as Record<string, unknown>
    if (folder !== undefined || path !== place.path || typeof base !== 'string' || typeof text !== 'string' || typeof at !== 'number') return undefined
    drafts.push({ ...place, base, text, at, edits: Array.isArray(edits) ? edits.filter((plugin): plugin is string => typeof plugin === 'string') : [] })
  }
  return drafts
}

// A note's old keys, each with the one of the folder its drafts go under
async function keysOf(place: NotePlace): Promise<(readonly [from: string, to: string])[]> {
  const [own, gone, ownNow, goneNow] = await Promise.all([hashedKey(place.path), hashedKey(`${place.path}\u0000gone`), draftKey(place), goneKey(place)])
  return [[own, ownNow], [offerKey(own), offerKey(ownNow)], [gone, goneNow], [offerKey(gone), offerKey(goneNow)]]
}

// Every call of it but still, waiting and movedFrom is made from a turn of the drafts
export class OldDrafts {
  private readonly link: CoreLink
  private readonly shelf: DraftShelf
  // The first folder read in this run, whose they are when nothing says so yet, though that couldn't be written then
  private first: string | null = null
  private owner: Owner | null = null
  // The folder they are of, known before that could be written, and the paths of it that may still hold some
  private whose: string | null = null
  private readonly left = new Set<string>()
  // The paths whose old keys were looked at since
  private readonly looked = new Set<string>()
  // The note of each old key a draft was offered from
  private readonly offered = new Map<string, NotePlace>()
  // How a move calls storage. After one lost reply it sends nothing more, so its turn ends and the others go on. The
  // storage takes what is sent in its order, so what comes of a call given up on is there for every later one to see
  private readonly timed: Calls = { call: (action, args) => this.inTime(action, args) }
  private gaveUp = false

  constructor(link: CoreLink, shelf: DraftShelf) {
    this.link = link
    this.shelf = shelf
  }

  // Those listed move, with that folder picked. False while a call was refused, to be asked again. A list that holds
  // paths once all had moved is an older hetu's, run since, and is the folder's picked now
  async bringIn(folder: string): Promise<boolean> {
    this.gaveUp = false
    this.first ??= folder
    if (this.owner?.done === true) return true
    const [said, list] = [await this.get(OLD_OWNER), await this.get(OLD_LIST)]
    if (!said.ok || !list.ok) return false
    const before = ownerOf(said.result)
    if (before === undefined) return true
    const paths = Array.isArray(list.result) ? list.result.filter((path): path is string => typeof path === 'string' && actionPathProblem(path) === null) : []
    const owner = before === null || (before.done && paths.length > 0) ? { folder: this.first, done: false } : before
    this.whose = owner.folder
    for (const path of paths) if (!this.looked.has(path)) this.left.add(path)
    if (paths.length > 0) {
      if (owner !== before && !await this.own(owner)) return false
      this.owner = owner
      if (!await this.moveAll(paths.map(path => ({ folder: owner.folder, path })))) return false
    }
    // The list goes before it is said that all moved, or a start between the two would take it for an older hetu's
    if (Array.isArray(list.result) && !(await this.timed.call('storage.delete', { key: OLD_LIST })).ok) return false
    const done = { ...owner, done: true }
    if (!owner.done && !await this.own(done)) return false
    this.owner = done
    return true
  }

  // Whether the old keys of a note about to be opened may hold a draft that was on no list, as the cap leaves some
  mayHold({ folder, path }: NotePlace): boolean {
    return folder !== null && this.owner?.folder === folder && !this.looked.has(path)
  }

  async lookFor(place: NotePlace): Promise<void> {
    this.gaveUp = false
    this.left.add(place.path)
    await this.look(place)
  }

  // The folder's paths whose drafts couldn't be moved yet
  waiting(folder: string): string[] {
    return folder === this.whose ? [...this.left] : []
  }

  // The note's drafts that couldn't be moved yet, each with the old key it is under. Undefined when none was found and one
  // couldn't be read. A move writes the new key before it empties the old one, so who reads both reads these first
  async still(place: NotePlace): Promise<{ draft: Draft, key: string }[] | undefined> {
    if (!this.mayBeLeft(place)) return []
    const found: { draft: Draft, key: string }[] = []
    let unread = false
    for (const [key] of await keysOf(place)) {
      const got = await this.get(key, this.link)
      if (!got.ok) unread = true
      const drafts = got.ok && got.result !== null ? oldDraftsOf(got.result, place) ?? [] : []
      if (drafts.length > 0) this.offered.set(key, { folder: place.folder, path: place.path })
      found.push(...drafts.map(draft => ({ draft, key })))
    }
    return found.length === 0 && unread ? undefined : found
  }

  // Where the note was whose old key this is, null for any other key
  movedFrom(key: string | null): NotePlace | null {
    return key === null ? null : this.offered.get(key) ?? null
  }

  // The draft goes from every old key of the note, as it was answered or saved. True when it was under one
  async drop(place: NotePlace, draft: Draft): Promise<boolean> {
    if (!this.mayBeLeft(place)) return false
    let dropped = false
    for (const [key] of await keysOf(place)) {
      const got = await this.get(key, this.link)
      const drafts = got.ok && got.result !== null ? oldDraftsOf(got.result, place) ?? [] : []
      const rest = drafts.filter(each => !sameDraft(each, draft))
      if (rest.length === drafts.length) continue
      // As they were kept, with no folder
      const value = rest.map(({ path, base, text, at, edits }) => ({ path, base, text, at, edits }))
      const { ok } = rest.length > 0 ? await this.link.call('storage.set', { key, value }) : await this.link.call('storage.delete', { key })
      dropped ||= ok
    }
    return dropped
  }

  private mayBeLeft({ folder, path }: NotePlace): boolean {
    return folder !== null && folder === this.whose && this.left.has(path)
  }

  private async look(place: NotePlace): Promise<boolean> {
    if (!await this.move(place)) return false
    this.looked.add(place.path)
    this.left.delete(place.path)
    return true
  }

  private async inTime(action: string, args?: unknown): Promise<Reply> {
    if (this.gaveUp) return lost
    const reply = await within(this.link.call(action, args), MOVE_WAIT_MS)
    this.gaveUp = reply === null
    return reply ?? lost
  }

  private async own(owner: Owner): Promise<boolean> {
    return (await this.timed.call('storage.set', { key: OLD_OWNER, value: owner })).ok
  }

  private get(key: string, via: Calls = this.timed): Promise<Reply> {
    return via.call('storage.get', { key })
  }

  private async moveAll(places: readonly NotePlace[]): Promise<boolean> {
    if (!await this.shelf.enlist(places, this.timed)) return false
    let all = true
    for (const [n, place] of places.entries()) {
      if (n > 0 && n % REST_AFTER === 0) await new Promise<void>(resolve => { later(resolve, REST_MS) })
      if (!await this.look(place)) all = false
    }
    return all
  }

  // The note's four keys, each to its own of the folder. One written there before a start was cut off is only deleted
  // here. A key there that holds another draft, or is an open tab's, isn't written over: the draft goes aside for it. False
  // while a call was refused
  private async move(place: NotePlace): Promise<boolean> {
    let all = true
    for (const [from, to] of await keysOf(place)) {
      const got = await this.get(from)
      if (!got.ok) all = false
      const drafts = got.ok && got.result !== null ? oldDraftsOf(got.result, place) : undefined
      if (drafts !== undefined && !await this.moveOne(place, drafts, from, to)) all = false
    }
    return all
  }

  private async moveOne(place: NotePlace, drafts: Draft[], from: string, to: string): Promise<boolean> {
    const there = await this.shelf.keptAt(to, place, this.timed)
    if (there === undefined) return false
    const more = drafts.filter(draft => !there.some(each => sameDraft(each, draft)))
    if (more.length > 0) {
      if (!await this.shelf.enlist([place], this.timed)) return false
      const aside = to.startsWith('offer')
      const free = !aside && more.length === 1 && there.length === 0 && !this.shelf.isTabs(to)
      const set = free ? await this.timed.call('storage.set', { key: to, value: more[0] }) : await this.shelf.setAside(aside ? to : offerKey(to), more, this.timed)
      if (!set.ok) return false
    }
    return (await this.timed.call('storage.delete', { key: from })).ok
  }
}
