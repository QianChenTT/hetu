import { keepHeldKey } from '../../acts.ts'
import type { WindowFocus } from './focus.ts'
import { nowhere, UNDER } from './mapping.ts'

// The page while the open queue stands over it: everything under it inert, every view and frame with it, and focus on the first
// card. As it closes focus goes where the act that closed it wants it, else back to where it was

export class Queueing {
  private open = false
  private readonly focus: WindowFocus
  private readonly lights: HTMLElement
  // Whether an act says where focus goes, which the focus rests as everything is laid
  private readonly wanted: () => boolean

  constructor(focus: WindowFocus, lights: HTMLElement, wanted: () => boolean) {
    this.focus = focus
    this.lights = lights
    this.wanted = wanted
  }

  // As it is drawn, each time
  drawn(open: boolean): void {
    if (open !== this.open) this.set(open)
    else if (open && nowhere()) this.first()
  }

  private set(open: boolean): void {
    this.open = open
    // Focus first, as what turns inert loses it to nothing
    if (open) {
      this.focus.leave()
      this.first()
    }
    for (const under of document.querySelectorAll<HTMLElement>(UNDER)) under.inert = open
    document.documentElement.toggleAttribute('data-grid-queue-open', open)
    // The key that opened it presses no card and the one that pressed a card types nothing
    keepHeldKey()
    if (open) return
    const active = document.activeElement
    const own = nowhere() || this.lights.contains(active)
    if (own && !this.wanted()) return this.focus.back()
    this.focus.forget()
    if (own && active instanceof HTMLElement) active.blur()
  }

  private first(): void {
    this.lights.querySelector<HTMLElement>('[data-grid-queued]')?.focus({ preventScroll: true })
  }
}

const PRESSED = 'data-grid-queue-press'

// A press in the queue takes the pointer from every view and frame until the button is up, wherever that is by then: Escape or a
// plugin may take the card from under it, and what stands there would hear the release. A release that never comes, as with the
// app out of sight, ends at the next move with no button down
export function keepPress(press: PointerEvent): void {
  if (!press.isTrusted) return
  const root = document.documentElement
  const ends = new AbortController()
  const end = () => {
    ends.abort()
    root.removeAttribute(PRESSED)
  }
  root.setAttribute(PRESSED, '')
  const on = (type: string, over: (event: PointerEvent) => boolean) => {
    window.addEventListener(type, event => {
      if (event.isTrusted && over(event as PointerEvent)) end()
    }, { capture: true, signal: ends.signal })
  }
  const own = ({ pointerId }: PointerEvent) => pointerId === press.pointerId
  for (const type of ['pointerup', 'pointercancel']) on(type, own)
  on('pointermove', event => own(event) && event.buttons === 0)
  // The next press marks the page anew
  on('pointerdown', () => true)
  document.addEventListener('visibilitychange', end, { signal: ends.signal })
}
