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

// A save refused as the note changed or is locked, or a tab left behind as another notes folder was picked, which never
// saves. unkept marks one whose text couldn't be kept as a draft either, clean a tab left behind with nothing unsaved
export type SaveRefusedNotice = { kind: 'stale' | 'locked' | 'left', instance: string, path: string, unkept?: true, clean?: true }

type RefusedNotice = { kind: 'refused', instance: string, path: string, code: string, reason?: string }

export type NoteNotice =
  // gone marks one offered on a tab whose note is not at its path, left on one left behind as another notes folder was
  // picked, another one offered after an answered one and unkept one storage refused, which the window alone holds
  | { kind: 'draft', instance: string, path: string, at: number, changedSince: boolean, gone?: true, left?: true, another?: true, unkept?: true }
  // clean marks a tab with nothing unsaved until the notice, whose text is kept as unsaved from then on
  | SaveRefusedNotice | { kind: 'outside', instance: string, path: string, clean?: true }
  // kept says whether the tab's unsaved text is kept as a draft, unkept that it couldn't be for want of the folder's id
  | { kind: 'gone', instance: string, path: string, kept: boolean, unkept?: true } | RefusedNotice

// A tab closed as its notes folder was left. gone as on OpenNote
export type ClosedTab = { readonly instance: string, readonly path: string, readonly gone: boolean }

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

export type OpenNote = {
  readonly instance: string
  // The id of the notes folder it was opened in, which its drafts are kept with, null until it could be read
  folder: string | null
  // The path the luoshu resolved, never the spelling it was opened under, the new one once hetu moved the note
  path: string
  // Where its draft is kept, worked out once and again when the note leaves its path, empty with no folder
  key: string
  // Where its draft goes once the note leaves its path
  goneKey: string
  // The path both keys were worked out for, which every draft under them names. The one it left until they follow a move
  keyPath: string
  // The luoshu's version of the text the buffer started from or last saved, empty for a tab opened gone until a draft is
  // restored into it
  version: string
  // The version an outside notice told last, which Keep mine takes as the one the text is saved over. Null once a newer
  // read or save says what the file holds
  told: string | null
  dirty: boolean
  // Counts the human's and the plugins' changes, so a save knows whether the text moved while it was on its way
  changes: number
  // How many of them the draft stored holds, so a quit's save is sent only for text that is on disk
  kept: number
  // When the last of them was, which is its draft's time
  changedAt: number
  // The plugins whose edits the text holds since it was last saved
  readonly edits: Set<string>
  // A draft offered and not yet restored or discarded, and the key it is kept under, which stays until the answer took it
  // out of there
  draft: Draft | null
  draftFrom: string | null
  // The draft that holds the tab's text on disk, its own or one just restored into it. No other tab deletes it while the
  // text is unsaved
  stored: Draft | null
  // The notice told last that says the text couldn't be kept, until a draft of it is
  unkept: SaveRefusedNotice | RefusedNotice | { kind: 'gone', instance: string, path: string, kept: false, unkept: true } | null
  // The draft restored into it last and the key it was offered from, until the tab's text is kept or saved and it goes
  // from there
  restored: { draft: Draft, from: string | null } | null
  // The drafts answered on the tab, so the next one offered is another. One that is another open tab's text stays kept and
  // isn't offered here again
  readonly answers: Draft[]
  // The texts a Restore took the place of that storage refused, so nothing but this holds them. Each stays until it is
  // stored, restored or discarded, whatever is offered meanwhile
  unstored: readonly Draft[]
  // The offers told of them that say so, one of which may still be up once they are stored
  offersUnkept: readonly NoteNotice[]
  // Its key may hold a draft that isn't the text in its tab: one not answered or one that couldn't be read. It is read
  // and kept aside before the text is kept there and never deleted by a save
  apart: boolean
  // The text of a save on its way, so the change event it makes isn't taken for someone else's
  saving: string | null
  // The note left its path, moved or removed. The tab keeps its text, with its draft under a key of its own, and never
  // saves to the path again. The path opens anew in a tab of its own
  gone: boolean
  // Gone as another notes folder was picked, with a text that could be neither saved nor kept, its own or an unstored
  // one. No plugin reaches it and no move brings it back
  left: boolean
}
