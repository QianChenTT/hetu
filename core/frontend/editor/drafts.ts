import { actionPathProblem } from '../../api/paths.ts'
import type { CoreLink, Reply } from './link.ts'

// The drafts as the window's storage space holds them: their keys, the list of the paths holding them, what is read back,
// which is data, and the turns their writes and deletes take. The notes' work on them is in notes.ts

// edits names the plugins whose edits the text holds, which the save after a Restore names as onBehalf
export type Draft = { path: string, base: string, text: string, at: number, edits: string[] }

// The storage key of the list of the paths holding drafts, since draft keys say nothing of them and no call lists keys
export const LIST = 'listedDrafts'
// The paths the list holds at most, the ones listed last. Each can hold up to four keys, so all of theirs fit the 1024
// of a space beside the window's other keys, and the longest of them within one call
export const MAX_LISTED = 240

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
export const offerKey = (key: string) => `offer${key.slice('draft'.length)}`

// A draft as stored. One kept before drafts named their plugins reads as naming none
function draftOf(value: unknown): Draft | null {
  if (typeof value !== 'object' || value === null) return null
  const { path, base, text, at, edits } = value as Record<string, unknown>
  if (typeof path !== 'string' || typeof base !== 'string' || typeof text !== 'string' || typeof at !== 'number') return null
  const named = Array.isArray(edits) ? edits.filter((plugin): plugin is string => typeof plugin === 'string') : []
  return { path, base, text, at, edits: named }
}

// The keys of a tab whose note moved, each by the one that takes its place: its own, for a dirty text or an offer, and for
// a draft offered from there the gone key of the path it left, or own, that path's own key, which a tab found gone and
// brought back at once is no longer on. Each with the one its offers are kept aside under
export function keysMoved(note: { key: string, goneKey: string, draftFrom: string | null }, own: string, key: string, gone: string): Map<string, string> {
  const moves = new Map([[note.key, key]])
  for (const [old, now] of [[note.goneKey, gone], [own, key]] as const) {
    if (!moves.has(old) && [old, offerKey(old)].includes(note.draftFrom ?? '')) moves.set(old, now)
  }
  for (const [old, now] of [...moves]) moves.set(offerKey(old), offerKey(now))
  return moves
}

// Whether two are one draft, wherever each is kept
export const sameDraft = (a: Draft, b: Draft) => a.at === b.at && a.text === b.text

// The drafts stored under a key, the newest last: one under a draft's key, any number under an offer's
export function draftsOf(value: unknown): Draft[] {
  return (Array.isArray(value) ? value : [value]).map(draftOf).filter(draft => draft !== null)
}

// The list as stored: the paths an action takes, the ones listed last up to the cap. Any other value holds none
export function listOf(value: unknown): Set<string> {
  if (!Array.isArray(value)) return new Set()
  const paths = value.filter((path): path is string => typeof path === 'string' && actionPathProblem(path) === null)
  return new Set(paths.slice(-MAX_LISTED))
}

// What keeping a text answers while what is stored where it would go can't be read
export const refusedRead: Reply = { ok: false, refusal: { code: 'failed' } }

// An open tab as its drafts see it. stored is the draft that holds its text on disk, which text typed since isn't in
export type DraftTab = { readonly path: string, readonly dirty: boolean, readonly stored: Draft | null }

// The window's storage space as the notes keep their drafts in it
export abstract class DraftSpace {
  protected readonly link: CoreLink
  // The list of the paths holding drafts once it was read. Its changes and the deletes of drafts run one at a time, with
  // no draft on its way to storage. Drafts go there side by side between two of them: alone ends with the last of these
  // turns, turn with the drafts since too
  private listed: Set<string> | null = null
  private alone: Promise<unknown> = Promise.resolve()
  private turn: Promise<unknown> = Promise.resolve()

  constructor(link: CoreLink) {
    this.link = link
  }

  // The open tabs by instance
  protected abstract readonly opened: ReadonlyMap<string, DraftTab>

  // A tab on the path has text that isn't saved
  protected unsaved(path: string): boolean {
    return [...this.opened.values()].some(tab => tab.path === path && tab.dirty)
  }

  // Whether the draft is the unsaved text of an open tab other than this one, which nothing done in this one deletes, or
  // of any with null
  protected ofAnother(tab: DraftTab | null, draft: Draft): boolean {
    return [...this.opened.values()].some(each => each !== tab && each.dirty && each.stored !== null && sameDraft(each.stored, draft))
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
  protected async list(): Promise<Set<string> | null> {
    if (this.listed !== null) return this.listed
    const got = await this.link.call('storage.get', { key: LIST })
    if (got.ok) this.listed = listOf(got.result)
    return this.listed
  }

  // Written only with a path it doesn't hold. A refusal keeps no draft from being kept, and the next one asks again. False
  // when the list couldn't be read or written
  protected async enlist(paths: readonly string[]): Promise<boolean> {
    const listed = await this.list()
    if (listed === null) return false
    return paths.every(path => listed.has(path)) || this.writeList([...new Set([...listed, ...paths])].slice(-MAX_LISTED))
  }

  // The paths leave the list in one write, each once no draft is kept for it and no tab on it has text that will be, whose
  // draft may be about to be sent
  protected async unlist(paths: readonly string[]): Promise<void> {
    const listed = await this.list()
    if (listed === null) return
    const held = await Promise.all(paths.map(async path => !listed.has(path) || (await this.keptFor(path))?.length !== 0))
    const left = paths.filter((path, n) => !held[n] && !this.unsaved(path))
    if (left.length > 0) await this.writeList([...listed].filter(path => !left.includes(path)))
  }

  // The path's own draft is deleted when it holds the text just read of its note, as a save that landed and stopped
  // before it deleted the draft leaves it. True when it was
  protected async dropLanded(path: string, text: string): Promise<boolean> {
    const key = await draftKey(path)
    return this.inTurn(async () => {
      const kept = await this.keptAt(key, path)
      if (kept?.length !== 1 || kept[0]!.text !== text || this.unsaved(path)) return false
      const { ok } = await this.link.call('storage.delete', { key })
      await this.unlist([path])
      return ok
    })
  }

  // The draft answered goes from the key it is kept under, aside when it was answered on its way there, and no other
  // does. One that is the unsaved text of another open tab stays that tab's. Those there are read whatever path they name,
  // as the note can move while this waits. From a turn
  protected async answered(note: DraftTab, draft: Draft, key: string | null): Promise<void> {
    if (this.ofAnother(note, draft)) return
    const got = key === null ? null : await this.link.call('storage.get', { key })
    const kept = got?.ok === true ? draftsOf(got.result) : []
    const rest = kept.filter(each => !sameDraft(each, draft))
    if (rest.length === kept.length) return
    if (rest.length > 0) await this.link.call('storage.set', { key, value: rest })
    else await this.link.call('storage.delete', { key })
    await this.unlist([note.path])
  }

  private async writeList(paths: string[]): Promise<boolean> {
    const set = await this.link.call('storage.set', { key: LIST, value: paths })
    if (set.ok) this.listed = new Set(paths)
    return set.ok
  }

  // The drafts kept while a note was at the path go aside for its gone key, with no note at the path since, so the gone
  // tab and a note opened at the path later never share a key
  protected async takeOwn(path: string, gone: string, noteThere: () => boolean): Promise<void> {
    const own = await draftKey(path)
    await this.inTurn(async () => {
      for (const key of [offerKey(own), own]) {
        const drafts = await this.keptAt(key, path) ?? []
        if (drafts.length === 0 || noteThere()) continue
        const set = await this.setAside(offerKey(gone), drafts)
        if (set.ok) await this.link.call('storage.delete', { key })
      }
    })
  }

  // The path's drafts, its own key's and the gone key's with the offers kept aside for each, or null when none was found
  // and one couldn't be read
  protected async keptFor(path: string): Promise<Draft[] | null> {
    const found = []
    for (const key of [await draftKey(path), await goneKey(path)]) found.push(await this.keptAt(key, path), await this.keptAt(offerKey(key), path))
    const drafts = found.flatMap(kept => kept ?? [])
    return drafts.length === 0 && found.includes(undefined) ? null : drafts
  }

  // The path's drafts under the key, the newest last, undefined when they couldn't be read
  protected async keptAt(key: string, path: string): Promise<Draft[] | undefined> {
    const got = await this.link.call('storage.get', { key })
    return got.ok ? draftsOf(got.result).filter(draft => draft.path === path) : undefined
  }

  // The drafts with those under an offer's key, which is never written over when it couldn't be read. From a turn
  protected async setAside(key: string, drafts: readonly Draft[]): Promise<Reply> {
    const held = await this.keptAt(key, drafts[0]!.path)
    if (held === undefined) return refusedRead
    return this.link.call('storage.set', { key, value: [...held, ...drafts.filter(draft => !held.some(each => sameDraft(each, draft)))].sort((a, b) => a.at - b.at) })
  }
}
