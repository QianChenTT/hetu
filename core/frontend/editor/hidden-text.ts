import { type Range, RangeSet } from '@codemirror/state'
import { Decoration, type DecorationSet } from '@codemirror/view'

// The text plugins hide and their widgets, as the rules read them and as CodeMirror draws them. CodeMirror keeps ranges that
// overlap in layers and draws them as elements one inside the other, going through both by recursion. A plugin's marks may
// all overlap, which ran it out of stack or kept it drawing for minutes at every key. So CodeMirror draws a flat set, where
// no range overlaps another, that shows the same, and the rules read every range from a flat list

// How text hidden within a line is drawn
export const hiddenStyle = Decoration.mark({ class: 'cm-hetu-hidden' })

export type Spot = { from: number, to: number }
export type Piece = Spot & { widget: boolean, task: boolean, group: string | undefined, edge: string | undefined }
// order is the piece's place in the list CodeMirror's own set would answer with, which the rules' first match goes by
type Placed = Piece & { order: number, range: Range<Decoration> }

// The ranges in CodeMirror's layers, the pieces by where they start with the furthest end of each and those before it, the
// hidden ranges joined where they touch and the span of each group
type Layers = readonly (readonly Range<Decoration>[])[]
type Index = { layers: Layers, pieces: readonly Placed[], reach: readonly number[], stretches: readonly Spot[], groups: ReadonlyMap<string, Spot> }
const indexes = new WeakMap<DecorationSet, Index>()

const byStart = (a: Range<Decoration>, b: Range<Decoration>) => a.from - b.from || a.value.startSide - b.value.startSide

// How many of the first of count, in order, hold the test
function countOf(count: number, test: (at: number) => boolean): number {
  let low = 0
  let high = count
  while (low < high) {
    const middle = (low + high) >> 1
    if (test(middle)) low = middle + 1
    else high = middle
  }
  return low
}

// Ranges in order of start, those that overlap joined, and with touching those that only touch too
function joined(ranges: readonly Spot[], touching: boolean): Spot[] {
  const out: Spot[] = []
  for (const { from, to } of ranges) {
    const last = out.at(-1)
    if (last !== undefined && (from < last.to || (touching && from === last.to))) last.to = Math.max(last.to, to)
    else out.push({ from, to })
  }
  return out
}

function reachOf(ranges: readonly Spot[]): number[] {
  let reach = -1
  return ranges.map(({ to }) => reach = Math.max(reach, to))
}

// Whether a range lies strictly inside one of those given, which are in order of start
export function insideOf(ranges: readonly Spot[]): (spot: Spot) => boolean {
  const reach = reachOf(ranges)
  return ({ from, to }) => {
    const before = countOf(ranges.length, at => ranges[at].from < from)
    return before > 0 && reach[before - 1] > to
  }
}

function pieceOf(range: Range<Decoration>, order: number): Placed {
  const { from, to, value: { spec } } = range
  return { from, to, widget: spec.widget !== undefined, task: spec.task === true, group: spec.group as string | undefined, edge: spec.edge as string | undefined, order, range }
}

// The layers CodeMirror would keep the ranges in: each goes to the first whose last range it doesn't overlap
function layersOf(given: readonly Range<Decoration>[]): Layers {
  const layers: Range<Decoration>[][] = []
  const ends: number[] = []
  for (const range of [...given].sort(byStart)) {
    let at = 0
    while (at < ends.length && (range.from < ends[at] || (range.from === ends[at] && range.value.startSide < layers[at].at(-1)!.value.endSide))) at++
    if (at === layers.length) layers.push([])
    layers[at].push(range)
    ends[at] = range.to
  }
  return layers
}

function indexed(layers: Layers): Index {
  const sorted = layers.flat().map(pieceOf).sort((a, b) => a.from - b.from)
  const groups = new Map<string, Spot>()
  for (const { group, from, to } of sorted) {
    if (group === undefined) continue
    const span = groups.get(group)
    groups.set(group, span === undefined ? { from, to } : { from: span.from, to: Math.max(span.to, to) })
  }
  return { layers, pieces: sorted, reach: reachOf(sorted), stretches: joined(sorted.filter(piece => !piece.widget), true), groups }
}

// The flat set that shows what a set of hidden ranges and widgets does. Of ranges replaced that overlap, the one starting
// first is drawn whole and the next from where it ends, as CodeMirror does, and of those over one range a widget, the later
// of two. Widgets at one point are all drawn, in their order. A widget strictly inside a hidden range is off the screen with
// it, so it is left out
export function drawnOf(set: DecorationSet): DecorationSet {
  const { pieces } = indexOf(set)
  const styled = pieces.filter(({ range }) => !range.value.point)
  const inside = insideOf(styled)
  const points = pieces.filter(({ range }) => range.value.point)
    .sort((a, b) => byStart(a.range, b.range) || a.to - b.to || Number(b.widget) - Number(a.widget) || (a.from === a.to ? a.order - b.order : b.order - a.order))
  const out: Range<Decoration>[] = []
  const replaced: Spot[] = []
  let reach = -1
  for (const { from, to, range } of points) {
    if (from === to ? from < reach : to <= reach) continue
    const start = Math.max(from, reach)
    if (from < to) reach = to
    if (inside({ from, to })) continue
    out.push(start === from ? range : range.value.range(start, to))
    if (from < to) replaced.push({ from: start, to })
  }
  const hide = (from: number, to: number) => out.push(hiddenStyle.range(from, to))
  let next = 0
  for (const { from, to } of joined(styled, false)) {
    while (next < replaced.length && replaced[next].to <= from) next++
    let at = from
    for (let i = next; i < replaced.length && replaced[i].from < to; i++) {
      if (replaced[i].from > at) hide(at, replaced[i].from)
      at = replaced[i].to
    }
    if (at < to) hide(at, to)
  }
  return Decoration.set(out, true)
}

// Joined layer by layer, since CodeMirror's own way to make a set of them all goes a call deeper for each
function setOf(layers: Layers): DecorationSet {
  const set = RangeSet.join(layers.map(layer => Decoration.set(layer)))
  indexes.set(set, indexed(layers))
  return set
}

// The set of hidden ranges and widgets the rules read
export const hiddenSet = (ranges: readonly Range<Decoration>[]): DecorationSet => setOf(layersOf(ranges))

// The same without the pieces the test holds for
export const without = (set: DecorationSet, test: (piece: Piece) => boolean): DecorationSet =>
  setOf(indexOf(set).layers.map(layer => layer.filter(range => !test(pieceOf(range, 0)))).filter(layer => layer.length > 0))

// A set made elsewhere is read once as CodeMirror answers it
function indexOf(set: DecorationSet): Index {
  let index = indexes.get(set)
  if (index === undefined) {
    const ranges: Range<Decoration>[] = []
    set.between(0, Infinity, (from, to, value) => {
      ranges.push(value.range(from, to))
    })
    indexes.set(set, index = indexed(layersOf(ranges)))
  }
  return index
}

// The pieces that touch from..to
export function near(sets: readonly DecorationSet[], from: number, to: number): Piece[] {
  return sets.flatMap(set => {
    const { pieces, reach } = indexOf(set)
    const out: Placed[] = []
    for (let at = countOf(pieces.length, at => pieces[at].from <= to) - 1; at >= 0 && reach[at] >= from; at--) {
      if (pieces[at].to >= from) out.push(pieces[at])
    }
    return out.sort((a, b) => a.order - b.order)
  })
}

// The stretch of hidden text pos touches, or pos alone. Every place in it draws at one spot on screen
export function spotAt(sets: readonly DecorationSet[], pos: number): Spot {
  let from = pos
  let to = pos
  for (let moved = true; moved;) {
    moved = false
    for (const set of sets) {
      const { stretches } = indexOf(set)
      for (const end of [from, to]) {
        const last = stretches[countOf(stretches.length, at => stretches[at].from <= end) - 1]
        if (last === undefined || last.to < end || (last.from >= from && last.to <= to)) continue
        from = Math.min(from, last.from)
        to = Math.max(to, last.to)
        moved = true
      }
    }
  }
  return { from, to }
}

// The span of a group's hidden ranges and widgets, over every source
export function hullOf(sets: readonly DecorationSet[], group: string): Spot {
  const spans = sets.flatMap(set => indexOf(set).groups.get(group) ?? [])
  return { from: Math.min(...spans.map(span => span.from)), to: Math.max(...spans.map(span => span.to)) }
}
