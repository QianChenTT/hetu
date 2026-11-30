// When the page's controls may be pressed. None for the input delay after the window shows or gains focus. A new
// request's and a new staging's own only once the delay passed since it was on the page, and neither a Confirm nor an
// Install once anything new came, which moves the other, so a click aimed at what was there before can't land. Main drops the input in its own delay anyway, this only shows it
import { Store } from './store.ts'

export type Kind = 'request' | 'staging'

// focus is whether the delay since the window showed or gained focus still runs. request and staging are the ones on
// the page past a delay of their own. confirms is whether the delay passed since the last new one of either, one gone
// since included
export type Armed = { readonly focus: boolean, readonly request: string | null, readonly staging: string | null, readonly confirms: boolean }

// Runs act after ms and answers how to call it off
export type Later = (act: () => void, ms: number) => () => void

// A timer can fire a little before its time by the clock
const TIMER_SLACK_MS = 10

// A store the page draws from. What is armed is read in the draw, so one drawn for the first time is never armed in it
export class Arming extends Store<Armed> {
  private readonly clock: () => number
  private readonly delay: number
  private readonly later: Later
  // When the delay since the window showed or gained focus ends, the one main holds every input of the page to
  private focusAt: number
  // When the delay since the last new request or staging ends
  private confirmsAt = 0
  private readonly placed = new Map<Kind, { key: string, at: number }>()
  private callOff = () => {}

  constructor(clock: () => number, delay: number, later: Later) {
    super({ focus: true, request: null, staging: null, confirms: true })
    this.clock = clock
    this.delay = delay
    this.later = later
    this.focusAt = clock() + delay
    this.update()
  }

  // The window showed or gained focus
  focused(): void {
    this.focusAt = this.clock() + this.delay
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
      this.confirmsAt = this.clock() + this.delay
      this.placed.set(kind, { key, at: this.confirmsAt })
    }
    this.update()
  }

  private update(): void {
    const now = this.clock()
    const past = (kind: Kind) => {
      const one = this.placed.get(kind)
      return one !== undefined && one.at <= now ? one.key : null
    }
    const next = { focus: this.focusAt > now, request: past('request'), staging: past('staging'), confirms: this.confirmsAt <= now }
    const ends = [this.focusAt, this.confirmsAt, ...[...this.placed.values()].map(one => one.at)].filter(at => at > now)
    this.callOff()
    this.callOff = ends.length === 0 ? () => {} : this.later(() => this.update(), Math.min(...ends) - now + TIMER_SLACK_MS)
    const last = this.snapshot()
    if (next.focus !== last.focus || next.request !== last.request || next.staging !== last.staging || next.confirms !== last.confirms) this.change(next)
  }
}
