import type { DelaysLeft, DrawnWord } from '../../api/actions.ts'
import { FIRST_IN_LINE_MS, INPUT_DELAY_MS } from '../../api/trusted.ts'
import type { Later } from '../../api/ui-limits.ts'
import type { Press } from '../router/header.ts'

// How often main adds to what it counted of the trusted window being seen, and the most one add takes. Main stuck for
// longer than that saw nothing of it, so a stall adds this much at most
export const TICK_MS = 25
export const MOST_AT_ONCE_MS = 50

// How long main has really seen the trusted window show what its page said is painted, counted only while main was
// awake. Two counts: of the drawing, for the input delay, and of the request in it, for its second. A new showing (the
// window showed, gained focus, moved, was resized or loaded) starts the first again and holds the second, another draw
// or another request first in line starts both again. Neither runs before the page's word for this showing, and the
// second only while the window has focus. One count for every window the run opens, so a number never comes twice
export class SeenCount {
  private readonly clock: () => number
  private readonly later: Later
  private readonly tell: () => void
  private showing = 0
  private anew = 0
  // The page's number of its last draw, null before one and once a page loads, which counts its own from 1
  private draw: number | null = null
  // What the word that started the counts named, null while none did for this showing and draw
  private word: { readonly request: string | null } | null = null
  // The request first in line, kept while no window is open
  private request: string | null = null
  private focused = false
  private inputMs = 0
  private requestMs = 0
  private addedAt = 0
  private ticking: (() => void) | null = null
  private toldAt = Number.NEGATIVE_INFINITY
  private telling: (() => void) | null = null

  // tell says to the page that the showing is another
  constructor(options: { clock: () => number, later: Later, tell: () => void }) {
    this.clock = options.clock
    this.later = options.later
    this.tell = options.tell
  }

  newShowing(): void {
    this.add()
    this.showing++
    this.anew++
    this.inputMs = 0
    this.word = null
    this.run()
    this.tellSoon()
  }

  // A page loads: the last one's draws say nothing of its own
  loads(): void {
    this.draw = null
    this.newShowing()
  }

  gainedFocus(): void {
    this.add()
    this.focused = true
    this.newShowing()
  }

  lostFocus(): void {
    this.add()
    this.focused = false
    this.run()
  }

  // The window went, with its page
  closed(): void {
    this.focused = false
    this.draw = null
    this.word = null
    this.zero()
    this.run()
    this.telling?.()
    this.telling = null
  }

  first(request: string | null): void {
    this.add()
    this.request = request
    this.zero()
    this.run()
  }

  // One said again for the same showing and draw starts nothing anew, one for an older showing starts nothing
  drew({ showing, draw, request, painted }: DrawnWord): DelaysLeft {
    this.add()
    if (!painted || draw !== this.draw || (this.word !== null && this.word.request !== request)) {
      this.draw = draw
      this.word = null
      this.zero()
    }
    if (painted && showing === this.showing && this.word === null) this.word = { request }
    this.run()
    return {
      showing: this.showing,
      input: Math.ceil(Math.max(0, INPUT_DELAY_MS - this.inputMs)),
      confirm: Math.ceil(this.seesRequest() ? Math.max(0, FIRST_IN_LINE_MS - this.requestMs) : FIRST_IN_LINE_MS),
    }
  }

  // Adds the time since the last add. Called at each tick and as an input or a call is read, so the count is never a
  // tick behind
  add(): void {
    const now = this.clock()
    const ms = Math.min(now - this.addedAt, MOST_AT_ONCE_MS)
    this.addedAt = now
    if (this.word === null) return
    this.inputMs += ms
    if (this.focused && this.seesRequest()) this.requestMs += ms
  }

  // Another number once a showing, a draw or another request first in line started a count anew, so a press that went
  // down before is told from one after
  get since(): number {
    return this.anew
  }

  // What a key or button going down now is as a press: the request in view, how long it had been seen and the draw it was
  // seen in. null inside the input delay. Read once what went by was added
  press(): Press | null {
    if (this.word === null || this.draw === null || this.inputMs < INPUT_DELAY_MS) return null
    return this.seesRequest()
      ? { request: this.request, seenMs: this.requestMs, draw: this.draw }
      : { request: null, seenMs: 0, draw: this.draw }
  }

  private seesRequest(): boolean {
    return this.word !== null && this.word.request !== null && this.word.request === this.request
  }

  private zero(): void {
    this.anew++
    this.inputMs = 0
    this.requestMs = 0
  }

  // Ticks only while a count has time left, always from an add just made
  private run(): void {
    const counts = this.word !== null
      && (this.inputMs < INPUT_DELAY_MS || (this.focused && this.seesRequest() && this.requestMs < FIRST_IN_LINE_MS))
    if (!counts) {
      this.ticking?.()
      this.ticking = null
    } else this.ticking ??= this.later(() => this.tick(), TICK_MS)
  }

  private tick(): void {
    this.ticking = null
    this.add()
    this.run()
  }

  // At most once a tick, the last of many always told, since a drag moves the window many times in one
  private tellSoon(): void {
    if (this.telling !== null) return
    const wait = this.toldAt + TICK_MS - this.clock()
    if (wait <= 0) return this.tellNow()
    this.telling = this.later(() => this.tellNow(), wait)
  }

  private tellNow(): void {
    this.telling = null
    this.toldAt = this.clock()
    this.tell()
  }
}
