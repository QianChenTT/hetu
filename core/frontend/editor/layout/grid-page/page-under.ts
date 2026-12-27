// The page while the map or the open queue stands over it: everything under it inert and a mark on the page's root that takes the
// pointer from every frame, so main is told no box of one. Focus stays in what stands over it for as long as it does

// The bar keeps Arrange, the line and the window's own controls. A bar that failed has its one button in itself
const UNDER = '#base, #editors, #app-controls > button, #bar > button'

// Whether focus is on nothing at all
const nowhere = () => document.activeElement === null || document.activeElement === document.body

// The mark and what names each item of what stands over the page, both as in a dataset
type Over = { mark: 'gridMapped' | 'gridQueueing', item: 'gridBlock' | 'gridQueued' }

const attribute = (name: string) => `data-${name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)}`

export class PageUnder {
  open = false
  // The item focus was in last
  private at: string | null = null
  // What the page draws in the bar meanwhile is under it too
  private readonly drawnUnder = new MutationObserver(() => this.inert(true))
  private readonly lights: HTMLElement
  private readonly over: Over

  constructor(lights: HTMLElement, over: Over) {
    this.lights = lights
    this.over = over
    lights.addEventListener('focusin', ({ target }) => {
      this.at = (target as Element).closest<HTMLElement>(`[${attribute(over.item)}]`)?.dataset[over.item] ?? this.at
    })
    // A press on what takes no focus, as between two items or on a button under them, would leave the keys to nothing, from a layer of
    // the page's own over it too
    document.addEventListener('focusout', () => queueMicrotask(() => this.keep()))
  }

  // Whether focus is on what stands here or on nothing, so it goes somewhere as that goes
  hasFocus(): boolean {
    return nowhere() || this.lights.contains(document.activeElement)
  }

  // Focus on nothing goes back to the item it was in, as when that one is drawn no more
  keep(): void {
    if (this.open && nowhere()) this.first()
  }

  // Focus the page gives the note, as one of its own layers closes over what stands here, stays here. False with nothing open
  takesFocus(): boolean {
    if (this.open) this.first()
    return this.open
  }

  stand(open: boolean): void {
    this.open = open
    const { dataset } = document.documentElement
    if (open) dataset[this.over.mark] = ''
    else delete dataset[this.over.mark]
    this.inert(open)
    if (open) this.drawnUnder.observe(document.getElementById('core-layer') ?? document.body, { childList: true, subtree: true })
    else this.drawnUnder.disconnect()
  }

  // Focus on this item, the one it was in last, else the first that stands in no list of what waits, else the first there is
  first(name: string | null = this.at): void {
    const items = [...this.lights.querySelectorAll<HTMLElement>(`[${attribute(this.over.item)}]`)]
    const item = items.find(each => each.dataset[this.over.item] === name) ?? items.find(each => each.closest('[data-grid-waits]') === null) ?? items[0]
    const to = item?.matches('button') === true ? item : item?.querySelector<HTMLElement>('button')
    to?.focus({ preventScroll: true })
  }

  private inert(inert: boolean): void {
    for (const under of document.querySelectorAll<HTMLElement>(UNDER)) under.inert = inert
  }
}
