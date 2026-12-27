// fit: the tree laid into a room. Minimums first and the queue by room, then each child of a split takes the px the person
// gave it or its preferred size and the note's part takes the rest
import type { Arrangement, Axis, Box, Divider, Edge, Fitted, Key, Options, Size } from './types.ts'
import { DIVIDER, EDITOR, STRIP, VIEW_MIN_HEIGHT, VIEW_MIN_WIDTH } from './types.ts'
import { tabsOf, windowOf, windowsOf } from './tree.ts'
import { containsEditor, leavesIn, type Live, liveOf, type Room, type SizeOf, type Span, shareOf, spanOf, wantOf } from './spans.ts'
import { rangesOf } from './chain.ts'
import { heldIn } from './kept-sizes.ts'
export type { Room, SizeOf } from './spans.ts'

const EPS = 1e-6

// What a window's views declare together, as the verdict on its box reads it
export function windowSize(keys: readonly Key[], sizeOf: SizeOf): Size {
  if (keys.length === 1) return sizeOf(keys[0] as Key)
  const axis = (dim: 'width' | 'height', least: number) => {
    const parts = keys.map(key => sizeOf(key)[dim])
    const min = Math.max(...parts.map(part => part?.min ?? least))
    const max = parts.every(part => part?.max !== undefined) ? Math.max(...parts.map(part => part!.max!)) : undefined
    return max === undefined ? { min } : { min, max }
  }
  return { width: axis('width', VIEW_MIN_WIDTH), height: axis('height', VIEW_MIN_HEIGHT) }
}

type Item = Span

// Give what is left over evenly to those not at their max, else evenly to any that can move
function spill(sizes: number[], items: Item[], free: number): void {
  if (free <= EPS) return
  const pick = (test: (item: Item, i: number) => boolean) => items.map((_, i) => i).filter(i => items[i].min < items[i].max && test(items[i], i))
  let to = pick((item, i) => sizes[i] < item.max - EPS)
  if (to.length === 0) to = pick(() => true)
  for (const i of to) sizes[i] += free / to.length
}

// A split with no note: each child its share, in the ratio of what it wants, of what the fixed ones leave, a child out of its
// range held at the edge of it and the rest shared again among the others
function weighed(items: Item[], total: number, weights: number[]): number[] {
  const sizes: number[] = items.map(() => NaN)
  const held = new Set<number>()
  items.forEach((item, i) => { if (item.max - item.min <= EPS) { sizes[i] = item.min; held.add(i) } })
  for (let round = 0; round <= items.length; round++) {
    const loose = items.map((_, i) => i).filter(i => !held.has(i))
    if (loose.length === 0) break
    const spare = total - [...held].reduce((a, i) => a + sizes[i], 0)
    const sum = loose.reduce((a, i) => a + weights[i], 0)
    const target = (i: number) => sum > 0 ? weights[i] / sum * spare : spare / loose.length
    const under = loose.filter(i => target(i) < items[i].min - EPS)
    const over = loose.filter(i => target(i) > items[i].max + EPS)
    // Hold the side that is short of room first so a squeezed child doesn't pull the rest below their own minimum
    const bad = under.length > 0 && under.length >= over.length ? under : over.length > 0 ? over : under
    if (bad.length === 0) { loose.forEach(i => { sizes[i] = target(i) }); break }
    for (const i of bad) { sizes[i] = Math.min(items[i].max, Math.max(items[i].min, target(i))); held.add(i) }
  }
  items.forEach((item, i) => { if (Number.isNaN(sizes[i])) sizes[i] = item.min })
  spill(sizes, items, total - sizes.reduce((a, b) => a + b, 0))
  return sizes
}

// A split with the note: every other child has what it wants and the note's part the rest. With the note under its least they
// give down to their least in proportion to what each can give, for this drawing only
function noted(items: Item[], wants: number[], total: number, note: number): number[] {
  const others = wants.reduce((a, w, i) => (i === note ? a : a + w), 0)
  if (total - others >= wants[note]! - EPS) return wants.map((w, i) => (i === note ? total - others : w))
  const gives = wants.map((w, i) => Math.max(0, w - items[i]!.min))
  const giving = gives.reduce((a, b) => a + b, 0)
  const deficit = others + wants[note]! - total
  if (deficit >= giving - EPS) return items.map(item => item.min)
  return wants.map((w, i) => w - deficit * gives[i]! / giving)
}

// Whole pixels that still add up to the total
function snapped(sizes: number[], total: number): number[] {
  if (!Number.isInteger(total) || Math.abs(sizes.reduce((a, b) => a + b, 0) - total) > 1e-4) return sizes
  const floors = sizes.map(Math.floor)
  let left = total - floors.reduce((a, b) => a + b, 0)
  const order = sizes.map((s, i) => ({ i, frac: s - floors[i] })).sort((a, b) => b.frac - a.frac)
  for (const { i, frac } of order) {
    if (left <= 0 || frac < EPS) break
    floors[i] += 1
    left -= 1
  }
  return floors
}

export function allocate(live: Live & { kind: 'split' }, along: number, sizeOf: SizeOf, room: Room): { sizes: number[], spans: Span[] } {
  const held = live.kids.map(kid => (kid.kind === 'leaf' ? kid.pulled : undefined))
  const spans = live.kids.map((kid, i): Span => {
    const px = held[i]
    return px === undefined ? spanOf(kid, live.axis, sizeOf, room, live.axis) : { min: px, pref: px, max: px }
  })
  const total = along - DIVIDER * (live.kids.length - 1)
  const note = live.kids.findIndex(containsEditor)
  const wants = live.kids.map((kid, i) => held[i] ?? (note < 0 ? shareOf : wantOf)(kid, live.axis, live.sizes[i]!, sizeOf, room))
  // A size the person gave may pass the manifest's most. A strip's width is its own
  const items = spans.map((span, i) => (live.sizes[i] === null || span.max === span.min ? span : { ...span, max: Infinity }))
  const raw = note >= 0 ? noted(spans, wants, total, note) : weighed(items, total, wants)
  return { sizes: snapped(raw, total), spans }
}

// The edge a strip folds toward: away from the note where its split holds it, else the nearer end
function edgeOf(axis: Axis, i: number, count: number, note: number): Edge {
  const first = note >= 0 && i !== note ? i < note : i * 2 < count - 1
  return axis === 'row' ? (first ? 'left' : 'right') : (first ? 'top' : 'bottom')
}

// How much of a declared minimum is above what a view gets with nothing declared, the larger of the two axes' excess. A view
// that asks for more room than the default goes first among equals
function excess(size: Size): number {
  return Math.max(0, (size.width?.min ?? VIEW_MIN_WIDTH) - VIEW_MIN_WIDTH, (size.height?.min ?? VIEW_MIN_HEIGHT) - VIEW_MIN_HEIGHT)
}

// How the arrangement is ranked: lowest first goes first. A window is ranked by its best view: a view kept on screen by the
// person ranks above one not kept, then the view used longest ago goes first (a press or a key in it, or the person moving it),
// then one not placed by hand before one that was, the larger declared minimum before the smaller, tree order last. Nothing
// here reads what a plugin says at runtime
export function rankOrder(arrangement: Arrangement, sizeOf: SizeOf, options: Options = {}): (a: Key, b: Key) => number {
  const order = new Map<Key, number>()
  const held = new Map<Key, Key[]>()
  windowsOf(arrangement.root).forEach((leaf, at) => {
    for (const key of tabsOf(leaf)) { order.set(key, at); held.set(key, tabsOf(leaf)) }
  })
  const hand = new Set(arrangement.byHand)
  const kept = new Set(options.kept ?? [])
  const views = (key: Key) => held.get(key) ?? [key]
  const keeps = (key: Key) => (views(key).some(each => kept.has(each)) ? 1 : 0)
  const used = (key: Key) => Math.max(0, ...views(key).map(each => arrangement.recent[each] ?? 0))
  const placed = (key: Key) => (views(key).some(each => hand.has(each)) ? 1 : 0)
  const asked = (key: Key) => Math.max(...views(key).map(each => excess(sizeOf(each))))
  return (a, b) => keeps(a) - keeps(b)
    || used(a) - used(b)
    || placed(a) - placed(b)
    || asked(b) - asked(a)
    || (order.get(a) ?? 0) - (order.get(b) ?? 0)
}

// Whether every window of the tree fits at its least, which costs far less to ask than a fit that has to choose who waits
export function hasRoomForAll({ root, folded }: Arrangement, sizeOf: SizeOf, room: Room): boolean {
  const live = liveOf(root, new Set(), new Set(folded))
  return live === null || (spanOf(live, 'row', sizeOf, room).min <= room.width + EPS && spanOf(live, 'column', sizeOf, room).min <= room.height + EPS)
}

// The views that wait for want of room, lowest ranked first: the lowest ranked whose removal frees the squeezed axis goes,
// then those that fit again with the rest gone come back, highest ranked first, so nothing waits that need not
export function queueFor(arrangement: Arrangement, sizeOf: SizeOf, room: Room, options: Options = {}): Key[] {
  // A window a drag holds under its least needs no more than a strip, so nothing waits for it
  const folded = new Set([...arrangement.folded, ...(options.pulled?.keys() ?? [])])
  const rank = rankOrder(arrangement, sizeOf, options)
  const keys = windowsOf(arrangement.root).map(leaf => leaf.key).filter(key => key !== EDITOR)
  const skip = new Set<Key>()
  const need = (without: ReadonlySet<Key>, dim: Axis) => {
    const live = liveOf(arrangement.root, without, folded)
    return live ? spanOf(live, dim, sizeOf, room).min : 0
  }
  const squeezed = (without: ReadonlySet<Key>): Axis | null =>
    need(without, 'row') > room.width + EPS ? 'row' : need(without, 'column') > room.height + EPS ? 'column' : null
  for (let guard = 0; guard <= keys.length; guard++) {
    const dim = squeezed(skip)
    if (dim === null) break
    const now = need(skip, dim)
    const frees = keys.filter(key => !skip.has(key) && need(new Set([...skip, key]), dim) < now - EPS).sort(rank)
    if (frees.length === 0) break
    skip.add(frees[0])
  }
  for (const key of [...skip].sort(rank).reverse()) {
    skip.delete(key)
    if (squeezed(skip) !== null) skip.add(key)
  }
  return [...skip].sort(rank)
}

export type Laid = { fitted: Fitted, overflow: boolean }

export function lay(arrangement: Arrangement, sizeOf: SizeOf, room: Room, options: Options = {}): Laid {
  // A window waits whole, every one of its views
  const queued = queueFor(arrangement, sizeOf, room, options).flatMap(key => tabsOf(windowOf(arrangement.root, key)!))
  const folded = new Set(arrangement.folded)
  const windows = new Map<Key, Box>()
  const strips = new Map<Key, Box & { edge: Edge }>()
  const dividers: Divider[] = []
  const folds = new Map<Key, { edge: Edge, least: number }>()
  const live = liveOf(arrangement.root, new Set(queued), folded, options.pulled, heldIn(arrangement, room))
  let overflow = false
  // A shut part's windows each a strip, side by side along the part's own axis, a line between them that moves nothing
  const stripped = (node: Live & { kind: 'split' }, box: Box, edge: Edge) => {
    const row = node.axis === 'row'
    const leaves = leavesIn(node)
    const total = (row ? box.width : box.height) - DIVIDER * (leaves.length - 1)
    const sizes = snapped(leaves.map(() => total / leaves.length), total)
    let at = row ? box.x : box.y
    leaves.forEach((leaf, i) => {
      place(leaf, row ? { ...box, x: at, width: sizes[i]! } : { ...box, y: at, height: sizes[i]! }, edge)
      at += sizes[i]!
      if (i === leaves.length - 1) return
      dividers.push({ path: node.path, index: i, axis: node.axis, box: row ? { ...box, x: at, width: DIVIDER } : { ...box, y: at, height: DIVIDER }, less: 0, more: 0, still: true })
      at += DIVIDER
    })
  }
  const place = (node: Live, box: Box, edge: Edge | null) => {
    if (node.kind === 'split' && node.shut && edge) return stripped(node, box, edge)
    if (node.kind === 'leaf') {
      if (edge && node.key !== EDITOR) {
        const axis = edge === 'left' || edge === 'right' ? 'row' : 'column'
        folds.set(node.key, { edge, least: spanOf({ ...node, folded: false, pulled: undefined }, axis, sizeOf, room, axis).min })
      }
      if (node.folded && node.pulled === undefined && edge) strips.set(node.key, { ...box, edge })
      else windows.set(node.key, box)
      return
    }
    const row = node.axis === 'row'
    const { sizes } = allocate(node, row ? box.width : box.height, sizeOf, room)
    const note = node.kids.findIndex(containsEditor)
    let at = row ? box.x : box.y
    node.kids.forEach((kid, i) => {
      const part: Box = row ? { ...box, x: at, width: sizes[i] } : { ...box, y: at, height: sizes[i] }
      place(kid, part, edgeOf(node.axis, i, node.kids.length, note))
      at += sizes[i]
      if (i < node.kids.length - 1) {
        const band: Box = row ? { ...box, x: at, width: DIVIDER } : { ...box, y: at, height: DIVIDER }
        dividers.push({ path: node.path, index: node.idx[i]!, axis: node.axis, box: band, less: 0, more: 0 })
        at += DIVIDER
      }
    })
  }
  if (live) {
    if (live.kind === 'leaf') {
      // A lone leaf has no split to fold in: it is the editor's window or a window by itself
      windows.set(live.key, { x: 0, y: 0, width: room.width, height: room.height })
    } else {
      place(live, { x: 0, y: 0, ...room }, null)
    }
    rangesOf(live, { windows, strips, dividers, queued }, sizeOf, room)
    const span = (dim: Axis) => spanOf(live, dim, sizeOf, room).min
    overflow = span('row') > room.width + EPS || span('column') > room.height + EPS
  }
  return { fitted: { windows, strips, dividers, queued, folds }, overflow }
}

// Lay the tree into the room. sizeOf gives each view's declared size (the editor's is EDITOR_SIZE)
export function fit(arrangement: Arrangement, sizeOf: SizeOf, room: Room, options: Options = {}): Fitted {
  return lay(arrangement, sizeOf, room, options).fitted
}

// The room a fitted layout filled: its furthest edges
export function roomOf(fitted: Fitted): Room {
  let width = 0
  let height = 0
  const grow = (box: Box) => { width = Math.max(width, box.x + box.width); height = Math.max(height, box.y + box.height) }
  fitted.windows.forEach(grow)
  fitted.strips.forEach(grow)
  fitted.dividers.forEach(d => grow(d.box))
  return { width, height }
}
