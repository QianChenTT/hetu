import type { ChangeSet, Text } from '@codemirror/state'
import type { Mark } from '../../api/editor.ts'
import { mapThrough } from './versions.ts'

// When the marks plugins send are drawn. A call is charged for the marks it carries, but drawing it draws every mark its
// note holds, so small calls sent as fast as a port allows filled the page's whole time. Marks that come with no draw since
// the last frame are drawn at once and later ones wait for the next frame, the newest of each set. Nothing here is read by
// any rule: the keys, clicks and saves go by the marks drawn, which are those the human sees. An edit of a plugin's draws
// them all anew too, so its text changes at once and the marks are drawn on it by the next frame, or sooner when the human
// acts in the note. A frame comes before the page is painted, so nobody sees the marks late, and the edit's plugin isn't
// charged for drawing every plugin's marks (EP-19.68)

export type MarkSet = { owner: string, set: string, marks: Mark[] }

// How long marks wait for a frame that doesn't come, as in a window that is hidden or covered
const NO_FRAME_MS = 100

// Runs something at the next frame, or soon after with none
export type NextFrame = (run: () => void) => void
const nextFrame: NextFrame = run => {
  const now = () => {
    cancelAnimationFrame(frame)
    clearTimeout(timer)
    run()
  }
  const frame = requestAnimationFrame(now)
  const timer = setTimeout(now, NO_FRAME_MS)
}

export class MarkTurns<Note> {
  private readonly drawSets: (note: Note, sets: MarkSet[]) => void
  private readonly isDrawn: (note: Note, owner: string, set: string) => boolean
  private readonly nextFrame: NextFrame
  // The marks not drawn yet, by note, then owner and set
  private readonly waiting = new Map<Note, MarkSet[]>()
  // The notes with an edit since their marks were last drawn
  private readonly edited = new Set<Note>()
  // Whether something was drawn since the last frame or is left for the next
  private drew = false

  // drawSets draws the note's marks anew with the sets given, none for an edit alone. isDrawn says whether the note holds the
  // owner's set of that name among those drawn
  constructor(drawSets: (note: Note, sets: MarkSet[]) => void, isDrawn: (note: Note, owner: string, set: string) => boolean, next: NextFrame = nextFrame) {
    this.drawSets = drawSets
    this.isDrawn = isDrawn
    this.nextFrame = next
  }

  // Marks in place of the owner's set of that name, at the note's text as it is now. An empty set with none of its name
  // drawn has nothing to draw, so it doesn't wait: it costs its plugin nothing and a new name each time would pile up
  put(note: Note, given: MarkSet): void {
    const sets = this.waiting.get(note) ?? []
    const at = sets.findIndex(one => one.owner === given.owner && one.set === given.set)
    if (given.marks.length === 0 && !this.isDrawn(note, given.owner, given.set)) {
      if (at !== -1) sets.splice(at, 1)
      if (sets.length === 0) this.waiting.delete(note)
      return
    }
    if (at === -1) sets.push(given)
    else sets[at] = given
    this.waiting.set(note, sets)
    if (!this.drew) this.turn()
  }

  // The note's text changed under the marks waiting for it, as it does under those drawn
  changed(note: Note, changes: ChangeSet, was: Text): void {
    for (const one of this.waiting.get(note) ?? []) one.marks = mapThrough(one.marks, changes, was)
  }

  // A plugin is about to edit the note, which leaves its marks to be drawn by the next frame
  leaveDraw(note: Note): void {
    this.edited.add(note)
    if (this.drew) return
    this.drew = true
    this.nextFrame(() => this.turn())
  }

  // Draws the note's marks on the text as edited, before the human's key or click goes by them. Marks that wait go on waiting
  drawEdited(note: Note): void {
    if (this.edited.delete(note)) this.drawSets(note, [])
  }

  // The owner's marks on the note, or with no owner every plugin's, are not drawn any more
  drop(note: Note, owner?: string): void {
    if (owner === undefined) this.edited.delete(note)
    const left = owner === undefined ? [] : (this.waiting.get(note) ?? []).filter(one => one.owner !== owner)
    if (left.length === 0) this.waiting.delete(note)
    else this.waiting.set(note, left)
  }

  // Draws what waits for the note now
  draw(note: Note): void {
    const sets = this.waiting.get(note) ?? []
    this.waiting.delete(note)
    const edited = this.edited.delete(note)
    if (edited || sets.length > 0) this.drawSets(note, sets)
  }

  // Draws what waits for every note. The next turn is asked for even when a draw throws, and draws the notes left
  private turn(): void {
    this.drew = this.waiting.size + this.edited.size > 0
    if (!this.drew) return
    try {
      for (const note of new Set([...this.waiting.keys(), ...this.edited])) this.draw(note)
    } finally {
      this.nextFrame(() => this.turn())
    }
  }
}
