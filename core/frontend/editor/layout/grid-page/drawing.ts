import type { CSSProperties, MouseEvent } from 'react'
import { flushSync } from 'react-dom'
import { type Box, DIVIDER, type Edge } from '../grid/index.ts'
import type { GridPage } from './controller.ts'
import { type Drawer, horizontal } from './motion.ts'
import type { GridSnapshot } from './shapes.ts'

// What every part of the grid's drawing uses: where a box goes, how it meets the lines round it and how an act is drawn

// place lays everything over the boxes at once, as an act that moves them ends, and schedule before the next frame
export type Drawing = { grid: GridPage, place(): void, schedule(): void }
export type Shown = Drawing & { state: GridSnapshot }

export const at = (box: Box): CSSProperties => ({ left: box.x, top: box.y, width: box.width, height: box.height })

// The line stands in the middle of the gap, so this much of it lies either side
export const HALF = (DIVIDER - 1) / 2

type Reach = Record<Edge, number>

// How far a window or strip is drawn into the gap on each side, none at the room's own edge
export const reachOf = (box: Box, room: GridSnapshot['room']): Reach => ({
  left: box.x > 0 ? HALF : 0,
  top: box.y > 0 ? HALF : 0,
  right: box.x + box.width < room.width ? HALF : 0,
  bottom: box.y + box.height < room.height ? HALF : 0,
})

// The box up to the middle of the lines round it
export function overLines(box: Box, room: GridSnapshot['room']): Box {
  const { left, top, right, bottom } = reachOf(box, room)
  return { x: box.x - left, y: box.y - top, width: box.width + left + right, height: box.height + top + bottom }
}

// Drawn into the gaps, so its head and its ground meet the lines, and padded by as much, so what is laid over its body stays in
// the box the fit gave
export function reaching(box: Box, room: GridSnapshot['room']): CSSProperties {
  const { left, top, right, bottom } = reachOf(box, room)
  return {
    ...at(overLines(box, room)),
    padding: `${top}px ${right}px ${bottom}px ${left}px`,
    '--gl': `${left}px`, '--gr': `${right}px`,
  } as CSSProperties
}

const FAR: Record<Edge, Edge> = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' }

// A closing window's head and body at the size they keep, held to the edge that moves, so they slide under the one it folds to
export function sheetOf({ side, fold, content }: Drawer, reach: Reach, fade: number): CSSProperties {
  const { [FAR[side]]: _, ...held } = reach
  return { position: 'absolute', ...held, ...(horizontal(fold) ? { width: content } : { height: content }), opacity: fade }
}

export const farFrom = (side: Edge): Edge => FAR[side]

// The person's act, with everything laid over its new box before the next key or press can come
export function act({ place }: Drawing, change: () => void): void {
  flushSync(change)
  place()
}

// A press of the mouse leaves focus where it is
export const keepFocus = (event: MouseEvent) => {
  if (event.nativeEvent.isTrusted) event.preventDefault()
}
