import { type Box, type Edge, type Fitted, type Key, STRIP } from '../grid/index.ts'

// A window that closes to its strip or opens from it, as a drawer does, with no DOM: the layout between two layouts and each
// such window's drawer. One number drives the drawing, 0 at the window's least and 1 at its strip, read from the size it is
// drawn at, so a drag, a let go, a press and a fold another window's drag causes all look the same

export const FOLD_MS = 180
export const OPEN_MS = 260

export type Drawer = {
  p: number
  // The edge that moves, which the content is held to
  side: Edge
  // The edge the window folds toward
  fold: Edge
  // The content's size along the fold, which it keeps while the window closes over it
  content: number
}

export const eased = (t: number): number => 1 - (1 - t) ** 3

export const horizontal = (edge: Edge): boolean => edge === 'left' || edge === 'right'

const OPPOSITE: Record<Edge, Edge> = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' }

export const boxOf = (fitted: Fitted, key: Key): Box | undefined => fitted.windows.get(key) ?? fitted.strips.get(key)

const along = (box: Box, edge: Edge): number => (horizontal(edge) ? box.width : box.height)

const idOf = (divider: Fitted['dividers'][number]): string => `${divider.path.join('.')}:${divider.index}`

// Whether two layouts hold the same windows and dividers, so one can move into the other
export function alike(a: Fitted, b: Fitted): boolean {
  const keys = (fitted: Fitted) => [...fitted.windows.keys(), ...fitted.strips.keys()].sort().join()
  return keys(a) === keys(b) && a.dividers.map(idOf).join() === b.dividers.map(idOf).join()
}

export function same(a: Fitted, b: Fitted): boolean {
  if (!alike(a, b) || a.strips.size !== b.strips.size) return false
  return [...a.windows.keys(), ...a.strips.keys()].every(key => JSON.stringify(boxOf(a, key)) === JSON.stringify(boxOf(b, key)))
}

// A window opens where it was a strip and is one no more
export const opens = (from: Fitted, to: Fitted): boolean => [...from.strips.keys()].some(key => !to.strips.has(key))

// Each edge moved on its own and set on a whole px, so what touches still touches and no text shakes
function mixed(a: Box, b: Box, t: number): Box {
  const at = (from: number, to: number) => Math.round(from + (to - from) * t)
  const x = at(a.x, b.x)
  const y = at(a.y, b.y)
  return { x, y, width: at(a.x + a.width, b.x + b.width) - x, height: at(a.y + a.height, b.y + b.height) - y }
}

// The layout t of the way from one to another that is alike. A window folding or opening is a window until it arrives
export function between(from: Fitted, to: Fitted, t: number): Fitted {
  if (t >= 1) return to
  const windows: Fitted['windows'] = new Map()
  const strips: Fitted['strips'] = new Map()
  for (const key of [...to.windows.keys(), ...to.strips.keys()]) {
    const [a, b] = [boxOf(from, key)!, boxOf(to, key)!]
    const strip = from.strips.get(key)
    if (strip !== undefined && to.strips.has(key)) strips.set(key, { ...mixed(a, b, t), edge: to.strips.get(key)!.edge })
    else windows.set(key, mixed(a, b, t))
  }
  const was = new Map(from.dividers.map(divider => [idOf(divider), divider.box]))
  const dividers = to.dividers.map(divider => ({ ...divider, box: mixed(was.get(idOf(divider)) ?? divider.box, divider.box, t) }))
  return { ...to, windows, strips, dividers }
}

// Which edge of a window moved most between two of its boxes, else the one away from where it folds
function moved(was: Box, now: Box, fold: Edge): Edge {
  const [lo, hi]: [Edge, Edge] = horizontal(fold) ? ['left', 'right'] : ['top', 'bottom']
  const start = (box: Box) => (horizontal(fold) ? box.x : box.y)
  const near = Math.abs(start(now) - start(was))
  const far = Math.abs(start(now) + along(now, fold) - start(was) - along(was, fold))
  if (near === far) return OPPOSITE[fold]
  return near > far ? lo : hi
}

export type Asked = {
  shown: Fitted
  // What the sides are read against: where a drag or a motion began
  from: Fitted
  // Where a motion ends, null while a pointer drives
  to: Fitted | null
  // The windows a drag holds under their least
  pulled: ReadonlySet<Key>
  // What was drawn last, whose side and content a new act carries on
  last: ReadonlyMap<Key, Drawer>
}

// A window that stands within this of its least closes as a drawer as soon as a drag narrows it, px. What it holds is then cut
// from the first and never resized on the way to its strip or back
const NEAR_LEAST = 20

// The drawers of what is drawn now: each window a drag holds under its least or narrows from about there, and each one a motion
// takes past its least
export function drawersOf({ shown, from, to, pulled, last }: Asked): Map<Key, Drawer> {
  const drawers = new Map<Key, Drawer>()
  for (const [key, box] of shown.windows) {
    const info = shown.folds?.get(key)
    if (info === undefined) continue
    const { edge, least } = info
    const before = boxOf(from, key)
    const after = to === null ? undefined : boxOf(to, key)
    const size = along(box, edge)
    const passes = [before, after].some(each => to !== null && each !== undefined && along(each, edge) < least)
    const stood = from.windows.has(key) ? along(before!, edge) : 0
    const narrowed = to === null && size < stood && stood <= least + NEAR_LEAST
    if (!pulled.has(key) && !passes && !narrowed) continue
    const held = last.get(key)
    const content = narrowed ? stood : to === null ? Math.max(least, size) : Math.max(least, held?.content ?? 0, before ? along(before, edge) : 0, after ? along(after, edge) : 0)
    const side = held?.side ?? moved(before ?? box, after ?? box, edge)
    drawers.set(key, { p: Math.min(1, Math.max(0, (least - size) / (least - STRIP))), side, fold: edge, content })
  }
  return drawers
}

// Content and head are gone before the strip's words come in over the last part, so the two are never printed over each other
const TURN = 0.6
export const contentFade = (p: number): number => Math.min(1, Math.max(0, 1 - p / TURN))
export const capFade = (p: number): number => Math.min(1, Math.max(0, (p - TURN) / (1 - TURN)))
// The light on the moving edge: none at rest at either end, strongest halfway, where letting go changes its mind
export const lightAt = (p: number): number => Math.sin(Math.PI * p)
