import { sameDraft } from './drafts.ts'
import type { OpenNote } from './note-types.ts'

// How a note's tab closes with nothing typed in it lost, kept apart from the notes' own reads and saves

export type CloseParts = {
  isOpen(note: OpenNote): boolean
  // The human asked for the note since
  stays(): boolean
  // What is under way on the tab: a save, a move's read or its draft work. Undefined with none
  underWay(note: OpenNote): Promise<unknown> | undefined
  // Puts on disk what only the tab holds. False when it couldn't be, which the human was told
  keep(note: OpenNote): Promise<boolean>
  forget(note: OpenNote): void
}

// Waits out what is under way on the tab, then keeps its unsaved text as a draft, again when more was typed meanwhile.
// The first moment nothing is under way and nothing is unkept, go takes the tab from the page and the notes forget it,
// with nothing awaited between, so no key and no save comes in the middle. False when the tab stays
export async function closeKept(note: OpenNote, parts: CloseParts, go: (note: OpenNote) => void): Promise<boolean> {
  let kept: number | null = null
  while (parts.isOpen(note) && !parts.stays()) {
    const work = parts.underWay(note)
    if (work !== undefined) {
      // One that failed told whoever asked for it, and what it left unsaved is kept below
      await work.catch(() => {})
      continue
    }
    if (kept !== note.changes) {
      kept = note.changes
      if (!await parts.keep(note)) return false
      continue
    }
    try {
      go(note)
    } finally {
      parts.forget(note)
    }
    return true
  }
  return false
}

// Whether the note opened again after its tab closed can take the closed tab's text back with no question: it is offered
// that very draft over the text it was made from, with nothing typed since. Any other is left to the human's Restore
export function takesBack(note: OpenNote | undefined, was: OpenNote): boolean {
  if (note?.draft == null || was.stored === null || note.dirty || note.gone !== was.gone) return false
  return sameDraft(note.draft, was.stored) && (note.gone || note.draft.base === note.version)
}
