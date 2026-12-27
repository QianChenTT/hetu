import { keepHeldKey } from '../../acts.ts'
import type { WindowFocus } from './focus.ts'
import { nowhere, PageUnder } from './page-under.ts'

// The page under the open queue. Focus goes to the first card, and as the queue closes to where the act that closed it wants it,
// else back to where it was

type Parts = {
  focus: WindowFocus
  lights: HTMLElement
  // Whether an act says where focus goes, which the focus rests as everything is laid
  wanted(): boolean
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
    const { focus, lights, wanted } = this.parts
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
    const own = nowhere() || lights.contains(active)
    if (own && !wanted()) return focus.back()
    focus.forget()
    if (own && active instanceof HTMLElement) active.blur()
  }
}
