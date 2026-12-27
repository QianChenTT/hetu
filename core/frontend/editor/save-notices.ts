import type { Reply } from './link.ts'
import type { NoteNotice, OpenNote, OutsideNotice, RefusedNotice, SaveRefusedNotice } from './note-types.ts'

// What the bar says of a save or a draft that was refused

export function refusedNotice(note: OpenNote, refusal: Reply['refusal']): RefusedNotice {
  const { code = 'failed', reason } = refusal ?? {}
  return { kind: 'refused', instance: note.instance, path: note.path, code, ...reason === undefined ? {} : { reason } }
}

// A save refused for another reason than stale or locked, and whether the text it was for is kept
export function saveRefusedNotice(note: OpenNote, refusal: Reply['refusal'], clean: boolean, kept: boolean): RefusedNotice {
  return { ...refusedNotice(note, refusal), save: true, ...clean ? { clean: true } : {}, ...kept ? {} : { unkept: true } }
}

type Tell = (notice: NoteNotice, over?: NoteNotice) => boolean

// The file changed outside hetu under the tab's unsaved text. A draft still to be kept says how it went itself
export function tellOutside(note: OpenNote, clean: boolean, tell: Tell): void {
  const { instance, path } = note
  const unkept = note.unkept === note.changes
  note.changedOutside = { kind: 'outside', instance, path, ...clean ? { clean: true } : {}, ...unkept ? { unkept: true } : {} }
  tell(note.changedOutside)
}

// A draft of the tab's text was kept or refused. A refusal is said in the notice of the outside change or of the refused
// save while one of them is up, else on its own
export function tellDraft(note: OpenNote, kept: Reply, tell: Tell): void {
  const refusal = kept.ok ? null : refusedNotice(note, kept.refusal)
  note.unkept = kept.ok ? null : note.changes
  note.unsaid = retold(note, kept.ok, tell) ? refusal : null
  if (refusal !== null && note.unsaid === null) tell(refusal)
}

// The notice of an outside change and that of a refused save keep their buttons and say from now on whether the text is kept. False when neither is up any more or the note left its path, where no button does
// anything
function retold(note: OpenNote, kept: boolean, tell: Tell): boolean {
  const { notSaved, changedOutside } = note
  if (note.gone) return false
  if (changedOutside !== null && !(kept && changedOutside.unkept !== true)) {
    note.changedOutside = said(changedOutside, note.path, kept)
    if (tell(note.changedOutside, changedOutside)) return true
  }
  if (notSaved === null || (kept && notSaved.unkept !== true)) return false
  note.notSaved = said(notSaved, note.path, kept)
  return tell(note.notSaved, notSaved)
}

function said<T extends OutsideNotice | SaveRefusedNotice | RefusedNotice>(notice: T, path: string, kept: boolean): T {
  const next = { ...notice, path }
  if (kept) delete next.unkept
  else next.unkept = true
  return next
}
