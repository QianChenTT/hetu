import type { MenuData } from './menu.tsx'
import type { NoteNotice } from './note-types.ts'
import type { RawView } from './raw.ts'
import type { BannerLine, Notice } from './shell.ts'
import { type TabLabel, type TabName, tabLabels } from './tab-name.ts'

// What the editor window's page knows and draws from: the current note, which the editors and the layout read and
// never keep, the one layer of the page's own that is open, a failed open, each note's notice and the banner. A
// snapshot is the same object until something changed and one handed out never changes, so it runs in tests and any
// page code can draw from it. The open notes stay the notes' own

// The page's own layers over the stage
export type Layer = 'menu' | 'raw'

export type EditorState = {
  // The instance of the note the human works in, null with none
  readonly current: string | null
  // What each open note's tab says of it and, for the current note, the title
  readonly labels: ReadonlyMap<string, TabLabel>
  // Why the last note the human opened couldn't be, in words, until they show a note, type in the current one or an open
  // note is at its path
  readonly failed: { readonly path: string, readonly text: string } | null
  readonly layer: Layer | null
  // What each shows, as of when it was last open
  readonly menu: MenuData | null
  readonly raw: RawView
  // A tab that closed a moment ago with its text kept as a draft, which the row says and offers to open again
  readonly closed: { readonly path: string, readonly name: string } | null
  // The newest notice about each open note
  readonly notices: ReadonlyMap<string, NoteNotice>
  readonly banner: { readonly lines: readonly BannerLine[], readonly notices: readonly Notice[] }
}

export function titleText(state: EditorState): string {
  if (state.failed !== null) return state.failed.text
  const label = state.current === null ? undefined : state.labels.get(state.current)
  if (label === undefined) return 'No note open'
  const { path, unsaved } = label
  return `${path}${unsaved ? ' (unsaved)' : ''}`
}

// The current note's notice
export function noticeOf(state: EditorState): NoteNotice | null {
  return state.current === null ? null : state.notices.get(state.current) ?? null
}

export class EditorStore {
  private state: EditorState = {
    current: null, labels: new Map(), failed: null, layer: null, menu: null,
    raw: { box: { left: 0, top: 0, width: 0, height: 0 }, title: '', text: '', recent: [], pick: null },
    closed: null, notices: new Map(), banner: { lines: [], notices: [] },
  }
  private readonly nameOf: (instance: string) => TabName | null
  // One listener that throws is reported by the page and keeps no other from hearing
  private readonly changes = new EventTarget()

  // nameOf answers an open note's name, read again at every change
  constructor(nameOf: (instance: string) => TabName | null) {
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

  // A note opened, or an open one's text, unsaved mark or path may have changed
  noteChanged(instance: string): void {
    this.update({}, instance)
  }

  // The human changed a note's text, which ends a failed open's word when it is the current one
  typed(instance: string): void {
    this.update(instance === this.state.current ? { failed: null } : {}, instance)
  }

  // A note opened at this path or moved to it, which ends a failed open's word of the path and a closed tab's
  noteAt(instance: string, path: string): void {
    this.update({ ...path === this.state.failed?.path ? { failed: null } : {}, ...path === this.state.closed?.path ? { closed: null } : {} }, instance)
  }

  setFailed(path: string, text: string): void {
    this.update({ failed: { path, text } })
  }

  setClosed(closed: EditorState['closed']): void {
    this.update({ closed })
  }

  setLayer(layer: Layer | null): void {
    this.update({ layer })
  }

  // The layer opened in place of any other, or closed when it is the one open
  toggle(layer: Layer): void {
    this.setLayer(this.state.layer === layer ? null : layer)
  }

  // Closed when it is the one open
  closeLayer(layer: Layer): void {
    if (this.state.layer === layer) this.setLayer(null)
  }

  setMenu(menu: MenuData): void {
    this.update({ menu })
  }

  // Told only when a part of it is another
  setRaw(change: Partial<RawView>): void {
    const held = this.state.raw
    if ((Object.keys(change) as (keyof RawView)[]).some(key => change[key] !== held[key])) this.update({ raw: { ...held, ...change } })
  }

  // With over, only in place of that one, so one answered or followed by a newer one never comes back. False when it wasn't.
  // One about the current note takes the row from a closed tab's word
  setNotice(notice: NoteNotice, over?: NoteNotice): boolean {
    if (over !== undefined && this.state.notices.get(notice.instance) !== over) return false
    this.update({ notices: new Map(this.state.notices).set(notice.instance, notice), ...notice.instance === this.state.current ? { closed: null } : {} })
    return true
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

  // The names are read with every change, so no snapshot holds a current note by a name it left. changed is a note that
  // may have none in them yet
  private update(change: Partial<Omit<EditorState, 'labels'>>, changed: string | null = null): void {
    const current = change.current === undefined ? this.state.current : change.current
    const next: EditorState = { ...this.state, ...change, labels: this.labelsWith(current, changed) }
    if ((Object.keys(next) as (keyof EditorState)[]).every(key => next[key] === this.state[key])) return
    this.state = next
    this.changes.dispatchEvent(new Event('change'))
  }

  // The same map until a name in it changed. Only then are the labels worked out again
  private labelsWith(...added: (string | null)[]): ReadonlyMap<string, TabLabel> {
    const held = this.state.labels
    const names = new Map<string, TabName>()
    let same = true
    for (const instance of new Set([...held.keys(), ...added])) {
      const name = instance === null ? null : this.nameOf(instance)
      if (instance === null || name === null) continue
      names.set(instance, name)
      const was = held.get(instance)
      same &&= was?.path === name.path && was.unsaved === name.unsaved && was.gone === name.gone
    }
    return same && names.size === held.size ? held : tabLabels(names)
  }
}
