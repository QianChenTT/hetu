import { keepHeldKey } from '../../acts.ts'
import type { WindowFocus } from './focus.ts'

// The page while the map of the windows stands over it: everything under it inert and a mark on the page's root that takes the
// pointer from every frame, so main is told no box of one. Focus goes to the block of the window it was in, and as the map goes back to
// where it was

const MAPPED = 'gridMapped'

// The bar keeps Arrange, the line and the window's own controls
export const UNDER = '#base, #editors, #app-controls > button'

export const pageLayerHeld = (): boolean => document.activeElement?.closest('#page-layers') != null

// Whether focus is on nothing at all
export const nowhere = () => document.activeElement === null || document.activeElement === document.body

export class Mapping {
  private open = false
  private readonly focus: WindowFocus
  private readonly lights: HTMLElement

  constructor(focus: WindowFocus, lights: HTMLElement) {
    this.focus = focus
    this.lights = lights
  }

  // As it is drawn, each time
  drawn(open: boolean): void {
    if (open !== this.open) this.set(open)
    else if (open && nowhere()) this.first(null)
  }

  private set(open: boolean): void {
    this.open = open
    const { focus } = this
    const root = document.documentElement
    // Focus first, as what turns inert loses it to nothing
    if (open) {
      this.first(focus.leave())
      root.dataset[MAPPED] = ''
    } else delete root.dataset[MAPPED]
    for (const under of document.querySelectorAll<HTMLElement>(UNDER)) under.inert = open
    if (open) return
    // Focus the person took elsewhere since, as into the bar's own row or a view's shortcut, stays
    if (nowhere() || this.lights.contains(document.activeElement) || document.activeElement?.id === 'arrange') focus.back()
    else focus.forget()
    keepHeldKey()
  }

  private first(view: string | null): void {
    const blocks = [...this.lights.querySelectorAll<HTMLElement>('[data-grid-block]')]
    const block = blocks.find(each => each.dataset.gridBlock === view) ?? blocks[0]
    block?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true })
  }
}
