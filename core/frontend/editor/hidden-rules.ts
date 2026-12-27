import { deleteGroupBackward, deleteGroupForward } from '@codemirror/commands'
import {
  Annotation, EditorSelection, type EditorState, type Extension, Facet, findClusterBreak, Prec, type SelectionRange, StateEffect, StateField, type Transaction, type TransactionSpec,
} from '@codemirror/state'
import { type DecorationSet, EditorView, type KeyBinding, keymap, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import { blankedOut, blankHides, hullOf, near, type Piece, ruleOn, seenOn, type Spot, spotAt, widgetOn, opensBlock, markerEnds } from './hidden-text.ts'
import { markdownTakesHidden } from './list-marker.ts'
import { type Parts, partedSelection, partsOf, setParts, settled, spanOf, untilMoved } from './parted.ts'
import { besidePictures, withPictures } from './picture-deletes.ts'
import { leaveQuote, likelyMarkers, quoteMarkers } from './quote.ts'
import { isSeenEmpty, restAt, restIn, type Sets, spotOffHiddenLines, unseenLines, widgetIn, leftByTyping, pastBullet } from './resting.ts'
import { afterRowDelete, bracketFrom, byCharacter, byElement, byWord, extendedTo, isForward, rowEnd, turnedTo, type KeyStep, type Step } from './steps.ts'
import { aimsItself, type Delete, deleteOf, linesOf, replacedOn } from './unbound-deletes.ts'

// The drawer's rules for text a plugin hid, the same for every plugin: the caret never rests inside it nor on a line
// hidden whole while the marks leave it a place to, arrows step over it to the next character the human sees, the keys
// that delete stop at a line hidden whole and else take the characters the human sees, Enter never splits an element from
// its markers and a selection takes hidden text at its edges, and lines hidden whole anywhere in it, only with the whole
// element it belongs to and only when it takes something the human sees of that element too. A widget is one character the
// human sees, and hidden-text.ts says which the human does. One key takes hidden text on its own, outOfQuote. Nothing here
// runs from an IME composition's start to its end

// Each source's hidden ranges and widgets, those that overlap kept apart, where the drawer draws them as one
export const hiddenText = Facet.define<(view: EditorView) => DecorationSet>()

// The place one character on from pos, a line break or a widget counting as one
function charFrom(state: EditorState, sets: Sets, pos: number, forward: boolean): number {
  const widget = near(sets, pos, pos).find(piece => piece.widget && (forward ? piece.from === pos : piece.to === pos) && piece.to > piece.from)
  if (widget !== undefined) return forward ? widget.to : widget.from
  const line = state.doc.lineAt(pos)
  if (pos === (forward ? line.to : line.from)) return Math.min(Math.max(pos + (forward ? 1 : -1), 0), state.doc.length)
  return findClusterBreak(line.text, pos - line.from, forward) + line.from
}

// The element a hidden range belongs to: its group, its whole line with no group, or itself with none over a line break
function elementOf(state: EditorState, sets: Sets, piece: Piece): Spot {
  const group = piece.group === undefined ? null : hullOf(sets, piece.group)
  if (group !== null) return group
  const line = state.doc.lineAt(piece.from)
  return piece.to > line.to ? piece : line
}

// Whether a widget the human sees is part of a hidden range's element: one of its group, one on its line for text in no
// group, else one inside it. Another plugin's at its edge is drawn beside it
const isOwn = (piece: Piece, element: Spot) => (widget: Piece): boolean => seenOn(element.from)(widget) && widget.from <= element.to && widget.to >= element.from
  && ((piece.group === undefined ? element !== piece : widget.group === piece.group) || (widget.from < element.to && widget.to > element.from))

// Whether the selection is Select all's, the one that takes the whole note with the text hidden in it, until it or the text
// changes. One made by hand from the note's start to its end takes what the human saw selected (EP-19.25)
const allOf = Annotation.define<true>()
const selectedAll = StateField.define<boolean>({
  create: () => false,
  update: (value, tr) => tr.annotation(allOf) === true || (value && !tr.docChanged && tr.selection === undefined),
})
const holdsAll = (state: EditorState): boolean => state.field(selectedAll, false) === true

// Select all, by its key or from the Edit menu. Neither does anything in an IME composition, whose end would put the
// composed word in place of the whole note
export function selectAll(view: EditorView): boolean {
  if (view.compositionStarted) return true
  view.dispatch({ selection: { anchor: 0, head: view.state.doc.length }, userEvent: 'select', annotations: allOf.of(true) })
  return true
}

// The first place on from pos, or back from it, with something the human sees: a character, or the end of a line not hidden
// whole. The bound when there is none before it
function seenFrom(state: EditorState, sets: Sets, pos: number, bound: number, forward: boolean): number {
  for (let at = pos; ;) {
    const spot = spotAt(sets, at)
    at = forward ? spot.to : spot.from
    if (forward ? at >= bound : at <= bound) return bound
    const line = state.doc.lineAt(at)
    if (at !== (forward ? line.to : line.from) || !lineHidden(state, sets, at)) return at
    at += forward ? 1 : -1
  }
}

// One end of a selection, read from its side of a spot out over the hidden ranges held there. Read again for the other end
// moved in, it goes back only past the elements that reach beyond that end
type End = { spot: Spot, base: number, read: (held: (piece: Piece) => Spot | null, other: number) => number }
function endAt(sets: Sets, spot: Spot, base: number, up: boolean): End {
  const starts = new Map<number, Piece[]>()
  for (const piece of near(sets, spot.from, spot.to)) {
    if (piece.widget) continue
    const start = up ? piece.to : piece.from
    const beside = starts.get(start)
    if (beside === undefined) starts.set(start, [piece])
    else beside.push(piece)
  }
  // Taken from the end, so the first is asked about first
  for (const beside of starts.values()) beside.reverse()
  // Each place gone out to, with the furthest the elements held up to there reach into the selection
  const path = [{ at: base, needs: up ? -Infinity : Infinity }]
  let done = false
  const read: End['read'] = (held, other) => {
    while (up ? path.at(-1)!.needs > other : path.at(-1)!.needs < other) {
      path.pop()
      done = false
    }
    while (!done) {
      const { at, needs } = path.at(-1)!
      done = true
      // One left out stays out, so it is asked about once
      const beside = starts.get(at) ?? []
      while (beside.length > 0) {
        const piece = beside.at(-1)!
        const element = held(piece)
        if (element === null) {
          beside.pop()
          continue
        }
        path.push(up ? { at: piece.from, needs: Math.max(needs, element.to) } : { at: piece.to, needs: Math.min(needs, element.from) })
        done = false
        break
      }
    }
    return path.at(-1)!.at
  }
  return { spot, base, read }
}

// A selection as an element is read against it: its ends, the spots they are in and the first and last place between those
// spots with something the human sees, looked for once
type Selected = Spot & { start: Spot, end: Spot, seen: () => Spot }
function selectedOf(state: EditorState, sets: Sets, { from, to }: Spot): Selected {
  const start = spotAt(sets, from)
  const end = spotAt(sets, to)
  let seen: Spot | null = null
  return { from, to, start, end, seen: () => seen ??= { from: seenFrom(state, sets, start.to, end.from, true), to: seenFrom(state, sets, end.from, start.to, false) } }
}

// The element of a hidden range when a selection takes it: whole within the spots the selection reaches to, with something
// the human sees of it selected
function heldOf(state: EditorState, sets: Sets, piece: Piece, { from, to, start, end, seen }: Selected): Spot | null {
  const element = elementOf(state, sets, piece)
  if (element.from < start.from || element.to > end.to) return null
  // The element reaches one edge of the selection, so it holds something seen when it reaches the first or the last of it
  if (seen().from < Math.min(element.to, end.from) && seen().to > Math.max(element.from, start.to)) return element
  if (ruleOn(sets, piece, element, from, to)) return element
  return from <= element.from && to >= element.to && widgetOn(sets, element, isOwn(piece, element)) ? element : null
}

// Reads a selection's ends moved in past the hidden text at its edges, but for hidden ranges whose whole element lies within
// the spots the selection reaches to, with something the human sees of it selected: text between those spots, a widget
// when the selection reaches over the whole element, or a rule of the same plugin's it goes over. So a block hidden whole beside
// a selection is never in it (EP-19.25). One reader is for one selection and then for it with its ends moved in past what is
// hidden, where an element left out stays out, one held at an end stays held when that end moves in and what is seen stays
// the same. So it reads each hidden range about once, however many lines are hidden. With within, both ends may be in one
// stretch of hidden text, as a rule's with a hidden block right below it, and each is read from the other end and no further
function trimmer(state: EditorState, sets: Sets): (from: number, to: number, within?: boolean) => Spot {
  let seen: Selected['seen'] | null = null
  let first: End | null = null
  let last: End | null = null
  // An end that stayed goes on from what was read there. No two spots start at one place
  const endOn = (end: End | null, spot: Spot, base: number, up: boolean) => (end?.spot.from === spot.from && end.base === base ? end : endAt(sets, spot, base, up))
  return (from, to, within = false) => {
    const selected = selectedOf(state, sets, { from, to })
    const { start, end } = selected
    selected.seen = seen ??= selected.seen
    const held = (piece: Piece) => heldOf(state, sets, piece, selected)
    first = endOn(first, start, within ? Math.min(start.to, to) : start.to, true)
    last = endOn(last, end, within ? Math.max(end.from, from) : end.from, false)
    return { from: first.read(held, to), to: last.read(held, from) }
  }
}

// Where a plugin's edit placed the caret in answer to the human's key, kept until the human types or moves
export const placeCaret = StateEffect.define<number | null>()
const placed = untilMoved(placeCaret)

// Where text typed from..to goes instead: the placed caret, when the caret is there and the text lands in the stretch of
// hidden text it rests after, since Chromium puts it before that text. Null to leave it where it lands
export function typedAt(state: EditorState, sets: Sets, from: number, to: number): number | null {
  const kept = state.field(placed, false)
  if (typeof kept !== 'number' || from !== to || state.selection.main.head !== kept || !state.selection.main.empty) return null
  const spot = spotAt(sets, kept)
  return from >= spot.from && from < kept ? kept : null
}

// The selection the rules allow in place of the one there, or null when it already holds. A caret placed just after a
// closing marker stays, so typing there goes past the run, except on a line hidden whole. from is where a motion took the
// caret from, null when none did: the caret and a selection's end go past lines hidden whole the way they travelled
export function settle(state: EditorState, sets: Sets, from: number | null = null): EditorSelection | null {
  if (holdsAll(state)) return null
  const range = state.selection.main
  const kept = state.field(placed, false)
  if (range.empty && kept === range.head && !unseenLines(state, sets, spotAt(sets, kept))
    && near(sets, kept, kept).some(piece => piece.to === kept && piece.edge === 'close')) return null
  const up = from === null || range.head <= from
  let next = EditorSelection.cursor(restAt(state, sets, range.head, up))
  if (!range.empty) {
    const down = range.head > range.anchor
    let span = trimmer(state, sets)(range.from, range.to)
    if (range.head !== from && (down ? span.to : span.from) === from) {
      // Brought back to where the motion took it from, a selection's end would stay there at every press. With nothing on
      // the far side it stays there, keeping the line break it took, where going back would drop it and the next take it
      const rest = restAt(state, sets, range.head, up)
      const head = up ? Math.min(rest, from) : Math.max(rest, from)
      span = trimmer(state, sets)(Math.min(range.anchor, head), Math.max(range.anchor, head))
    }
    span = { from: pastBullet(state, sets, span.from), to: span.to }
    if (span.from < span.to) next = down ? EditorSelection.range(span.from, span.to) : EditorSelection.range(span.to, span.from)
    else next = EditorSelection.cursor(restAt(state, sets, range.from))
  }
  return next.anchor === range.anchor && next.head === range.head ? null : EditorSelection.create([next])
}

// The place on from pos that a step of CodeMirror's comes to, a widget passed whole. The next character's when the step goes
// nowhere or back, as one in text of the other direction may
function steppedFrom(state: EditorState, sets: Sets, step: Step, from: SelectionRange, forward: boolean): number {
  const { head } = step(from)
  if (forward ? head <= from.head : head >= from.head) return charFrom(state, sets, from.head, forward)
  const inside = near(sets, head, head).filter(piece => piece.widget && piece.from < head && piece.to > head)
  return forward ? Math.max(head, ...inside.map(({ to }) => to)) : Math.min(head, ...inside.map(({ from }) => from))
}

// Every key that moves by a step: on to the next character the human sees or as far as the step given goes, or the
// selection's end when one is collapsed
export function move(state: EditorState, sets: Sets, forward: boolean, extend: boolean, step?: Step): TransactionSpec {
  const range = state.selection.main
  let head = range.head
  if (!extend && !range.empty) head = restAt(state, sets, forward ? range.to : range.from, !forward)
  else {
    // On until the caret's spot on screen is further that way, past a place it can't rest at, each time from the far side of
    // the hidden text there. A selection's end may stop on a line hidden whole, so one step takes in that line and not the line
    // break past it too, and by a step of CodeMirror's before a widget that opens a line, so it may take that in
    const rest = (pos: number) => {
      if (!extend) return restAt(state, sets, pos, !forward)
      const spot = spotAt(sets, pos)
      if (step === undefined) return pastBullet(state, sets, restIn(state, sets, spot))
      const line = state.doc.lineAt(spot.from)
      return pastBullet(state, sets, line.from === spot.from && line.length > 0 ? spot.to : spot.from)
    }
    const was = rest(range.head)
    let at = range.head
    do {
      const spot = spotAt(sets, at)
      const edge = forward ? spot.to : spot.from
      // The first step is from the caret's own place, whose side CodeMirror goes by in text of both directions
      const next = step === undefined ? charFrom(state, sets, edge, forward) : steppedFrom(state, sets, step, at === range.head ? range : EditorSelection.cursor(edge), forward)
      if (next === at) {
        // At the note's edge a selection's end goes out over what is hidden there, as a rule, and settle says what it keeps
        if (extend && step !== undefined) head = at
        break
      }
      at = next
      head = rest(at)
      // With every line on to the note's edge hidden whole nothing further is seen, so each is asked about once
      const place = spotAt(sets, at)
      if (!extend && spotOffHiddenLines(state, sets, place, !forward) === null && spotOffHiddenLines(state, sets, place, forward) !== null) break
    } while (forward ? head <= was : head >= was)
  }
  return { selection: extend ? EditorSelection.range(range.anchor, head) : EditorSelection.cursor(head), scrollIntoView: true, userEvent: 'select' }
}

// Whether nothing of the line at pos is seen. An empty line is hidden only inside a hidden range, not at its edge. Spaces of
// the note's own beside hidden text keep the line seen, but not beside a blank widget: a line break taken there puts text
// the human sees on the line, and the widget would count as a gap in it that the next key takes with the text under it
function lineHidden(state: EditorState, sets: Sets, pos: number): boolean {
  const line = state.doc.lineAt(pos)
  const spot = spotAt(sets, pos)
  const covered = line.length > 0 ? spot.from <= line.from && spot.to >= line.to : spot.from < line.from && spot.to > line.to
  return (covered && !widgetIn(sets, line)) || sets.some(set => blankedOut(set, line))
}

// Whether a delete from at to other would take a line break beside a line hidden whole, which joins that line's hidden
// text to a line the human sees
function joinsHiddenLine(state: EditorState, sets: Sets, at: number, other: number): boolean {
  if (state.doc.lineAt(at).number === state.doc.lineAt(other).number) return false
  return lineHidden(state, sets, at) || lineHidden(state, sets, other)
}

// The selection less a line break at its edge that lies past a line hidden whole, when nothing else of the selection is
// there, so nothing says the human meant to cross that line. Shift and ArrowDown at a line's start leave such a selection
// above a code block. The break stays when the hidden line belongs to an element the selection takes, as a title's underline
// or a rule, and when only the breaks between two lines with text are selected, where nothing goes. An empty line there
// goes with one break of its own (EP-19.71)
function uncrossed(state: EditorState, sets: Sets, { from, to }: Spot): Spot {
  const start = spotAt(sets, from).to
  const end = spotAt(sets, to).from
  if (start >= end) return { from, to }
  // Whether the line beside the one at a place is hidden whole, with none of its hidden ranges in a selection that ends on it
  const past = (at: number, beside: number, ending: Spot) => {
    if (lineHidden(state, sets, at) || !lineHidden(state, sets, beside)) return false
    const line = state.doc.lineAt(beside)
    const selected = selectedOf(state, sets, ending)
    return near(sets, line.from, line.to).every(piece => heldOf(state, sets, piece, selected) === null)
  }
  const above = state.doc.lineAt(start)
  const below = state.doc.lineAt(end)
  // Asked first, as reading the hidden lines' ranges takes far longer
  const onlyBreaks = start === above.to && seenFrom(state, sets, start + 1, end, true) === end
  const down = end === below.from && !(onlyBreaks && above.length > 0) && past(end, end - 1, { from, to: end - 1 })
  const up = start === above.to && !(onlyBreaks && (below.length > 0 || down)) && past(start, start + 1, { from: start + 1, to })
  return { from: up ? start + 1 : from, to: down ? end - 1 : to }
}

// How many line breaks may be left out one after another with both ends in one stretch of hidden text, where each has the
// hidden ranges read again. Past it nothing goes. Marks as hetu's own plugins send them leave none out there, so it changes
// nothing for them. More takes a range of its own over the break of each empty line, all in elements of one rule or
// widget, which then stays where it would have gone. So a plugin with all the marks it may hold never stops a key (EP-19.25)
const MAX_INSIDE = 64

// What goes when the selection does: the trimmed one, less a line break at its edge beside a line hidden whole, which would
// join that line's hidden text to what is left on the other side or, with replaced, to the text put in its place. The
// selection itself keeps that break, so the next step of Shift with an arrow goes on past the hidden line. Trimmed again
// without the break, as another hidden line may be at the edge then, and never back out over it, as an element held may
// hide the break itself. Whole lines with nothing in their place go with the break left out last, which joins nothing
function stretchOf(state: EditorState, sets: Sets, replaced: boolean): Spot {
  const range = state.selection.main
  if (holdsAll(state)) return { from: range.from, to: range.to }
  let { from, to } = uncrossed(state, sets, range)
  const trim = trimmer(state, sets)
  // Where each end came to when it last left a break out of whole lines
  let start: number | null = null
  let end: number | null = null
  let inside = 0
  for (let cut: Spot | null = null; ; cut = { from, to }) {
    ;({ from, to } = trim(from, to, cut !== null))
    if (cut !== null) [from, to] = [Math.max(from, cut.from), Math.min(to, cut.to)]
    if (from >= to) break
    const first = state.doc.lineAt(from)
    const last = state.doc.lineAt(to)
    const atEnd = to === last.from && lineHidden(state, sets, to)
    const atStart = from === first.to && lineHidden(state, sets, from)
    if (!atEnd && !atStart) break
    // At the line come to, an empty one but for marks nested on purpose
    if (spotAt(sets, from).to >= to && ++inside > MAX_INSIDE) return atEnd ? { from: to, to } : { from, to: from }
    // An empty line between two hidden ones, selected with both its breaks, goes with one
    const lone = atStart && to - from === 2 && !lineHidden(state, sets, from + 1)
    if (atEnd) end = from === first.from || lone ? to - 1 : null
    if (atStart) start = to === last.to ? from + 1 : null
    if (atEnd) to--
    if (atStart) from = Math.min(from + 1, to)
  }
  if (replaced || from !== state.doc.lineAt(from).from || to !== state.doc.lineAt(to).to) return { from, to }
  if (to === end) return { from, to: to + 1 }
  return from === start ? { from: from - 1, to } : { from, to }
}

// The stretches of hidden text inside a span that stay, with their lines: those that hide whole lines and belong to no
// element the span holds, the element's last line reached. So a code block selected in part, or but for a fence left
// out at the span's end, keeps both its fences (EP-19.75)
function staying(state: EditorState, sets: Sets, { from, to }: Spot): Spot[] {
  if (state.doc.lineAt(from).to >= to) return []
  const selected = selectedOf(state, sets, { from, to })
  // Read from its last character, which may be that line's break. The first line isn't asked about: the marks of hetu's own
  // plugins never need it. One hidden with the break before it would lose its first fence and keep its last
  const reached = (element: Spot | null) => element !== null && state.doc.lineAt(element.to - 1).from < to
  const stretches: (Spot & { held: boolean })[] = []
  for (const piece of near(sets, from, to).filter(one => !one.widget && one.from < one.to).sort((a, b) => a.from - b.from)) {
    let last = stretches.at(-1)
    if (last === undefined || piece.from > last.to) stretches.push(last = { from: piece.from, to: piece.to, held: false })
    // The marks that hide its end tell, not a quote's marker held before a fence on its line
    if (piece.to >= last.to) last.held = reached(heldOf(state, sets, piece, selected))
    last.to = Math.max(last.to, piece.to)
  }
  return stretches.flatMap(stretch => {
    const first = state.doc.lineAt(stretch.from)
    const last = state.doc.lineAt(stretch.to)
    const [above, below] = [lineHidden(state, sets, first.from), lineHidden(state, sets, last.from)]
    const start = above ? first.from : stretch.from
    const end = below ? last.to : stretch.to
    const whole = above || first.number < last.number
    return !stretch.held && whole && start >= from && (end <= to || (below && last.from < to)) ? [{ from: start, to: end }] : []
  })
}

// A part of a span less the hidden text at its edges whose element the span doesn't hold. What ends a line below the part's
// first goes with that line, as joined to the first an underline would show
function bared(state: EditorState, sets: Sets, { from, to }: Spot, around: Selected): Spot {
  const left = near(sets, from, to).filter(piece => !piece.widget && heldOf(state, sets, piece, around) === null)
  let start = from
  for (const piece of left.sort((a, b) => a.from - b.from)) if (piece.from <= start) start = Math.min(Math.max(start, piece.to), to)
  let end = to
  if (to <= state.doc.lineAt(from).to) for (const piece of left.sort((a, b) => b.to - a.to)) if (piece.to >= end) end = Math.max(Math.min(end, piece.from), start)
  return { from: start, to: end }
}

// What goes when the selection does: the stretch, or its parts between the hidden lines that stay. Lines whole between two
// of them, or from the stretch's start or to its end, go with one break, but for what is put in their place. One empty part when
// nothing goes, as with the breaks alone around a hidden line
function taken(state: EditorState, sets: Sets, replaced: boolean): Parts {
  const span = stretchOf(state, sets, replaced)
  const none = { from: span.from, to: span.from }
  const stay = span.from < span.to && !holdsAll(state) ? staying(state, sets, span) : []
  if (stay.length === 0) return [span.from < span.to ? span : none]
  const around = selectedOf(state, sets, span)
  // A break the selection has past the stretch, left out beside a hidden line there
  const { to: end } = span
  const past = state.selection.main.to > end && end === state.doc.lineAt(end).to && spotAt(sets, end).to === end
  const parts: Spot[] = []
  let at = span.from
  for (const kept of [...stay, null]) {
    const put = replaced && parts.length === 0
    const to = kept?.from ?? (past && !put && at < end && at === state.doc.lineAt(at).from ? end + 1 : end)
    if (at < to) {
      const lines = at === state.doc.lineAt(at).from && to === state.doc.lineAt(to).from
      const part = lines && !put ? { from: at, to } : bared(state, sets, { from: at, to: kept !== null && to === state.doc.lineAt(to).from ? to - 1 : to }, around)
      // An empty line stands for itself where text is put in its place
      if (part.from < part.to || (put && lines)) parts.push(part)
    }
    if (kept !== null) at = Math.min(kept.to === state.doc.lineAt(kept.to).to ? kept.to + 1 : kept.to, span.to)
  }
  const [first = none, ...rest] = parts
  return [first, ...rest]
}

// Where the caret goes once a span of the selection is deleted: where the span was, or when that is now on a hidden line,
// the end of the selection on a line the human sees. On the hidden line the caret would show its text and the next letter
// would go into it
function caretAfter(state: EditorState, sets: Sets, { from, to }: Spot): number {
  const range = state.selection.main
  if (!lineHidden(state, sets, from) && !lineHidden(state, sets, to)) return from
  if (range.to > to && !lineHidden(state, sets, range.to)) return range.to - (to - from)
  return range.from < from && !lineHidden(state, sets, range.from) ? range.from : from
}

// Backspace or Delete: the character the human sees next to the caret, a widget whole, or what taken says
// goes of the selection. Null at a line hidden whole
export function remove(state: EditorState, sets: Sets, forward: boolean): TransactionSpec | null {
  const range = state.selection.main
  const parts: readonly Spot[] = range.empty ? [] : taken(state, sets, false)
  let span = parts.at(0)
  if (span === undefined) {
    const spot = spotAt(sets, range.head)
    const line = state.doc.lineAt(spot.from)
    if (line.length > 0 && spot.from === line.from && spot.to === line.to && !blankHides(sets, line)) {
      // The caret's own line with all its text hidden goes whole with one line break. The caret is on one a widget draws on
      // or one in a note hidden whole. Text under a blank widget stays, as nothing tells the human it is there
      const after = forward ? line.to < state.doc.length : line.from === 0
      const beside = after ? line.to + 1 : line.from - 1
      if (beside >= 0 && beside <= state.doc.length && lineHidden(state, sets, beside)) return null
      span = after ? { from: line.from, to: Math.min(line.to + 1, state.doc.length) } : { from: Math.max(line.from - 1, 0), to: line.to }
    } else {
      const at = forward ? spot.to : spot.from
      const other = charFrom(state, sets, at, forward)
      if (joinsHiddenLine(state, sets, at, other)) return null
      span = besidePictures(state, at, other)
    }
  }
  if (span.from >= span.to) return null
  const caret = caretAfter(state, sets, span)
  // Past the first part it is at the selection's end, which the others lie before
  const others = parts.slice(1)
  const anchor = caret > span.from ? others.reduce((left, { from, to }) => left - Math.max(Math.min(to, range.to) - from, 0), caret) : caret
  return { changes: [span, ...others], selection: { anchor }, scrollIntoView: true, userEvent: forward ? 'delete.forward' : 'delete.backward' }
}

// Enter: the caret moved to where the line breaks without splitting an element from its hidden markers, after those
// that close and before those that open, before them all when they start the line. A marker with no edge opens when it
// follows a space. Never past the line's end into text hidden from there on, nor from an empty line back over the lines
// hidden above it. CodeMirror's own Enter then breaks the line there
export function beforeBreak(state: EditorState, sets: Sets): TransactionSpec | null {
  const range = state.selection.main
  const spot = spotAt(sets, range.head)
  if (!range.empty || spot.from === spot.to || isSeenEmpty(state, sets, range.head)) return null
  const line = state.doc.lineAt(spot.from)
  let at = spot.from
  if (line.from !== at) {
    const opens = (piece: Piece) => piece.edge === 'open' || (piece.edge === undefined && piece.from === spot.from && /\s/.test(state.sliceDoc(at - 1, at)))
    for (;;) {
      const piece = near(sets, at, at).find(one => !one.widget && one.from === at && one.to > at)
      // One that starts at a line's end is of the lines below, as the footnotes' definitions, and no marker of this one's
      if (piece === undefined || opens(piece) || at === state.doc.lineAt(at).to) break
      at = piece.to
    }
  }
  return at === range.head ? null : { selection: { anchor: at } }
}

// A delete of more than a character at the caret: a word, the rest of the line, or the text up to a place given, which is where
// the caret's row ends. It starts past the hidden text beside the caret, leaves such text on its way and takes a drawn picture
// whole. With nothing to take there it takes the line's break at its edge, a character at a row's. Null beside a line hidden whole
export function removeTo(state: EditorState, sets: Sets, forward: boolean, reach: 'word' | 'line' | number): TransactionSpec | null {
  if (!state.selection.main.empty) return remove(state, sets, forward)
  const spot = spotAt(sets, state.selection.main.head)
  const at = forward ? spot.to : spot.from
  const beside = Math.min(Math.max(at + (forward ? 1 : -1), 0), state.doc.length)
  if (joinsHiddenLine(state, sets, at, beside)) return null
  const spans: { from: number, to: number }[] = []
  if (reach === 'word') {
    ;(forward ? deleteGroupForward : deleteGroupBackward)({
      state: state.update({ selection: { anchor: at } }).state,
      dispatch: tr => tr.changes.iterChangedRanges((from, to) => {
        spans.push({ from, to })
      }),
    })
  } else {
    const line = state.doc.lineAt(at)
    const edge = forward ? line.to : line.from
    const end = reach === 'line' ? edge : reach
    const to = (forward ? end > at : end < at) ? end : charFrom(state, sets, at, forward)
    // Never past the line: a widget over a line break draws two lines as one row, and the place given is then in the other line
    const other = at === edge ? beside : forward ? Math.min(to, edge) : Math.max(to, edge)
    spans.push({ from: Math.min(at, other), to: Math.max(at, other) })
  }
  const changes: { from: number, to: number }[] = []
  for (const { from, to } of spans.map(span => withPictures(state, span))) {
    let at = from
    for (const piece of near(sets, from, to).filter(one => !one.widget).sort((a, b) => a.from - b.from)) {
      if (piece.from > at) changes.push({ from: at, to: Math.min(piece.from, to) })
      at = Math.max(at, piece.to)
    }
    if (at < to) changes.push({ from: at, to })
  }
  if (changes.length === 0) return null
  const caret = state.changes(changes).mapPos(state.selection.main.head)
  return { changes, ...typeof reach === 'number' ? { selection: afterRowDelete(caret, forward) } : {}, scrollIntoView: true, userEvent: forward ? 'delete.forward' : 'delete.backward' }
}

const setsOf = (view: EditorView): Sets => view.state.facet(hiddenText).map(read => read(view))

// Where a caret put at pos rests in the view, up for one that travelled up to it
export const restingPlace = (view: EditorView, pos: number, up: boolean): number => restAt(view.state, setsOf(view), pos, up)

// A rule on a key, never during an IME composition. The key is taken even when the rule changes nothing, so no command
// of CodeMirror's takes hidden text in its place
function bound(rule: (state: EditorState, sets: Sets) => TransactionSpec | null): (view: EditorView) => boolean {
  return view => {
    if (view.compositionStarted) return false
    const spec = rule(view.state, setsOf(view))
    if (spec !== null) view.dispatch(spec)
    return true
  }
}

// Where the caret was before the motion a transaction makes, seen by its user event: CodeMirror gives every motion by key
// select, the mouse select.pointer, and a plugin's edit and marks neither. earlier is the start of a motion not settled
// yet, kept through a transaction that moves nothing
function motionFrom(tr: Transaction, earlier: number | null): number | null {
  if (tr.docChanged) return null
  if (tr.selection === undefined) return earlier
  if (!tr.isUserEvent('select') || tr.isUserEvent('select.pointer')) return null
  const was = tr.startState.selection.main
  // A selection collapsed to its lower end travelled down from its upper one, though its head may not have moved
  return earlier ?? (tr.newSelection.main.empty && !was.empty && tr.newSelection.main.head === was.to ? was.from : was.head)
}

// The settler's own moves in a row before it leaves the caret where it is. One is the rule, a second when the move changed
// what is hidden. What is hidden may turn on where the caret is, as in a drawn table, and a plugin's marks can then send
// it on from each place: with no end the page would never draw or take a key again. Each move draws the marks again, so few,
// and even, so one sent back and forth ends where it was put
const MAX_SETTLES = 4

// The caret and the selection settled after each update, once it is done, so a click, a vertical move or a plugin's new
// marks never leave the caret inside hidden text, but for marks that let it rest nowhere
const settler = ViewPlugin.define(view => {
  let queued = false
  let gone = false
  let from: number | null = null
  let moves = 0
  const settleNow = () => {
    const travelled = from
    from = null
    if (gone || view.compositionStarted || moves === MAX_SETTLES) return
    const selection = settle(view.state, setsOf(view), travelled)
    if (selection === null) return
    moves++
    view.dispatch({ selection, userEvent: 'select', annotations: settled.of(true) })
  }
  return {
    update(update: ViewUpdate) {
      for (const tr of update.transactions) {
        from = motionFrom(tr, from)
        if (tr.annotation(settled) === undefined) moves = 0
      }
      if (queued) return
      queued = true
      queueMicrotask(() => {
        queued = false
        settleNow()
      })
    },
    // Marks that came during a composition settle once CodeMirror took its last change, since its end may bring no update
    composed() {
      setTimeout(settleNow)
    },
    destroy() {
      gone = true
    },
  }
}, {
  eventObservers: {
    compositionend() {
      this.composed()
    },
  },
})

// A caret after a block's hidden marker put before it, for a command of CodeMirror's or markdown's that goes back from the
// caret, which would stop inside the marker and be brought back or miss the list marker before it
function beforeMarker(view: EditorView): boolean {
  const { anchor, head, empty } = view.state.selection.main
  const spot = spotAt(setsOf(view), head)
  if (!view.compositionStarted && head > spot.from && opensBlock(view.state.doc, spot)) view.dispatch({ selection: { anchor: empty ? spot.from : anchor, head: spot.from } })
  return false
}

// What text typed or composed over a selection from inside the hidden text after a block's marker takes, as the browser
// would take the marker with it: with one stretch of text between hidden markers, that text, so it stays bold or a link, else
// all but the block's marker. Null for any other selection
function besideMarker(view: EditorView): Spot | null {
  const { from, to } = view.state.selection.main
  const sets = setsOf(view)
  const start = spotAt(sets, from)
  const end = spotAt(sets, to)
  const marker = from < start.to && start.to < end.from ? markerEnds(view.state.doc)(start) : null
  if (marker === null) return null
  const single = end.from < to && !near(sets, start.to, end.from).some(piece => !piece.widget && piece.from > start.to && piece.to < end.from)
  return single ? { from: start.to, to: end.from } : { from: Math.max(from, marker), to }
}

// The selection made what goes with it, before an act of the browser's or CodeMirror's own that takes the selection away
function narrowToTaken(view: EditorView, replaced: boolean): void {
  const range = view.state.selection.main
  if (range.empty) return
  const parts = taken(view.state, setsOf(view), replaced)
  const { from, to } = spanOf(parts)
  const own = parts.length > 1 && !view.state.readOnly ? parts : null
  if (from === range.from && to === range.to && own === partsOf(view.state)) return
  view.dispatch({ selection: { anchor: from, head: to }, effects: setParts.of(own) })
}

// A cut or a drag, which takes the selection elsewhere. One with nothing left to take is dropped, as CodeMirror's cut would
// take the caret's whole line
function carries(event: Event, view: EditorView): boolean {
  if (view.state.selection.main.empty) return false
  narrowToTaken(view, false)
  if (!view.state.selection.main.empty) return false
  event.preventDefault()
  return true
}

// Text typed over a selection of more than one line beside hidden text, put in here before the browser does, which joins the
// lines in the page and drops the hidden text between them. Within one line the browser keeps an element's hidden markers
// around what is typed over it, so that stays the browser's, but for one from inside a block's marker
function typesOver({ data }: InputEvent, view: EditorView): boolean {
  const { from, to } = view.state.selection.main
  if (data === null || near(setsOf(view), from, to).length === 0) return false
  if (to <= view.state.doc.lineAt(from).to) {
    const inside = besideMarker(view)
    if (inside === null) return false
    view.dispatch({ selection: { anchor: inside.from, head: inside.to } })
  } else narrowToTaken(view, true)
  view.dispatch({ ...view.state.replaceSelection(data), scrollIntoView: true, userEvent: 'input.type' })
  return true
}

const TYPES = new Set(['insertText', 'insertFromYank'])

// A delete of the browser's that no key of the rules made, as the Edit menu's of a selection and the Mac's Shift+Delete. At a
// caret with no hidden text, widget or table on the lines it may change it stays the browser's, and so does one of text an
// input method chose itself
function deletes(event: InputEvent, view: EditorView): boolean {
  const act = deleteOf(event.inputType)
  if (act === undefined) return false
  const { forward, reach } = act
  const { empty } = view.state.selection.main
  if (empty) {
    const lines = linesOf(view.state, act)
    if (aimsItself(view) || (lines !== null && near(setsOf(view), lines.from, lines.to).length === 0 && !replacedOn(view, lines))) return false
  }
  if (!empty || reach === 'char') return char(forward)(view)
  if (reach === 'row') return row(forward)(view)
  return upTo(forward, reach)(view)
}

// What the browser is about to do: text typed or put back by the Mac's Ctrl+Y over a selection, or a delete. A
// composition's start leaves no selection over a line break
function replaces(event: InputEvent, view: EditorView): boolean {
  if (view.state.readOnly) return false
  if (TYPES.has(event.inputType)) return !view.state.selection.main.empty && typesOver(event, view)
  return deletes(event, view)
}

const takes = EditorView.domEventHandlers({ beforeinput: replaces, paste: (_event, view) => narrowToTaken(view, true), cut: carries, dragstart: carries })

// Before CodeMirror's own observer, which takes a selection over a line break away as a composition starts, and before the
// browser puts the composed text in its place
const composes = EditorView.domEventObservers({
  compositionstart(_event, view) {
    narrowToTaken(view, true)
    const inside = besideMarker(view)
    if (inside !== null) view.dispatch({ selection: { anchor: inside.from, head: inside.to } })
  },
})

// Enter moves the caret and lets the next binding, markdown's or CodeMirror's, break the line where it now is
function breakHere(view: EditorView): boolean {
  if (view.compositionStarted) return false
  narrowToTaken(view, true)
  const spec = beforeBreak(view.state, setsOf(view))
  if (spec !== null) view.dispatch(spec)
  return false
}

// The Mac's Ctrl+T swaps the characters either side of the caret, so the key is taken, doing nothing, when one is hidden
function swapHere(view: EditorView): boolean {
  const head = view.state.selection.main.head
  return !view.compositionStarted && near(setsOf(view), Math.max(head - 1, 0), head + 1).some(piece => piece.from < head + 1 && piece.to > head - 1)
}

// The one exception by design to keys taking only what the human sees: Backspace at the start of a quoted line takes
// the line's hidden >s, which the human sees as the line leaving the quote. The >s are those hetu's own parse finds, and
// any other text hidden beside them stays. Right after a hidden > the key is taken, doing nothing, where the line can't leave, where
// something is seen between two of the >s or after this one and where the parse is late and the line's text may start with
// a quote's >. After white space seen past a hidden > it takes one character of that. Markdown's own Backspace, which
// every other place is left to, would take the > unseen in all of these
function outOfQuote(view: EditorView): boolean {
  const { state } = view
  const { head, empty } = state.selection.main
  if (view.compositionStarted || !empty) return false
  const sets = setsOf(view)
  const line = state.doc.lineAt(head)
  if (!near(sets, line.from, head).some(piece => !piece.widget)) return false
  const found = quoteMarkers(state, line)
  const markers = found ?? likelyMarkers(line)
  const last = markers.at(-1)
  if (last === undefined) return false
  const hidden = ({ from }: { from: number }) => near(sets, from, from + 1).some(piece => !piece.widget && piece.from <= from && piece.to > from)
  // The caret is drawn right after the last >, hidden with its space or without, and nothing is seen between the >s
  const after = spotAt(sets, last.to)
  const opening = spotAt(sets, last.from)
  if (hidden(last) && head >= after.from && head <= after.to && markers.every(marker => marker.from >= opening.from)) {
    const spec = found === null ? null : leaveQuote(state, line, found)
    if (spec !== null) view.dispatch(spec)
    return true
  }
  const before = markers.findLast(marker => marker.from < head)
  if (before === undefined || !hidden(before)) return false
  const { to } = spotAt(sets, before.to)
  if (head <= to) return true
  if (/\S/.test(state.sliceDoc(to, head))) return false
  const spec = remove(state, sets, false)
  if (spec !== null) view.dispatch(spec)
  return true
}

// Markdown's Backspace runs before the rules' keys. Where it would take hidden text the key goes by the rules instead, so
// a hidden list marker stays and what is seen before it goes (EP-19.56)
const sparesMarkup = (view: EditorView): boolean =>
  !view.compositionStarted && markdownTakesHidden(view.state, setsOf(view)) && char(false)(view)

// A key that moves to the right or the left by a step of CodeMirror's. The way it goes in the text is the step's own, where
// text of the other direction turns it. Left to the next binding where CodeMirror's step goes nowhere, as CodeMirror does
const steps = (right: boolean, extend: boolean, step: KeyStep) => (view: EditorView): boolean => {
  if (view.compositionStarted) return false
  const { main } = view.state.selection
  // By an element CodeMirror goes on from the selection's end, where the other keys only collapse it
  const range = extend ? turnedTo(main, isForward(view, main.head, right)) : step === byElement ? EditorSelection.cursor(main.head, main.assoc) : main
  const state = view.state.update({ selection: EditorSelection.create([range]) }).state
  let last = range
  const by: Step = from => last = step(view, from, right)
  const moves = extend || range.empty
  const first = by(range).head
  if (moves && first === range.head) return false
  const spec = move(state, setsOf(view), moves ? first > range.head : isForward(view, range.head, right), extend, by)
  const ends = moves && state.update(spec).newSelection.main.head === last.head
  view.dispatch(ends ? { ...spec, selection: EditorSelection.create([extend ? extendedTo(range, last) : last]) } : spec)
  return true
}

// To the bracket that matches the one beside the caret, on either side of hidden text there. Taken, doing nothing, when both are there
function toBracket(view: EditorView): boolean {
  const { state, compositionStarted } = view
  const range = state.selection.main
  if (compositionStarted || !range.empty) return false
  const sets = setsOf(view)
  const spot = spotAt(sets, range.head)
  let matched = false
  for (const from of [range.head, spot.to, spot.from]) {
    const match = bracketFrom(view, from)
    matched ||= match !== from
    const to = restAt(state, sets, match)
    if (match === from || to === restAt(state, sets, from)) continue
    view.dispatch({ selection: { anchor: to }, scrollIntoView: true, userEvent: 'select' })
    return true
  }
  return matched
}

const arrow = (forward: boolean, extend: boolean) => bound((state, sets) => move(state, sets, forward, extend))
const stepKey = (right: boolean, step: KeyStep) => ({ run: steps(right, false, step), shift: steps(right, true, step) })
const char = (forward: boolean) => bound((state, sets) => remove(state, sets, forward))
const upTo = (forward: boolean, reach: 'word' | 'line' | number) => bound((state, sets) => removeTo(state, sets, forward, reach))
const word = (forward: boolean) => upTo(forward, 'word')
// To the start or the end of the caret's row, which in a wrapped line is not the line's
const row = (forward: boolean) => (view: EditorView) => upTo(forward, rowEnd(view, setsOf(view), forward))(view)

// Every key CodeMirror moves by a step, deletes or selects all with, on the PC and on the Mac
export const hiddenKeys: readonly KeyBinding[] = [
  { key: 'ArrowLeft', run: arrow(false, false), shift: arrow(false, true) },
  { key: 'ArrowRight', run: arrow(true, false), shift: arrow(true, true) },
  { mac: 'Ctrl-b', ...stepKey(false, byCharacter) },
  { mac: 'Ctrl-f', ...stepKey(true, byCharacter) },
  { key: 'Mod-ArrowLeft', mac: 'Alt-ArrowLeft', ...stepKey(false, byWord) },
  { key: 'Mod-ArrowRight', mac: 'Alt-ArrowRight', ...stepKey(true, byWord) },
  { key: 'Alt-ArrowLeft', mac: 'Ctrl-ArrowLeft', ...stepKey(false, byElement) },
  { key: 'Alt-ArrowRight', mac: 'Ctrl-ArrowRight', ...stepKey(true, byElement) },
  { key: 'Shift-Mod-\\', run: toBracket },
  { key: 'Backspace', run: char(false), shift: char(false) },
  { key: 'Delete', run: char(true) },
  { key: 'Mod-Backspace', mac: 'Alt-Backspace', run: word(false) },
  { key: 'Mod-Delete', mac: 'Alt-Delete', run: word(true) },
  { mac: 'Mod-Backspace', run: row(false) },
  { mac: 'Mod-Delete', run: row(true) },
  { mac: 'Ctrl-h', run: char(false) },
  { mac: 'Ctrl-d', run: char(true) },
  { mac: 'Ctrl-k', run: upTo(true, 'line') },
  { mac: 'Ctrl-Alt-h', run: word(false) },
  { mac: 'Ctrl-t', run: swapHere },
  { key: 'Mod-a', run: selectAll },
]

// The keys CodeMirror takes to the start of the row as drawn. The others that go back start from the far side of hidden text
// themselves or go to the line's start
const toRowStart: readonly KeyBinding[] = [{ mac: 'Cmd-ArrowLeft' }, { key: 'Home' }].map(key => ({ ...key, run: beforeMarker, shift: beforeMarker }))

// Text typed at a placed caret, outside an IME composition, goes where the caret was placed
const typedHere = EditorView.inputHandler.of((view, from, to, text) => {
  const at = view.compositionStarted ? null : typedAt(view.state, setsOf(view), from, to)
  if (at === null) return false
  view.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length }, userEvent: 'input.type' })
  return true
})

export const hiddenRules: Extension = [
  placed,
  selectedAll,
  leftByTyping,
  partedSelection,
  typedHere,
  takes,
  composes,
  Prec.highest(keymap.of([{ key: 'Enter', run: breakHere, shift: breakHere }, { mac: 'Ctrl-o', run: breakHere }, { key: 'Backspace', run: view => beforeMarker(view) || outOfQuote(view) || sparesMarkup(view) }, ...toRowStart])),
  Prec.high(keymap.of(hiddenKeys)),
  settler,
]
