import type { Draft } from './drafts.ts'

// The notes' types: what they ask of the editor views, the notices they tell the human, why an open failed and what each
// open note holds

export type Editors = {
  create(instance: string, text: string, path: string): void
  text(instance: string): string
  // Whether the human composes with an input method in the instance's view, null once no view holds it
  composing(instance: string): boolean | null
  // remote marks a change from outside: kept out of undo and not the human's typing
  replace(instance: string, text: string, remote: boolean): void
  destroy(instance: string): void
  // hetu moved the note: its tab is named by the new path from now on
  moved(instance: string, path: string): void
}

// A save refused as the note changed or is locked. unkept marks one whose text couldn't be kept as a draft either
export type SaveRefusedNotice = { kind: 'stale' | 'locked', instance: string, path: string, unkept?: true }

// The file changed outside hetu under text that isn't saved. clean marks a tab with nothing unsaved until the notice, whose
// text is kept as unsaved from then on, and unkept one whose text couldn't be kept as a draft
export type OutsideNotice = { kind: 'outside', instance: string, path: string, clean?: true, unkept?: true }

// A save, a draft or a read refused for any other reason
export type RefusedNotice = { kind: 'refused', instance: string, path: string, code: string, reason?: string }

export type NoteNotice =
  // gone marks one offered on a tab whose note is not at its path, another one offered after an answered one
  | { kind: 'draft', instance: string, path: string, at: number, changedSince: boolean, gone?: true, another?: true }
  | SaveRefusedNotice | OutsideNotice
  // kept says whether the tab's unsaved text is kept as a draft
  | { kind: 'gone', instance: string, path: string, kept: boolean }
  | RefusedNotice

// A note as luoshu.read answered it, path where it is
export type Read = { text: string, version: string, path: string }

// A note that can't be read, which an open rejects with
export class NoteRefused extends Error {
  readonly code: string
  readonly reason: string | undefined

  constructor(code: string, reason?: string) {
    super(`refused: ${code}${reason === undefined ? '' : ` ${reason}`}`)
    this.code = code
    this.reason = reason
  }
}

// Whether an open may go on once the luoshu resolved its path. reads judges it for a plugin, none for the human
export async function allowed(resolved: string, reads: ((resolved: string) => Promise<boolean>) | undefined): Promise<void> {
  if (reads !== undefined && !(await reads(resolved))) throw new NoteRefused('not-granted')
}

// Whether the human answered the draft offered and the step that acts on it hasn't run, which offers the next one itself
export const answering = ({ draft, draftFrom }: OpenNote): boolean => draft === null && draftFrom !== null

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
  // The version an outside notice told last, which Keep mine takes as the one the text is saved over. Null once a newer
  // read or save says what the file holds or the notice up went. No draft is offered until then
  told: string | null
  dirty: boolean
  // Counts the human's and the plugins' changes, so a save knows whether the text moved while it was on its way
  changes: number
  // How many of them the draft stored holds, so a quit's save is sent only for text that is on disk
  kept: number
  // Counts the Reloads that took the file's text, so a save knows whether one did while it was on its way
  reloads: number
  // When the last of the changes was, which is its draft's time
  changedAt: number
  // The plugins whose edits the text holds since it was last saved
  readonly edits: Set<string>
  // A draft offered and not yet restored or discarded, and the key it is kept under, which stays until the answer took it
  // out of there
  draft: Draft | null
  draftFrom: string | null
  // The draft offered is on no disk, as when a Restore took its place and it couldn't be kept aside
  loose: boolean
  // The draft that holds the tab's text on disk, its own or one just restored into it. No other tab deletes it while the
  // text is unsaved
  stored: Draft | null
  // The paths it was moved from whose drafts are still under their keys, which the tab's next step moves on first
  readonly left: string[]
  // The notice of the last save that was refused, as last told. A save that lands after ends it
  notSaved: SaveRefusedNotice | RefusedNotice | null
  // The notice of the last outside change, as last told
  changedOutside: OutsideNotice | null
  // The changes its last draft was refused at, null once one is kept
  unkept: number | null
  // The refusal of the tab's last draft while only one of those two says the text isn't kept
  unsaid: RefusedNotice | null
  // The drafts answered on the tab, so the next one offered is another. One that is another open tab's text stays kept and
  // isn't offered here again
  readonly answers: Draft[]
  // Its key may hold a draft that isn't the text in its tab: one not answered or one that couldn't be read. It is read
  // and kept aside before the text is kept there and never deleted by a save. Always so for a gone tab, whose key is
  // shared with others
  apart: boolean
  // The text of a save on its way, so the change event it makes isn't taken for someone else's, and the version it is made
  // over, which a read answered meanwhile may still hold
  saving: { text: string, base: string } | null
  // The note left its path, moved or removed. The tab keeps its text, with its draft under a key of its own, and never
  // saves to the path again. The path opens anew in a tab of its own
  gone: boolean
}
