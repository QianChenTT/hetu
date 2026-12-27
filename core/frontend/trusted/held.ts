// A greyed control acts on nothing, held back here for every control of the page, so greying one needs no disabling,
// which drops the focus it has. A press the page gets on a greyed control doesn't count either, let go late or
// not. One made on it while main was stuck comes to the page only after, when the control may be live, and then counts
export const HELD_EVENTS = ['pointerdown', 'mousedown', 'click', 'keydown', 'beforeinput'] as const
export type HeldEvent = typeof HELD_EVENTS[number]

// What is read of the event
type Press = { readonly type: string, readonly key?: string, readonly repeat?: boolean }

export class Held {
  private pointerHeld = false
  private keyHeld = false

  // Whether the event is kept from the page. grey is whether the control it is on is greyed now and typing whether it is
  // in a field, where Enter and Space press nothing. Tab still moves on
  holds(event: Press, grey: boolean, typing: boolean): boolean {
    const { type, key } = event
    if (type === 'pointerdown') {
      this.pointerHeld = grey
      return false
    }
    if (type === 'mousedown') return grey || this.pointerHeld
    if (type === 'keydown') {
      this.pointerHeld = false
      const presses = !typing && (key === 'Enter' || key === ' ')
      if (event.repeat !== true) this.keyHeld = presses && grey
      return key !== 'Tab' && (grey || this.keyHeld)
    }
    if (type !== 'click') return grey
    const began = this.pointerHeld
    this.pointerHeld = false
    return grey || began
  }
}
