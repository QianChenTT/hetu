import type { OpenNote } from './note-types.ts'

// How the open notes are saved as hetu quits, kept apart from the notes' own reads and saves

export type QuitParts = {
  // Every unsaved text as a draft
  keepAll(): Promise<void>
  keep(note: OpenNote): Promise<boolean>
  // The save under way, and what else is under way on the tab
  saving(note: OpenNote): Promise<unknown> | undefined
  underWay(note: OpenNote): Promise<unknown> | undefined
  send(note: OpenNote): Promise<{ ok: boolean }>
  dropSaved(note: OpenNote): Promise<void>
  unlist(paths: readonly string[]): Promise<void>
}

// What a quit does: keepAll, each note saved as soon as its own draft is kept. No draft is deleted before every one is
// kept, so none waits on another note's, and the list lets go of the paths saved in one write. Whatever the end cuts
// off is still a draft, which the next start offers or finds to be the note's own text. It ends once every note's save
// and every draft settled, so one that fails cuts no other short, and then rejects with the first failure
export async function saveAll(opened: readonly OpenNote[], parts: QuitParts): Promise<void> {
  const dirty = opened.filter(note => note.dirty)
  const kept = parts.keepAll()
  // Its failure is read below once every save settled, so it is no unhandled rejection while they run
  kept.catch(() => {})
  const saved = await Promise.allSettled(dirty.map(async note => {
    const { path } = note
    await parts.underWay(note)
    if (!await saveKept(note, parts) || note.path !== path) return []
    await kept
    await parts.dropSaved(note)
    return [path]
  }))
  await Promise.allSettled([kept])
  await parts.unlist(saved.flatMap(one => (one.status === 'fulfilled' ? one.value : [])))
  const failed = saved.find(one => one.status === 'rejected')
  if (failed !== undefined) throw failed.reason
}

// The note's text saved, what is typed meanwhile after it, each once its draft is on disk or was refused. A text holding
// a plugin's edits is never sent, only the human's own save sends one, and nothing is told. True once none is left
async function saveKept(note: OpenNote, parts: QuitParts): Promise<boolean> {
  let landed = false
  let refused = false
  while (note.dirty && !note.gone && note.edits.size === 0) {
    if (note.saving !== null) await parts.saving(note)
    else if (note.kept !== note.changes && !refused) refused = !await parts.keep(note)
    else {
      landed = (await parts.send(note)).ok
      refused = false
      if (!landed) break
    }
  }
  if (note.dirty && note.kept !== note.changes) await parts.keep(note)
  return landed && !note.dirty
}
