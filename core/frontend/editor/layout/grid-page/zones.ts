import { type Box, EDITOR, type Fitted, HEAD, type Key, onBorder, type Room, SLIP, tabsOf, windowOf, type Zone, zoneAt } from '../grid/index.ts'
import type { Arrangement } from '../grid/index.ts'
import { headHeight } from './head.ts'
import type { Head } from './shapes.ts'

// What lies under a point of the room while a window or a tab is dragged over it, read off the boxes and heads as they are
// drawn: a place among a window's tabs, a strip, the room's border, or a window and the math's zone of it

export type Point = { x: number, y: number }
export type Under = { target: Key | 'shelf', zone: Zone, at?: number, line?: Box }

// column is how far the windows that wait stand left of the room on the map, 0 for none
export type Drawn = { arrangement: Arrangement, fitted: Fitted, room: Room, notes: readonly string[], heads: ReadonlyMap<Key, Head>, cell: number, column: number }
// What is dragged: whole with every tab of its window, away once it left its window or went further than a slip
export type Dragged = { view: Key, whole: boolean, away: boolean }

const inside = (box: Box, { x, y }: Point) => x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height

// The notes' tabs take 32 cells each at most
const NOTE_TAB_CELLS = 32

// The drawn tabs of a window and 2 cells past the last, with the place among them the point stands at. The notes' tabs are the
// note's window, which takes no tab
function tabsUnder(point: Point, { arrangement, fitted, notes, heads, cell }: Drawn): Under | null {
  for (const [key, box] of fitted.windows) {
    if (!inside({ ...box, height: HEAD }, point)) continue
    if (key === EDITOR) return point.x < box.x + Math.min(notes.length * NOTE_TAB_CELLS * cell, box.width) ? { target: EDITOR, zone: 'middle' } : null
    const head = heads.get(key)
    const leaf = windowOf(arrangement.root, key)
    const last = head?.tabs.at(-1)
    if (head === undefined || leaf === null || last === undefined) return null
    const x = point.x - box.x
    if (x >= (head.more === null ? last.x + last.width : head.more.x + head.more.width) + 2 * cell) return null
    const views = tabsOf(leaf)
    const before = head.tabs.find(each => x < each.x + each.width / 2)
    const line = before === undefined ? last.x + last.width : before.x
    return {
      target: key, zone: 'tab', at: before === undefined ? views.indexOf(last.key) + 1 : views.indexOf(before.key),
      line: { x: box.x + Math.max(0, line - 1), y: box.y, width: 2, height: HEAD },
    }
  }
  return null
}

// Whether a drag has left the window it began in or gone further than a slip of the hand
export const leftOwn = (box: Box | undefined, start: Point, point: Point): boolean =>
  box === undefined || !inside(box, point) || Math.hypot(point.x - start.x, point.y - start.y) > SLIP

// The border takes nothing by a slip on a head that stands at it: only once the drag is away, and never over its own window's
// head, however many rows that has
function borderTakes(point: Point, { away, view }: Dragged, { arrangement, fitted, heads }: Drawn): boolean {
  const own = windowOf(arrangement.root, view)?.key ?? view
  const box = fitted.windows.get(own)
  return box === undefined || (away && !inside({ ...box, height: headHeight(heads.get(own)?.rows ?? 1) }, point))
}

// The tabs come before the border, or no tab of a window in the top row could be reached. null past the room's edge
export function under(point: Point, dragged: Dragged, drawn: Drawn): Under | null {
  const { arrangement, fitted, room } = drawn
  if (point.x < 0 && point.x >= -drawn.column && point.y >= 0 && point.y < room.height) return { target: 'shelf', zone: 'middle' }
  const tab = dragged.view === EDITOR ? null : tabsUnder(point, drawn)
  if (tab !== null) return tab
  const leaf = windowOf(arrangement.root, dragged.view)
  for (const [key, box] of fitted.strips) if (inside(box, point) && key !== leaf?.key) return { target: key, zone: 'middle' }
  if (onBorder(room, point) && borderTakes(point, dragged, drawn)) return { target: 'shelf', zone: 'middle' }
  for (const [key, box] of fitted.windows) {
    if (inside(box, point)) return { target: key, zone: zoneAt(box, point, leaf?.tabs !== undefined && !dragged.whole && key === leaf.key) }
  }
  return null
}

export type Direction = 'left' | 'right' | 'up' | 'down'

// The window or strip next to one that way: the nearest of those it faces, else the nearest of all that lie there
export function nextWindow(boxes: ReadonlyMap<Key, Box>, from: Key, direction: Direction): Key | null {
  const at = boxes.get(from)
  if (at === undefined) return null
  const middle = (box: Box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 })
  const here = middle(at)
  const lies: Record<Direction, (box: Box) => boolean> = {
    left: box => box.x + box.width <= at.x + 1, right: box => box.x >= at.x + at.width - 1,
    up: box => box.y + box.height <= at.y + 1, down: box => box.y >= at.y + at.height - 1,
  }
  const faces = (box: Box) => (direction === 'left' || direction === 'right'
    ? box.y < at.y + at.height && box.y + box.height > at.y
    : box.x < at.x + at.width && box.x + box.width > at.x)
  const distance = (box: Box) => Math.hypot(middle(box).x - here.x, middle(box).y - here.y)
  const nearest = (of: [Key, Box][]) => of.sort(([, a], [, b]) => distance(a) - distance(b))[0]?.[0] ?? null
  const ahead = [...boxes].filter(([key, box]) => key !== from && lies[direction](box))
  return nearest(ahead.filter(([, box]) => faces(box))) ?? nearest(ahead)
}

const SIDE: Record<Direction, Zone> = { left: 'left', right: 'right', up: 'top', down: 'bottom' }
const FAR: Record<Direction, Zone> = { left: 'right', right: 'left', up: 'bottom', down: 'top' }

// What an arrow aims at next with a window or a tab picked up. From a window's middle it takes the side that way, from that side
// the middle of the next window, from the far side the middle again. A strip has a middle alone, and so has the window that is
// carried whole. Left of everything is the queue, and right of the queue the first window. null for no move
export function aimedNext({ fitted }: Pick<Drawn, 'fitted'>, own: Key, sidesOfOwn: boolean, { target, zone }: Under, direction: Direction): Under | null {
  const boxes: ReadonlyMap<Key, Box> = new Map([...fitted.windows, ...fitted.strips])
  if (target === 'shelf') {
    const [first] = [...boxes].sort(([, a], [, b]) => a.x - b.x || a.y - b.y)
    return direction === 'right' && first !== undefined ? { target: first[0], zone: 'middle' } : null
  }
  const at = zone === 'tab' ? 'middle' : zone
  const middleOnly = fitted.strips.has(target) || (target === own && !sidesOfOwn)
  if (!middleOnly && at !== SIDE[direction]) return { target, zone: at === FAR[direction] ? 'middle' : SIDE[direction] }
  const next = nextWindow(boxes, target, direction)
  if (next !== null) return { target: next, zone: 'middle' }
  return direction === 'left' ? { target: 'shelf', zone: 'middle' } : null
}
