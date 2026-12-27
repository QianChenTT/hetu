import { keepHeldKey } from '../../acts.ts'
import type { WindowFocus } from './focus.ts'

// The page while the map of the windows stands over it: everything under it inert and a mark on the page's root that takes the
// pointer from every frame, so main is told no box of one. Focus goes to the block of the window it was in, and as the map goes back to
// where it was

const MAPPED = 'gridMapped'

// The bar keeps Arrange, the line and the window's own controls. A bar that failed has its one button in itself
const UNDER = '#base, #editors, #app-controls > button, #bar > button'

export const pageLayerHeld = (): boolean => document.activeElement?.closest('#page-layers') != null

// Whether focus is on nothing at all
const nowhere = () => document.activeElement === null || document.activeElement === document.body

export class Mapping {
  private open = false
  // The block focus was in last, by its view
  private at: string | null = null
  // What the page draws in the bar while the map stands is under it too
  private readonly drawnUnder = new MutationObserver(() => this.under(true))
  private readonly focus: WindowFocus
  private readonly lights: HTMLElement

  constructor(focus: WindowFocus, lights: HTMLElement) {
    this.focus = focus
    this.lights = lights
    lights.addEventListener('focusin', ({ target }) => {
      this.at = (target as Element).closest<HTMLElement>('[data-grid-block]')?.dataset.gridBlock ?? this.at
    })
    // A press on what takes no focus, as between two blocks or on a button under the map, would leave the map's keys to nothing, from
    // a layer of the page's own over it too
    document.addEventListener('focusout', () => queueMicrotask(() => {
      if (this.open && nowhere()) this.first(this.at)
    }))
  }

  // As it is drawn, each time
  drawn(open: boolean): void {
    if (open !== this.open) this.set(open)
    else if (open && nowhere()) this.first(this.at)
  }

  // Focus the page gives the note, as one of its own layers closes over the map, is the map's while it stands. False without it
  takesFocus(): boolean {
    if (this.open) this.first(this.at)
    return this.open
  }

  private under(inert: boolean): void {
    for (const under of document.querySelectorAll<HTMLElement>(UNDER)) under.inert = inert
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
    this.under(open)
    if (open) return this.drawnUnder.observe(document.getElementById('core-layer') ?? document.body, { childList: true, subtree: true })
    this.drawnUnder.disconnect()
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
