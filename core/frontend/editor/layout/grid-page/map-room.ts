import type { Box } from '../grid/index.ts'
import type { GridSnapshot } from './shapes.ts'
import type { Point } from './zones.ts'

// Where the map draws the room, with no DOM: beside a column for the windows that wait, if any do

type Drawn = Pick<GridSnapshot, 'arranging' | 'queue' | 'room'>

// The room the map keeps free at the left for the windows that wait, px, and at most this share of a small one
const COLUMN = 208
const COLUMN_SHARE = 1 / 3

export const columnOf = ({ arranging, queue, room }: Drawn): number => (arranging && queue.count > 0 ? Math.floor(Math.min(COLUMN, room.width * COLUMN_SHARE)) : 0)

// The map draws the room in what is beside that column, narrower and as tall. A box of the room as the map draws it, itself off
// the map
export function onMap(state: Drawn, box: Box): Box {
  const column = columnOf(state)
  const by = (state.room.width - column) / state.room.width
  return column === 0 ? box : { ...box, x: column + box.x * by, width: box.width * by }
}

// The other way: the point of the room under one of the map. The column lies left of the room
export function offMap(state: Drawn, { x, y }: Point): Point {
  const column = columnOf(state)
  return { x: column === 0 ? x : (x - column) * state.room.width / (state.room.width - column), y }
}
