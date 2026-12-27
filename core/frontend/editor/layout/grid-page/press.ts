import { act, type Shown } from './drawing.ts'

// A press on what the person can drag, followed until it ends. A let go is the one end that keeps the drag, wherever the pointer
// is by then, as the page's root holds it. Any other calls it off: the pointer lost, a move with no button down, as the release
// was missed, and the app or the page out of sight. A plugin's view that goes and a window resized end it in the grid itself,
// after which this pointer moves nothing, a drag another pointer began neither. Chromium hands a pointer's moves over once a frame.
// Holding the pointer keeps none of it from a frame of another site, so a mark on the root takes every frame's from the press until
// the button is up, a drag called off before that too

// What a press does to the grid: begins puts what it drags in the person's hand, to follows the pointer and end lets go of it
export type Drag = { begins(): void, to(event: PointerEvent): void, end(): void }

// How far a press moves before it is a drag, px. One let go before that is a press on what it landed on, which holds the pointer
// till then
export type After = { by: number, on: Element }

export function follow(shown: Shown, press: PointerEvent, drag: Drag, after?: After): void {
  const { grid } = shown
  const root = document.documentElement
  const marked = root.dataset.gridPress !== undefined
  // Another pointer's press is followed already
  if (after !== undefined && marked) return
  let holder = after?.on ?? root
  let own: object | null = null
  const holds = () => own !== null && grid.inHand() === own
  const ends = new AbortController()
  const end = (how: () => void) => {
    ends.abort()
    if (holds()) act(shown, how)
  }
  const off = () => end(() => grid.callOff())
  const hold = (element: Element) => {
    holder = element
    try {
      element.setPointerCapture(press.pointerId)
    } catch {
      // The pointer is gone already
      off()
    }
  }
  const begin = () => {
    // Another pointer's drag may have begun since the press
    if (grid.snapshot().dragging !== null) return ends.abort()
    act(shown, drag.begins)
    own = grid.inHand()
    if (own === null) return ends.abort()
    hold(root)
  }
  const on = (type: string, target: EventTarget, does: (event: PointerEvent) => void) => {
    target.addEventListener(type, event => {
      if ((event as PointerEvent).pointerId === press.pointerId) does(event as PointerEvent)
    }, { capture: true, signal: ends.signal })
  }
  on('pointermove', window, event => {
    if (!event.isTrusted) return
    if ((event.buttons & 1) === 0) return off()
    if (own === null) {
      if (Math.hypot(event.clientX - press.clientX, event.clientY - press.clientY) <= (after?.by ?? 0)) return
      begin()
    }
    if (holds()) act(shown, () => drag.to(event))
  })
  on('pointerup', window, event => {
    if (event.isTrusted) end(() => {
      drag.to(event)
      drag.end()
    })
  })
  on('pointercancel', window, off)
  // What the press was on gives the pointer up to the root as the drag begins, which is no loss of it. One taken off the page
  // has the page told
  on('lostpointercapture', window, ({ target }) => {
    if (target === holder || target === document) off()
  })
  // Focus that goes into a frame leaves the page too, but not the app
  window.addEventListener('blur', () => {
    if (!document.hasFocus()) off()
  }, { signal: ends.signal })
  document.addEventListener('visibilitychange', off, { signal: ends.signal })
  if (!marked) {
    root.dataset.gridPress = ''
    ends.signal.addEventListener('abort', () => { delete root.dataset.gridPress })
  }
  if (after === undefined) begin()
  else hold(holder)
}
