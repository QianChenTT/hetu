import type { CSSProperties, KeyboardEvent, PointerEvent as Press } from 'react'
import { type Divider, type Fitted, type Key } from '../grid/index.ts'
import { dividerId, sidesOf } from './divide.ts'
import { act, at, HALF, type Shown } from './drawing.ts'
import { besideDivider } from './fold.ts'
import { follow } from './press.ts'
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
    const along = (to: PointerEvent) => Math.round(row ? to.clientX - nativeEvent.clientX : to.clientY - nativeEvent.clientY)
    follow(shown, nativeEvent, { begins: () => grid.divideFrom(divider), to: to => grid.divideTo(along(to)), end: () => grid.divideEnd() })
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
