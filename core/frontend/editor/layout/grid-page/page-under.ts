import { useUpActivation } from '../../../lib/user-activation.ts'
import { movedUnder } from './press.ts'

// The page while the map or the open queue stands over it: everything under it inert and a mark on the page's root that takes the
// pointer from every frame, so main is told no box of one. Focus stays in what stands over it for as long as it does

// The bar keeps Arrange, the line and the window's own controls. A bar that failed has its one button in itself
const UNDER = '#base, #editors, #app-controls > button, #bar > button'

// Whether focus is on nothing at all
const nowhere = () => document.activeElement === null || document.activeElement === document.body

// The mark and what names each item of what stands over the page, both as in a dataset
type Over = { mark: 'gridMapped' | 'gridQueueing', item: 'gridBlock' | 'gridQueued' }

const attribute = (name: string) => `data-${name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)}`

// How soon after focus was taken back from a frame it is taken back again, ms, so a frame that answers each time costs the page
// a few moves a second and no more
const BACK_MS = 50

export class PageUnder {
  open = false
  // The item focus was in last
  private at: string | null = null
  // What the page draws in the bar meanwhile is under it too
  private readonly drawnUnder = new MutationObserver(() => this.inert(true))
  // Whether focus is out of the page's own document, in a frame of its or in no part of the app
  private taken = false
  // Running since focus was last taken back
  private paused: ReturnType<typeof setTimeout> | null = null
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
    window.addEventListener('blur', () => this.frameHas(true))
    window.addEventListener('focus', () => this.frameHas(false))
  }

  // Whether focus left the page's own document, for a frame or the whole app
  private frameHas(has: boolean): void {
    this.taken = has
    // Once the move is done, as one made while it runs is moved on again by it
    if (has && this.open && this.paused === null) this.paused = setTimeout(() => this.takeBack(), 0)
  }

  // A frame that is inert takes focus by its own focus() all the same, and the page's active element stays what it was. So the
  // page's own document is given focus, and with it that element. The frame's leave to take focus, which the person's last input in it gave, is used up with it
  private takeBack(): void {
    this.paused = null
    if (!this.open || !this.taken || !document.hasFocus()) return
    this.paused = setTimeout(() => this.takeBack(), BACK_MS)
    useUpActivation()
    window.focus()
    this.keep()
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
    movedUnder()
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
