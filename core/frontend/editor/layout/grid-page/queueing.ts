import { keepHeldKey } from '../../acts.ts'
import type { WindowFocus } from './focus.ts'
import { nowhere, UNDER } from './mapping.ts'

// The page while the open queue stands over it: everything under it inert, every view and frame with it, and focus on the first
// card. As it closes focus goes where the act that closed it wants it, else back to where it was

type Parts = {
  focus: WindowFocus
  lights: HTMLElement
  // Whether an act says where focus goes, which the focus rests as everything is laid
  wanted(): boolean
}

export class Queueing {
  private readonly parts: Parts
  private open = false

  constructor(parts: Parts) {
    this.parts = parts
  }

  // As it is drawn, each time. A card focus was on may be gone since
  drawn(open: boolean): void {
    if (open === this.open) {
      if (open && nowhere()) this.first()
      return
    }
    this.open = open
    const { focus, lights, wanted } = this.parts
    // Focus first, as what turns inert loses it to nothing
    if (open) {
      focus.leave()
      this.first()
    }
    for (const under of document.querySelectorAll<HTMLElement>(UNDER)) under.inert = open
    document.documentElement.toggleAttribute('data-grid-queue-open', open)
    // The key that opened it presses no card and the one that pressed a card types nothing
    keepHeldKey()
    if (open) return
    const active = document.activeElement
    const own = nowhere() || lights.contains(active)
    if (own && !wanted()) return focus.back()
    focus.forget()
    if (own && active instanceof HTMLElement) active.blur()
  }

  private first(): void {
    this.parts.lights.querySelector<HTMLElement>('[data-grid-queued]')?.focus({ preventScroll: true })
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
