// When the page's controls may be pressed. None for INPUT_DELAY_MS after the window shows or gains focus. A new
// request's and a new staging's own only once FIRST_IN_LINE_MS passed since it was on the page, and neither a Confirm
// nor an Install once anything new came, which moves the other, so a click aimed at what was there before can't land.
// Main counts no press for an approving call that went down inside INPUT_DELAY_MS, nor for a Confirm before its request
// was seen for FIRST_IN_LINE_MS, and the page greys with the same two constants so no control looks live while main refuses it. What
// approves a change also waits for main's own count of the window being seen (drawn.ts)
import type { Later } from '../../api/ui-limits.ts'
import { type Heard, UNHEARD } from './drawn.ts'
import { Store } from './store.ts'

export type Kind = 'request' | 'staging'

// focus is whether the delay since the window showed or gained focus still runs. request and staging are the ones on
// the page past a delay of their own. confirms is whether the delay passed since the last new one of either, one gone
// since included. main is what main last answered of its own count, which holds only what approves a change: Cancel,
// Stop, Try again, Restart and Quit never wait for it
export type Armed = {
  readonly focus: boolean, readonly request: string | null, readonly staging: string | null, readonly confirms: boolean, readonly main: Heard
}

// The two delays: after the window shows or gains focus, and after something new is placed. The page reads them from
// the api, which main reads too
export type Delays = { readonly focusMs: number, readonly placedMs: number }

// A timer can fire a little before its time by the clock
const TIMER_SLACK_MS = 10

// A store the page draws from. What is armed is read in the draw, so one drawn for the first time is never armed in it
export class Arming extends Store<Armed> {
  private readonly clock: () => number
  private readonly delays: Delays
  private readonly later: Later
  // When the delay since the window showed or gained focus ends, the one main holds every input of the page to
  private focusAt: number
  // When the delay since the last new request or staging ends
  private confirmsAt = 0
  private readonly placed = new Map<Kind, { key: string, at: number }>()
  private callOff = () => {}

  constructor(clock: () => number, delays: Delays, later: Later) {
    super({ focus: true, request: null, staging: null, confirms: true, main: UNHEARD })
    this.clock = clock
    this.delays = delays
    this.later = later
    this.focusAt = clock() + delays.focusMs
    this.update()
  }

  // The window showed or gained focus
  focused(): void {
    this.focusAt = this.clock() + this.delays.focusMs
    this.update()
  }

  // Whether the delay since the window showed or gained focus still runs, inside which main counts a request the page
  // sends for nothing
  focusDelayRuns(): boolean {
    return this.clock() < this.focusAt
  }

  // What of one kind is on the page now, null for none. Something new waits the delay from here
  place(kind: Kind, key: string | null): void {
    if (key === (this.placed.get(kind)?.key ?? null)) return
    if (key === null) this.placed.delete(kind)
    else {
      this.confirmsAt = this.clock() + this.delays.placedMs
      this.placed.set(kind, { key, at: this.confirmsAt })
    }
    this.update()
  }

  answered(main: Heard): void {
    this.change({ ...this.snapshot(), main })
  }

  private update(): void {
    const now = this.clock()
    const past = (kind: Kind) => {
      const one = this.placed.get(kind)
      return one !== undefined && one.at <= now ? one.key : null
    }
    const next = { focus: this.focusAt > now, request: past('request'), staging: past('staging'), confirms: this.confirmsAt <= now, main: this.snapshot().main }
    const ends = [this.focusAt, this.confirmsAt, ...[...this.placed.values()].map(one => one.at)].filter(at => at > now)
    this.callOff()
    this.callOff = ends.length === 0 ? () => {} : this.later(() => this.update(), Math.min(...ends) - now + TIMER_SLACK_MS)
    const last = this.snapshot()
    if (next.focus !== last.focus || next.request !== last.request || next.staging !== last.staging || next.confirms !== last.confirms) this.change(next)
  }
}
