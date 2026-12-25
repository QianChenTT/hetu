import { actionPathProblem } from '../../api/paths.ts'
import { defaultLimits } from '../../api/limits.ts'
import { later, within } from '../lib/later.ts'
import { type Calls, type Draft, draftKey, goneKey, hashedKey, offerKey, type NotePlace, sameDraft } from './drafts.ts'
import type { CoreLink, Reply } from './link.ts'

// The drafts kept before each named its notes folder: under a key made of the path alone, their paths on a list of their
// own. They are the folder's that was picked at the first start that knew folders. That folder is written down before the
// first of them moves, so a start cut off anywhere is taken up again for that folder, whichever is picked by then. Each is
// written under its new key before it leaves the old one, each note in a turn of its own, so a text typed meanwhile is kept
// between two of them. A hetu from before still finds its own list and keys and reads none of the new ones, and what it kept
// meanwhile moves at the next start. One that can't be moved, as with no room for its new copy, is offered from where it is
// until it can. None is offered while whose they are could be neither read nor written down, since the next start would take
// the folder picked then for theirs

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
// What a call of a move answers with its reply lost
const lost: Reply = { ok: false, refusal: { code: 'timeout' } }

// How one move calls storage. After a lost reply it sends nothing more, so its turn ends and the others go on. The storage
// takes what is sent in its order, so what comes of a call given up on is there for every later one to see
class InTime implements Calls {
  gaveUp = false
  private readonly link: Calls

  constructor(link: Calls) {
    this.link = link
  }

  async call(action: string, args?: unknown): Promise<Reply> {
    if (this.gaveUp) return lost
    const reply = await within(this.link.call(action, args), MOVE_WAIT_MS)
    this.gaveUp = reply === null
    return reply ?? lost
  }
}

export type DraftShelf = {
  // work in a turn of its own, after every draft sent before it
  inTurn<T>(work: () => Promise<T>): Promise<T>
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

// What a pass over the listed ones goes by: whose they are, their paths and whether there is a list to delete
type Pass = { owner: Owner, paths: string[], listed: boolean }

// lookFor and drop are called from a turn of the drafts, bringIn from none, as it takes its own
export class OldDrafts {
  private readonly link: CoreLink
  private readonly shelf: DraftShelf
  // The first folder read in this run, whose they are when nothing says so yet, though that couldn't be written then
  private first: string | null = null
  // Whose they are once that was read or written down, done once all those listed have moved
  private owner: Owner | null = null
  // The paths listed or looked for whose drafts didn't move yet
  private readonly left = new Set<string>()
  // The paths whose old keys were found empty or emptied since
  private readonly looked = new Set<string>()
  // The note of each old key a draft was offered from
  private readonly offered = new Map<string, NotePlace>()
  // The pass asked last, which the next one waits for
  private passes: Promise<unknown> = Promise.resolve()

  constructor(link: CoreLink, shelf: DraftShelf) {
    this.link = link
    this.shelf = shelf
  }

  // Those listed move, with that folder picked. False while a call was refused, to be asked again
  bringIn(folder: string): Promise<boolean> {
    this.first ??= folder
    const { first } = this
    const pass = this.passes.then(() => this.pass(first))
    // One that failed already answered whoever asked it
    this.passes = pass.catch(() => {})
    return pass
  }

  // Whether the old keys of the note may still hold a draft, listed or not, as the cap left some on no list
  mayHold({ folder, path }: NotePlace): boolean {
    return folder !== null && this.owner?.folder === folder && !this.looked.has(path)
  }

  async lookFor(place: NotePlace): Promise<void> {
    this.left.add(place.path)
    await this.look(place, new InTime(this.link), true)
  }

  // The folder's paths whose drafts couldn't be moved yet
  waiting(folder: string): string[] {
    return folder === this.owner?.folder ? [...this.left] : []
  }

  // The note's drafts that couldn't be moved yet, each with the old key it is under. Undefined when none was found and one
  // couldn't be read. A move writes the new key before it empties the old one, so who reads both reads these first
  async still({ folder, path }: NotePlace): Promise<{ draft: Draft, key: string }[] | undefined> {
    // A tab's path may change while its keys are read
    const place = { folder, path }
    if (!this.mayHold(place)) return []
    const found: { draft: Draft, key: string }[] = []
    let unread = false
    for (const [key] of await keysOf(place)) {
      const got = await this.get(key, this.link)
      if (!got.ok) unread = true
      const drafts = got.ok && got.result !== null ? oldDraftsOf(got.result, place) ?? [] : []
      if (drafts.length > 0) this.offered.set(key, place)
      found.push(...drafts.map(draft => ({ draft, key })))
    }
    if (found.length > 0) return found
    if (unread) return undefined
    this.emptied(place)
    return []
  }

  // Where the note was whose old key this is, null for any other key
  movedFrom(key: string | null): NotePlace | null {
    return key === null ? null : this.offered.get(key) ?? null
  }

  // The draft goes from every old key of the note, as it was answered or saved. True when it was under one
  async drop(place: NotePlace, draft: Draft): Promise<boolean> {
    if (!this.mayHold(place)) return false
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

  // The first turn says whose they are, the last that all moved, with one for each note between
  private async pass(first: string): Promise<boolean> {
    if (this.owner?.done === true) return true
    const calls = new InTime(this.link)
    const begun = await this.shelf.inTurn(() => this.begin(first, calls))
    if (typeof begun === 'boolean') return begun
    const { owner: { folder }, paths } = begun
    let all = true
    for (const [n, path] of paths.entries()) {
      if (n > 0 && n % REST_AFTER === 0) await new Promise<void>(resolve => { later(resolve, REST_MS) })
      // An empty turn first: a text whose path went on the list in the turn before it is sent ahead of the next note
      await this.shelf.inTurn(async () => {})
      if (!await this.shelf.inTurn(() => this.look({ folder, path }, calls, false))) all = false
      if (calls.gaveUp) return false
    }
    return all && this.shelf.inTurn(() => this.end(begun, calls))
  }

  // A list that holds paths once all had moved is an older hetu's, run since, and is the folder's picked now. True with
  // an owner of another shape, where nothing is to be done, false when a call was refused
  private async begin(first: string, calls: Calls): Promise<Pass | boolean> {
    const [said, list] = [await this.get(OLD_OWNER, calls), await this.get(OLD_LIST, calls)]
    if (!said.ok || !list.ok) return false
    const before = ownerOf(said.result)
    if (before === undefined) return true
    const paths = Array.isArray(list.result) ? list.result.filter((path): path is string => typeof path === 'string' && actionPathProblem(path) === null) : []
    const owner = before === null || (before.done && paths.length > 0) ? { folder: first, done: false } : before
    for (const path of paths) if (!this.looked.has(path)) this.left.add(path)
    if (owner !== before && paths.length > 0 && !await this.own(owner, calls)) return false
    if (owner === before || paths.length > 0) this.owner = { ...owner, done: false }
    if (paths.length > 0 && !await this.shelf.enlist(paths.map(path => ({ folder: owner.folder, path })), calls)) return false
    return { owner, paths, listed: Array.isArray(list.result) }
  }

  // The list goes before it is said that all moved, or a start between the two would take it for an older hetu's
  private async end({ owner, listed }: Pass, calls: Calls): Promise<boolean> {
    if (listed && !(await calls.call('storage.delete', { key: OLD_LIST })).ok) return false
    const done = { ...owner, done: true }
    if (!owner.done && !await this.own(done, calls)) return false
    this.owner = done
    return true
  }

  // enlists as in move
  private async look(place: NotePlace, calls: Calls, enlists: boolean): Promise<boolean> {
    if (!await this.move(place, calls, enlists)) return false
    this.emptied(place)
    return true
  }

  private emptied({ path }: NotePlace): void {
    this.looked.add(path)
    this.left.delete(path)
  }

  private async own(owner: Owner, calls: Calls): Promise<boolean> {
    return (await calls.call('storage.set', { key: OLD_OWNER, value: owner })).ok
  }

  private get(key: string, calls: Calls): Promise<Reply> {
    return calls.call('storage.get', { key })
  }

  // The note's four keys, each to its own of the folder. One written there before a start was cut off is only deleted
  // here. A key there that holds another draft, or is an open tab's, isn't written over: the draft goes aside for it. With
  // enlists the note goes on the list before. A pass listed all of its own at once, and one the cap dropped since would only
  // push off the next, a text typed meanwhile at the end. False while a call was refused
  private async move(place: NotePlace, calls: Calls, enlists: boolean): Promise<boolean> {
    let all = true
    for (const [from, to] of await keysOf(place)) {
      const got = await this.get(from, calls)
      if (!got.ok) all = false
      const drafts = got.ok && got.result !== null ? oldDraftsOf(got.result, place) : undefined
      if (drafts !== undefined && !await this.moveOne(place, drafts, [from, to], calls, enlists)) all = false
    }
    return all
  }

  private async moveOne(place: NotePlace, drafts: Draft[], [from, to]: readonly [string, string], calls: Calls, enlists: boolean): Promise<boolean> {
    const there = await this.shelf.keptAt(to, place, calls)
    if (there === undefined) return false
    const more = drafts.filter(draft => !there.some(each => sameDraft(each, draft)))
    if (more.length > 0) {
      if (enlists && !await this.shelf.enlist([place], calls)) return false
      const aside = to.startsWith('offer')
      const free = !aside && more.length === 1 && there.length === 0 && !this.shelf.isTabs(to)
      const set = free ? await calls.call('storage.set', { key: to, value: more[0] }) : await this.shelf.setAside(aside ? to : offerKey(to), more, calls)
      if (!set.ok) return false
    }
    return (await calls.call('storage.delete', { key: from })).ok
  }
}
