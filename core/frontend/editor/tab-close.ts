import type { Pressed } from '../../api/keys.ts'
import type { Drawer } from './bridge.ts'
import type { EditorViews } from './editor.ts'
import { takesBack } from './note-close.ts'
import type { OpenNote } from './note-types.ts'
import type { Notes } from './notes.ts'
import type { EditorStore } from './store.ts'
import { shownName } from './tab-name.ts'

// Closing a note's tab: what the page does as the notes let it go, what the row says after and the way back

// How long the row says where a closed tab's text went
export const CLOSED_SAYS_MS = 8000

export type TabCloseParts = {
  mac: boolean
  notes: Pick<Notes, 'opened' | 'close' | 'openClosed'>
  views: Pick<EditorViews, 'ids' | 'current' | 'destroy'>
  drawer: Pick<Drawer, 'closed'>
  store: EditorStore
  // The note as its tab's click shows it, focus left where it is with false
  show(id: string, focus: boolean): void
  tabHasFocus(id: string): boolean
  // Focus to the page's own place
  toNote(): void
  // Restore pressed on the note
  restore(id: string): void
  // Says why the note couldn't be opened
  failed(path: string, err: unknown): void
}

// Mod+W with no Shift and no Alt. The letter typed counts, and the physical key only on a layout that types no Latin
// letter there: on a French one that key types Z, which is Undo
export function closesTab(event: Pressed & { code: string }, mac: boolean): boolean {
  if (!(mac ? event.metaKey : event.ctrlKey) || event.altKey || event.shiftKey) return false
  return /^[a-z]$/i.test(event.key) ? event.key.toLowerCase() === 'w' : event.code === 'KeyW'
}

export class TabClose {
  private readonly parts: TabCloseParts
  private readonly closing = new Map<string, Promise<void>>()
  // The tab the row speaks of
  private last: OpenNote | null = null
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(parts: TabCloseParts) {
    this.parts = parts
  }

  // The page's own key for the current note's tab, taken with no note open too, so it never means the window. A held key
  // closes one tab and not the next. With focus in a frame it stays the frame's
  key(event: Pressed & Pick<KeyboardEvent, 'code' | 'isTrusted' | 'repeat' | 'preventDefault' | 'stopPropagation'>): void {
    if (!event.isTrusted || !closesTab(event, this.parts.mac)) return
    event.preventDefault()
    event.stopPropagation()
    const current = this.parts.views.current()
    if (!event.repeat && current !== null) void this.close(current)
  }

  // One close at a time of a tab, a second one while it waits is the same
  close(id: string): Promise<void> {
    const under = this.closing.get(id)
    if (under !== undefined) return under
    const closing = this.closeOnce(id).finally(() => this.closing.delete(id))
    this.closing.set(id, closing)
    return closing
  }

  private async closeOnce(id: string): Promise<void> {
    const { notes, views, store, show, toNote } = this.parts
    const before = views.current()
    const went = await notes.close(id, note => {
      this.go(id)
      if (note.dirty) this.say(note)
    })
    if (!went) {
      // Its notice says why, which only the note on screen shows
      if (notes.opened.has(id) && views.current() === before && before !== id) show(id, true)
      return
    }
    store.dropNotice(id)
    // Its name goes with it
    store.noteChanged(id)
    if (views.current() === null) toNote()
  }

  // The note to its right shows first, else the one to its left, so what is in front changes once and never to none in
  // between. The view goes next and the drawer is told last, once the instance is no longer among the open ones. Each is
  // done whatever the one before threw, so no tab is left half closed
  private go(id: string): void {
    const { views, drawer, show, tabHasFocus } = this.parts
    const ids = views.ids()
    const at = ids.indexOf(id)
    const next = ids[at + 1] ?? ids[at - 1]
    try {
      if (views.current() === id && next !== undefined) show(next, !tabHasFocus(id))
    } finally {
      try {
        views.destroy(id)
      } finally {
        drawer.closed(id)
      }
    }
  }

  private say(note: OpenNote): void {
    clearTimeout(this.timer)
    this.last = note
    this.parts.store.setClosed({ path: note.path, name: shownName(note.path) })
    this.timer = setTimeout(() => this.parts.store.setClosed(null), CLOSED_SAYS_MS)
  }

  // The note the row speaks of, with the text its tab closed with back in it when nothing changed since, else offered
  async reopen(): Promise<void> {
    const { last } = this
    const { notes, store, show, restore, failed } = this.parts
    if (last === null || store.snapshot().closed === null) return
    try {
      const id = await notes.openClosed(last)
      store.setClosed(null)
      show(id, true)
      if (takesBack(notes.opened.get(id), last)) restore(id)
    } catch (err) {
      failed(last.path, err)
    }
  }
}
