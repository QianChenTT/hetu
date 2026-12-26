import type { NoteNotice, OpenNote } from './note-types.ts'

// The notice of a save refused as the note changed or is locked, still up as a later draft was kept or refused: it keeps
// its button and says from now on whether the text is kept. False when it is no longer up or there was none
export function retold(note: OpenNote, kept: boolean, tell: (notice: NoteNotice, over: NoteNotice) => boolean): boolean {
  const { notSaved, instance, path } = note
  if (notSaved === null || notSaved.kind === 'refused') return false
  if (kept && notSaved.unkept !== true) return true
  note.notSaved = { kind: notSaved.kind, instance, path, ...kept ? {} : { unkept: true } }
  return tell(note.notSaved, notSaved)
}
