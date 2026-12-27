import { deleteGroupBackward, deleteGroupForward } from '@codemirror/commands'
import { EditorSelection, type EditorState, type Extension, Facet, Prec, type SelectionRange, StateEffect, type Transaction, type TransactionSpec } from '@codemirror/state'
import { type DecorationSet, EditorView, type KeyBinding, keymap, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import { drawnStep, turnsAt } from './drawn-order.ts'
import { blankHides, charFrom, near, type Piece, type Spot, spotAt, opensBlock, markerEnds, wholeWidgets } from './hidden-text.ts'
import { markdownTakesHidden } from './list-marker.ts'
import { partedSelection, type Parts, partsOf, setCaretAfter, setParts, settled, spanOf, untilMoved } from './parted.ts'
import { besidePictures, withPictures } from './picture-deletes.ts'
import { leaveQuote, likelyMarkers, quoteMarkers } from './quote.ts'
import { isSeenEmpty, restAt, restIn, type Sets, spotOffHiddenLines, unseenLines, leftByTyping, pastBullet } from './resting.ts'
import { afterRowDelete, bracketFrom, byCharacter, byElement, byWord, extendedTo, isForward, rowEnd, turnedTo, type KeyStep, type Step } from './steps.ts'
import { allOf, caretAfter, holdsAll, lineHidden, pastUnseen, selectedAll, showsBetween, taken, trimmer } from './taken.ts'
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

// Select all, by its key or from the Edit menu. Neither does anything in an IME composition, whose end would put the
// composed word in place of the whole note
export function selectAll(view: EditorView): boolean {
  if (view.compositionStarted) return true
  view.dispatch({ selection: { anchor: 0, head: view.state.doc.length }, userEvent: 'select', annotations: allOf.of(true) })
  return true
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
  let anchor = restAt(state, sets, range.head, up)
  let head = anchor
  if (!range.empty) {
    const down = range.head > range.anchor
    let span = trimmer(state, sets)(range.from, range.to)
    if (range.head !== from && (down ? span.to : span.from) === from) {
      // Brought back to where the motion took it from, a selection's end would stay there at every press. With nothing on
      // the far side it stays there, keeping the line break it took, where going back would drop it and the next take it
      const end = up ? Math.min(head, from) : Math.max(head, from)
      span = trimmer(state, sets)(Math.min(range.anchor, end), Math.max(range.anchor, end))
    }
    span = { from: pastBullet(state, sets, span.from), to: span.to }
    if (span.from < span.to) [anchor, head] = down ? [span.from, span.to] : [span.to, span.from]
    else anchor = head = restAt(state, sets, range.from)
  }
  if (anchor === range.anchor && head === range.head) return null
  // A move up or down keeps its column and the row it came to, so the next one goes on in that column (EP-19.97)
  const { goalColumn } = range
  const stays = head === range.head
  const assoc = stays || goalColumn !== undefined ? range.assoc : 0
  const level = stays ? range.bidiLevel ?? undefined : undefined
  return EditorSelection.create([anchor === head ? EditorSelection.cursor(head, assoc, level, goalColumn) : EditorSelection.range(anchor, head, goalColumn, level, assoc)])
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
    // A step of CodeMirror's takes a selection's end on until the human sees more or less selected, as a line hidden whole
    // shows nothing of its own. A step by a character of hetu's takes such lines one at a time (EP-19.106)
    let shown = !extend || step === undefined
    let last = range.head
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
      if (!shown && (forward ? head > last : head < last)) {
        shown = showsBetween(state, sets, last, head)
        // Once, as with a rule further on each would read all the lines up to it again
        if (!shown && last === range.head) at = pastUnseen(state, sets, head, forward)
        last = head
      }
      // With every line on to the note's edge hidden whole nothing further is seen, so each is asked about once
      const place = spotAt(sets, at)
      if (!extend && spotOffHiddenLines(state, sets, place, !forward) === null && spotOffHiddenLines(state, sets, place, forward) !== null) break
    } while (!shown || (forward ? head <= was : head >= was))
  }
  return { selection: extend ? EditorSelection.range(range.anchor, head) : EditorSelection.cursor(head), scrollIntoView: true, userEvent: 'select' }
}

// Whether a delete from at to other would take a line break beside a line hidden whole, which joins that line's hidden
// text to a line the human sees
function joinsHiddenLine(state: EditorState, sets: Sets, at: number, other: number): boolean {
  if (state.doc.lineAt(at).number === state.doc.lineAt(other).number) return false
  const going = { from: Math.min(at, other), to: Math.max(at, other) }
  return lineHidden(state, sets, at, going) || lineHidden(state, sets, other, going)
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
  const others = parts.slice(1)
  const anchor = caretAfter(state, sets, [span, ...others])
  return { changes: [span, ...others], selection: { anchor }, scrollIntoView: true, userEvent: forward ? 'delete.forward' : 'delete.backward' }
}

// The last start of a line in a spot that no hidden range goes over, for a spot that starts a line: that of the text after
// it, below a block hidden with its last line break
function lineStartIn(state: EditorState, sets: Sets, spot: Spot): number {
  let at = state.doc.lineAt(spot.to).from
  for (const { from, to } of near(sets, spot.from, spot.to).sort((a, b) => b.to - a.to)) if (from < at && to > at) at = state.doc.lineAt(from).from
  return at
}

// Enter: the caret moved to where the line breaks without splitting an element from its hidden markers, after those
// that close and before those that open, before them all when they start the line. Lines hidden above with their line breaks
// stay above. A marker with no edge opens when it follows a space. Never past the line's end into text hidden from there
// on, nor from an empty line back over the lines hidden above it. CodeMirror's own Enter then breaks the line there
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
  } else at = lineStartIn(state, sets, spot)
  return at === range.head ? null : { selection: { anchor: at } }
}

// A delete of more than a character at the caret: a word, the rest of the line, or the text up to a place given, which is where
// the caret's row ends. It starts past the hidden text beside the caret, leaves such text on its way and takes a drawn picture
// whole and never half a widget. With nothing to take there it takes the line's break at its edge, a character at a row's. Null
// beside a line hidden whole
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
  for (const { from, to } of spans.map(span => withPictures(state, wholeWidgets(sets, span, forward)))) {
    // A widget taken whole may go over the line's break
    if (joinsHiddenLine(state, sets, from, to)) return null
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

export const hiddenSets = (view: EditorView): Sets => view.state.facet(hiddenText).map(read => read(view))

// Where a caret put at pos rests in the view, up for one that travelled up to it
export const restingPlace = (view: EditorView, pos: number, up: boolean): number => restAt(view.state, hiddenSets(view), pos, up)

// A rule on a key, never during an IME composition. The key is taken even when the rule changes nothing, so no command
// of CodeMirror's takes hidden text in its place
function bound(rule: (state: EditorState, sets: Sets) => TransactionSpec | null): (view: EditorView) => boolean {
  return view => {
    if (view.compositionStarted) return false
    const spec = rule(view.state, hiddenSets(view))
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
    const selection = settle(view.state, hiddenSets(view), travelled)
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
  const spot = spotAt(hiddenSets(view), head)
  if (!view.compositionStarted && head > spot.from && opensBlock(view.state.doc, spot)) view.dispatch({ selection: { anchor: empty ? spot.from : anchor, head: spot.from } })
  return false
}

// What text typed or composed over a selection from inside the hidden text after a block's marker takes, as the browser
// would take the marker with it: with one stretch of text between hidden markers, that text, so it stays bold or a link, else
// all but the block's marker. Null for any other selection
function besideMarker(view: EditorView): Spot | null {
  const { from, to } = view.state.selection.main
  const sets = hiddenSets(view)
  const start = spotAt(sets, from)
  const end = spotAt(sets, to)
  const marker = from < start.to && start.to < end.from ? markerEnds(view.state.doc)(start) : null
  if (marker === null) return null
  const single = end.from < to && !near(sets, start.to, end.from).some(piece => !piece.widget && piece.from > start.to && piece.to < end.from)
  return single ? { from: start.to, to: end.from } : { from: Math.max(from, marker), to }
}

// The selection made what goes with it, before an act of the browser's or CodeMirror's own that takes the selection away. With
// nothing that goes on a line hidden whole it is a caret where one rests, so what is put in joins no hidden text
function narrowToTaken(view: EditorView, replaced: boolean): Parts {
  const range = view.state.selection.main
  if (range.empty) return [range]
  const sets = hiddenSets(view)
  const parts = taken(view.state, sets, replaced)
  const { from, to } = spanOf(parts)
  if (from === to && view.state.doc.lineAt(from).length > 0 && lineHidden(view.state, sets, from)) {
    view.dispatch({ selection: { anchor: restAt(view.state, sets, from) } })
    return parts
  }
  const own = parts.length > 1 && !view.state.readOnly ? parts : null
  if (from === range.from && to === range.to && own === partsOf(view.state)) return parts
  view.dispatch({ selection: { anchor: from, head: to }, effects: setParts.of(own) })
  return parts
}

// A cut or a drag, which takes the selection elsewhere. One with nothing left to take is dropped, as CodeMirror's cut would
// take the caret's whole line. The caret goes where Delete would leave it
function carries(event: Event, view: EditorView): boolean {
  const { state } = view
  if (state.selection.main.empty) return false
  const parts = narrowToTaken(view, false)
  if (!view.state.selection.main.empty) {
    view.dispatch({ effects: setCaretAfter.of(caretAfter(state, hiddenSets(view), parts)) })
    return false
  }
  event.preventDefault()
  return true
}

// Text typed over a selection of more than one line beside hidden text, put in here before the browser does, which joins the
// lines in the page and drops the hidden text between them. Within one line the browser keeps an element's hidden markers
// around what is typed over it, so that stays the browser's, but for one from inside a block's marker
function typesOver({ data }: InputEvent, view: EditorView): boolean {
  const { from, to } = view.state.selection.main
  if (data === null || near(hiddenSets(view), from, to).length === 0) return false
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
    if (aimsItself(view) || (lines !== null && near(hiddenSets(view), lines.from, lines.to).length === 0 && !replacedOn(view, lines))) return false
  }
  if (!empty || reach === 'char') return char(forward)(view)
  if (reach === 'row') return row(forward)(view)
  return upTo(forward, reach)(view)
}

// Whether hidden text or a widget is in the two characters the browser would swap at the caret, or between them: those on
// either side of it, or the two before it at the line's end
function swapsHidden(state: EditorState, sets: Sets): boolean {
  const { head } = state.selection.main
  const to = head === state.doc.lineAt(head).to ? head : charFrom(state, sets, head, true)
  const from = charFrom(state, sets, charFrom(state, sets, to, false), false)
  return near(sets, from, to).some(piece => piece.from < to && piece.to > from)
}

// What the browser is about to do: text typed or put back by the Mac's Ctrl+Y over a selection, a delete, or the Mac's Ctrl+T
// where CodeMirror's has nothing to swap, as at the note's end. A composition's start leaves no selection over a line break
function replaces(event: InputEvent, view: EditorView): boolean {
  if (event.inputType === 'insertTranspose') return swapsHidden(view.state, hiddenSets(view))
  if (view.state.readOnly) return false
  if (TYPES.has(event.inputType)) return !view.state.selection.main.empty && typesOver(event, view)
  return deletes(event, view)
}

const takes = EditorView.domEventHandlers({ beforeinput: replaces, paste: (_event, view) => void narrowToTaken(view, true), cut: carries, dragstart: carries })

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
  const spec = beforeBreak(view.state, hiddenSets(view))
  if (spec !== null) view.dispatch(spec)
  return false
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
  const sets = hiddenSets(view)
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
  !view.compositionStarted && markdownTakesHidden(view.state, hiddenSets(view)) && char(false)(view)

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
  const spec = move(state, hiddenSets(view), moves ? first > range.head : isForward(view, range.head, right), extend, by)
  const ends = moves && state.update(spec).newSelection.main.head === last.head
  view.dispatch(ends ? { ...spec, selection: EditorSelection.create([extend ? extendedTo(range, last) : last]) } : spec)
  return true
}

// To the bracket that matches the one beside the caret, on either side of hidden text there. Taken, doing nothing, when both are there
function toBracket(view: EditorView): boolean {
  const { state, compositionStarted } = view
  const range = state.selection.main
  if (compositionStarted || !range.empty) return false
  const sets = hiddenSets(view)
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

// The caret or the selection's end put at a place with the side it came to, which the next step goes by. A selection is trimmed at
// once, as the settler moves its end over the hidden text there without that side
function putSide(view: EditorView, to: SelectionRange, was: number): void {
  const { state } = view
  const trimmed = to.empty ? null : settle(state.update({ selection: EditorSelection.create([to]) }).state, hiddenSets(view), was)
  const { anchor, head } = trimmed?.main ?? to
  const at = EditorSelection.cursor(head, to.assoc, to.bidiLevel ?? undefined)
  view.dispatch({ selection: EditorSelection.create([to.empty ? at : extendedTo(EditorSelection.cursor(anchor), at)]), scrollIntoView: true, userEvent: 'select' })
}

// A step by a character on a line with text from right to left: the way the line is drawn, as CodeMirror's own keys go. At its
// edge on from the line's end or start, as from any line, and nowhere when nothing lies past it (EP-19.112)
function pressDrawn(view: EditorView, right: boolean, extend: boolean, step?: Step): void {
  const { state } = view
  const { main } = state.selection
  const sets = hiddenSets(view)
  const from = extend ? turnedTo(main, isForward(view, main.head, right)) : main
  const put = (to: SelectionRange) => (extend ? extendedTo(from, to) : to)
  const to = drawnStep(view, sets, from, right, pos => (extend ? pastBullet(state, sets, restIn(state, sets, spotAt(sets, pos))) : restAt(state, sets, pos, !right)))
  if (to !== null) {
    putSide(view, put(to), main.head)
    return
  }
  const line = state.doc.lineAt(main.head)
  const edge = put(EditorSelection.cursor(right ? line.to : line.from, right ? 1 : -1))
  const past = state.update(move(state.update({ selection: EditorSelection.create([edge]) }).state, sets, right, extend, step))
  const { head } = past.newSelection.main
  if (head < line.from || head > line.to) view.dispatch(past)
}

// A key that moves to the right or the left by a character, by the rule given but on a line with text from right to left. It
// comes to such a line at the edge it goes in by
const sideways = (right: boolean, extend: boolean, rule: (view: EditorView) => boolean, step?: KeyStep) => (view: EditorView): boolean => {
  const { doc, selection: { main } } = view.state
  if (view.compositionStarted || (!extend && !main.empty)) return rule(view)
  const line = doc.lineAt(main.head)
  // The key is taken where it changes nothing, as by any rule
  if (turnsAt(view, main.head)) pressDrawn(view, right, extend, step === undefined ? undefined : from => step(view, from, right))
  else if (!rule(view)) return false
  const { anchor, head } = view.state.selection.main
  if ((head < line.from || head > line.to) && turnsAt(view, head)) {
    const at = EditorSelection.cursor(head, right ? -1 : 1)
    putSide(view, extend ? extendedTo(EditorSelection.cursor(anchor), at) : at, main.head)
  }
  return true
}

const arrow = (right: boolean, extend: boolean) => sideways(right, extend, bound((state, sets) => move(state, sets, right, extend)))
const stepKey = (right: boolean, step: KeyStep) => ({ run: steps(right, false, step), shift: steps(right, true, step) })
const characterKey = (right: boolean) => ({ run: sideways(right, false, steps(right, false, byCharacter)), shift: sideways(right, true, steps(right, true, byCharacter), byCharacter) })
const char = (forward: boolean) => bound((state, sets) => remove(state, sets, forward))
const upTo = (forward: boolean, reach: 'word' | 'line' | number) => bound((state, sets) => removeTo(state, sets, forward, reach))
const word = (forward: boolean) => upTo(forward, 'word')
// To the start or the end of the caret's row, which in a wrapped line is not the line's
const row = (forward: boolean) => (view: EditorView) => upTo(forward, rowEnd(view, hiddenSets(view), forward))(view)

// Every key CodeMirror moves by a step, deletes or selects all with, on the PC and on the Mac
export const hiddenKeys: readonly KeyBinding[] = [
  { key: 'ArrowLeft', run: arrow(false, false), shift: arrow(false, true) },
  { key: 'ArrowRight', run: arrow(true, false), shift: arrow(true, true) },
  { mac: 'Ctrl-b', ...characterKey(false) },
  { mac: 'Ctrl-f', ...characterKey(true) },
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
  { key: 'Mod-a', run: selectAll },
]

// The keys CodeMirror takes to the start of the row as drawn. The others that go back start from the far side of hidden text
// themselves or go to the line's start
const toRowStart: readonly KeyBinding[] = [{ mac: 'Cmd-ArrowLeft' }, { key: 'Home' }].map(key => ({ ...key, run: beforeMarker, shift: beforeMarker }))

// Text typed at a placed caret, outside an IME composition, goes where the caret was placed
const typedHere = EditorView.inputHandler.of((view, from, to, text) => {
  const at = view.compositionStarted ? null : typedAt(view.state, hiddenSets(view), from, to)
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
