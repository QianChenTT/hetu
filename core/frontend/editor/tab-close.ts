import { type Pressed, pressedLetter } from '../../api/keys.ts'
import type { Drawer } from './bridge.ts'
import type { EditorViews } from './editor.ts'
import { takesBack } from './note-close.ts'
import type { OpenNote } from './note-types.ts'
import type { Notes } from './notes.ts'
import type { EditorStore } from './store.ts'
import { fileOf } from './tab-name.ts'

// Closing a note's tab: what the page does as the notes let it go, what the row says after and the way back

// How long the row says where a closed tab's text went
export const CLOSED_SAYS_MS = 8000

export type TabCloseParts = {
  mac: boolean
  notes: Pick<Notes, 'opened' | 'close' | 'openClosed' | 'wanted'>
  views: Pick<EditorViews, 'ids' | 'current' | 'destroy'>
  drawer: Pick<Drawer, 'closed'>
  store: EditorStore
  // The note as its tab's click shows it, focus left where it is with false
  show(id: string, focus: boolean): void
  // Where focus is: on the note's tab, in the note or on nothing of the human's, or somewhere they put it
  focusAt(id: string): 'tab' | 'note' | 'elsewhere'
  // The view in front in main, over the current note, null with none
  viewInMain(): string | null
  // Main shows the current note, or that there is none, in place of any view
  uncover(): void
  // How many times the human acted
  acts(): number
  // Whether a press in a frame may still bring focus into it
  pressing(): boolean
  // Focus to the note in front once no press in a frame can still bring it elsewhere, when nothing holds it by then
  restLater(): void
  // Runs a move of focus as the page's own, which counts as nothing the human did
  own(move: () => void): void
  // Keeps a key still held from what gets focus next
  heldKey(): void
  // Focus to the page's own place
  toNote(): void
  // Restore pressed on the note
  restore(id: string): void
  // Says why the note couldn't be opened
  failed(path: string, err: unknown): void
}

// Mod+W with no other modifier, the letter read as the core keys read theirs. Off macOS a Hebrew layout types an
// apostrophe on that key, so it closes too. The cost is Ctrl+' on a layout with Latin letters that types it there, as
// French Dvorak on Linux, where a close loses nothing typed
export function closesTab(event: Pressed & { code: string }, mac: boolean): boolean {
  const { ctrlKey, metaKey, altKey, shiftKey } = event
  if (!(mac ? metaKey : ctrlKey) || (mac ? ctrlKey : metaKey) || altKey || shiftKey) return false
  return pressedLetter(event, 'w', 'KeyW', mac ? [] : ["'"])
}

export class TabClose {
  private readonly parts: TabCloseParts
  private readonly closing = new Map<string, Promise<void>>()
  // The tab the row speaks of
  private last: OpenNote | null = null
  // The ones opening again
  private readonly reopening = new Set<OpenNote>()
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(parts: TabCloseParts) {
    this.parts = parts
  }

  // The page's own key for the current note's tab, taken with no note open too, so it never means the window. A held key
  // closes one tab, not the next, and types nothing into the note shown after, its Mod let go of or not. With focus in a
  // frame it stays the frame's
  key(event: Pressed & Pick<KeyboardEvent, 'code' | 'isTrusted' | 'repeat' | 'preventDefault' | 'stopPropagation'>): void {
    if (!event.isTrusted || !closesTab(event, this.parts.mac)) return
    event.preventDefault()
    event.stopPropagation()
    if (event.repeat) return
    this.parts.heldKey()
    const current = this.parts.views.current()
    if (current !== null) void this.close(current)
  }

  // One close at a time of a tab, a second one while it waits is the same, asked again
  close(id: string): Promise<void> {
    const under = this.closing.get(id)
    if (under !== undefined) {
      this.parts.notes.wanted(id, false)
      return under
    }
    const closing = this.closeOnce(id).finally(() => this.closing.delete(id))
    this.closing.set(id, closing)
    return closing
  }

  // A close can wait for a save or a draft. Where the human went on meanwhile, their focus stays, and so does a view they
  // brought in front since, such as one a shortcut opened, with what they type in it. A close gives no focus while a press
  // in a frame is on its way, which the frame takes. A press that brought none leaves the note in front focus after
  private async closeOnce(id: string): Promise<void> {
    const { notes, views, store, show, toNote, viewInMain, focusAt, acts, own } = this.parts
    let waits = false
    const pressing = () => (waits = this.parts.pressing() || waits)
    const before = { current: views.current(), acts: acts(), view: viewInMain() }
    const covered = () => {
      const view = viewInMain()
      return view !== null && view !== before.view
    }
    const left = () => covered() || (focusAt(id) === 'elsewhere' && acts() !== before.acts)
    let wentOn = false
    const went = await notes.close(id, note => {
      wentOn = left()
      this.go(id, covered(), !wentOn && !pressing() && focusAt(id) !== 'tab')
      if (note.dirty) this.say(note)
    })
    if (!went) {
      // Its notice says why, which only the note on screen shows and a closed tab's word would hide
      if (!notes.opened.has(id)) return
      const notice = store.snapshot().notices.get(id)
      if (notice?.kind === 'refused' || (notice !== undefined && 'unkept' in notice)) store.setClosed(null)
      if (views.current() === before.current && before.current !== id) own(() => show(id, !left() && !pressing()))
      if (waits) this.parts.restLater()
      return
    }
    store.dropNotice(id)
    // Its name goes with it
    store.noteChanged(id)
    if (views.current() === null && !wentOn && !pressing()) own(toNote)
    if (waits) this.parts.restLater()
  }

  // The note to its right shows first, else the one to its left, so what is in front changes once and never to none in
  // between. Behind a view that covers it, it only becomes the current one. The view goes next and the drawer is told
  // last, once the instance is no longer among the open ones. Each is done whatever the one before threw, so no tab is
  // left half closed
  private go(id: string, covered: boolean, focus: boolean): void {
    const { views, drawer, store, show, uncover, own } = this.parts
    const ids = views.ids()
    const at = ids.indexOf(id)
    const next = ids[at + 1] ?? ids[at - 1]
    try {
      if (views.current() === id) {
        if (next === undefined) {
          if (!covered) own(uncover)
        } else if (covered) store.setCurrent(next)
        else own(() => show(next, focus))
      }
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
    this.parts.store.setClosed({ path: note.path, name: fileOf(note.path) })
    this.timer = setTimeout(() => this.parts.store.setClosed(null), CLOSED_SAYS_MS)
  }

  // The note the row speaks of, with the text its tab closed with back in it when nothing changed since, else offered.
  // Pressed again while it opens, nothing more. The row may speak of another tab once it opened
  async reopen(): Promise<void> {
    const { last, reopening } = this
    const { notes, store, show, restore, failed } = this.parts
    if (last === null || store.snapshot().closed === null || reopening.has(last)) return
    reopening.add(last)
    try {
      const id = await notes.openClosed(last)
      if (this.last === last) store.setClosed(null)
      show(id, true)
      if (takesBack(notes.opened.get(id), last)) restore(id)
    } catch (err) {
      // The tab made for it, when one was, ended the row
      if (this.last === last) this.say(last)
      failed(last.path, err)
    } finally {
      reopening.delete(last)
    }
  }
}
