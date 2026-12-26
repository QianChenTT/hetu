import type { Reply } from './link.ts'
import type { NoteNotice, OpenNote, RefusedNotice } from './note-types.ts'

// What the bar says of a save or a draft that was refused

export function refusedNotice(note: OpenNote, refusal: Reply['refusal']): RefusedNotice {
  const { code = 'failed', reason } = refusal ?? {}
  return { kind: 'refused', instance: note.instance, path: note.path, code, ...reason === undefined ? {} : { reason } }
}

type Tell = (notice: NoteNotice, over?: NoteNotice) => boolean

// A draft of the tab's text was kept or refused. A refusal is said in the refused save's notice while that one is up,
// else on its own
export function tellDraft(note: OpenNote, kept: Reply, tell: Tell): void {
  const refusal = kept.ok ? null : refusedNotice(note, kept.refusal)
  note.unsaid = retold(note, kept.ok, tell) ? refusal : null
  if (refusal !== null && note.unsaid === null) tell(refusal)
}

// The notice of a save refused as the note changed or is locked keeps its button and says from now on whether the text is
// kept. False when it is no longer up, there was none or the note left its path, where neither button does anything
function retold(note: OpenNote, kept: boolean, tell: Tell): boolean {
  const { notSaved, instance, path } = note
  if (notSaved === null || notSaved.kind === 'refused' || note.gone) return false
  if (kept && notSaved.unkept !== true) return true
  note.notSaved = { kind: notSaved.kind, instance, path, ...kept ? {} : { unkept: true } }
  return tell(note.notSaved, notSaved)
}
