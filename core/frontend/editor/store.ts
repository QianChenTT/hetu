import type { NoteNotice } from './notes.ts'
import type { BannerLine, Notice } from './shell.ts'

// What the editor window's page knows and draws from: the current note, which the editors and the layout read and
// never keep, the one layer of the page's own that is open, a failed open, each note's notice and the banner. A
// snapshot is the same object until something changed and one handed out never changes, so it runs in tests and any
// page code can draw from it. The open notes stay the notes' own

// The page's own layers over the stage
export type Layer = 'menu' | 'raw'

export type EditorState = {
  // The instance of the note the human works in, null with none
  readonly current: string | null
  // That note's name as its tab says it
  readonly title: string | null
  // Why the last note the human opened couldn't be, in words, until they show a note or the current one changes
  readonly failed: string | null
  readonly layer: Layer | null
  // The newest notice about each open note
  readonly notices: ReadonlyMap<string, NoteNotice>
  readonly banner: { readonly lines: readonly BannerLine[], readonly notices: readonly Notice[] }
}

export function titleText(state: EditorState): string {
  return state.failed ?? state.title ?? 'No note open'
}

// The current note's notice
export function noticeOf(state: EditorState): NoteNotice | null {
  return state.current === null ? null : state.notices.get(state.current) ?? null
}

export class EditorStore {
  private state: EditorState = { current: null, title: null, failed: null, layer: null, notices: new Map(), banner: { lines: [], notices: [] } }
  private readonly nameOf: (instance: string) => string | null
  // One listener that throws is reported by the page and keeps no other from hearing
  private readonly changes = new EventTarget()

  // nameOf answers an open note's name as its tab says it, read again at every change
  constructor(nameOf: (instance: string) => string | null) {
    this.nameOf = nameOf
  }

  snapshot = (): EditorState => this.state

  // Answers how to leave
  subscribe = (listener: () => void): (() => void) => {
    this.changes.addEventListener('change', listener)
    return () => this.changes.removeEventListener('change', listener)
  }

  // Tells draw what pick answers each time it became something else
  watch<T>(pick: (state: EditorState) => T, draw: (picked: T) => void): void {
    let last = pick(this.state)
    this.subscribe(() => {
      const now = pick(this.state)
      if (now === last) return
      last = now
      draw(now)
    })
  }

  // The note the human works in from now on, the same one shown again included, which ends a failed open's word
  setCurrent(instance: string | null): void {
    this.update({ current: instance, failed: null })
  }

  // An open note's text, unsaved mark or path may have changed. The current one's ends a failed open's word
  noteChanged(instance: string): void {
    if (instance === this.state.current) this.update({ failed: null })
  }

  setFailed(text: string): void {
    this.update({ failed: text })
  }

  setLayer(layer: Layer | null): void {
    this.update({ layer })
  }

  // The layer opened in place of any other, or closed when it is the one open
  toggle(layer: Layer): void {
    this.setLayer(this.state.layer === layer ? null : layer)
  }

  setNotice(notice: NoteNotice): void {
    this.update({ notices: new Map(this.state.notices).set(notice.instance, notice) })
  }

  dropNotice(instance: string): void {
    if (!this.state.notices.has(instance)) return
    const notices = new Map(this.state.notices)
    notices.delete(instance)
    this.update({ notices })
  }

  setBanner(lines: readonly BannerLine[], notices: readonly Notice[]): void {
    this.update({ banner: { lines, notices } })
  }

  // The title is worked out with every change, so no snapshot names one note and holds another current
  private update(change: Partial<Omit<EditorState, 'title'>>): void {
    const current = change.current === undefined ? this.state.current : change.current
    const next: EditorState = { ...this.state, ...change, title: current === null ? null : this.nameOf(current) }
    if ((Object.keys(next) as (keyof EditorState)[]).every(key => next[key] === this.state[key])) return
    this.state = next
    this.changes.dispatchEvent(new Event('change'))
  }
}
