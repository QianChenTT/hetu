// A greyed control acts on nothing, held back here for every control of the page, so greying one needs no disabling,
// which drops the focus it has. A press that went down on a greyed control doesn't count either, let go late or not
export const HELD_EVENTS = ['pointerdown', 'mousedown', 'click', 'keydown', 'beforeinput'] as const
export type HeldEvent = typeof HELD_EVENTS[number]

export class Held {
  private downOnGrey = false

  // Whether the event is kept from the page. grey is whether the control it is on is greyed now. Tab still moves on
  holds(type: HeldEvent, grey: boolean, key?: string): boolean {
    if (type === 'pointerdown') {
      this.downOnGrey = grey
      return false
    }
    if (type === 'keydown') {
      this.downOnGrey = false
      return grey && key !== 'Tab'
    }
    if (type !== 'click') return grey
    const began = this.downOnGrey
    this.downOnGrey = false
    return grey || began
  }
}
