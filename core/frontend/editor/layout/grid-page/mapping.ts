import { keepHeldKey } from '../../acts.ts'
import type { WindowFocus } from './focus.ts'
import { nowhere, PageUnder } from './page-under.ts'

// The page under the map of the windows. Focus goes to the block of the window it was in, and as the map goes back to where it was

export const pageLayerHeld = (): boolean => document.activeElement?.closest('#page-layers') != null

export class Mapping {
  private readonly under: PageUnder
  private readonly focus: WindowFocus
  private readonly lights: HTMLElement

  constructor(focus: WindowFocus, lights: HTMLElement) {
    this.focus = focus
    this.lights = lights
    this.under = new PageUnder(lights, { mark: 'gridMapped', item: 'gridBlock' })
  }

  // As it is drawn, each time
  drawn(open: boolean): void {
    if (open !== this.under.open) this.set(open)
    else this.under.keep()
  }

  takesFocus(): boolean {
    return this.under.takesFocus()
  }

  private set(open: boolean): void {
    const { focus, under } = this
    // Focus first, as what turns inert loses it to nothing
    if (open) under.first(focus.leave())
    under.stand(open)
    if (open) return
    // Focus the person took elsewhere since, as into the bar's own row or a view's shortcut, stays
    if (nowhere() || this.lights.contains(document.activeElement) || document.activeElement?.id === 'arrange') focus.back()
    else focus.forget()
    keepHeldKey()
  }
}
