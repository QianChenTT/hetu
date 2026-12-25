import { actionPathProblem } from '../../api/paths.ts'
import type { CoreLink, Reply } from './link.ts'

// The drafts as the window's storage space holds them, each with the notes folder it was made in: their keys, the list of
// the notes holding them, what is read back, which is data, and the turns their writes and deletes take. Each tab's work
// on its own is in tab-drafts.ts, the drafts kept before they named a folder in old-drafts.ts

// A note's path in the notes folder with that id, null for a folder whose id couldn't be read, where nothing is kept
export type NotePlace = { readonly folder: string | null, readonly path: string }

// edits names the plugins whose edits the text holds, which the save after a Restore names as onBehalf
export type Draft = NotePlace & { base: string, text: string, at: number, edits: string[] }

// The storage key of the list of the notes holding drafts, a pair of folder id and path each, since draft keys say nothing
// of them and no call lists keys. Another key than the list of paths before it, which a hetu older than this one would
// take these for nothing in and write over
export const LIST = 'listedByFolder'
// The notes the list holds at most, whatever their folder, the ones listed last. Each can hold up to four keys, so all of
// theirs fit the 1024 of a space beside the window's other keys, and the longest of them within one call
export const MAX_LISTED = 240

// draft and the first 56 hex digits of the text's SHA-256: a storage key that says nothing a listing of the space could
// read a path from
export async function hashedKey(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  return `draft${[...digest].map(byte => byte.toString(16).padStart(2, '0')).join('').slice(0, 56)}`
}

// Where a note's draft is kept, one key per folder and path, so a note at the same path in another folder never shares
// it. No path holds a NUL. Empty with no folder's id, a key nothing is read from or written to
export async function draftKey({ folder, path }: NotePlace): Promise<string> {
  return folder === null ? '' : hashedKey(`folder\u0000${folder}\u0000${path}`)
}

// Where the draft of a tab whose note left the path is kept, apart from the draft of a note opened at the path since
export function goneKey({ folder, path }: NotePlace): Promise<string> {
  return draftKey({ folder, path: `${path}\u0000gone` })
}

// Where the offers not answered of the key are kept once text was typed over them, the newest last
export const offerKey = (key: string) => (key === '' ? '' : `offer${key.slice('draft'.length)}`)

// A draft as stored, or null for a value of another shape
function draftOf(value: unknown): Draft | null {
  if (typeof value !== 'object' || value === null) return null
  const { folder, path, base, text, at, edits } = value as Record<string, unknown>
  if (typeof folder !== 'string' || typeof path !== 'string' || typeof base !== 'string' || typeof text !== 'string' || typeof at !== 'number') return null
  const named = Array.isArray(edits) ? edits.filter((plugin): plugin is string => typeof plugin === 'string') : []
  return { folder, path, base, text, at, edits: named }
}

// Whether two of one note are one draft, wherever each is kept
export const sameDraft = (a: Draft, b: Draft) => a.at === b.at && a.text === b.text

// The folder's drafts stored under a key, the newest last: one under a draft's key, any number under an offer's.
// Undefined when any is of a shape this hetu doesn't know, as a newer one may have kept, which is then as good as unread:
// nothing is written over it or deleted
export function draftsOf(value: unknown, folder: string | null): Draft[] | undefined {
  if (value === null || value === undefined) return []
  const drafts = (Array.isArray(value) ? value : [value]).map(draftOf)
  return drafts.every((draft): draft is Draft => draft !== null && draft.folder === folder) ? drafts : undefined
}

const nameOf = ({ folder, path }: NotePlace) => `${folder}\u0000${path}`

// The list as stored: its notes by name, with a path an action takes, and what it holds of another shape, which goes back
// with them
type Listed = { places: Map<string, NotePlace>, other: unknown[] }

// The ones listed last up to the cap. Null for a value that is no list, which is never written over
export function listOf(value: unknown): Listed | null {
  if (value === null || value === undefined) return { places: new Map(), other: [] }
  if (!Array.isArray(value)) return null
  const places: NotePlace[] = []
  const other: unknown[] = []
  for (const each of value as unknown[]) {
    const [folder, path] = Array.isArray(each) ? each as unknown[] : []
    if (typeof folder !== 'string' || typeof path !== 'string') other.push(each)
    else if (actionPathProblem(path) === null) places.push({ folder, path })
  }
  return { places: new Map(places.slice(-MAX_LISTED).map(place => [nameOf(place), place])), other: other.slice(-MAX_LISTED) }
}

// What keeping a text answers while what is stored where it would go can't be read
export const refusedRead: Reply = { ok: false, refusal: { code: 'failed' } }
// What it answers while the notes folder has no id to keep it under
export const refusedNoFolder: Reply = { ok: false, refusal: { code: 'folder-unknown' } }

// How storage is called: the window's link, or one that takes a reply that never comes for a refusal
export type Calls = Pick<CoreLink, 'call'>

// An open tab as its drafts see it. stored is the draft that holds its text on disk, which text typed since isn't in
export type DraftTab = NotePlace & { readonly dirty: boolean, readonly stored: Draft | null }

// The window's storage space as the notes keep their drafts in it
export abstract class DraftSpace {
  protected readonly link: CoreLink
  // The list of the notes holding drafts once it was read. Its changes and the deletes of drafts run one at a time, with
  // no draft on its way to storage. Drafts go there side by side between two of them: alone ends with the last of these
  // turns, turn with the drafts since too
  private listed: Listed | null = null
  private alone: Promise<unknown> = Promise.resolve()
  private turn: Promise<unknown> = Promise.resolve()

  constructor(link: CoreLink) {
    this.link = link
  }

  // The open tabs by instance
  protected abstract readonly opened: ReadonlyMap<string, DraftTab>

  // The note's drafts still under the keys from before they named a folder, undefined when none was found and one
  // couldn't be read
  protected abstract unmoved(place: NotePlace): Promise<Draft[] | undefined>

  // A tab on the note has text that isn't saved
  protected unsaved({ folder, path }: NotePlace): boolean {
    return [...this.opened.values()].some(tab => tab.path === path && tab.folder === folder && tab.dirty)
  }

  // Whether the draft is the unsaved text of an open tab other than this one, which nothing done in this one deletes, or
  // of any with null
  protected ofAnother(tab: DraftTab | null, draft: Draft): boolean {
    return [...this.opened.values()].some(each => each !== tab && each.folder === draft.folder && each.dirty && each.stored !== null && sameDraft(each.stored, draft))
  }

  // work in a turn of its own, after every one and every draft sent before it. It never waits on another turn or a tab's
  // step
  protected inTurn<T>(work: () => Promise<T>): Promise<T> {
    const run = this.turn.then(work)
    // Work that failed already answered whoever asked it, so the turn only goes on to the next
    this.alone = run.catch(() => {})
    this.turn = this.alone
    return run
  }

  // A draft sent after the last turn asked, beside the others sent since
  protected beside<T>(send: () => Promise<T>): Promise<T> {
    const run = this.alone.then(send)
    this.turn = Promise.allSettled([this.turn, run])
    return run
  }

  // The list, read once, or null while it can't be, so it is never written over. This and the two below in the turn
  private async list(via: Calls = this.link): Promise<Listed | null> {
    if (this.listed !== null) return this.listed
    const got = await via.call('storage.get', { key: LIST })
    if (got.ok) this.listed = listOf(got.result)
    return this.listed
  }

  // The folder's paths on the list
  protected async listedIn(folder: string): Promise<string[] | null> {
    const listed = await this.list()
    return listed === null ? null : [...listed.places.values()].filter(place => place.folder === folder).map(place => place.path)
  }

  // Written only with a note it doesn't hold. A refusal keeps no draft from being kept, and the next one asks again. True
  // once each is on it
  protected async enlist(places: readonly NotePlace[], via: Calls = this.link): Promise<boolean> {
    const known = places.filter(place => place.folder !== null)
    const listed = await this.list(via)
    if (listed === null) return false
    if (known.every(place => listed.places.has(nameOf(place)))) return true
    return this.writeList([...new Map([...listed.places, ...known.map(({ folder, path }) => [nameOf({ folder, path }), { folder, path }] as const)])].slice(-MAX_LISTED), via)
  }

  // The notes leave the list in one write, each once no draft is kept for it and no tab on it has text that will be, whose
  // draft may be about to be sent
  protected async unlist(leaving: readonly NotePlace[]): Promise<void> {
    // A tab's path may change while its keys are read
    const places = leaving.map(({ folder, path }) => ({ folder, path }))
    const listed = await this.list()
    if (listed === null) return
    const held = await Promise.all(places.map(async place => !listed.places.has(nameOf(place)) || (await this.keptFor(place))?.length !== 0))
    const left = new Set(places.filter((place, n) => !held[n] && !this.unsaved(place)).map(nameOf))
    if (left.size > 0) await this.writeList([...listed.places].filter(([name]) => !left.has(name)))
  }

  // The note's own draft is deleted when it holds the text just read of it, as a save that landed and stopped before it
  // deleted the draft leaves it. True when it was
  protected async dropLanded(place: NotePlace, text: string): Promise<boolean> {
    const key = await draftKey(place)
    return this.inTurn(async () => {
      const kept = await this.keptAt(key, place)
      if (kept?.length !== 1 || kept[0]!.text !== text || this.unsaved(place)) return false
      const { ok } = await this.link.call('storage.delete', { key })
      await this.unlist([place])
      return ok
    })
  }

  // The draft answered goes from the key it is kept under, aside when it was answered on its way there, and no other
  // does. One that is the unsaved text of another open tab stays that tab's. place is where the note was as the draft was
  // kept, another than the tab's once it moved. From a turn
  protected async answered(note: DraftTab, draft: Draft, key: string | null, place: NotePlace = note): Promise<void> {
    if (this.ofAnother(note, draft)) return
    const kept = key === null ? [] : await this.keptAt(key, place) ?? []
    const rest = kept.filter(each => !sameDraft(each, draft))
    if (rest.length === kept.length) return
    if (rest.length > 0) await this.link.call('storage.set', { key, value: rest })
    else await this.link.call('storage.delete', { key })
    await this.unlist([place])
  }

  private async writeList(places: [string, NotePlace][], via: Calls = this.link): Promise<boolean> {
    const other = this.listed?.other ?? []
    const set = await via.call('storage.set', { key: LIST, value: [...other, ...places.map(([, { folder, path }]) => [folder, path])] })
    if (set.ok) this.listed = { places: new Map(places), other }
    return set.ok
  }

  // The note's drafts, its own key's and the gone key's with the offers kept aside for each and those not moved yet, one
  // in two places once, or null when none was found and one couldn't be read
  protected async keptFor(place: NotePlace): Promise<Draft[] | null> {
    const found = [await this.unmoved(place)]
    for (const key of [await draftKey(place), await goneKey(place)]) found.push(await this.keptAt(key, place), await this.keptAt(offerKey(key), place))
    const drafts = found.flatMap(kept => kept ?? []).filter((draft, n, all) => all.findIndex(each => sameDraft(each, draft)) === n)
    return drafts.length === 0 && found.includes(undefined) ? null : drafts
  }

  // The note's drafts under the key, the newest last, undefined when they couldn't be read or one isn't known to be its
  protected async keptAt(key: string, { folder, path }: NotePlace, via: Calls = this.link): Promise<Draft[] | undefined> {
    if (key === '') return undefined
    const got = await via.call('storage.get', { key })
    const drafts = got.ok ? draftsOf(got.result, folder) : undefined
    return drafts?.every(draft => draft.path === path) === true ? drafts : undefined
  }

  // The drafts with those under an offer's key, one there already once, which is never written over when it couldn't be
  // read. From a turn
  protected async setAside(key: string, drafts: readonly Draft[], via: Calls = this.link): Promise<Reply> {
    if (key === '') return refusedNoFolder
    const held = await this.keptAt(key, drafts[0]!, via)
    if (held === undefined) return refusedRead
    return via.call('storage.set', { key, value: [...held.filter(each => !drafts.some(draft => sameDraft(each, draft))), ...drafts].sort((a, b) => a.at - b.at) })
  }
}
