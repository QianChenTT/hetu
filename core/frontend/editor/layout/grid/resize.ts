// A divider's drag. A divider belongs to one window, the child of its split on the side away from the note, and a drag changes
// that window's size. Growing it takes from the note down to its least, then from the windows between, nearest the divider
// first, each in turn down past its least to its strip. Nothing past the note or past the window's far side
// gives. Shrinking it gives the room to the note. A split with no note trades between its two sides, nearest first. Under its
// least a window follows the pointer down to its strip and settles when let go: past halfway folded, else at its least. A
// strip opens the same way backwards, and dragged on toward the edge it goes to the queue. Every step is worked out from the
// arrangement and fit the drag began with, so a pointer back at its start leaves them as they were. Folding stores nothing, so
// a window opens at the px it had
import type { Arrangement, Divider, Fitted, Key, Node } from './types.ts'
import { OPEN_DRAG, SQUISH, SQUISH_AT_EDGE, STRIP } from './types.ts'
import { containsEditor, leavesIn, type Live, liveOf, shareOf, type SizeOf, spanOf, unfolded, wantOf } from './spans.ts'
import { roomOf } from './fit.ts'
import { heldIn, unheld } from './kept-sizes.ts'
import { type Asked, type Chain, extent, growthOf, type LiveSplit, type Unit, unitsIn } from './chain.ts'
import { leavesOf, replacedAt, shelveWindow, splitAt } from './tree.ts'

const EPS = 1e-6
// A stored size within this of what is drawn needs no write
const SAME = 0.5

// What a drag is now: the arrangement and the windows it holds under their least, at these px
export type Drag = { arrangement: Arrangement, pulled: Map<Key, number> }

type Slot = { path: number[], index: number, px: number }
type At = Asked & { arrangement: Arrangement, split: LiveSplit, spine: LiveSplit[], at: number, release: boolean }

const still = (a: At): Drag => ({ arrangement: a.arrangement, pulled: new Map() })
const slotOf = (path: readonly number[], index: number): string => `${path.join('.')}:${index}`
const order = (from: number, to: number): number[] => Array.from({ length: Math.abs(to - from) }, (_, i) => (to > from ? from + i : from - i))

function withSizes(arrangement: Arrangement, writes: readonly Slot[], folded: Key[]): Arrangement {
  let root: Node = arrangement.root
  let kept = arrangement
  for (const { path, index, px } of writes) {
    const split = splitAt(root, path)!
    const sizes = split.children.map((_, i) => split.sizes?.[i] ?? null)
    sizes[index] = px
    root = replacedAt(root, path, { ...split, sizes })
    // What the drag sized is kept at its new size from now on
    kept = unheld(kept, leavesOf(split.children[index]!), split.axis)
  }
  return { ...kept, root, folded }
}

const refolded = (a: At, open: Key | null, close: ReadonlySet<Key>): Key[] =>
  [...a.arrangement.folded.filter(key => key !== open), ...close]

const shut = (kid: Live): boolean => kid.kind === 'split' && kid.shut === true

// A window by itself on the split's axis, or a part folded whole, its strips undone
const opened = (kid: Live): Live => (kid.kind === 'leaf' || kid.shut ? unfolded(kid) : kid)

// part: the windows of a part folded whole, which is a strip no window of its own stands for
type Own = { kid: Live, leaf: (Live & { kind: 'leaf' }) | null, part: Key[] | null, strip: boolean, size: number, min: number, index: number }

const openPart = (a: At, part: readonly Key[]): At => ({ ...a, arrangement: { ...a.arrangement, folded: a.arrangement.folded.filter(key => !part.includes(key)) } })

function own(a: At, i: number): Own {
  const kid = a.split.kids[i]!
  const leaf = kid.kind === 'leaf' ? kid : null
  const part = shut(kid) ? leavesIn(kid).map(each => each.key) : null
  const strip = leaf?.folded === true || part !== null
  const axis = a.split.axis
  return { kid, leaf, part, strip, size: strip ? STRIP : extent(kid, a.fitted, a.row), min: spanOf(opened(kid), axis, a.sizeOf, a.room, axis).min, index: a.split.idx[i]! }
}

// A strip dragged on toward its edge by enough goes to the queue. low: the edge is left or up
function squished(a: At, key: Key, past: number, low: boolean): Drag {
  const box = a.fitted.strips.get(key)
  const outer = box !== undefined && (low
    ? (a.row ? box.x : box.y) <= EPS
    : (a.row ? box.x + box.width >= a.room.width - EPS : box.y + box.height >= a.room.height - EPS))
  return past >= (outer ? SQUISH_AT_EDGE : STRIP + SQUISH) - EPS ? { arrangement: shelveWindow(a.arrangement, key), pulled: new Map() } : still(a)
}

// Every size the drag means on the splits along the way to the note, written where the arrangement doesn't already give it
function written(a: At, intended: ReadonlyMap<string, Slot>, folded: ReadonlySet<Key>, skip: ReadonlySet<string>): Slot[] {
  const axis = a.split.axis
  const writes: Slot[] = []
  const seen = new Set<string>()
  for (const split of a.spine) {
    split.kids.forEach((kid, i) => {
      const slot = slotOf(split.path, split.idx[i]!)
      seen.add(slot)
      if (skip.has(slot) || containsEditor(kid) || (kid.kind === 'leaf' && (folded.has(kid.key) || (kid.folded && !intended.has(slot)))) || (shut(kid) && !intended.has(slot))) return
      const px = intended.get(slot)?.px ?? extent(kid, a.fitted, a.row)
      const want = wantOf(opened(kid), axis, split.sizes[i]!, a.sizeOf, a.room, axis)
      if (Math.abs(px - want) > SAME) writes.push({ path: split.path, index: split.idx[i]!, px })
    })
  }
  for (const [slot, each] of intended) if (!seen.has(slot) && !skip.has(slot)) writes.push(each)
  return writes
}

// The sizes after `need` px are taken from the units in order, each to its least
function taken(units: readonly Unit[], need: number, intended: Map<string, Slot>): void {
  let left = need
  for (const unit of units) {
    const take = Math.max(0, Math.min(left, unit.slack))
    left -= take
    if (take > 0) intended.set(slotOf(unit.path, unit.index), { path: unit.path, index: unit.index, px: unit.size - take })
  }
}

// The split holds the note: the window on the divider's far side from it changes
function owned(a: At, note: number, delta: number): Drag {
  const owner = note > a.at ? a.at : a.at + 1
  const before = owner === a.at
  const grow = before ? delta : -delta
  const me = own(a, owner)
  // A part folded whole opens once the pointer is where its edge would be at its least
  if (me.part !== null) return grow < me.min - STRIP ? still(a) : grown(openPart(a, me.part), note, owner, grow, me)
  if (me.strip) {
    if (grow < 0) return squished(a, me.leaf!.key, -grow, before)
    if (grow < OPEN_DRAG) return still(a)
  }
  if (grow > 0) return grown(a, note, owner, grow, me)
  return shrunk(a, owner, -grow, me)
}

function shrunk(a: At, owner: number, by: number, me: Own): Drag {
  const slot = slotOf(a.split.path, me.index)
  let target = me.size - by
  const pulled = new Map<Key, number>()
  if (me.leaf !== null && target < me.min - EPS) {
    target = Math.max(STRIP, target)
    if (!a.release) pulled.set(me.leaf.key, target)
    else if (target < (STRIP + me.min) / 2) return { arrangement: { ...a.arrangement, folded: [...a.arrangement.folded, me.leaf.key] }, pulled }
    else target = me.min
  } else target = Math.max(target, Math.min(me.size, me.min))
  if (Math.abs(target - me.size) < EPS) return still(a)
  const intended = new Map([[slot, { path: a.split.path, index: me.index, px: target }]])
  const skip = new Set(pulled.size > 0 ? [slot] : [])
  return { arrangement: withSizes(a.arrangement, written(a, intended, new Set(), skip), a.arrangement.folded), pulled }
}

// The note gives down to its least, then each window between in turn, nearest the divider first: to its least and on under it
// px for px to its strip, so the dragged edge never leaves the pointer. Only once that one is a strip does the next give. Let
// go past halfway it folds, else it springs back to its least and the dragged window gives that room back
function pushed(chain: Chain, grow: number, release: boolean) {
  const intended = new Map<string, Slot>()
  const pulled = new Map<Key, number>()
  const folding = new Set<Key>()
  let by = Math.min(grow, chain.note)
  for (const unit of chain.units) {
    let left = grow - by
    if (left <= EPS) break
    const slot = slotOf(unit.path, unit.index)
    const take = Math.min(left, unit.slack)
    const least = unit.size - unit.slack
    by += take
    left -= take
    if (unit.key === null || unit.under <= EPS || left <= EPS) {
      if (take > 0) intended.set(slot, { path: unit.path, index: unit.index, px: unit.size - take })
      continue
    }
    const under = Math.min(left, unit.under)
    const px = least - under
    if (px > STRIP + EPS && release && px >= (STRIP + least) / 2) {
      intended.set(slot, { path: unit.path, index: unit.index, px: least })
      break
    }
    if (release && px < (STRIP + least) / 2) {
      // Folded from partway the edge stays at the pointer and the note has what is left of the window
      folding.add(unit.key)
    } else pulled.set(unit.key, px)
    by += under
  }
  return { intended, pulled, folding, by }
}

function grown(a: At, note: number, owner: number, grow: number, me: Own): Drag {
  const chain = growthOf(a.split, owner, note, a)
  const { intended, pulled, folding, by } = pushed(chain, grow, a.release)
  if (by <= EPS) return still(a)
  const target = me.size + by
  if (me.leaf !== null && target < me.min - EPS) {
    if (!a.release) pulled.set(me.leaf.key, target)
    else if (target < (STRIP + me.min) / 2 || grow >= me.min - me.size - EPS) return still(a)
    else return grown(a, note, owner, me.min - me.size, me)
  }
  const slot = slotOf(a.split.path, me.index)
  intended.set(slot, { path: a.split.path, index: me.index, px: target })
  const held = new Set(chain.units.filter(unit => unit.key !== null && pulled.has(unit.key)).map(unit => slotOf(unit.path, unit.index)))
  if (me.leaf !== null && pulled.has(me.leaf.key)) held.add(slot)
  const writes = written(a, intended, folding, held)
  // A strip still under its least stays one to the splits above until it is let go
  const open = me.strip && me.leaf !== null && pulled.has(me.leaf.key) ? null : me.leaf?.key ?? null
  return { arrangement: withSizes(a.arrangement, writes, refolded(a, open, folding)), pulled }
}

// No note in the split: the divider trades, the side it moves away from growing by its nearest and the other giving nearest
// first, its nearest going under its least once nothing else there can give
function traded(a: At, delta: number): Drag {
  const low = delta > 0
  const by = Math.abs(delta)
  const grower = low ? a.at : a.at + 1
  const givers = low ? order(a.at + 1, a.split.kids.length) : order(a.at, -1)
  const near = own(a, givers[0]!)
  if (near.strip) return near.leaf === null ? still(a) : squished(a, near.leaf.key, by, !low)
  const me = own(a, grower)
  if (me.part !== null ? by < me.min - STRIP : me.strip && by < OPEN_DRAG) return still(a)
  if (me.part !== null) a = openPart(a, me.part)
  const units = unitsIn(a.split, givers, a, !low)
  const spare = units.reduce((sum, unit) => sum + unit.slack, 0)
  // A strip opens with what the others can spare: no window goes under its least to make its room
  let under = !me.strip && near.leaf !== null && by > spare ? Math.min(by - spare, near.min - STRIP) : 0
  let moved = Math.min(by, spare + under)
  const folding = new Set<Key>()
  if (under > 0 && a.release) {
    if (near.min - under < (STRIP + near.min) / 2) {
      folding.add(near.leaf!.key)
      moved = spare + near.min - STRIP
    } else moved = spare
    under = 0
  }
  if (moved <= EPS) return still(a)
  const target = me.size + moved
  const pulled = new Map<Key, number>()
  if (me.leaf !== null && target < me.min - EPS) {
    if (!a.release) pulled.set(me.leaf.key, target)
    else if (target < (STRIP + me.min) / 2 || by >= me.min - me.size - EPS) return still(a)
    else return traded(a, low ? me.min - me.size : me.size - me.min)
  }
  if (under > 0) pulled.set(near.leaf!.key, near.min - under)
  const intended = new Map<string, Slot>()
  taken(units, folding.size > 0 || under > 0 ? Infinity : moved, intended)
  intended.set(slotOf(a.split.path, me.index), { path: a.split.path, index: me.index, px: target })
  const folded = refolded(a, me.strip && me.leaf !== null && pulled.has(me.leaf.key) ? null : me.leaf?.key ?? null, folding)
  return { arrangement: withSizes(a.arrangement, shares(a, intended, new Set(folded), pulled), folded), pulled }
}

// A split with no note stores what its windows are drawn at. With one of them folded or waiting, the others keep the sum of
// what they wanted, so the hidden one comes back with its share
function shares(a: At, intended: ReadonlyMap<string, Slot>, folded: ReadonlySet<Key>, pulled: ReadonlyMap<Key, number>): Slot[] {
  const axis = a.split.axis
  const shown = a.split.kids.flatMap((kid, i) => {
    if (kid.kind === 'leaf' && (folded.has(kid.key) || pulled.has(kid.key))) return []
    if (shut(kid) && !intended.has(slotOf(a.split.path, a.split.idx[i]!))) return []
    const px = intended.get(slotOf(a.split.path, a.split.idx[i]!))?.px ?? extent(kid, a.fitted, a.row)
    return [{ path: a.split.path, index: a.split.idx[i]!, px, want: shareOf(opened(kid), axis, a.split.sizes[i]!, a.sizeOf, a.room) }]
  })
  const hidden = a.split.kids.some((kid, i) => (kid.kind === 'leaf' && folded.has(kid.key)) || (shut(kid) && !intended.has(slotOf(a.split.path, a.split.idx[i]!)))) || a.split.idx.length < splitAt(a.arrangement.root, a.split.path)!.children.length
  if (!hidden) return shown.filter(each => Math.abs(each.px - each.want) > SAME)
  const total = shown.reduce((sum, each) => sum + each.px, 0)
  const wanted = shown.reduce((sum, each) => sum + each.want, 0)
  return total > 0 ? shown.map(each => ({ ...each, px: each.px * wanted / total })) : []
}

// The splits along the axis on the way from the root to the note
function spineOf(live: Live, axis: LiveSplit['axis']): LiveSplit[] {
  if (live.kind === 'leaf') return []
  const next = live.kids.find(containsEditor)
  return [...(live.axis === axis && next !== undefined ? [live] : []), ...(next === undefined ? [] : spineOf(next, axis))]
}

function splitOf(live: Live, path: readonly number[]): LiveSplit | null {
  if (live.kind === 'leaf') return null
  if (live.path.length === path.length && live.path.every((each, i) => each === path[i])) return live
  for (const kid of live.kids) {
    const found = splitOf(kid, path)
    if (found) return found
  }
  return null
}

function move(arrangement: Arrangement, divider: Divider, delta: number, fitted: Fitted, sizeOf: SizeOf, release: boolean): Drag {
  const none: Drag = { arrangement, pulled: new Map() }
  if (!Number.isFinite(delta) || Math.abs(delta) < EPS) return none
  const live = liveOf(arrangement.root, new Set(fitted.queued), new Set(arrangement.folded), undefined, heldIn(arrangement, roomOf(fitted)))
  const split = live === null ? null : splitOf(live, divider.path)
  const at = split?.idx.indexOf(divider.index) ?? -1
  if (live === null || split === null || split.shut || at < 0 || at >= split.kids.length - 1) return none
  const a: At = { arrangement, fitted, sizeOf, room: roomOf(fitted), row: split.axis === 'row', split, spine: spineOf(live, split.axis), at, release }
  const note = split.kids.findIndex(containsEditor)
  return note < 0 ? traded(a, delta) : owned(a, note, delta)
}

// The drag while the pointer holds the divider delta px from where it began
export function dragged(arrangement: Arrangement, divider: Divider, delta: number, fitted: Fitted, sizeOf: SizeOf): Drag {
  return move(arrangement, divider, delta, fitted, sizeOf, false)
}

// The drag let go at delta px, or one arrow key's step
export function dragEnd(arrangement: Arrangement, divider: Divider, delta: number, fitted: Fitted, sizeOf: SizeOf): Arrangement {
  return move(arrangement, divider, delta, fitted, sizeOf, true).arrangement
}
