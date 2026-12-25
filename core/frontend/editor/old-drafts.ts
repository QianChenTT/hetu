import { actionPathProblem } from '../../api/paths.ts'
import { later } from '../lib/later.ts'
import { type Draft, draftKey, goneKey, hashedKey, offerKey, type NotePlace, sameDraft } from './drafts.ts'
import type { CoreLink, Reply } from './link.ts'

// The drafts kept before each named its notes folder: under a key made of the path alone, their paths on a list of their
// own. They are the folder's that was picked at the first start that knew folders. That folder is written down before the
// first of them moves, so a start cut off anywhere is taken up again for that folder, whichever is picked by then. Each is
// written under its new key before it leaves the old one. A hetu from before still finds its own list and keys and reads
// none of the new ones, and what it kept meanwhile moves at the next start

// The list before, of paths alone
export const OLD_LIST = 'listedDrafts'
// Whose the drafts with no folder are, and whether all those listed have moved
export const OLD_OWNER = 'unfiledDrafts'
type Owner = { folder: string, done: boolean }

// The window's messages past its rate are dropped with no reply, which many drafts at once could bring, so it rests after
// every few notes
const REST_AFTER = 10
const REST_MS = 100

export type DraftShelf = {
  // True once each note is on the list
  enlist(places: readonly NotePlace[]): Promise<boolean>
  keptAt(key: string, place: NotePlace): Promise<Draft[] | undefined>
  setAside(key: string, drafts: readonly Draft[]): Promise<Reply>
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

// Every call of it is made from a turn of the drafts
export class OldDrafts {
  private readonly link: CoreLink
  private readonly shelf: DraftShelf
  // The first folder read in this run, whose they are when nothing says so yet, though that couldn't be written then
  private first: string | null = null
  private owner: Owner | null = null
  // The paths whose old keys were looked at since
  private readonly looked = new Set<string>()

  constructor(link: CoreLink, shelf: DraftShelf) {
    this.link = link
    this.shelf = shelf
  }

  // Those listed move, with that folder picked. False while a call was refused, to be asked again. A list that holds
  // paths once all had moved is an older hetu's, run since, and is the folder's picked now
  async bringIn(folder: string): Promise<boolean> {
    this.first ??= folder
    if (this.owner?.done === true) return true
    const [said, list] = [await this.get(OLD_OWNER), await this.get(OLD_LIST)]
    if (!said.ok || !list.ok) return false
    const before = ownerOf(said.result)
    if (before === undefined) return true
    const paths = Array.isArray(list.result) ? list.result.filter((path): path is string => typeof path === 'string' && actionPathProblem(path) === null) : []
    const owner = before === null || (before.done && paths.length > 0) ? { folder: this.first, done: false } : before
    if (paths.length > 0) {
      if (owner !== before && !await this.own(owner)) return false
      this.owner = owner
      if (!await this.moveAll(paths.map(path => ({ folder: owner.folder, path })))) return false
    }
    // The list goes before it is said that all moved, or a start between the two would take it for an older hetu's
    if (Array.isArray(list.result) && !(await this.link.call('storage.delete', { key: OLD_LIST })).ok) return false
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
    if (await this.move(place)) this.looked.add(place.path)
  }

  private async own(owner: Owner): Promise<boolean> {
    return (await this.link.call('storage.set', { key: OLD_OWNER, value: owner })).ok
  }

  private get(key: string): Promise<Reply> {
    return this.link.call('storage.get', { key })
  }

  private async moveAll(places: readonly NotePlace[]): Promise<boolean> {
    if (!await this.shelf.enlist(places)) return false
    let all = true
    for (const [n, place] of places.entries()) {
      if (n > 0 && n % REST_AFTER === 0) await new Promise<void>(resolve => { later(resolve, REST_MS) })
      if (await this.move(place)) this.looked.add(place.path)
      else all = false
    }
    return all
  }

  // The note's four keys, each to its own of the folder. One written there before a start was cut off is only deleted
  // here. A key there that holds another draft, or is an open tab's, isn't written over: the draft goes aside for it. False
  // while a call was refused
  private async move(place: NotePlace): Promise<boolean> {
    const [own, gone] = [await hashedKey(place.path), await hashedKey(`${place.path}\u0000gone`)]
    const [ownNow, goneNow] = [await draftKey(place), await goneKey(place)]
    let all = true
    for (const [from, to] of [[own, ownNow], [offerKey(own), offerKey(ownNow)], [gone, goneNow], [offerKey(gone), offerKey(goneNow)]] as const) {
      const got = await this.get(from)
      if (!got.ok) all = false
      const drafts = got.ok && got.result !== null ? oldDraftsOf(got.result, place) : undefined
      if (drafts !== undefined && !await this.moveOne(place, drafts, from, to)) all = false
    }
    return all
  }

  private async moveOne(place: NotePlace, drafts: Draft[], from: string, to: string): Promise<boolean> {
    const there = await this.shelf.keptAt(to, place)
    if (there === undefined) return false
    const more = drafts.filter(draft => !there.some(each => sameDraft(each, draft)))
    if (more.length > 0) {
      if (!await this.shelf.enlist([place])) return false
      const aside = to.startsWith('offer')
      const free = !aside && more.length === 1 && there.length === 0 && !this.shelf.isTabs(to)
      const set = free ? await this.link.call('storage.set', { key: to, value: more[0] }) : await this.shelf.setAside(aside ? to : offerKey(to), more)
      if (!set.ok) return false
    }
    return (await this.link.call('storage.delete', { key: from })).ok
  }
}
