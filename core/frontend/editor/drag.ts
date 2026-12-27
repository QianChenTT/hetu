import { MAX_VIEW_SIZE } from '../../api/manifest.ts'
import { MAX_PAYLOAD, type Payload, type PayloadType } from '../../api/ui.ts'

// The drawer runs every drag itself on pointer events, so no mouse move waits for a worker: a view's title onto one of
// the layout's zones, a node's payload onto a node that accepts it and a split's divider. Only what the drop or the
// release settles goes to a plugin. These are the parts with no DOM, which the page drives,
// and the press they follow on the window

export type Rect = { left: number, top: number, width: number, height: number }

// Travel past which a press becomes a drag
export const DRAG_THRESHOLD = 4

// The topmost zone holding the point. Later zones are drawn over earlier ones
export function zoneAt<Z extends { rect: Rect }>(zones: readonly Z[], x: number, y: number): Z | null {
  for (let at = zones.length - 1; at >= 0; at--) {
    const zone = zones[at] as Z
    const { left, top, width, height } = zone.rect
    if (x >= left && x < left + width && y >= top && y < top + height) return zone
  }
  return null
}

// Where in the rect the point is, from 0 to 1 each way
export function fraction(rect: Rect, x: number, y: number): { x: number, y: number } {
  const clamp = (value: number) => Math.min(1, Math.max(0, value))
  return {
    x: rect.width > 0 ? clamp((x - rect.left) / rect.width) : 0,
    y: rect.height > 0 ? clamp((y - rect.top) / rect.height) : 0,
  }
}

// Whether a node that accepts these types takes the payload. A note's path or text within the cap
export function accepts(types: readonly PayloadType[] | undefined, payload: Payload): boolean {
  return (types ?? []).includes(payload.type) && payload.value.length > 0 && payload.value.length <= MAX_PAYLOAD
}

// The sizes after the divider after child index moved by delta, the two children beside it held to their minimums and
// the total kept
export function splitSizes(sizes: readonly number[], min: readonly number[] | undefined, index: number, delta: number): number[] {
  const next = [...sizes]
  const before = next[index] ?? 0
  const after = next[index + 1] ?? 0
  const low = -(before - (min?.[index] ?? 0))
  const high = after - (min?.[index + 1] ?? 0)
  const moved = Math.min(high, Math.max(low, delta))
  next[index] = before + moved
  next[index + 1] = after - moved
  return next
}

// The sizes of a split's children once a divider moved by delta, whole pixels as a drag or an arrow key leaves them. The
// one step both go through
export function stepSizes(from: readonly number[], min: readonly number[] | undefined, index: number, delta: number): number[] {
  return splitSizes(from, min, index, Math.round(delta)).map(size => Math.round(size))
}

// What a divider announces: the size of the child before it and the least and most that child can take with the one
// after it held to its minimum
export function dividerRange(sizes: readonly number[], min: readonly number[] | undefined, index: number): { now: number, min: number, max: number } {
  const before = sizes[index] ?? 0
  const after = sizes[index + 1] ?? 0
  return { now: Math.round(before), min: min?.[index] ?? 0, max: Math.round(before + after - (min?.[index + 1] ?? 0)) }
}

// A divider of hetu's own columns, whose sides narrow together in a window too narrow for their set widths. set is each
// side's set width and null for main, which takes what the sides leave, from the widths drawn when the move began, room
// what the columns share and index the divider, which has main on one side of it
export type ColumnDivider = { set: readonly (number | null)[], min: readonly number[] | undefined, from: readonly number[], room: number, index: number }

// The side a divider moves and how far it reaches: down to its least width and up to where the other side is at its
// least and main at its own
function reachOf({ set, min, room, index }: ColumnDivider) {
  const side = set[index] === null ? index + 1 : index
  const main = side === index ? index + 1 : index
  const least = (at: number) => min?.[at] ?? 0
  const others = set.flatMap((size, at) => (size === null || at === side ? [] : [{ size: Math.max(size, least(at)), least: least(at) }]))
  const other = others.reduce((sum, each) => sum + each.size, 0)
  const otherLeast = others.reduce((sum, each) => sum + each.least, 0)
  // What the sides have between them
  const shared = room - least(main)
  return { side, main, other, otherLeast, shared, low: least(side), high: Math.max(least(side), shared - otherLeast) }
}

// The set widths once the divider moved by delta, the dragged side drawn under the pointer. A move that widens it past
// the room there is pushes the other side, and then both are set to what they draw at, rounded down, so neither is set
// wider than it was drawn. Any other move changes the dragged side's set width alone: its set width and the other's
// share a window too narrow for both in proportion, so a side drawn t wide beside one set o in shared pixels is set
// t * o / (shared - t). Null when the divider doesn't move, so nothing is kept
export function columnMove(divider: ColumnDivider, delta: number): number[] | null {
  const { set, from, index } = divider
  const { side, other, shared, low, high } = reachOf(divider)
  const drawn = from[side] as number
  const want = Math.min(high, Math.max(low, drawn + (side === index ? delta : -delta)))
  if (Math.abs(want - drawn) < 0.5) return null
  const over = want + other > shared
  const pushes = over && want > drawn
  // A hair under a whole number is that number
  const whole = (width: number) => Math.floor(width + 1e-6)
  const width = pushes ? whole(want) : Math.round(over ? (want * other) / (shared - want) : want)
  return set.map((size, at) => {
    if (at === side) return Math.min(MAX_VIEW_SIZE, width)
    if (size === null) return from[at] as number
    return pushes ? whole(shared - want) : size
  })
}

// What that divider announces: the size of the child before it and the least and most it can be moved to
export function columnRange(divider: ColumnDivider): { now: number, min: number, max: number } {
  const { from, room, index } = divider
  const { side, other, otherLeast, shared, low, high } = reachOf(divider)
  // What main is drawn at with the dragged side this wide
  const mainAt = (width: number) => room - width - Math.min(other, Math.max(otherLeast, shared - width))
  const [min, max] = side === index ? [low, high] : [mainAt(high), mainAt(low)]
  return { now: Math.round(from[index] as number), min: Math.round(min), max: Math.round(max) }
}

// A press that becomes a drag once it travelled past the threshold. A press released before then is a click
export class DragGesture {
  private readonly x: number
  private readonly y: number
  private dragging = false

  constructor(x: number, y: number) {
    this.x = x
    this.y = y
  }

  move(x: number, y: number): 'pending' | 'dragging' {
    if (!this.dragging && Math.hypot(x - this.x, y - this.y) > DRAG_THRESHOLD) this.dragging = true
    return this.dragging ? 'dragging' : 'pending'
  }

  end(): 'drop' | 'click' {
    return this.dragging ? 'drop' : 'click'
  }
}

// A press followed on the window until it is released, as a click or a drag
export function track(start: PointerEvent, moved: (event: PointerEvent, dragging: boolean) => void, ended: (event: PointerEvent, how: 'drop' | 'click' | 'cancel') => void): void {
  const gesture = new DragGesture(start.clientX, start.clientY)
  const move = (event: PointerEvent) => {
    if (event.isTrusted) moved(event, gesture.move(event.clientX, event.clientY) === 'dragging')
  }
  const up = (event: PointerEvent) => {
    window.removeEventListener('pointermove', move, true)
    window.removeEventListener('pointerup', up, true)
    window.removeEventListener('pointercancel', up, true)
    ended(event, event.type === 'pointercancel' || !event.isTrusted ? 'cancel' : gesture.end())
  }
  window.addEventListener('pointermove', move, true)
  window.addEventListener('pointerup', up, true)
  window.addEventListener('pointercancel', up, true)
}
