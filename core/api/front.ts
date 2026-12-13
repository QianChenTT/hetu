import { type Front, FRONT_MS } from './editor.ts'
import type { Later } from './ui-limits.ts'

type Note = Front['note']

const same = (one: Note, other: Note): boolean =>
  one === other || (one !== null && other !== null && one.instance === other.instance && one.path === other.path)

// What one connection is told of the note in front, for the page's Drawer and the SDK's fake drawer alike so the two
// can't drift. A note the same as the last told by instance and path is not told again. The first change after a quiet
// FRONT_MS goes at once and changes inside it fold into one told at its end, the latest. The caller passes only what
// the plugin may know, null for a note it doesn't read (D-899)
export class FrontTeller {
  private readonly tell: (word: Front) => void
  private readonly clock: () => number
  private readonly later: Later
  private seq = 0
  // The last note told and when, the answer to editor.follow included
  private last: Note = null
  private lastAt = -Infinity
  private held: { note: Note, cancel: () => void } | null = null
  private ended = false

  constructor(tell: (word: Front) => void, clock: () => number, later: Later) {
    this.tell = tell
    this.clock = clock
    this.later = later
  }

  // The front as this connection may know it now. Latest wins: a note held for the window's end is replaced
  want(note: Note): void {
    if (this.ended) return
    if (this.held !== null) {
      this.held.note = note
      return
    }
    if (same(note, this.last)) return
    const wait = this.lastAt + FRONT_MS - this.clock()
    if (wait <= 0) {
      this.send(note)
      return
    }
    const held = { note, cancel: () => {} }
    this.held = held
    held.cancel = this.later(() => {
      if (this.held !== held) return
      this.held = null
      if (!same(held.note, this.last)) this.send(held.note)
    }, wait)
  }

  // The answer to editor.follow, the front now on the next seq, null for a stop. It takes the place of a held word and
  // counts as one for FRONT_MS. Null once the port ended
  answer(note: Note): Front | null {
    if (this.ended) return null
    this.drop()
    return this.stamp(note)
  }

  // The instance closed. A held note naming it becomes null. When the last note told names it, what is held goes at
  // once, else null, so no front names an instance after its editor.closed, which the caller tells next
  closed(instance: string): void {
    if (this.ended) return
    if (this.held?.note?.instance === instance) this.held.note = null
    if (this.last?.instance !== instance) return
    const note = this.held?.note ?? null
    this.drop()
    this.send(note)
  }

  // The port ended: the held note and its timer go and nothing is told after
  end(): void {
    this.ended = true
    this.drop()
  }

  private drop(): void {
    this.held?.cancel()
    this.held = null
  }

  private send(note: Note): void {
    this.tell(this.stamp(note))
  }

  // A copy of instance and path alone, so nothing else the caller's object holds crosses the port
  private stamp(note: Note): Front {
    this.last = note === null ? null : { instance: note.instance, path: note.path }
    this.lastAt = this.clock()
    return { seq: ++this.seq, note: this.last === null ? null : { ...this.last } }
  }
}
