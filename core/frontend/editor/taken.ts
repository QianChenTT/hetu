import { Annotation, type EditorState, StateField } from '@codemirror/state'
import { blankedOut, hullOf, near, type Piece, ruleOn, ruleWithin, seenOn, type Spot, spotAt, widgetOn } from './hidden-text.ts'
import type { Parts } from './parted.ts'
import { restAt, type Sets } from './resting.ts'

// What goes when a selection does, read from the hidden text at its edges and in it. hidden-rules.ts has the acts that take it

// Whether nothing of the line at pos is seen. An empty line is hidden only inside a hidden range, not at its edge. Spaces of
// the note's own beside hidden text keep the line seen, but not beside a blank widget, which draws as nothing or as more of
// them: nothing there tells the human of its text, so the line break stays and that text joins no line they see. With going,
// a widget over text that goes keeps no line seen
export function lineHidden(state: EditorState, sets: Sets, pos: number, going?: Spot): boolean {
  const line = state.doc.lineAt(pos)
  const spot = spotAt(sets, pos)
  const covered = line.length > 0 ? spot.from <= line.from && spot.to >= line.to : spot.from < line.from && spot.to > line.to
  const stays = (widget: Piece) => going === undefined || widget.from >= going.to || widget.to <= going.from
  return (covered && !widgetOn(sets, line, widget => seenOn(line.from)(widget) && stays(widget))) || sets.some(set => blankedOut(set, line))
}

// The element a hidden range belongs to: its group, its whole line with no group, or itself with none over a line break
export function elementOf(state: EditorState, sets: Sets, piece: Piece): Spot {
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
export const allOf = Annotation.define<true>()
export const selectedAll = StateField.define<boolean>({
  create: () => false,
  update: (value, tr) => tr.annotation(allOf) === true || (value && !tr.docChanged && tr.selection === undefined),
})
export const holdsAll = (state: EditorState): boolean => state.field(selectedAll, false) === true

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

// Whether a key that takes a selection's end from one place to another shows the human anything more or less selected: a
// character, a widget, the end of a line not hidden whole or a rule drawn. A place anywhere on a rule's line takes the rule
export function showsBetween(state: EditorState, sets: Sets, from: number, to: number): boolean {
  const [low, high] = from < to ? [from, to] : [to, from]
  if (low === high) return false
  if (seenFrom(state, sets, low, high, true) !== high) return true
  const spot = spotAt(sets, to)
  return ruleWithin(sets, Math.min(from, spot.from), Math.max(from, spot.to))
}

// Where the next thing the human sees starts on from a place, or the note's edge, at once however many hidden lines lie
// between. Going back that is after the break of the line above them, which shows too. The place itself with a rule drawn on
// the way
export function pastUnseen(state: EditorState, sets: Sets, from: number, forward: boolean): number {
  const seen = seenFrom(state, sets, from, forward ? state.doc.length : 0, forward)
  const to = forward ? seen : Math.max(seen, Math.min(from, state.doc.lineAt(seen).to + 1))
  return ruleWithin(sets, Math.min(from, to), Math.max(from, to)) ? from : to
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
export function selectedOf(state: EditorState, sets: Sets, { from, to }: Spot): Selected {
  const start = spotAt(sets, from)
  const end = spotAt(sets, to)
  let seen: Spot | null = null
  return { from, to, start, end, seen: () => seen ??= { from: seenFrom(state, sets, start.to, end.from, true), to: seenFrom(state, sets, end.from, start.to, false) } }
}

// The element of a hidden range when a selection takes it: whole within the spots the selection reaches to, with something
// the human sees of it selected
export function heldOf(state: EditorState, sets: Sets, piece: Piece, { from, to, start, end, seen }: Selected): Spot | null {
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
export function trimmer(state: EditorState, sets: Sets): (from: number, to: number, within?: boolean) => Spot {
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
export function taken(state: EditorState, sets: Sets, replaced: boolean): Parts {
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

// Whether the line left where a part was, of what stands before it and after it, is one the human sees. With neither it is empty
function leavesSeen(state: EditorState, sets: Sets, { from, to }: Spot): boolean {
  const before = from > state.doc.lineAt(from).from
  const after = to < state.doc.lineAt(to).to
  return (!before && !after) || (before && !lineHidden(state, sets, from)) || (after && !lineHidden(state, sets, to))
}

// Where the caret is, in the text left, once the parts are deleted: where the first was, or when a line hidden whole is beside
// it the selection's end on a line the human sees. With neither it is where a part left such a line, else past the hidden lines
// on the line below them, or on the one above where the note ends first. On a hidden line the caret would show its text and the
// next letter would go into it
export function caretAfter(state: EditorState, sets: Sets, parts: Parts): number {
  const range = state.selection.main
  const [{ from, to }] = parts
  const left = (pos: number) => state.changes(parts).mapPos(pos)
  if (!lineHidden(state, sets, from) && !lineHidden(state, sets, to)) return from
  if (range.to > to && !lineHidden(state, sets, range.to)) return left(range.to)
  if (range.from < from && !lineHidden(state, sets, range.from)) return range.from
  const seen = parts.find(part => leavesSeen(state, sets, part))
  if (seen !== undefined) return left(seen.to)
  const below = state.doc.lineAt(parts.at(-1)!.to).to + 1
  const down = below > state.doc.length ? null : restAt(state, sets, below, false)
  if (down !== null && down >= below) return left(down)
  const up = restAt(state, sets, from === state.doc.lineAt(from).from ? Math.max(from - 1, 0) : from, true)
  return up <= from ? up : from
}
