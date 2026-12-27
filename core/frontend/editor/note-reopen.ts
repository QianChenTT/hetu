import { type Draft, draftKey, goneKey, offerKey, sameDraft } from './drafts.ts'
import { answering, NoteRefused, type OpenNote } from './note-types.ts'

// How the note of a closed tab is opened again with the text it closed with offered, kept apart from the notes' own
// reads and saves

export type ReopenParts = {
  // Whether an open tab is named by the path
  named(path: string): boolean
  open(path: string, here: (resolved: string) => Promise<boolean>): Promise<string>
  // A gone tab on the path, beside an open one too
  openBeside(path: string): Promise<string | null>
  note(instance: string): OpenNote | undefined
  // work in the tab's turn
  step<T>(note: OpenNote, work: () => Promise<T>): Promise<T>
  keptAt(key: string, path: string): Promise<Draft[] | undefined>
  offerOver(note: OpenNote, over: Draft): Promise<boolean>
  offer(note: OpenNote): void
}

// The note of a tab that closed, with the draft it closed with offered. Where another tab or another note is at the path
// by now, as after a move, a link or a rename of its case only, a gone tab beside it offers the draft
export async function openClosed(parts: ReopenParts, { path, gone, stored }: OpenNote): Promise<string> {
  // Read before any tab is made, so a draft that can't be read leaves no tab behind
  if (stored !== null && !await readable(parts, path, stored)) throw new NoteRefused('failed')
  let elsewhere = false
  const here = async (resolved: string) => !(elsewhere = resolved !== path)
  const at = gone && parts.named(path) ? null : await parts.open(path, here).catch((err: unknown) => {
    return elsewhere || (err as NoteRefused).code === 'not-found' ? null : Promise.reject(err)
  })
  const instance = at ?? await parts.openBeside(path) as string
  const note = parts.note(instance)
  if (note !== undefined && stored !== null) await parts.step(note, () => offerThat(parts, note, stored))
  return instance
}

// Whether the draft was found under a key of the path, or every one of them was read without it
async function readable(parts: ReopenParts, path: string, draft: Draft): Promise<boolean> {
  let unread = false
  for (const key of [await draftKey(path), await goneKey(path)]) {
    for (const each of [key, offerKey(key)]) {
      const kept = await parts.keptAt(each, path)
      if (kept?.some(one => sameDraft(one, draft)) === true) return true
      unread ||= kept === undefined
    }
  }
  return !unread
}

// That very draft offered on the tab, in place of another the path holds, which is offered once it is answered
async function offerThat(parts: ReopenParts, note: OpenNote, draft: Draft): Promise<void> {
  if ([note.draft, note.dirty ? note.stored : null].some(held => held !== null && sameDraft(held, draft))) return
  // The path its keys are for: a move meanwhile renames the note first and its drafts in the tab's next step
  const { path } = note
  let unread = false
  for (const key of [note.key, offerKey(note.key), note.goneKey, offerKey(note.goneKey)]) {
    const kept = await parts.keptAt(key, path)
    unread ||= kept === undefined
    if (kept?.some(each => sameDraft(each, draft)) !== true) continue
    if (note.draft !== null && note.loose && !await parts.offerOver(note, note.draft)) break
    if (key === note.key) note.apart = true
    if (answering(note)) return
    note.draft = draft
    note.draftFrom = key
    return parts.offer(note)
  }
  if (unread || note.loose) throw new NoteRefused('failed')
}
