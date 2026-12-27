import { MARKS_PER_SECOND, READ_CHARS_PER_SECOND } from '../../api/editor.ts'
import { Refusal } from './refusal.ts'

// What one plugin had the drawer do in a second, throttled past any of its budgets so no plugin keeps the editor page busy.
// A new second starts afresh

// The nodes one plugin's draws may have the drawer look at in a second, past which a draw answers throttled
export const NODES_PER_SECOND = 200_000
// The page's time one plugin's edits may take in a second, past which an edit answers throttled, as the gate limits its own
// time by filterMsPerSecond. Time and not a count, since one letter costs half a millisecond in most notes and 60 in a line
// of a million characters
export const EDIT_MS_PER_SECOND = 100

export class Spent {
  private readonly clock: () => number
  private start: number
  private marks = 0
  private chars = 0
  private nodes = 0
  private editMs = 0

  constructor(clock: () => number) {
    this.clock = clock
    this.start = clock()
  }

  // Charges for marks drawn and text read, throttled past either budget or once the nodes its draws looked at passed theirs
  take(marks: number, chars: number): void {
    const now = this.clock()
    if (now - this.start >= 1000) [this.start, this.marks, this.chars, this.nodes, this.editMs] = [now, 0, 0, 0, 0]
    const over = this.marks + marks > MARKS_PER_SECOND || this.chars + chars > READ_CHARS_PER_SECOND
    if (over || this.nodes > NODES_PER_SECOND) throw new Refusal('throttled')
    this.marks += marks
    this.chars += chars
  }

  // A draw is refused before it applies once the second's nodes are spent or its operations could spend the rest: each may
  // walk the whole tree. It is charged for what it looked at after
  mayDraw(nodes: number): void {
    this.take(0, 0)
    if (this.nodes + nodes > NODES_PER_SECOND) throw new Refusal('throttled')
  }

  drew(nodes: number): void {
    this.nodes += nodes
  }

  // Runs an edit, charged after for the time it took, a refused one's too. One that answers the human's key is never
  // refused for the time, as each key gives one
  edit<T>(answersKey: boolean, run: () => T): T {
    if (!answersKey) {
      this.take(0, 0)
      if (this.editMs >= EDIT_MS_PER_SECOND) throw new Refusal('throttled')
    }
    const began = this.clock()
    try {
      return run()
    } finally {
      this.editMs += this.clock() - began
    }
  }
}
