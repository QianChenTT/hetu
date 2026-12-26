import type { CSSProperties, KeyboardEvent, PointerEvent as Press } from 'react'
import { type Divider, type Fitted, type Key } from '../grid/index.ts'
import { dividerId, sidesOf } from './divide.ts'
import { act, at, HALF, type Shown } from './drawing.ts'
import { besideDivider } from './fold.ts'
import type { GridSnapshot } from './shapes.ts'
import { titleOf } from './words.ts'

// The line between two windows, which a person drags, moves by the arrow keys and folds the window beside it by (the window
// splitter of WAI-ARIA)

// How far one arrow key moves it, px
export const DIVIDER_STEP = 20

// The line runs on past its ends to the one it meets, and stops at the room's own edge
function runOn({ axis, box }: Divider, room: GridSnapshot['room']): CSSProperties {
  const [start, end, most] = axis === 'row' ? [box.y, box.y + box.height, room.height] : [box.x, box.x + box.width, room.width]
  return { '--from': `${start > 0 ? HALF : 0}px`, '--to': `${end < most ? HALF : 0}px` } as CSSProperties
}

// Whether what the divider folds is folded: then it only opens it, and the strip is the stop for Tab
const besideStrip = (divider: Divider, fitted: Fitted): boolean => {
  const view = besideDivider(divider, fitted)
  return view !== null && fitted.strips.has(view)
}

// A press on the divider followed until it ends. A let go is the one end that keeps the drag, wherever the pointer is by then,
// as the page's root holds it. Any other calls it off: the pointer lost, a move with no button down, as the release was missed,
// and the app or the page out of sight. A plugin's view that goes and a window resized end it in the grid itself. However many
// moves come, the windows are drawn once a frame
function follow(shown: Shown, divider: Divider, press: PointerEvent): void {
  const { grid } = shown
  const root = document.documentElement
  const along = (event: PointerEvent) => Math.round(divider.axis === 'row' ? event.clientX - press.clientX : event.clientY - press.clientY)
  let to = 0
  let frame: number | null = null
  const ends = new AbortController()
  const end = (how: () => void) => {
    ends.abort()
    if (frame !== null) cancelAnimationFrame(frame)
    if (grid.snapshot().dragging !== null) act(shown, how)
  }
  const off = () => end(() => grid.callOff())
  const on = (type: string, target: EventTarget, does: (event: PointerEvent) => void) => {
    target.addEventListener(type, event => {
      if ((event as PointerEvent).pointerId === press.pointerId) does(event as PointerEvent)
    }, { capture: true, signal: ends.signal })
  }
  on('pointermove', window, event => {
    if (!event.isTrusted) return
    if (grid.snapshot().dragging === null || (event.buttons & 1) === 0) return off()
    to = along(event)
    frame ??= requestAnimationFrame(() => {
      frame = null
      if (grid.snapshot().dragging !== null) act(shown, () => grid.divideTo(to))
    })
  })
  on('pointerup', window, event => {
    if (event.isTrusted) end(() => {
      grid.divideTo(along(event))
      grid.divideEnd()
    })
  })
  on('pointercancel', window, off)
  on('lostpointercapture', root, off)
  // Focus that goes into a frame leaves the page too, but not the app
  window.addEventListener('blur', () => {
    if (!document.hasFocus()) off()
  }, { signal: ends.signal })
  document.addEventListener('visibilitychange', off, { signal: ends.signal })
  try {
    root.setPointerCapture(press.pointerId)
  } catch {
    // The pointer is gone already
    off()
  }
}

export function DividerBar({ divider, ...shown }: Shown & { divider: Divider }) {
  const { grid, state } = shown
  const { axis, box, less, more, still } = divider
  const row = axis === 'row'
  const line = { className: `grid-divider grid-divider-${axis}`, style: { ...at(box), ...runOn(divider, state.room) } }
  if (still) return <div {...line} data-still="" aria-hidden="true" />
  const { before, after } = sidesOf(divider, state.fitted)
  const name = (view: Key | null) => (view === null ? 'the edge' : titleOf(state.arrangement, state.views, view))
  const now = Math.round(row ? box.x : box.y)
  const stripped = besideStrip(divider, state.fitted)
  const press = (event: Press<HTMLElement>) => {
    const { nativeEvent, currentTarget } = event
    if (!nativeEvent.isTrusted || event.button !== 0 || state.dragging !== null) return
    // Focus is given here, as the root holding the pointer would take the browser's own. It is where the layout's undo is heard
    event.preventDefault()
    currentTarget.dataset.pressed = ''
    currentTarget.focus({ preventScroll: true })
    act(shown, () => grid.divideFrom(divider))
    follow(shown, divider, nativeEvent)
  }
  const key = (event: KeyboardEvent<HTMLElement>) => {
    if (!event.nativeEvent.isTrusted || event.altKey || event.ctrlKey || event.metaKey) return
    delete event.currentTarget.dataset.pressed
    if (event.key === 'Enter') {
      event.preventDefault()
      if (!event.repeat) act(shown, () => grid.fold(divider))
      return
    }
    const [back, on] = row ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown']
    const by = event.key === back ? -DIVIDER_STEP : event.key === on ? DIVIDER_STEP : event.key === 'Home' ? -less : event.key === 'End' ? more : 0
    if (by === 0 || stripped) return
    event.preventDefault()
    act(shown, () => grid.divideStep(divider, by))
  }
  return (
    <div
      role="separator" tabIndex={stripped ? -1 : 0} {...line} data-grid-divider={dividerId(divider)} data-beside={besideDivider(divider, state.fitted) ?? undefined}
      aria-orientation={row ? 'vertical' : 'horizontal'} aria-label={`Between ${name(before)} and ${name(after)}`} aria-valuenow={now} aria-valuemin={Math.round(now - less)} aria-valuemax={Math.round(now + more)}
      onPointerDown={press} onKeyDown={key} onBlur={({ currentTarget }) => { delete currentTarget.dataset.pressed }}
    />
  )
}
