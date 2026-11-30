// A greyed control acts on nothing, held back here for every control of the page, so greying one needs no disabling,
// which drops the focus it has. A press that went down on a greyed control doesn't count either, let go late or not. Nor
// does one that starts right after the page scrolled the window itself, so the second click of a double click never
// lands on what came under it
export const HELD_EVENTS = ['pointerdown', 'mousedown', 'click', 'keydown', 'beforeinput'] as const
export type HeldEvent = typeof HELD_EVENTS[number]

// A double click's presses come closer than this
export const AFTER_SCROLL_MS = 500

// What is read of the event, its time being the page's clock's
type Press = { readonly type: string, readonly timeStamp: number, readonly key?: string, readonly repeat?: boolean }

export class Held {
  private pointerHeld = false
  private keyHeld = false
  private scrolledAt = -Infinity

  // The page scrolled the window itself
  scrolled(at: number): void {
    this.scrolledAt = at
  }

  // Whether the event is kept from the page. grey is whether the control it is on is greyed now and typing whether it is
  // in a field, where Enter and Space press nothing. Tab still moves on
  holds(event: Press, grey: boolean, typing: boolean): boolean {
    const holding = grey || event.timeStamp < this.scrolledAt + AFTER_SCROLL_MS
    const { type, key } = event
    if (type === 'pointerdown') {
      this.pointerHeld = holding
      return false
    }
    if (type === 'mousedown') return grey || this.pointerHeld
    if (type === 'keydown') {
      this.pointerHeld = false
      const presses = !typing && (key === 'Enter' || key === ' ')
      if (event.repeat !== true) this.keyHeld = presses && holding
      return key !== 'Tab' && (grey || this.keyHeld)
    }
    if (type !== 'click') return grey
    const began = this.pointerHeld
    this.pointerHeld = false
    return grey || began
  }
}
