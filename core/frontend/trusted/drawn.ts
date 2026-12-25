// What the page tells main about its drawing and what main answers. Main counts both delays from the page's word that
// what it shows is painted, so nothing that approves a change goes live before main says nothing is left. The page says
// a new drawing at once as not painted yet, which ends the counts of the last one, and as painted two frames later. A
// showing main started anew it says again, and learns main's number of it from the answer
import type { DelaysLeft, DrawnWord } from '../../api/actions.ts'
import type { Later } from '../../api/ui-limits.ts'
import { Store } from './store.ts'

// Whether main said nothing is left, of the input delay alone and with the request's second, and what the window says
// while a Confirm waits: main kept busy, or silent for too long
export type Heard = { readonly input: boolean, readonly confirm: boolean, readonly says: 'busy' | 'silent' | null }
export const UNHEARD: Heard = Object.freeze({ input: false, confirm: false, says: null })

// How long main may take to answer before the window says it can't tell and the page says the word again
export const NO_ANSWER_MS = 2000
// The least between a word and the same one asked again
export const ASK_MS = 100
// How far main's count may fall behind the clock before the window says hetu is busy
const BEHIND_MS = 100

export type DrawnWays = {
  // Says a word to main. answered gets what is left, null for a word main refused
  say(word: DrawnWord, answered: (left: DelaysLeft | null) => void): void
  // Runs act once two frames went by, so what was placed before is painted, and answers how to call it off
  frames(act: () => void): () => void
  later: Later
  clock(): number
}

const nothing = () => {}

export class DrawnWords extends Store<Heard> {
  private readonly ways: DrawnWays
  // Main's number of the showing as last heard, 0 before the first answer, which no showing has
  private showing = 0
  private draw = 0
  private placed: { readonly key: string, readonly request: string | null } | null = null
  private focused: boolean
  // A word waiting for its frames, none for no word
  private painting: (() => void) | null = null
  // The newest word said as painted, whether its answer is out and whether main started anew since it was said
  private newest = 0
  private saidAt = 0
  private waiting = false
  private again = false
  private callOffAsk = nothing
  // Runs from the first word with no answer, then from each time it was said again
  private silence: (() => void) | null = null
  // When main's count should be over by its first answer to this drawing in this showing
  private due: number | null = null

  // focused is whether the page has focus now, since no event tells it of the focus it opened with or without
  constructor(ways: DrawnWays, focused: boolean) {
    super(UNHEARD)
    this.ways = ways
    this.focused = focused
  }

  // What the page drew. Another key is another drawing. request is the one whose Confirm is in it
  place(key: string, request: string | null): void {
    if (key === this.placed?.key) return
    this.placed = { key, request }
    this.draw++
    this.due = null
    this.waiting = false
    this.again = false
    this.newest++
    this.hush()
    this.grey(null)
    const { draw } = this
    this.ways.say(this.word(false), left => {
      if (left === null || draw !== this.draw || left.showing === this.showing) return
      this.showing = left.showing
      this.paint()
    })
    this.paint()
  }

  // Main counts anew or may: it said so, or it refused a press this page sent
  anew(): void {
    if (this.placed === null) return
    this.grey(this.snapshot().says)
    // One that waits for its frames is said soon anyway
    if (this.painting === null) this.speak()
  }

  gainedFocus(): void {
    this.focused = true
    this.anew()
  }

  // A press or a key came. In a window with focus that never told the page so, it stands in for the event, or Confirm
  // would stay grey with no line
  pressed(focus: boolean): void {
    if (focus && !this.focused) this.gainedFocus()
  }

  // Main holds the request's count now, so asking on would hear the same and nothing says it is busy
  lostFocus(): void {
    this.focused = false
    this.due = null
    this.callOffAsk()
    if (this.snapshot().says === 'busy') this.show({ ...this.snapshot(), says: null })
  }

  // The drawing went and no other takes its place
  stop(): void {
    this.placed = null
    this.newest++
    this.waiting = false
    this.painting?.()
    this.painting = null
    this.hush()
    this.grey(null)
  }

  private word(painted: boolean): DrawnWord {
    return { showing: this.showing, draw: this.draw, request: this.placed!.request, painted }
  }

  private paint(): void {
    this.painting?.()
    this.callOffAsk()
    this.painting = this.ways.frames(() => {
      this.painting = null
      this.speak()
    })
  }

  // One word on its way at a time. One asked for meanwhile follows the answer, which may have been given before main
  // started anew
  private speak(): void {
    this.callOffAsk()
    if (this.waiting) {
      this.again = true
      return
    }
    this.newest++
    this.waiting = true
    this.say()
  }

  // Says the newest word, the first time or again. The first answer to any of its times counts and no other
  private say(): void {
    const said = this.newest
    this.saidAt = this.ways.clock()
    this.silence ??= this.ways.later(() => this.silent(), NO_ANSWER_MS)
    this.ways.say(this.word(true), left => {
      if (said !== this.newest) return
      this.newest++
      this.heard(left)
    })
  }

  // The word or its answer may be lost, so it is said again, unless one that waits for its frames is said soon anyway.
  // Coming back with the focus says it too
  private silent(): void {
    this.silence = null
    // The next reason to say one does, though this one never came back. Its own late answer still counts
    this.waiting = false
    this.show({ input: false, confirm: false, says: 'silent' })
    if (this.focused && this.painting === null) this.say()
  }

  private heard(left: DelaysLeft | null): void {
    this.waiting = false
    const again = this.again
    this.again = false
    // Refused, which is no answer. Coming back with the focus says it again
    if (left === null) return this.focused ? this.ask(ASK_MS) : undefined
    this.hush()
    if (left.showing !== this.showing) {
      this.showing = left.showing
      this.due = null
      this.grey(null)
      return this.paint()
    }
    if (again) {
      this.grey(this.says(left))
      return this.speak()
    }
    const request = this.placed!.request !== null
    const input = left.input === 0
    this.show({ input, confirm: request && input && left.confirm === 0, says: this.says(left) })
    const open = [left.input, request ? left.confirm : 0].filter(ms => ms > 0)
    if (open.length > 0 && this.focused) this.ask(Math.max(Math.min(...open), ASK_MS - (this.ways.clock() - this.saidAt)))
  }

  // Main's count falls behind the clock while something keeps main from counting
  private says(left: DelaysLeft): Heard['says'] {
    const most = Math.max(left.input, this.placed!.request === null ? 0 : left.confirm)
    if (most === 0 || !this.focused) return null
    const over = this.ways.clock() + most
    this.due ??= over
    return over > this.due + BEHIND_MS ? 'busy' : null
  }

  private ask(ms: number): void {
    this.callOffAsk()
    this.callOffAsk = this.ways.later(() => this.speak(), ms)
  }

  private hush(): void {
    this.silence?.()
    this.silence = null
    this.callOffAsk()
  }

  private grey(says: Heard['says']): void {
    this.show({ input: false, confirm: false, says })
  }

  private show(next: Heard): void {
    const last = this.snapshot()
    if (next.input !== last.input || next.confirm !== last.confirm || next.says !== last.says) this.change(next)
  }
}
