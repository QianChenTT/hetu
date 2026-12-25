// The tree as laid out and what each part of it needs on an axis: a window's least, preferred and most from its views'
// manifests, a strip's fixed width and what a part wants of the room it shares. Read by fit and by a divider's drag
import type { Arrangement, Axis, KeptSizes, Key, Node, Pulled, Size } from './types.ts'
import { DIVIDER, EDITOR, EDITOR_SIZE, FLOOR_HEIGHT, FLOOR_WIDTH, HINT_SHARE, STRIP, VIEW_MIN_HEIGHT, VIEW_MIN_WIDTH } from './types.ts'
import { tabsOf } from './tree.ts'

export type Room = { width: number, height: number }
export type SizeOf = (key: Key) => Size
// A window's or a subtree's room on one axis, in px
export type Span = { min: number, pref: number, max: number }

// Queued leaves pruned away and one-child splits dissolved, each kept child remembering its index among its siblings and its
// stored size, each split its path, so a drag can name the stored split it writes. pulled is the px a drag holds a window at
// under its least. shut is a part with every window folded that stands across its parent split: it is folded itself, one
// strip deep along that split
export type Live =
  | { kind: 'leaf', key: Key, keys: Key[], folded: boolean, pulled?: number }
  | { kind: 'split', axis: Axis, kids: Live[], idx: number[], path: number[], sizes: (number | null)[], shut?: true }

export const leavesIn = (live: Live): (Live & { kind: 'leaf' })[] => (live.kind === 'leaf' ? [live] : live.kids.flatMap(leavesIn))

export function liveOf(node: Node, skip: ReadonlySet<Key>, folded: ReadonlySet<Key>, pulled?: Pulled, held: KeptSizes['px'] = {}, path: number[] = []): Live | null {
  if (node.kind === 'leaf') {
    if (skip.has(node.key)) return null
    const held = pulled?.get(node.key)
    return { kind: 'leaf', key: node.key, keys: tabsOf(node), folded: folded.has(node.key), ...(held === undefined ? {} : { pulled: held }) }
  }
  const kids: Live[] = []
  const idx: number[] = []
  node.children.forEach((child, i) => {
    const kept = liveOf(child, skip, folded, pulled, held, [...path, i])
    if (kept) { kids.push(kept); idx.push(i) }
  })
  if (kids.length === 0) return null
  if (kids.length === 1) return kids[0]!
  kids.forEach((kid, i) => {
    if (kid.kind === 'split' && kid.axis !== node.axis && leavesIn(kid).every(leaf => leaf.folded && leaf.pulled === undefined)) kids[i] = { ...kid, shut: true }
  })
  // Beside the note, what a part is kept at stands for what it wants. A split with no note shares its own room anew
  const beside = kids.some(containsEditor)
  const sizes = idx.map((i, at) => (beside && !containsEditor(kids[at]!) ? keptAt(kids[at]!, node.axis, held) : null) ?? node.sizes?.[i] ?? null)
  return { kind: 'split', axis: node.axis, kids, idx, path, sizes }
}

function keptAt(live: Live, axis: Axis, held: KeptSizes['px']): number | null {
  const keys = (each: Live): Key[] => (each.kind === 'leaf' ? each.keys : each.kids.flatMap(keys))
  const dim = axis === 'row' ? 'width' : 'height'
  const all = keys(live).flatMap(key => held[key]?.[dim] ?? [])
  return all.length === 0 ? null : Math.max(...all)
}

export function containsEditor(live: Live): boolean {
  return live.kind === 'leaf' ? live.key === EDITOR : live.kids.some(containsEditor)
}

// One axis of a view's size with the defaults, the share cap and the floor applied. The editor's minimum is never below its own
function viewSpan(key: Key, dim: Axis, sizeOf: SizeOf, room: Room): Span {
  const size = sizeOf(key)
  const part = dim === 'row' ? size.width : size.height
  if (key === EDITOR) {
    const base = (dim === 'row' ? EDITOR_SIZE.width : EDITOR_SIZE.height) ?? {}
    const min = Math.max(base.min ?? 0, Math.ceil(part?.min ?? 0))
    const pref = Math.max(min, part?.preferred ?? base.preferred ?? min)
    return { min, pref, max: Math.max(pref, part?.max ?? base.max ?? Infinity) }
  }
  const cap = HINT_SHARE * (dim === 'row' ? room.width : room.height)
  const fallback = dim === 'row' ? VIEW_MIN_WIDTH : VIEW_MIN_HEIGHT
  const floor = dim === 'row' ? FLOOR_WIDTH : FLOOR_HEIGHT
  const min = part?.min === undefined ? fallback : Math.max(floor, Math.min(Math.ceil(part.min), Math.floor(cap)))
  const pref = Math.max(min, part?.preferred ?? min)
  return { min, pref, max: Math.max(pref, part?.max ?? Infinity) }
}

// A window's: the largest least, the largest preferred and the largest most of all its views, hidden tabs counted so picking
// one moves nothing
function leafSpan(keys: readonly Key[], dim: Axis, sizeOf: SizeOf, room: Room): Span {
  const spans = keys.map(key => viewSpan(key, dim, sizeOf, room))
  const min = Math.max(...spans.map(s => s.min))
  const pref = Math.max(min, ...spans.map(s => s.pref))
  return { min, pref, max: Math.max(pref, ...spans.map(s => s.max)) }
}

// A subtree's room on an axis. A folded window is a strip along its split's axis and fills the other
export function spanOf(live: Live, dim: Axis, sizeOf: SizeOf, room: Room, within: Axis | null = null): Span {
  if (live.kind === 'leaf') {
    if (live.folded) return dim === within ? { min: STRIP, pref: STRIP, max: STRIP } : { min: 0, pref: 0, max: Infinity }
    const span = leafSpan(live.keys, dim, sizeOf, room)
    // Held under its least by a drag, its least is that px to every split above, so what it gave is free to the one that pushed
    return live.pulled === undefined || dim !== within ? span : { ...span, min: Math.min(span.min, live.pulled) }
  }
  if (live.shut) return dim === within ? { min: STRIP, pref: STRIP, max: STRIP } : { min: 0, pref: 0, max: Infinity }
  const spans = live.kids.map(kid => spanOf(kid, dim, sizeOf, room, live.axis))
  if (dim === live.axis) {
    const gaps = DIVIDER * (spans.length - 1)
    return {
      min: spans.reduce((a, s) => a + s.min, gaps),
      pref: spans.reduce((a, s) => a + s.pref, gaps),
      max: spans.reduce((a, s) => a + s.max, gaps),
    }
  }
  const min = Math.max(...spans.map(s => s.min))
  // Stacked windows share the cross axis, so the stack can grow while any one of them can
  const max = Math.max(min, ...spans.map(s => s.max))
  return { min, pref: Math.min(max, Math.max(min, ...spans.map(s => s.pref))), max }
}

export const unfolded = (live: Live): Live => (live.kind === 'leaf' ? { ...live, folded: false } : { ...live, shut: undefined, kids: live.kids.map(unfolded) })

// A child's share where the split holds no note: the px it was given as they stand, a least being held by the sharing itself,
// else what it wants
export function shareOf(live: Live, dim: Axis, stored: number | null, sizeOf: SizeOf, room: Room): number {
  const fixed = live.kind === 'leaf' ? live.folded || live.pulled !== undefined : live.shut === true
  return stored !== null && !fixed ? stored : wantOf(live, dim, null, sizeOf, room)
}

// What a child of a split along `dim` wants of it: its stored px, or its preferred (held to the manifest's most) until the
// person sized it. The part holding the note wants the note at its least and everything else in it at what it wants
export function wantOf(live: Live, dim: Axis, stored: number | null, sizeOf: SizeOf, room: Room, within: Axis = dim): number {
  if (live.kind === 'leaf' && dim === within) {
    if (live.pulled !== undefined) return live.pulled
    if (live.folded) return STRIP
  }
  if (live.kind === 'split' && live.shut && dim === within) return STRIP
  const span = spanOf(live, dim, sizeOf, room, within)
  const inner = (): number => {
    const split = live as Live & { kind: 'split' }
    return split.kids.reduce((a, kid, i) => a + wantOf(kid, dim, split.sizes[i]!, sizeOf, room, split.axis), DIVIDER * (split.kids.length - 1))
  }
  if (containsEditor(live)) {
    if (live.kind === 'leaf') return span.min
    if (live.axis === dim) return Math.max(span.min, inner())
    return Math.max(span.min, ...live.kids.filter(containsEditor).map(kid => wantOf(kid, dim, null, sizeOf, room, live.axis)))
  }
  if (stored !== null) return Math.max(stored, span.min)
  if (live.kind === 'split' && live.axis === dim) return Math.max(span.min, inner())
  // A stack prefers what its views prefer whether or not one is folded, so a fold moves nothing outside it
  const open = live.kind === 'leaf' ? span : spanOf(unfolded(live), dim, sizeOf, room, within)
  return Math.min(open.max, Math.max(span.min, open.pref))
}
