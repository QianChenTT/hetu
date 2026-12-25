// The note bar's words and buttons for a notice about the note on screen, kept apart from the DOM so it runs in tests.
// The core layer draws the text as text and a button for each action
import { quotedPath } from '../../api/trusted.ts'
import type { NoteNotice } from './note-types.ts'

export type NoteAction = 'restore' | 'discard' | 'reload' | 'keep-mine' | 'dismiss' | 'take-over'

export const noteActionLabels: Readonly<Record<NoteAction, string>> = {
  restore: 'Restore', discard: 'Discard', reload: 'Reload', 'keep-mine': 'Keep mine', dismiss: 'Dismiss', 'take-over': 'Take over',
}

// What a refusal means to the human
export function refusalText(code: string, reason?: string): string {
  if (reason === 'too-large') return 'This note is past the size hetu takes, so it can\'t be saved or kept as a draft'
  if (code === 'unavailable') return 'No notes folder is picked, so nothing can be saved'
  if (code === 'folder-leaving') return 'Another notes folder is being picked, so nothing can be saved now'
  if (code === 'folder-unknown') return 'hetu couldn\'t tell which notes folder this note is in, so your text wasn\'t kept as a draft. Save the note'
  if (code === 'throttled') return 'hetu is busy, so not every note is listed yet. Open this again in a moment'
  return `hetu refused: ${code}${reason === undefined ? '' : ` (${reason})`}`
}

// Why a note couldn't be opened, for a code with more to say than that it couldn't be read
const openFailures: ReadonlyMap<string, string> = new Map([
  ['not-found', 'no note is there'],
  ['not-granted', 'the plugin it was opened from can\'t read it'],
  ['invalid', 'that isn\'t a note\'s path'],
  ['unavailable', 'the notes folder can\'t be reached'],
  ['switched-off', 'notes access is switched off'],
  ['throttled', 'hetu is busy. Open it again in a moment'],
  ['timeout', 'it took too long to read'],
  ['folder-leaving', 'another notes folder is being picked. Open it again in a moment'],
  ['starting', 'hetu is still starting. Open it again in a moment'],
])

// What the human reads when a note they opened couldn't be: its path as they typed or picked it and why, no code
export function openFailedText(path: string, code: string, reason?: string): string {
  const why = reason === 'too-large' ? 'it is past the size hetu takes' : openFailures.get(code) ?? 'hetu couldn\'t read it'
  return `${quotedPath(path)} couldn't be opened, ${why}`
}

// Whether the text of a save that was refused is kept
function draftText(unkept: true | undefined): string {
  return unkept === true ? 'Your text couldn\'t be kept as a draft' : 'Your text is kept as a draft'
}

// Why a tab can't save its note
const GONE = 'This note was moved or deleted, so this tab can\'t save it'
const LEFT = 'This tab was open when you picked another notes folder, so it can\'t save its note'
// What is left to do for a text that is in its tab alone
const COPY = '. Copy it before you close hetu'

// A locked note names no holder, since the refusal carries none
export function noteBar(notice: NoteNotice): { text: string, actions: NoteAction[] } {
  switch (notice.kind) {
    case 'draft': {
      const when = new Date(notice.at).toLocaleString()
      const draft = notice.another === true ? 'Another draft' : 'A draft'
      const what = notice.unkept === true ? 'couldn\'t be kept. Restore it and copy it before you close hetu' : 'is kept'
      if (notice.gone === true) return { text: `${notice.left === true ? LEFT : GONE}. ${draft} of it from ${when} ${what}`, actions: ['restore', 'discard'] }
      return {
        text: `${draft} of this note from ${when} ${what}${notice.changedSince && notice.unkept !== true ? ', made before the note last changed' : ''}`,
        actions: ['restore', 'discard'],
      }
    }
    case 'stale':
      return { text: `This note changed outside hetu since it was opened, so it wasn't saved. ${draftText(notice.unkept)}`, actions: ['reload'] }
    case 'outside':
      if (notice.clean === true) {
        return { text: 'This note changed outside hetu while you were typing. Reload takes the new text, Keep mine keeps yours', actions: ['reload', 'keep-mine'] }
      }
      return { text: 'This note changed outside hetu while it has unsaved text. Reload keeps your text as a draft', actions: ['reload', 'keep-mine'] }
    case 'locked':
      return { text: `This note is locked, so it wasn't saved. ${draftText(notice.unkept)}. Take over frees it and saves`, actions: ['take-over', 'dismiss'] }
    case 'left':
      return {
        text: `${LEFT}${notice.clean === true ? '' : `. ${draftText(notice.unkept)}`}${notice.unkept === true ? COPY : ''}`,
        actions: ['dismiss'],
      }
    case 'gone':
      return { text: `${GONE}${notice.kept || notice.unkept === true ? `. ${draftText(notice.unkept)}` : ''}${notice.unkept === true ? COPY : ''}`, actions: ['dismiss'] }
    case 'refused':
      return { text: refusalText(notice.code, notice.reason), actions: ['dismiss'] }
  }
}
