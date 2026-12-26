import { type Line, type Range, RangeSet, type Text } from '@codemirror/state'
import { Decoration, type DecorationSet } from '@codemirror/view'

// The text plugins hide and their widgets, as the rules read them and as CodeMirror draws them. CodeMirror keeps ranges that
// overlap in layers and draws them as elements one inside the other, going through both by recursion. A plugin's marks may
// all overlap, which ran it out of stack or kept it drawing for minutes at every key. So CodeMirror draws a flat set, where
// no range overlaps another, that shows the same, and the rules read every range from a flat list. A widget counts as one
// for the rules only while the human sees it, from where it is drawn (EP-19.36)

// How text hidden within a line is drawn
export const hiddenStyle = Decoration.mark({ class: 'cm-hetu-hidden' })

export type Spot = { from: number, to: number }
// blank is a widget's whose text draws nothing
export type Piece = Spot & { widget: boolean, blank: boolean, task: boolean, group: string | undefined, edge: string | undefined }
// order is the piece's place in the list CodeMirror's own set would answer with, which the rules' first match goes by
type Placed = Piece & { order: number, range: Range<Decoration> }

// Text with a character that draws something of its own. Not one: a space, what Unicode has a page draw as nothing, such as
// zero width characters, joiners, direction marks and fillers, a combining mark that takes no place of its own, a character
// Unicode hasn't assigned, some of which fonts leave blank, Apple's own hints at F860 to F87F and the characters that are
// blank by design. Checked against every character Chromium 156 draws with no ink on macOS. One wrongly left out here only
// stops a delete, one wrongly let in lets a key take text unseen
const SEEN = /[^\s\p{Default_Ignorable_Code_Point}\p{Mn}\p{Cn}\u070f\ufff9-\ufffb\uf860-\uf87f\u2800\ufffc\u{13441}\u{13442}\u{1d159}]/u
export const drawsNothing = (text: string): boolean => !SEEN.test(text)

// The ranges in CodeMirror's layers, all of them by where they start, those replaced or at a point that are drawn, whether
// the human sees nothing on a line, and as the rules read them the pieces by where they start with the furthest end of each
// and those before it, the hidden ranges joined where they touch and the span of each group. doc is the text they were made
// for, null for a set made elsewhere
type Layers = readonly (readonly Range<Decoration>[])[]
type Drawn = { placed: Placed, start: number }
type Index = { layers: Layers, doc: Text | null, all: readonly Placed[], drawn: readonly Drawn[], showsNothing: (line: Line) => boolean, pieces: readonly Placed[], reach: readonly number[], stretches: readonly Spot[], groups: ReadonlyMap<string, Spot> }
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
  return { from, to, widget: spec.widget !== undefined, task: spec.task === true, group: spec.group as string | undefined, edge: spec.edge as string | undefined, order, blank: spec.blank === true, range }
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

// The ranges replaced and the widgets at points that are drawn, each from where it is. Of ranges replaced that overlap, the
// one starting first is drawn whole and the next from where it ends, as CodeMirror does, and of those over one range a
// widget, the later of two. Widgets at one point are all drawn, in their order. One strictly inside a hidden range is off the
// screen with it
function placesOf(all: readonly Placed[]): Drawn[] {
  const inside = insideOf(all.filter(({ range }) => !range.value.point))
  const points = all.filter(({ range }) => range.value.point)
    .sort((a, b) => byStart(a.range, b.range) || a.to - b.to || Number(b.widget) - Number(a.widget) || (a.from === a.to ? a.order - b.order : b.order - a.order))
  const out: Drawn[] = []
  let reach = -1
  for (const placed of points) {
    const { from, to } = placed
    if (from === to ? from < reach : to <= reach) continue
    const start = Math.max(from, reach)
    if (from < to) reach = to
    if (!inside(placed)) out.push({ placed, start })
  }
  return out
}

// Whether a piece that touches a line, or lines, from their start is a widget the human sees on them. One that only ends
// there is drawn above them, over the line break
export const seenOn = (from: number) => (piece: Piece): boolean =>
  piece.widget && !piece.blank && (piece.to > from || piece.from >= from)

// Whether the human sees nothing on a line: no widget on it, and nothing drawn by its text outside the hidden ranges
function showsNothingOf(pieces: readonly Placed[]): (line: Line) => boolean {
  const widgets = pieces.filter(piece => piece.widget && !piece.blank)
  const reach = reachOf(widgets)
  const hidden = joined(pieces.filter(piece => !piece.widget || piece.blank), true)
  return line => {
    const seen = seenOn(line.from)
    for (let at = countOf(widgets.length, at => widgets[at].from <= line.to) - 1; at >= 0 && reach[at] >= line.from; at--) {
      if (seen(widgets[at])) return false
    }
    let left = ''
    let at = line.from
    for (let i = countOf(hidden.length, i => hidden[i].to <= line.from); i < hidden.length && hidden[i].from < line.to; i++) {
      left += line.text.slice(at - line.from, Math.max(at, hidden[i].from) - line.from)
      at = Math.max(at, hidden[i].to)
    }
    return drawsNothing(left + line.text.slice(at - line.from))
  }
}

// The pieces the rules go by. A widget that isn't drawn is none, and one that is starts where it is drawn, but for a task's
// box, whose whole marker the rules keep the caret out of. One that draws nothing is left out at a point, and over a range
// with a text to see it is a hidden range when it takes in a line break or the human sees nothing else on its line. Among
// text the human sees it stays one character, the gap it draws there
function piecesOf(all: readonly Placed[], drawn: readonly Drawn[], doc: Text | null): Placed[] {
  const starts = new Map(drawn.map(({ placed, start }) => [placed, start]))
  const pieces = all.filter(piece => !piece.widget || (starts.has(piece) && !(piece.blank && piece.from === piece.to)))
  const asDrawn = (piece: Placed) => (piece.widget && !piece.task ? { ...piece, from: starts.get(piece)! } : piece)
  const byFrom = (some: Placed[]) => some.sort((a, b) => a.from - b.from)
  const moved = byFrom(pieces.map(asDrawn))
  if (!pieces.some(piece => piece.blank)) return moved
  const showsNothing = showsNothingOf(moved)
  const lines = new Map<number, boolean>()
  const hides = (piece: Placed) => {
    if (doc === null) return true
    const { from, to } = piece
    if (drawsNothing(doc.sliceString(starts.get(piece)!, to))) return false
    const line = doc.lineAt(from)
    if (line.to < to) return true
    let is = lines.get(line.from)
    if (is === undefined) lines.set(line.from, is = showsNothing(line))
    return is
  }
  return byFrom(pieces.map(piece => (piece.blank && hides(piece) ? { ...piece, widget: false } : asDrawn(piece))))
}

function indexed(layers: Layers, doc: Text | null): Index {
  const all = layers.flat().map(pieceOf).sort((a, b) => a.from - b.from)
  const drawn = placesOf(all)
  const sorted = piecesOf(all, drawn, doc)
  const groups = new Map<string, Spot>()
  for (const { group, from, to } of sorted) {
    if (group === undefined) continue
    const span = groups.get(group)
    groups.set(group, span === undefined ? { from, to } : { from: span.from, to: Math.max(span.to, to) })
  }
  return { layers, doc, all, drawn, showsNothing: showsNothingOf(sorted), pieces: sorted, reach: reachOf(sorted), stretches: joined(sorted.filter(piece => !piece.widget), true), groups }
}

// The flat set that shows what a set of hidden ranges and widgets does
export function drawnOf(set: DecorationSet): DecorationSet {
  const { all, drawn } = indexOf(set)
  const out: Range<Decoration>[] = []
  const replaced: Spot[] = []
  for (const { placed: { from, to, range }, start } of drawn) {
    out.push(start === from ? range : range.value.range(start, to))
    if (from < to) replaced.push({ from: start, to })
  }
  const hide = (from: number, to: number) => out.push(hiddenStyle.range(from, to))
  let next = 0
  for (const { from, to } of joined(all.filter(({ range }) => !range.value.point), false)) {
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
function setOf(layers: Layers, doc: Text | null): DecorationSet {
  const set = RangeSet.join(layers.map(layer => Decoration.set(layer)))
  indexes.set(set, indexed(layers, doc))
  return set
}

// The set of hidden ranges and widgets in doc the rules read
export const hiddenSet = (ranges: readonly Range<Decoration>[], doc: Text): DecorationSet => setOf(layersOf(ranges), doc)

// Whether a widget that draws nothing stands over text of a line on which the human sees nothing else
export const blankedOut = (set: DecorationSet, line: Line): boolean =>
  near([set], line.from, line.to).some(piece => piece.blank && !piece.widget && piece.from < line.to && piece.to > line.from) && indexOf(set).showsNothing(line)

// The set without what hides text within the line when the human sees nothing on it, so the line's own text shows
export function bareLine(set: DecorationSet, line: Line): DecorationSet {
  const { layers, doc, pieces, showsNothing } = indexOf(set)
  if (!showsNothing(line)) return set
  const out = new Set(pieces.filter(piece => !piece.widget && piece.from >= line.from && piece.to <= line.to).map(({ range }) => range))
  return setOf(layers.map(layer => layer.filter(range => !out.has(range))).filter(layer => layer.length > 0), doc)
}

// A set made elsewhere is read once as CodeMirror answers it
function indexOf(set: DecorationSet): Index {
  let index = indexes.get(set)
  if (index === undefined) {
    const ranges: Range<Decoration>[] = []
    set.between(0, Infinity, (from, to, value) => {
      ranges.push(value.range(from, to))
    })
    indexes.set(set, index = indexed(layersOf(ranges), null))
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
