import { deleteGroupBackward, deleteGroupForward } from '@codemirror/commands'
import {
  Annotation, EditorSelection, type EditorState, type Extension, Facet, findClusterBreak, type Line, Prec, StateEffect, StateField, type Transaction, type TransactionSpec,
} from '@codemirror/state'
import { type DecorationSet, EditorView, type KeyBinding, keymap, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import { leaveQuote, likelyMarkers, quoteMarkers } from './quote.ts'

// The drawer's rules for text a plugin hid, the same for every plugin: the caret never rests inside it nor on a line
// hidden whole while the marks leave it a place to, arrows step over it to the next character the human sees, the keys
// that delete stop at a line hidden whole and else take the characters the human sees, Enter never splits an element from
// its markers and a selection takes hidden text at its edges only with the whole element it belongs to. A widget is one
// character the human sees. One key takes hidden text on its own, outOfQuote. Nothing here runs from an IME composition's
// start to its end

// The hidden ranges and widgets of each source, as the drawer draws them
export const hiddenText = Facet.define<(view: EditorView) => DecorationSet>()

type Sets = readonly DecorationSet[]
type Spot = { from: number, to: number }
type Piece = { from: number, to: number, widget: boolean, task: boolean, group: string | undefined, edge: string | undefined }

function near(sets: Sets, from: number, to: number): Piece[] {
  const out: Piece[] = []
  for (const set of sets) {
    set.between(from, to, (start, end, value) => {
      out.push({ from: start, to: end, widget: value.spec.widget !== undefined, task: value.spec.task === true, group: value.spec.group as string | undefined, edge: value.spec.edge as string | undefined })
    })
  }
  return out
}

// The stretch of hidden text pos touches, or pos alone. Every place in it draws at one spot on screen
function spotAt(sets: Sets, pos: number): Spot {
  let from = pos
  let to = pos
  for (let moved = true; moved;) {
    moved = false
    for (const piece of near(sets, from, to)) {
      if (piece.widget) continue
      if (piece.from < from) [from, moved] = [piece.from, true]
      if (piece.to > to) [to, moved] = [piece.to, true]
    }
  }
  return { from, to }
}

const widgetIn = (sets: Sets, { from, to }: Spot) => near(sets, from, to).some(piece => piece.widget)

// Whether a spot hides whole lines, from a line's start to a line's end with nothing drawn at it, so the lines take no
// place on screen and a caret there would be drawn nowhere. One that starts at an empty line keeps that line's place
function hiddenWhole(state: EditorState, sets: Sets, spot: Spot): boolean {
  const first = state.doc.lineAt(spot.from)
  if (first.length === 0 || first.from !== spot.from || state.doc.lineAt(spot.to).to !== spot.to) return false
  return !widgetIn(sets, spot)
}

// The hidden ranges and widgets drawn, without the hidden ranges within the line when only whitespace of the line would
// be seen. A widget strictly inside a hidden range is not seen, any other is
export function bareLine(drawn: DecorationSet, line: Line): DecorationSet {
  const pieces = near([drawn], line.from, line.to).sort((a, b) => a.from - b.from)
  const under = ({ from, to }: Piece) => near([drawn], from, to).some(piece => !piece.widget && piece.from < from && piece.to > to)
  if (pieces.some(piece => piece.widget && !under(piece))) return drawn
  let seen = ''
  let at = 0
  for (const { from, to } of pieces.filter(piece => !piece.widget)) {
    seen += line.text.slice(at, Math.max(at, from - line.from))
    at = Math.max(at, to - line.from)
  }
  if ((seen + line.text.slice(at)).trim() !== '') return drawn
  return drawn.update({ filterFrom: line.from, filterTo: line.to, filter: (from, to, { spec }) => spec.widget !== undefined || from < line.from || to > line.to })
}

// The first spot above or below the one given, itself included, that is not lines hidden whole. Null when they reach
// the note's edge
function spotOffHiddenLines(state: EditorState, sets: Sets, spot: Spot, up: boolean): Spot | null {
  let at = spot
  while (hiddenWhole(state, sets, at)) {
    if (up ? at.from === 0 : at.to === state.doc.length) return null
    at = spotAt(sets, up ? at.from - 1 : at.to + 1)
  }
  return at
}

// Where the caret rests in a spot: before the hidden text, so typing joins the visible text to its left, or after it
// and a widget opening the line when the spot starts its line, so typing at a heading's or an item's start stays in it.
// Chromium puts typed text there too. Always after a task's box, nested or quoted too, since text typed before it would
// end the task. On an empty line before the hidden text that starts at it, so typing there stays out of the lines below
function restIn(state: EditorState, sets: Sets, spot: Spot): number {
  const task = near(sets, spot.to, spot.to).find(piece => piece.task && piece.from === spot.to)
  if (task !== undefined) return task.to
  const first = state.doc.lineAt(spot.from)
  if (first.from !== spot.from || (first.length === 0 && first.to < spot.to)) return spot.from
  const widget = near(sets, spot.to, spot.to).find(piece => piece.widget && piece.from === spot.to && piece.to > piece.from)
  return widget === undefined ? spot.to : widget.to
}

// Where a caret put at pos rests: in its spot, or off lines hidden whole, at the end of the line above them or, for one
// that travelled down, the start of the line below. On the other side when the note ends first, in its spot when the
// whole note is hidden
function restAt(state: EditorState, sets: Sets, pos: number, up = true): number {
  const spot = spotAt(sets, pos)
  return restIn(state, sets, spotOffHiddenLines(state, sets, spot, up) ?? spotOffHiddenLines(state, sets, spot, !up) ?? spot)
}

// The place one character on from pos, a line break or a widget counting as one
function charFrom(state: EditorState, sets: Sets, pos: number, forward: boolean): number {
  const widget = near(sets, pos, pos).find(piece => piece.widget && (forward ? piece.from === pos : piece.to === pos) && piece.to > piece.from)
  if (widget !== undefined) return forward ? widget.to : widget.from
  const line = state.doc.lineAt(pos)
  if (pos === (forward ? line.to : line.from)) return Math.min(Math.max(pos + (forward ? 1 : -1), 0), state.doc.length)
  return findClusterBreak(line.text, pos - line.from, forward) + line.from
}

// The span of a group's hidden ranges, over every source
function hullOf(state: EditorState, sets: Sets, group: string): { from: number, to: number } {
  let hull = { from: Infinity, to: -Infinity }
  for (const piece of near(sets, 0, state.doc.length)) {
    if (piece.group === group) hull = { from: Math.min(hull.from, piece.from), to: Math.max(hull.to, piece.to) }
  }
  return hull
}

// A selection's ends moved in past the hidden text at its edges, but for hidden ranges whose whole element lies within
// the spots the selection reaches to. A hidden range with no group belongs to its whole line
function trim(state: EditorState, sets: Sets, from: number, to: number): { from: number, to: number } {
  const start = spotAt(sets, from)
  const end = spotAt(sets, to)
  const held = (piece: Piece) => {
    if (piece.widget) return false
    const hull = piece.group === undefined ? { from: state.doc.lineAt(piece.from).from, to: state.doc.lineAt(piece.to).to } : hullOf(state, sets, piece.group)
    return hull.from >= start.from && hull.to <= end.to
  }
  let inFrom = start.to
  for (;;) {
    const piece = near(sets, inFrom, inFrom).find(one => one.to === inFrom && one.from >= start.from && held(one))
    if (piece === undefined) break
    inFrom = piece.from
  }
  let inTo = end.from
  for (;;) {
    const piece = near(sets, inTo, inTo).find(one => one.from === inTo && one.to <= end.to && held(one))
    if (piece === undefined) break
    inTo = piece.to
  }
  return { from: inFrom, to: inTo }
}

// Where a plugin's edit placed the caret in answer to the human's key, kept until the human types or moves
export const placeCaret = StateEffect.define<number>()
const placed = StateField.define<number | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(placeCaret)) return effect.value
    return tr.docChanged || tr.selection !== undefined ? null : value
  },
})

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
  const range = state.selection.main
  const kept = state.field(placed, false)
  if (range.empty && kept === range.head && !hiddenWhole(state, sets, spotAt(sets, kept))
    && near(sets, kept, kept).some(piece => piece.to === kept && piece.edge === 'close')) return null
  const up = from === null || range.head <= from
  let next = EditorSelection.cursor(restAt(state, sets, range.head, up))
  if (!range.empty) {
    const down = range.head > range.anchor
    let span = trim(state, sets, range.from, range.to)
    if (range.head !== from && (down ? span.to : span.from) === from) {
      // Brought back to where the motion took it from, a selection's end would stay there at every press. With nothing on
      // the far side it stays there, keeping the line break it took, where going back would drop it and the next take it
      const rest = restAt(state, sets, range.head, up)
      const head = up ? Math.min(rest, from) : Math.max(rest, from)
      span = trim(state, sets, Math.min(range.anchor, head), Math.max(range.anchor, head))
    }
    if (span.from < span.to) next = down ? EditorSelection.range(span.from, span.to) : EditorSelection.range(span.to, span.from)
    else next = EditorSelection.cursor(restAt(state, sets, range.from))
  }
  return next.anchor === range.anchor && next.head === range.head ? null : EditorSelection.create([next])
}

// An arrow: on to the next character the human sees, or the selection's end when one is collapsed
export function move(state: EditorState, sets: Sets, forward: boolean, extend: boolean): TransactionSpec {
  const range = state.selection.main
  let head = range.head
  if (!extend && !range.empty) head = restAt(state, sets, forward ? range.to : range.from, !forward)
  else {
    // On until the caret's spot on screen changes, past a place it can't rest at. A selection's end may stop on a line
    // hidden whole, so one step takes in that line and not the line break past it too
    const rest = (pos: number) => (extend ? restIn(state, sets, spotAt(sets, pos)) : restAt(state, sets, pos))
    const was = rest(range.head)
    let at = range.head
    do {
      const spot = spotAt(sets, at)
      const next = charFrom(state, sets, forward ? spot.to : spot.from, forward)
      if (next === at) break
      at = next
      head = rest(at)
    } while (head === was)
  }
  return { selection: extend ? EditorSelection.range(range.anchor, head) : EditorSelection.cursor(head), scrollIntoView: true, userEvent: 'select' }
}

// Whether nothing of the line at pos is drawn. An empty line is hidden only inside a hidden range, not at its edge
function lineHidden(state: EditorState, sets: Sets, pos: number): boolean {
  const line = state.doc.lineAt(pos)
  const spot = spotAt(sets, pos)
  const covered = line.length > 0 ? spot.from <= line.from && spot.to >= line.to : spot.from < line.from && spot.to > line.to
  return covered && !widgetIn(sets, line)
}

// Whether a delete from at to other would take a line break beside a line hidden whole, which joins that line's hidden
// text to a line the human sees
function joinsHiddenLine(state: EditorState, sets: Sets, at: number, other: number): boolean {
  if (state.doc.lineAt(at).number === state.doc.lineAt(other).number) return false
  return lineHidden(state, sets, at) || lineHidden(state, sets, other)
}

// Backspace or Delete: the character the human sees next to the caret, a widget whole, or the selection as trim
// allows. Null at a line hidden whole
export function remove(state: EditorState, sets: Sets, forward: boolean): TransactionSpec | null {
  const range = state.selection.main
  let span = range.empty ? null : trim(state, sets, range.from, range.to)
  if (span === null) {
    const spot = spotAt(sets, range.head)
    const line = state.doc.lineAt(spot.from)
    if (line.length > 0 && spot.from === line.from && spot.to === line.to) {
      // The caret's own line with all its text hidden goes whole with one line break. The caret is on one a widget draws on
      // or one in a note hidden whole
      const after = forward ? line.to < state.doc.length : line.from === 0
      const beside = after ? line.to + 1 : line.from - 1
      if (beside >= 0 && beside <= state.doc.length && lineHidden(state, sets, beside)) return null
      span = after ? { from: line.from, to: Math.min(line.to + 1, state.doc.length) } : { from: Math.max(line.from - 1, 0), to: line.to }
    } else {
      const at = forward ? spot.to : spot.from
      const other = charFrom(state, sets, at, forward)
      if (joinsHiddenLine(state, sets, at, other)) return null
      span = { from: Math.min(at, other), to: Math.max(at, other) }
    }
  }
  if (span.from >= span.to) return null
  return { changes: span, selection: { anchor: span.from }, scrollIntoView: true, userEvent: forward ? 'delete.forward' : 'delete.backward' }
}

// Enter: the caret moved to where the line breaks without splitting an element from its hidden markers, after those
// that close and before those that open, before them all when they start the line. A marker with no edge opens when it
// follows a space. Never past the line's end into text hidden from there on. CodeMirror's own Enter then breaks the line
// there
export function beforeBreak(state: EditorState, sets: Sets): TransactionSpec | null {
  const range = state.selection.main
  const spot = spotAt(sets, range.head)
  if (!range.empty || spot.from === spot.to) return null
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

// A word or the rest of the line: CodeMirror's word or the line's start or end from the spot's edge, the line break
// when the spot is at it, less any hidden text inside. Null at a line hidden whole
export function removeTo(state: EditorState, sets: Sets, forward: boolean, reach: 'word' | 'line'): TransactionSpec | null {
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
    const other = forward ? (at === line.to ? Math.min(at + 1, state.doc.length) : line.to) : (at === line.from ? Math.max(at - 1, 0) : line.from)
    spans.push({ from: Math.min(at, other), to: Math.max(at, other) })
  }
  const changes: { from: number, to: number }[] = []
  for (const { from, to } of spans) {
    let at = from
    for (const piece of near(sets, from, to).filter(one => !one.widget).sort((a, b) => a.from - b.from)) {
      if (piece.from > at) changes.push({ from: at, to: Math.min(piece.from, to) })
      at = Math.max(at, piece.to)
    }
    if (at < to) changes.push({ from: at, to })
  }
  if (changes.length === 0) return null
  return { changes, scrollIntoView: true, userEvent: forward ? 'delete.forward' : 'delete.backward' }
}

const setsOf = (view: EditorView): Sets => view.state.facet(hiddenText).map(read => read(view))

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
const settled = Annotation.define<true>()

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

// Enter moves the caret and lets the next binding, markdown's or CodeMirror's, break the line where it now is
function breakHere(view: EditorView): boolean {
  if (view.compositionStarted) return false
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

const char = (forward: boolean) => bound((state, sets) => remove(state, sets, forward))
const word = (forward: boolean) => bound((state, sets) => removeTo(state, sets, forward, 'word'))
const line = (forward: boolean) => bound((state, sets) => removeTo(state, sets, forward, 'line'))

// Every key CodeMirror moves by a character or deletes with, on the PC and on the Mac
export const hiddenKeys: readonly KeyBinding[] = [
  { key: 'ArrowLeft', run: bound((state, sets) => move(state, sets, false, false)), shift: bound((state, sets) => move(state, sets, false, true)) },
  { key: 'ArrowRight', run: bound((state, sets) => move(state, sets, true, false)), shift: bound((state, sets) => move(state, sets, true, true)) },
  { key: 'Backspace', run: char(false), shift: char(false) },
  { key: 'Delete', run: char(true) },
  { key: 'Mod-Backspace', mac: 'Alt-Backspace', run: word(false) },
  { key: 'Mod-Delete', mac: 'Alt-Delete', run: word(true) },
  { mac: 'Mod-Backspace', run: line(false) },
  { mac: 'Mod-Delete', run: line(true) },
  { mac: 'Ctrl-h', run: char(false) },
  { mac: 'Ctrl-d', run: char(true) },
  { mac: 'Ctrl-k', run: line(true) },
  { mac: 'Ctrl-Alt-h', run: word(false) },
  { mac: 'Ctrl-t', run: swapHere },
]

// Text typed at a placed caret, outside an IME composition, goes where the caret was placed
const typedHere = EditorView.inputHandler.of((view, from, to, text) => {
  const at = view.compositionStarted ? null : typedAt(view.state, setsOf(view), from, to)
  if (at === null) return false
  view.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length }, userEvent: 'input.type' })
  return true
})

export const hiddenRules: Extension = [
  placed,
  typedHere,
  Prec.highest(keymap.of([{ key: 'Enter', run: breakHere, shift: breakHere }, { mac: 'Ctrl-o', run: breakHere }, { key: 'Backspace', run: outOfQuote }])),
  Prec.high(keymap.of(hiddenKeys)),
  settler,
]
