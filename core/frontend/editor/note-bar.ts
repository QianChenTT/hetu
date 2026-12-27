// The note bar's words and buttons for a notice about the note on screen, kept apart from the DOM so it runs in tests.
// The core layer draws the text as text and a button for each action
import { quotedPath } from '../../api/trusted.ts'
import type { NoteNotice, OutsideNotice, RefusedNotice } from './note-types.ts'

export type NoteAction = 'restore' | 'discard' | 'reload' | 'keep-mine' | 'dismiss' | 'take-over'

export const noteActionLabels: Readonly<Record<NoteAction, string>> = {
  restore: 'Restore', discard: 'Discard', reload: 'Reload', 'keep-mine': 'Keep mine', dismiss: 'Dismiss', 'take-over': 'Take over',
}

// What a refusal means to the human
export function refusalText(code: string, reason?: string): string {
  if (reason === 'too-large') return 'This note is past the size hetu takes, so it can\'t be saved or kept as a draft'
  if (code === 'unavailable') return 'No notes folder is picked, so nothing can be saved'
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

// A refused save says whether its text is kept, when it had any unsaved. Of a note past the size the refusal says it
function refusedText({ code, reason, save, clean, unkept }: RefusedNotice): string {
  if (save !== true || reason === 'too-large') return refusalText(code, reason)
  const why = code === 'throttled' ? 'hetu is busy, so this note wasn\'t saved. Save it again in a moment' : refusalText(code, reason)
  return clean === true && unkept !== true ? why : `${why}. ${draftText(unkept)}`
}

function outsideText({ clean, unkept }: OutsideNotice): string {
  const when = clean === true ? 'you were typing' : 'it has unsaved text'
  const kept = clean === true ? 'Reload takes the new text, Keep mine keeps yours' : 'Reload keeps your text as a draft'
  return `This note changed outside hetu while ${when}. ${unkept === true ? draftText(unkept) : kept}`
}

// A locked note names no holder, since the refusal carries none
export function noteBar(notice: NoteNotice): { text: string, actions: NoteAction[] } {
  switch (notice.kind) {
    case 'draft': {
      const when = new Date(notice.at).toLocaleString()
      const draft = notice.another === true ? 'Another draft' : 'A draft'
      if (notice.gone === true) {
        return { text: `This note was moved or deleted, so this tab can't save it. ${draft} of it from ${when} is kept`, actions: ['restore', 'discard'] }
      }
      return {
        text: `${draft} of this note from ${when} is kept${notice.changedSince ? ', made before the note last changed' : ''}`,
        actions: ['restore', 'discard'],
      }
    }
    case 'stale':
      return { text: `This note changed outside hetu since it was opened, so it wasn't saved. ${draftText(notice.unkept)}`, actions: ['reload'] }
    case 'outside':
      return { text: outsideText(notice), actions: ['reload', 'keep-mine'] }
    case 'locked':
      return { text: `This note is locked, so it wasn't saved. ${draftText(notice.unkept)}. Take over frees it and saves`, actions: ['take-over', 'dismiss'] }
    case 'gone':
      return { text: `This note was moved or deleted, so this tab can't save it${notice.kept ? '. Your text is kept as a draft' : ''}`, actions: ['dismiss'] }
    case 'refused':
      return { text: refusedText(notice), actions: ['dismiss'] }
  }
}
