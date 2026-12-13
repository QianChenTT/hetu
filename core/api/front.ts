import { type Front, FRONT_MS } from './editor.ts'
import type { Later } from './ui-limits.ts'

export type FrontNote = Front['note']

const same = (one: FrontNote, other: FrontNote): boolean =>
  one === other || (one !== null && other !== null && one.instance === other.instance && one.path === other.path)

// A copy of instance and path alone, taken when the teller is handed a note, so nothing else the caller's object holds
// crosses the port and a change to that object after the hand-off is never told (D-899)
const copy = (note: FrontNote): FrontNote => note === null ? null : { instance: note.instance, path: note.path }

// What one connection is told of the note in front, for the page's Drawer and the SDK's fake drawer alike so the two
// can't drift. Nothing is told until the plugin asks with editor.follow and nothing after a stop. A note the same as
// the last told by instance and path is not told again. The first change after a quiet FRONT_MS goes at once and changes
// inside it fold into one told at its end, the latest. An answer inside FRONT_MS of the last word is that word. The
// caller passes only what the plugin may know, null for a note it doesn't read (D-899)
export class FrontTeller {
  private readonly tell: (word: Front) => void
  private readonly clock: () => number
  private readonly later: Later
  private seq = 0
  // The last note told and when, the answers to editor.follow and a stop included
  private last: FrontNote = null
  private lastAt = -Infinity
  private held: { note: FrontNote, cancel: () => void } | null = null
  private following = false
  private ended = false

  constructor(tell: (word: Front) => void, clock: () => number, later: Later) {
    this.tell = tell
    this.clock = clock
    this.later = later
  }

  // The front as this connection may know it now. Latest wins: a note held for the window's end is replaced. Nothing
  // while the plugin doesn't follow
  offer(note: FrontNote): void {
    if (this.ended || !this.following) return
    this.hold(copy(note))
  }

  // The answer to editor.follow { on: true }, from then on the plugin follows. Inside FRONT_MS of the last word it is
  // that word on its seq and the front now waits for the window's end as an offer does, so asking again and again
  // learns nothing sooner than the events. Past it, the front now on the next seq, in place of a held word, counting as
  // a word for FRONT_MS. Null once the port ended
  answer(note: FrontNote): Front | null {
    if (this.ended) return null
    this.following = true
    if (this.clock() - this.lastAt < FRONT_MS) {
      const word = { seq: this.seq, note: copy(this.last) }
      this.hold(copy(note))
      return word
    }
    this.drop()
    return this.stamp(copy(note))
  }

  // The answer to editor.follow { on: false }: null on the next seq at once, a held word dropped and nothing told until
  // the next answer. seq goes on counting, so a word from before the stop is older than all after it. Null once the
  // port ended
  stop(): Front | null {
    if (this.ended) return null
    this.following = false
    this.drop()
    return this.stamp(null)
  }

  // The instance closed. A held note naming it becomes null. When the last note told names it, what is held goes at
  // once, else null, so no front names an instance after its editor.closed, which the caller tells next. One word past
  // FRONT_MS for each close at most
  closed(instance: string): void {
    if (this.ended || !this.following) return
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

  // Sends a copied note at once when FRONT_MS passed since the last word, else holds it for the window's end
  private hold(note: FrontNote): void {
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

  private drop(): void {
    this.held?.cancel()
    this.held = null
  }

  private send(note: FrontNote): void {
    this.tell(this.stamp(note))
  }

  // Takes a note already copied. The word told is another copy, so nothing the caller does to it changes last
  private stamp(note: FrontNote): Front {
    this.last = note
    this.lastAt = this.clock()
    return { seq: ++this.seq, note: copy(note) }
  }
}
