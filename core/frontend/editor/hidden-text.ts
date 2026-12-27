import { type EditorState, findClusterBreak, type Line, type Range, RangeSet, type Text } from '@codemirror/state'
import { BlockWrapper, Decoration, type DecorationSet, WidgetType } from '@codemirror/view'

// The text plugins hide and their widgets, as the rules read them and as CodeMirror draws them. CodeMirror keeps ranges that
// overlap in layers and draws them as elements one inside the other, going through both by recursion. A plugin's marks may
// all overlap, which ran it out of stack or kept it drawing for minutes at every key. So CodeMirror draws a flat set, where
// no range overlaps another, that shows the same, and the rules read every range from a flat list. A widget counts as one
// for the rules only while the human sees it, from where it is drawn (EP-19.36)

// How text hidden within a line is drawn
export const hiddenStyle = Decoration.mark({ class: 'cm-hetu-hidden' })

export type Spot = { from: number, to: number }
// What the rules read of the marks beside the hidden ranges: the span of each group and by the plugin that sent them the
// lines with a rule drawn on them, in order
export type Around = { groups: ReadonlyMap<string, Spot>, rules: ReadonlyMap<string | undefined, readonly Spot[]> }
const nothing: Around = { groups: new Map(), rules: new Map() }
// blank is a widget's whose text draws nothing, gap one's whose text still takes a place, owner the plugin that sent it
export type Piece = Spot & { widget: boolean, blank: boolean, gap: boolean, task: boolean, group: string | undefined, owner: string | undefined, edge: string | undefined }
// order is the piece's place in the list CodeMirror's own set would answer with, which the rules' first match goes by
type Placed = Piece & { order: number, range: Range<Decoration> }

// Text with a character that draws something of its own. Not one: a space, what Unicode has a page draw as nothing, such as
// zero width characters, joiners, direction marks and fillers, a combining mark that takes no place of its own, a character
// Unicode hasn't assigned, some of which fonts leave blank, Apple's own hints at F860 to F87F and the characters that are
// blank by design. Checked against every character Chromium 156 draws with no ink on macOS. One wrongly left out here only
// stops a delete, one wrongly let in lets a key take text unseen
const SEEN = /[^\s\p{Default_Ignorable_Code_Point}\p{Mn}\p{Cn}\u070f\ufff9-\ufffb\uf860-\uf87f\u2800\ufffc\u{13441}\u{13442}\u{1d159}]/u
export const drawsNothing = (text: string): boolean => !SEEN.test(text)
// Whether text that draws nothing takes a place on the line, a gap the human sees between what stands beside it. Zero width
// characters, joiners and lone accents take none. The fillers do, though Unicode has a page draw them as nothing
const GAP = /[^\p{Default_Ignorable_Code_Point}\p{Mn}]|[\u115f\u1160\u3164\uffa0]/u
export const drawsGap = (text: string): boolean => drawsNothing(text) && GAP.test(text)

// The ranges in CodeMirror's layers, all of them by where they start, those replaced or at a point that are drawn, whether
// the human sees nothing on a line, and as the rules read them the pieces by where they start with the furthest end of each
// and those before it, the hidden ranges joined where they touch and the span of each group, its styles included, and the rules
// drawn. doc is the text they were made for, null for a set made elsewhere
type Layers = readonly (readonly Range<Decoration>[])[]
type Drawn = { placed: Placed, start: number }
type Index = { layers: Layers, doc: Text | null, all: readonly Placed[], drawn: readonly Drawn[], widgetAt: WidgetTest, showsNothing: NothingTest, pieces: readonly Placed[], reach: readonly number[], stretches: readonly Spot[], around: Around }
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
  return { from, to, widget: spec.widget !== undefined, task: spec.task === true, group: spec.group as string | undefined, owner: spec.owner as string | undefined, edge: spec.edge as string | undefined, order, blank: spec.blank === true, gap: spec.gap === true, range }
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

// Whether one of the widgets that touch a spot and draw something holds the test
type WidgetTest = (spot: Spot, test: (widget: Piece) => boolean) => boolean
function widgetsOf(pieces: readonly Placed[]): WidgetTest {
  const widgets = pieces.filter(piece => piece.widget && !piece.blank)
  const reach = reachOf(widgets)
  return ({ from, to }, test) => {
    for (let at = countOf(widgets.length, at => widgets[at].from <= to) - 1; at >= 0 && reach[at] >= from; at--) {
      if (widgets[at].to >= from && test(widgets[at])) return true
    }
    return false
  }
}

// Whether the human sees nothing on a line from a place in it on, its start with none given: no widget there, and nothing
// drawn by its text outside the hidden ranges
type NothingTest = (line: Line, from?: number) => boolean
function showsNothingOf(pieces: readonly Placed[], widgetAt: WidgetTest): NothingTest {
  const hidden = joined(pieces.filter(piece => !piece.widget || piece.blank), true)
  return (line, from = line.from) => {
    if (widgetAt({ from, to: line.to }, seenOn(from))) return false
    let left = ''
    let at = from
    for (let i = countOf(hidden.length, i => hidden[i].to <= from); i < hidden.length && hidden[i].from < line.to; i++) {
      left += line.text.slice(at - line.from, Math.max(at, hidden[i].from) - line.from)
      at = Math.max(at, hidden[i].to)
    }
    return drawsNothing(left + line.text.slice(at - line.from))
  }
}

// The pieces the rules go by. A widget that isn't drawn is none, and one that is starts where it is drawn, but for a task's
// box, whose whole marker the rules keep the caret out of. One that draws nothing is left out at a point, and over a range
// with a text to see it is a hidden range, whatever stands beside it (EP-19.66). One that draws a gap is so only when it
// takes in a line break or the human sees nothing else on its line, and stays one character, that gap, among what they see
function piecesOf(all: readonly Placed[], drawn: readonly Drawn[], doc: Text | null): Placed[] {
  const starts = new Map(drawn.map(({ placed, start }) => [placed, start]))
  const pieces = all.filter(piece => !piece.widget || (starts.has(piece) && !(piece.blank && piece.from === piece.to)))
  const asDrawn = (piece: Placed) => (piece.widget && !piece.task ? { ...piece, from: starts.get(piece)! } : piece)
  const byFrom = (some: Placed[]) => some.sort((a, b) => a.from - b.from)
  const moved = byFrom(pieces.map(asDrawn))
  if (!pieces.some(piece => piece.blank)) return moved
  const showsNothing = showsNothingOf(moved, widgetsOf(moved))
  const lines = new Map<number, boolean>()
  const hides = (piece: Placed) => {
    if (doc === null) return true
    const { from, to } = piece
    if (drawsNothing(doc.sliceString(starts.get(piece)!, to))) return false
    const line = doc.lineAt(from)
    if (!piece.gap || line.to < to) return true
    let is = lines.get(line.from)
    if (is === undefined) lines.set(line.from, is = showsNothing(line))
    return is
  }
  return byFrom(pieces.map(piece => (piece.blank && hides(piece) ? { ...piece, widget: false } : asDrawn(piece))))
}

// The rules drawn: one whose line break above is hidden is no line of its own on screen, and CodeMirror leaves it out
function rulesOf(all: readonly Placed[], rules: Around['rules']): Around['rules'] {
  if (rules.size === 0) return rules
  const over = joined(all, true)
  const isDrawn = ({ from }: Spot) => {
    const before = over[countOf(over.length, at => over[at].from < from) - 1]
    return before === undefined || before.to < from
  }
  return new Map([...rules].map(([owner, lines]) => [owner, lines.filter(isDrawn)]))
}

function indexed(layers: Layers, doc: Text | null, around: Around): Index {
  const all = layers.flat().map(pieceOf).sort((a, b) => a.from - b.from)
  const drawn = placesOf(all)
  const sorted = piecesOf(all, drawn, doc)
  const widgetAt = widgetsOf(sorted)
  return { layers, doc, all, drawn, widgetAt, showsNothing: showsNothingOf(sorted, widgetAt), pieces: sorted, reach: reachOf(sorted), stretches: joined(sorted.filter(piece => !piece.widget), true), around: { ...around, rules: rulesOf(all, around.rules) } }
}

// The flat set that shows what a set of hidden ranges and widgets does
export function drawnOf(set: DecorationSet): DecorationSet {
  const { all, drawn, doc, stretches } = indexOf(set)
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
  const markerEnd = doc === null ? () => null : markerEnds(doc)
  for (const spot of stretches) if (markerEnd(spot) !== null) out.push(placeAfter.range(spot.to))
  return Decoration.set(out, true)
}

// How many lines hidden whole one by one are drawn in an element of their own
const RUN = 100
const together = BlockWrapper.create({ tagName: 'div' })

// Each hundred of lines hidden whole in a row with no widget the human sees on them, to be drawn in one plain element. For a
// selection that ends beside text not shown Chromium looks for the nearest shown, and past thousands of such lines in one
// element that takes seconds, as its time grows with the square of their number (Chromium 159). An element with no height it
// passes at once. By the hundred, since with one element round 10,000 a scroll drew a quarter more lines again. Fewer in a
// row, as hetu's own plugins leave in nearly every note, are drawn as any line (EP-19.63)
export function hiddenRuns(set: DecorationSet, doc: Text): RangeSet<BlockWrapper> {
  const { stretches, widgetAt } = indexOf(set)
  if (stretches.length < RUN) return RangeSet.empty
  const runs: Range<BlockWrapper>[] = []
  let from = 0
  let next = -1
  let lines = 0
  for (const stretch of stretches) {
    const whole = doc.lineAt(stretch.from).from === stretch.from && doc.lineAt(stretch.to).to === stretch.to
    if (!whole || widgetAt(stretch, seenOn(stretch.from))) continue
    if (stretch.from !== next) lines = 0
    if (lines === 0) from = stretch.from
    next = stretch.to + 1
    if (++lines < RUN) continue
    runs.push(together.range(from, stretch.to))
    lines = 0
  }
  return BlockWrapper.set(runs)
}

// The runs cut to the lines CodeMirror draws, so its gap for those it doesn't is never inside one. It watches only the gaps
// beside the text for one that comes on screen, and a caret put out of sight there would not be scrolled to
export function runsDrawn(runs: RangeSet<BlockWrapper>, { from, to }: Spot): RangeSet<BlockWrapper> {
  if (runs.size === 0) return runs
  const cut: Range<BlockWrapper>[] = []
  runs.between(from, to, (start, end, wrapper) => {
    if (start < to && end > from) cut.push(wrapper.range(Math.max(start, from), Math.min(end, to)))
  })
  return BlockWrapper.set(cut)
}

// Joined layer by layer, since CodeMirror's own way to make a set of them all goes a call deeper for each
function setOf(layers: Layers, doc: Text | null, around: Around): DecorationSet {
  const set = RangeSet.join(layers.map(layer => Decoration.set(layer)))
  indexes.set(set, indexed(layers, doc, around))
  return set
}

// The set of hidden ranges and widgets in doc the rules read, with what they read of the marks around them
export const hiddenSet = (ranges: readonly Range<Decoration>[], doc: Text, around = nothing): DecorationSet => setOf(layersOf(ranges), doc, around)

// Whether a widget that draws nothing hides text of a line
export const blankHides = (sets: readonly DecorationSet[], line: Line): boolean =>
  near(sets, line.from, line.to).some(piece => piece.blank && !piece.widget && piece.from < line.to && piece.to > line.from)

// Whether one does on a line on which the human sees nothing else
export const blankedOut = (set: DecorationSet, line: Line): boolean => blankHides([set], line) && indexOf(set).showsNothing(line)

// The marker of a heading, a quote or a code fence with only spaces, list markers and >s before it, by the line's text
// alone. A caret there rests after it, so what is typed goes into the block and not before its marker, which would end it.
// Code in backticks closed on its line is no fence, a fence alone with no list marker may be one that closes and a
// heading's marker counts with the space after it
const BEFORE_BLOCK = /^(?:[ \t>]|(?:[-+*]|\d{1,9}[.)])(?=[ \t]))*/
const LAST_MARKER = /#{1,6}(?:[ \t]|$)|`{3,}(?=[^`]*$)|~{3,}/y
const CLOSING_FENCE = /^[ \t>]*(?:`{3,}|~{3,})[ \t]*$/
// How far into its line such a marker may start, which leaves a line about a hundred places. Chromium takes half a second to
// take 5,000 off one line, which a plugin may hide in a long run of >s
const MAX_BEFORE = 200

// Says where such a marker ends, for a stretch of hidden text that doesn't start its line and starts with one, whole. Null for
// any other. A plugin may hide thousands of stretches on one long line, so a line's start is read once for all of them
export function markerEnds(doc: Text): (spot: Spot) => number | null {
  let line: Line | null = null
  let reach = 0
  return ({ from, to }) => {
    if (line === null || from < line.from || from > line.to) {
      line = doc.lineAt(from)
      reach = CLOSING_FENCE.test(line.text) ? 0 : Math.min(BEFORE_BLOCK.exec(line.text)![0].length, MAX_BEFORE)
    }
    const at = from - line.from
    if (at === 0 || at > reach || from === to || to > line.to) return null
    // Within what may stand before a marker only a > is one itself
    if (at < reach) return line.text[at] === '>' ? from + 1 : null
    LAST_MARKER.lastIndex = at
    const end = from + (LAST_MARKER.exec(line.text)?.[0].length ?? 0)
    return from < end && end <= to ? end : null
  }
}
export const opensBlock = (doc: Text, spot: Spot): boolean => markerEnds(doc)(spot) !== null

// A place in the page after such a marker, of no width. Hidden text takes none there, so Chromium holds the places before
// and after it for one and types before it, an input method's text too. CodeMirror gives a widget the place a caret needs
class Place extends WidgetType {
  toDOM(): HTMLElement {
    const place = document.createElement('span')
    place.className = 'cm-hetu-place'
    return place
  }
  override eq(): boolean { return true }
  override ignoreEvent(): boolean { return false }
}
const placeAfter = Decoration.widget({ widget: new Place(), side: -1 })

// The list markers a line opens with, in quotes or not, by its text alone
const LIST_MARKERS = /^(?:[ \t>]*(?:[-+*]|\d{1,9}[.)])(?=[ \t]))+/
// Whether from..to of a line's text is one of them, whole
export const opensList = (text: string, from: number, to: number): boolean =>
  /^(?:[-+*]|\d{1,9}[.)])$/.test(text.slice(from, to)) && (LIST_MARKERS.exec(text)?.[0].length ?? 0) >= to

// The set without what hides text within the line when the human sees nothing on it, so the line's own text shows. When they
// see nothing after the list markers it opens with, what hides text after those is left out (EP-19.35)
export function bareLine(set: DecorationSet, line: Line): DecorationSet {
  const { layers, doc, pieces, around, showsNothing } = indexOf(set)
  const from = showsNothing(line) ? line.from : line.from + (LIST_MARKERS.exec(line.text)?.[0].length ?? 0)
  if (!showsNothing(line, from)) return set
  const out = new Set(pieces.filter(piece => !piece.widget && piece.from >= from && piece.to <= line.to).map(({ range }) => range))
  if (out.size === 0) return set
  return setOf(layers.map(layer => layer.filter(range => !out.has(range))).filter(layer => layer.length > 0), doc, around)
}

// A set made elsewhere is read once as CodeMirror answers it, its groups having no span
function indexOf(set: DecorationSet): Index {
  let index = indexes.get(set)
  if (index === undefined) {
    const ranges: Range<Decoration>[] = []
    set.between(0, Infinity, (from, to, value) => {
      ranges.push(value.range(from, to))
    })
    indexes.set(set, index = indexed(layersOf(ranges), null, nothing))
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

// Whether a widget that touches a spot and draws something holds the test
export const widgetOn = (sets: readonly DecorationSet[], spot: Spot, test: (widget: Piece) => boolean): boolean => sets.some(set => indexOf(set).widgetAt(spot, test))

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

// The place one character on from pos, a line break or a widget counting as one. The human sees text up to a hidden range or
// a widget on its own, so an accent, a joiner or half a flag beside one is a character apart from what Unicode joins it to there
export function charFrom(state: EditorState, sets: readonly DecorationSet[], pos: number, forward: boolean): number {
  const line = state.doc.lineAt(pos)
  const end = forward ? line.to : line.from
  const beside = near(sets, Math.min(pos, end), Math.max(pos, end))
  const widget = beside.find(piece => piece.widget && (forward ? piece.from === pos : piece.to === pos) && piece.to > piece.from)
  if (widget !== undefined) return forward ? widget.to : widget.from
  if (pos === end) return Math.min(Math.max(pos + (forward ? 1 : -1), 0), state.doc.length)
  // The nearest edge before the line's, none inside a character of two code units, whose half can't be seen
  let edge = end
  for (const { from, to } of beside) {
    for (const at of [from, to]) {
      if ((forward ? at > pos && at < edge : at < pos && at > edge) && line.text.codePointAt(at - 1 - line.from)! <= 0xffff) edge = at
    }
  }
  const text = line.text.slice(Math.min(pos, edge) - line.from, Math.max(pos, edge) - line.from)
  return forward ? pos + findClusterBreak(text, 0) : edge + findClusterBreak(text, text.length, false)
}

// A delete's span that ends inside a widget ends before it instead, or takes it whole when it is all there is to take
export function wholeWidgets(sets: readonly DecorationSet[], { from, to }: Spot, forward: boolean): Spot {
  const cut = near(sets, from, to).find(({ widget, ...piece }) => widget && (forward ? piece.from < to && piece.to > to : piece.from < from && piece.to > from))
  if (cut === undefined) return { from, to }
  if (forward) return { from, to: cut.from > from ? cut.from : cut.to }
  return { from: cut.to < to ? cut.to : cut.from, to }
}

// The span of a group's marks, over every source, null when none tells it
export function hullOf(sets: readonly DecorationSet[], group: string): Spot | null {
  const spans = sets.flatMap(set => indexOf(set).around.groups.get(group) ?? [])
  return spans.length === 0 ? null : { from: Math.min(...spans.map(span => span.from)), to: Math.max(...spans.map(span => span.to)) }
}

// Whether a rule of a hidden range's own plugin is drawn on a line of its element that from..to goes over. Another plugin's
// there shows nothing of the element. Every place on that line is one on screen, where a caret rests after its text, so one
// that starts there goes over it and one that ends as the line starts does not
export const ruleOn = (sets: readonly DecorationSet[], piece: Piece, element: Spot, from: number, to: number): boolean => sets.some(set => {
  const rules = indexOf(set).around.rules.get(piece.owner) ?? []
  const rule = rules[countOf(rules.length, at => rules[at].from < element.from || rules[at].to < from)]
  return rule !== undefined && rule.to <= element.to && rule.from < to
})
