import type { Box } from '../grid/index.ts'

// Where the note's text stands in its window. It keeps its place on the page while the window gains or loses room on a side, as
// long as it still fits inside, and is centred again by a resize of the app window, a divider's drag or another note

export class Reading {
  private left: number | null = null
  // The width the text reads at and the padding the editor keeps either side of it, px
  private width = 528
  private inset = 0
  private note = ''

  // The next draw centres the text
  recentre(): void {
    this.left = null
  }

  // The note on screen and how its text reads. False when nothing changed
  set(note: string, width: number, inset: number): boolean {
    if (!(width > 0) || (note === this.note && Math.abs(width - this.width) < 0.5 && Math.abs(inset - this.inset) < 0.5)) return false
    Object.assign(this, { note, width, inset })
    this.recentre()
    return true
  }

  // The text's left inside the note's window at box, centred while moving
  leftIn(box: Box | undefined, moving: boolean): number | null {
    if (box === undefined) return null
    const edge = box.x + this.inset
    const room = Math.max(0, box.width - 2 * this.inset)
    const width = Math.min(this.width, room)
    if (this.left === null || moving) this.left = edge + (room - width) / 2
    return Math.round(Math.min(Math.max(this.left, edge), edge + room - width) - edge)
  }
}
