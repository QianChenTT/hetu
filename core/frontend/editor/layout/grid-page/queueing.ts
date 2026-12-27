import { keepHeldKey } from '../../acts.ts'
import type { WindowFocus } from './focus.ts'
import { PageUnder } from './page-under.ts'

// The page under the open queue. Focus goes to the first card, and as the queue closes to where the act that closed it wants it,
// to its control as a card is dragged out of it, else back to where it was

type Parts = {
  focus: WindowFocus
  lights: HTMLElement
  // Whether an act says where focus goes, which the focus rests as everything is laid
  wanted(): boolean
  // Whether a card left the queue in the person's hand
  carries(): boolean
}

export class Queueing {
  private readonly parts: Parts
  private readonly under: PageUnder

  constructor(parts: Parts) {
    this.parts = parts
    this.under = new PageUnder(parts.lights, { mark: 'gridQueueing', item: 'gridQueued' })
  }

  takesFocus(): boolean {
    return this.under.takesFocus()
  }

  // As it is drawn, each time. A card focus was on may be gone since
  drawn(open: boolean): void {
    const { under } = this
    if (open === under.open) return under.keep()
    const { focus, wanted, carries } = this.parts
    // Focus first, as what turns inert loses it to nothing
    if (open) {
      focus.leave()
      under.first(null)
    }
    under.stand(open)
    // The key that opened it presses no card and the one that pressed a card types nothing
    keepHeldKey()
    if (open) return
    const active = document.activeElement
    const own = under.hasFocus()
    if (own && !wanted() && !carries()) return focus.back()
    focus.forget()
    // Its control has focus while a window from it is dragged, so the page hears the keys that call the drag off
    if (own && carries()) return focus.toOwn(null)
    if (own && active instanceof HTMLElement) active.blur()
  }
}
