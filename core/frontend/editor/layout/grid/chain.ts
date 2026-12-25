// What gives way, and in what order, when a window grows along a split that holds the note: the note down to its least, then
// the windows between, nearest the divider first. Read by a drag and by each divider's range
import type { Divider, Fitted, Key } from './types.ts'
import { EDITOR, STRIP } from './types.ts'
import { containsEditor, type Live, type Room, type SizeOf, spanOf } from './spans.ts'

export type LiveSplit = Live & { kind: 'split' }

// A part between the divider and the note that can give: its px, the stored slot holding its size, what it gives down to its
// least and, for a window that can fold, its key and what it gives on under that down to a strip
export type Unit = { size: number, path: number[], index: number, key: Key | null, slack: number, under: number }
export type Chain = { note: number, units: Unit[] }

export function keysOf(live: Live): Key[] {
  return live.kind === 'leaf' ? [live.key] : live.kids.flatMap(keysOf)
}

// How far a subtree reaches along an axis in the fitted boxes
export function extent(live: Live, fitted: Fitted, row: boolean): number {
  let lo = Infinity
  let hi = -Infinity
  for (const key of keysOf(live)) {
    const box = fitted.windows.get(key) ?? fitted.strips.get(key)
    if (!box) continue
    const start = row ? box.x : box.y
    lo = Math.min(lo, start)
    hi = Math.max(hi, start + (row ? box.width : box.height))
  }
  return hi > lo ? hi - lo : 0
}

export type Asked = { fitted: Fitted, sizeOf: SizeOf, room: Room, row: boolean }

const axisOf = (row: boolean) => (row ? 'row' as const : 'column' as const)

// The units of a part that holds no note: a window, the parts of a split of the same axis, nearest the divider first, or a
// stack as one block. highFirst: the divider is at the right or bottom of the part
function unitsOf(live: Live, asked: Asked, split: LiveSplit, at: number, highFirst: boolean): Unit[] {
  const axis = axisOf(asked.row)
  if (live.kind === 'split' && live.axis === axis) return unitsIn(live, order(live.kids.length, highFirst), asked, highFirst)
  if (live.kind === 'leaf' && live.folded) return []
  const size = extent(live, asked.fitted, asked.row)
  const least = spanOf(live, axis, asked.sizeOf, asked.room, split.axis).min
  const key = live.kind === 'leaf' ? live.key : null
  const slack = Math.max(0, size - least)
  return [{ size, path: split.path, index: split.idx[at]!, key, slack, under: key === null ? 0 : Math.max(0, size - slack - STRIP) }]
}

const order = (count: number, highFirst: boolean): number[] => Array.from({ length: count }, (_, i) => (highFirst ? count - 1 - i : i))

// The units of some children of a split, in the order given
export function unitsIn(split: LiveSplit, children: readonly number[], asked: Asked, highFirst: boolean): Unit[] {
  return children.flatMap(i => unitsOf(split.kids[i]!, asked, split, i, highFirst))
}

// What the note's part gives, the divider at its low side (left or top) or its high one: the note itself, then the windows
// between it and the divider. A stack across the axis narrows together, so no more than what each of it can give
export function chainOf(live: Live, lowSide: boolean, asked: Asked): Chain {
  const axis = axisOf(asked.row)
  if (live.kind === 'leaf') {
    const min = spanOf(live, axis, asked.sizeOf, asked.room, axis).min
    return { note: Math.max(0, extent(live, asked.fitted, asked.row) - min), units: [] }
  }
  const at = live.kids.findIndex(containsEditor)
  const inner = chainOf(live.kids[at]!, lowSide, asked)
  if (live.axis === axis) {
    const all = order(live.kids.length, false)
    const between = lowSide ? all.slice(0, at) : all.slice(at + 1).reverse()
    return { note: inner.note, units: [...unitsIn(live, between, asked, !lowSide), ...inner.units] }
  }
  let cap = Math.min(...live.kids.filter((_, i) => i !== at).map(kid => Math.max(0, extent(kid, asked.fitted, asked.row) - spanOf(kid, axis, asked.sizeOf, asked.room, live.axis).min)))
  const note = Math.min(inner.note, cap)
  cap -= note
  // Under its least a window goes all the way to a strip or not at all, as half way the others across would have to narrow
  const units = inner.units.map(unit => {
    const slack = Math.min(unit.slack, cap)
    cap -= slack
    const under = slack === unit.slack && unit.under <= cap ? unit.under : 0
    cap -= under
    return { ...unit, slack, under }
  })
  return { note, units }
}

// What gives when the window at `owner` grows: the windows between it and the note's part, then those inside that part, and
// the note
export function growthOf(split: LiveSplit, owner: number, note: number, asked: Asked): Chain {
  const before = owner < note
  const all = order(split.kids.length, false)
  const between = before ? all.slice(owner + 1, note) : all.slice(note + 1, owner).reverse()
  const inner = chainOf(split.kids[note]!, before, asked)
  return { note: inner.note, units: [...unitsIn(split, between, asked, !before), ...inner.units] }
}

// How far each divider can move by the drag's rule before it folds anything, and whose window it changes
export function rangesOf(live: Live, fitted: Fitted, sizeOf: SizeOf, room: Room): void {
  const byPath = new Map<string, LiveSplit>()
  const walk = (at: Live) => {
    if (at.kind === 'leaf') return
    byPath.set(at.path.join('.'), at)
    at.kids.forEach(walk)
  }
  walk(live)
  for (const divider of fitted.dividers) if (!divider.still) range(divider, byPath.get(divider.path.join('.'))!, { fitted, sizeOf, room, row: divider.axis === 'row' })
}

function range(divider: Divider, split: LiveSplit, asked: Asked): void {
  const axis = axisOf(asked.row)
  const at = split.idx.indexOf(divider.index)
  const note = split.kids.findIndex(containsEditor)
  const slack = (i: number) => {
    const kid = split.kids[i]!
    if (kid.kind === 'leaf' && (kid.folded || kid.key === EDITOR)) return 0
    return Math.max(0, extent(kid, asked.fitted, asked.row) - spanOf(kid, axis, asked.sizeOf, asked.room, axis).min)
  }
  if (note < 0) {
    const all = split.kids.map((_, i) => i)
    divider.less = all.slice(0, at + 1).reduce((a, i) => a + slack(i), 0)
    divider.more = all.slice(at + 1).reduce((a, i) => a + slack(i), 0)
    return
  }
  const owner = note > at ? at : at + 1
  const before = owner === at
  const { units, note: spare } = growthOf(split, owner, note, asked)
  const grow = units.reduce((a, unit) => a + unit.slack, spare)
  const own = split.kids[owner]!
  const shrink = own.kind === 'leaf' && own.folded ? 0 : slack(owner)
  divider.owner = before ? 'before' : 'after'
  divider.more = before ? grow : shrink
  divider.less = before ? shrink : grow
}
