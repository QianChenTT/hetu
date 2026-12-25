import type { Instance } from './bridge.ts'
import type { EditorViews } from './editor.ts'
import { openFailedText } from './note-bar.ts'
import type { NoteRefused } from './note-types.ts'
import type { Notes } from './notes.ts'
import type { Clicked } from './ui-port.ts'

type Place = Clicked['place']

export type OpenHost = {
  notes: Pick<Notes, 'open' | 'opened'>
  views: Pick<EditorViews, 'current' | 'instance' | 'show'>
  // The plugin whose node or frame the human opened the note from is told so
  humanOpened(instance: Instance, via: string): void
  // The note in main with focus in it
  showNote(id: string): void
  // A note is about to be shown in main
  noteOpened(): void
  // The layout places the notes again
  placeSoon(): void
  // Focus rests on the title when what held it went from main
  restFocus(): Promise<void>
  failed(path: string, text: string): void
}

export type OpenByPath = (path: string, via: string | null, reads?: (resolved: string) => Promise<boolean>, place?: () => Place | Promise<Place>) => Promise<void>

// Opens a note by its path and says what became of it on the page. via names the plugin whose node or frame the human
// opened it from, null for a plugin's own open, which isn't the human's. reads judges the path the luoshu resolved. place
// is asked once the note is read or couldn't be. focus shows the note in main with focus in it. stay shows it and leaves
// focus where it is, in the frame the human pressed in or on its way there, or on the title when what held it went from
// main. behind puts it beside the others for the layout to place, the current one staying current. It says nothing of a
// note that couldn't be opened
export function noteOpener(host: OpenHost): OpenByPath {
  const { notes, views } = host
  return async (path, via, reads, place = () => 'focus') => {
    try {
      const id = await notes.open(path, reads)
      const opened = views.instance(id)
      if (via !== null && opened !== undefined) host.humanOpened(opened, via)
      const at = await place()
      // Closed meanwhile, as the notes folder is being left
      if (!notes.opened.has(id)) return
      if (at === 'behind') {
        // With no note current nothing the human types can go astray, so it becomes current, still without focus
        if (views.current() === null) views.show(id, false)
        else host.placeSoon()
        return
      }
      if (at === 'focus') return host.showNote(id)
      host.noteOpened()
      views.show(id, false)
      await host.restFocus()
    } catch (err) {
      if (await place() === 'behind') return
      const { code, reason } = err as Partial<NoteRefused>
      host.failed(path, openFailedText(path, code ?? 'failed', reason))
    }
  }
}
