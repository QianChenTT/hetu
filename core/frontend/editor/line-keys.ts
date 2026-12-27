import {
  copyLineDown, copyLineUp, defaultKeymap, deleteLine, indentLess, indentMore, indentSelection, indentWithTab, insertBlankLine, moveLineDown, moveLineUp, toggleBlockComment, toggleComment, transposeChars,
} from '@codemirror/commands'
import { type ChangeSpec, EditorSelection, type EditorState, type Line, Text, Transaction, type TransactionSpec } from '@codemirror/state'
import type { Command, EditorView, KeyBinding } from '@codemirror/view'
import { hiddenSets } from './hidden-rules.ts'
import { near, type Piece, type Spot } from './hidden-text.ts'
import { lineBelow } from './line-below.ts'
import { likelyMarkers, quoteMarkers } from './quote.ts'
import type { Sets } from './resting.ts'
import { elementOf, heldOf, lineHidden, selectedOf } from './taken.ts'

// CodeMirror's keys that move, copy, delete, add, indent and comment lines and the one that swaps two characters, held to one
// rule beside hidden text, whatever the key: a line hidden whole keeps its text and its place in its block, and it moves, goes
// or is copied only with its whole element, something of which the human sees. So a title goes with its hidden underline. A
// marker on a line the human sees something of is that line's own and goes with it, half of a bold over two lines too. A
// quote's is its line's own even on a line hidden whole. A key that would break the rule is taken and does nothing (EP-19.32)

// What a command does with the lines it acts on: takes them whole, copies them, puts a line below them or changes text in them
type Acts = 'take' | 'copy' | 'below' | 'change'
const ACTS = new Map<unknown, Acts>([
  ...[moveLineUp, moveLineDown, deleteLine].map(command => [command, 'take'] as const),
  ...[copyLineUp, copyLineDown].map(command => [command, 'copy'] as const),
  [insertBlankLine, 'below'],
  ...[indentMore, indentLess, indentSelection, toggleComment, toggleBlockComment, transposeChars].map(command => [command, 'change'] as const),
])

// A note as a key finds it, with which lines are hidden whole asked once each
type Note = { state: EditorState, sets: Sets, isHidden: (line: Line) => boolean }
function noteOf(state: EditorState, sets: Sets): Note {
  const known = new Map<number, boolean>()
  return {
    state, sets,
    isHidden({ from }) {
      let is = known.get(from)
      if (is === undefined) known.set(from, is = lineHidden(state, sets, from))
      return is
    },
  }
}

// The first and last line a selection is on, as CodeMirror's commands read them: not the one it only reaches the start of
function linesOf(state: EditorState): [first: Line, last: Line] {
  const { from, to, empty } = state.selection.main
  const last = state.doc.lineAt(to)
  return [state.doc.lineAt(from), !empty && to === last.from ? state.doc.lineAt(to - 1) : last]
}

// The first and last line of an element, less one it holds only the line break of, as the line above footnotes hidden with
// the break before them
function linesIn({ doc }: EditorState, { from, to }: Spot): [first: Line, last: Line] {
  const first = doc.lineAt(from)
  const last = doc.lineAt(to)
  return [first.to === from && from < to ? doc.lineAt(from + 1) : first, last.from === to && from < to ? doc.lineAt(to - 1) : last]
}

// Whether an element's first and last line are both hidden whole, as a code block's, so a line added between stays inside
function isEnclosed({ state, isHidden }: Note, element: Spot): boolean {
  const [first, last] = linesIn(state, element)
  return first.number < last.number && isHidden(first) && isHidden(last)
}

// The lines with the hidden ones beside them that belong to an element nothing else is seen of, as a title's underline.
// Where a line comes beside them it belongs inside an enclosed element, and one below them goes under the hidden end of an
// element that starts further up
function withHidden(note: Note, [first, last]: [Line, Line], acts: Acts): Spot {
  const { state, sets, isHidden } = note
  const { doc } = state
  // The furthest line up and down with only lines hidden whole before it
  const past = (number: number, step: number) => {
    let at = number + step
    while (at >= 1 && at <= doc.lines && isHidden(doc.line(at))) at += step
    return at - step
  }
  const top = doc.line(past(first.number, -1)).from
  const bottom = doc.line(past(last.number, 1)).to
  let { from } = first
  let { to } = last
  if (top === from && bottom === to) return { from, to }
  for (const piece of near(sets, top, bottom)) {
    if (piece.widget) continue
    const element = elementOf(state, sets, piece)
    if ((element.from < top && acts !== 'below') || element.to > bottom || element.from >= last.to || element.to <= first.from || (acts !== 'take' && isEnclosed(note, element))) continue
    // One with nothing seen between its hidden ends stays, as text hidden from a line above into this one's start
    const { start: opens, end: closes, seen } = selectedOf(state, sets, element)
    if (opens.to >= closes.from || seen().from >= closes.from) continue
    const [start, end] = linesIn(state, element)
    from = Math.min(from, start.from)
    to = Math.max(to, end.to)
  }
  return { from, to }
}

// Whether a hidden range is markers of its line's quotes and nothing else
function isQuotes(state: EditorState, { from, to }: Piece): boolean {
  if (state.sliceDoc(from, from + 1) !== '>') return false
  const line = state.doc.lineAt(from)
  let at = from
  for (const marker of quoteMarkers(state, line) ?? likelyMarkers(line)) if (marker.from <= at && marker.to > at) at = marker.to
  return at >= to
}

// Whether lines may move, go or be copied: no widget is cut and every hidden range in them is on a line of theirs the human
// sees something of, of an element held whole, or a quote's marker with something seen in the lines
function isWhole({ state, sets, isHidden }: Note, span: Spot): boolean {
  const selected = selectedOf(state, sets, span)
  return near(sets, span.from, span.to).every(piece => {
    if (piece.from >= span.to || piece.to <= span.from) return true
    if (piece.widget) return piece.from >= span.from && piece.to <= span.to
    const line = state.doc.lineAt(piece.from)
    if (piece.to <= line.to && line.from >= span.from && line.to <= span.to && !isHidden(line)) return true
    const element = heldOf(state, sets, piece, selected)
    return (element !== null && element.from >= span.from && element.to <= span.to) || (selected.seen().from < selected.end.from && isQuotes(state, piece))
  })
}

// Whether a line hidden whole that a change leaves in the note keeps its text and stays beside a line of its block, that
// line's own text changed or not. acted is what the key acts on: an element whole in it changes as one. isGone says whether a
// line went from its place
function keepsPlace(tr: Transaction, note: Note, line: Line, acted: Spot, isGone: (line: Line) => boolean): boolean {
  const { state, sets } = note
  const { changes, newDoc } = tr
  const now = newDoc.lineAt(changes.mapPos(line.from, 1))
  const pieces = near(sets, line.from, line.to).filter(piece => !piece.widget && !isQuotes(state, piece))
  if (now.text !== line.text) {
    const selected = selectedOf(state, sets, acted)
    return pieces.every(piece => heldOf(state, sets, piece, selected) !== null)
  }
  return pieces.every(piece => {
    const element = elementOf(state, sets, piece)
    const [first, last] = linesIn(state, element)
    if (first.number >= last.number || isEnclosed(note, element)) return true
    const step = first.number < line.number ? -1 : 1
    if (now.number + step < 1 || now.number + step > newDoc.lines) return false
    const beside = newDoc.line(now.number + step)
    // A line whose own text changed holds its place where the line break between the two did
    const was = state.doc.line(line.number + step)
    const [before, after] = step < 0 ? [was.to, beside.to] : [was.from, beside.from]
    if (!isGone(was) && changes.mapPos(before, -step as 1 | -1) === after && newDoc.lineAt(changes.mapPos(before, step as 1 | -1)).number === beside.number) return true
    // Any other there now is one the key acted on, or beside those
    const [start, end] = [state.doc.lineAt(acted.from).number, state.doc.lineAt(acted.to).number]
    return [start - 1, start, end, end + 1].some(number => number >= first.number && number <= last.number && state.doc.line(number).text === beside.text)
  })
}

// Whether a key's change holds the rule
function holds(tr: Transaction, note: Note, acted: Spot): boolean {
  const { state: { doc }, sets, isHidden } = note
  const swaps = tr.isUserEvent('move.character')
  const deletes = tr.isUserEvent('delete.line')
  if ((tr.isUserEvent('move.line') || tr.isUserEvent('input.copyline')) && !isWhole(note, acted)) return false
  const gone: Spot[] = []
  // The lines at each end of a change and the ones beside them, as those between are gone
  const beside = new Set<number>()
  let allowed = true
  tr.changes.iterChanges((from, to, _start, _end, text) => {
    if (!allowed) return
    // Two characters are swapped only with nothing hidden and no widget in either or beside a line break between them
    if (swaps) allowed = !near(sets, from, to).some(piece => text.lines > 1 || (piece.from < to && piece.to > from))
    // The note's first line is deleted with the break after it, which may be hidden with the lines below as footnotes' are
    else allowed = from < to ? isWhole(note, { from, to: deletes && from === 0 && doc.lineAt(to).from === to ? to - 1 : to }) : !near(sets, from, to).some(piece => piece.from < from && piece.to > from)
    if (from < to) gone.push({ from, to })
    for (const { number } of [doc.lineAt(from), doc.lineAt(to)]) for (let at = Math.max(number - 1, 1); at <= Math.min(number + 1, doc.lines); at++) beside.add(at)
  }, true)
  const isGone = (line: Line) => gone.some(({ from, to }) => from <= line.from && to >= line.to)
  return allowed && [...beside].every(number => {
    const line = doc.line(number)
    return !isHidden(line) || isGone(line) || keepsPlace(tr, note, line, acted, isGone)
  })
}

const userEventOf = (tr: Transaction): Pick<TransactionSpec, 'userEvent'> => {
  const userEvent = tr.annotation(Transaction.userEvent)
  return userEvent === undefined ? {} : { userEvent }
}

// A copy of several lines with a line break of the note's own between them. CodeMirror's puts a bare line feed there, which in
// a note of Windows line breaks breaks no line
function withBreaks(tr: Transaction): Transaction {
  if (!tr.isUserEvent('input.copyline') || tr.startState.lineBreak === '\n') return tr
  const changes: ChangeSpec[] = []
  tr.changes.iterChanges((from, to, _start, _end, text) => void changes.push({ from, to, insert: Text.of(text.toString().split('\n')) }), true)
  return tr.startState.update({ changes, selection: tr.newSelection, scrollIntoView: true, ...userEventOf(tr) })
}

// Where the caret or the selection is after a command ran on more lines than it was on. A move and a copy carry it with its
// lines, a delete leaves it on the line after them and a line added has it
function selectionAfter(tr: Transaction, was: EditorSelection, lines: Spot): TransactionSpec['selection'] {
  if (tr.isUserEvent('delete.line')) return { anchor: Math.min(lines.from, tr.newDoc.length) }
  if (tr.isUserEvent('input') && !tr.isUserEvent('input.copyline')) return tr.newSelection
  const by = tr.newSelection.main.from - lines.from
  return EditorSelection.single(was.main.anchor + by, was.main.head + by)
}

// A command of CodeMirror's held to the rule. It is tried first on a state of its own, with the hidden lines that go with the
// selection's, and where none do it runs as it is. From an IME composition's start too, as CodeMirror takes keys until its
// first change
const ruled = (command: Command, acts: Acts): Command => view => {
  const { state } = view
  const note = noteOf(state, hiddenSets(view))
  // A line goes in below the one the selection ends on, as CodeMirror's reads it, though it may only reach its start
  const end = state.doc.lineAt(state.selection.main.to)
  const lines: [Line, Line] = acts === 'below' ? [end, end] : linesOf(state)
  const own = { from: lines[0].from, to: lines[1].to }
  const acted = acts === 'change' ? own : withHidden(note, lines, acts)
  const grown = acted.from < own.from || acted.to > own.to
  const tried: Transaction[] = []
  // deleteLine alone reads more of a view than this, to place the caret, which is placed here
  const target = {
    state: grown ? state.update({ selection: { anchor: acted.from, head: acted.to } }).state : state,
    dispatch: (tr: Transaction | TransactionSpec) => void tried.push(tr instanceof Transaction ? tr : target.state.update(tr)),
    lineWrapping: false,
    moveVertically: <T>(range: T) => range,
  }
  const ran = command(target as unknown as EditorView)
  const [first] = tried
  // With the hidden lines at the note's end too, there is nowhere to go, where CodeMirror's own would part them
  if (first === undefined || !first.docChanged) return ran || grown
  const tr = withBreaks(first)
  if (!holds(tr, note, acted)) return true
  if (!grown && tr === first) return command(view)
  view.dispatch({ changes: tr.changes, selection: grown ? selectionAfter(tr, state.selection, acted) : tr.newSelection, scrollIntoView: true, ...userEventOf(tr) })
  return true
}

// CodeMirror's own bindings of these commands, on the PC and on the Mac and with Tab, hetu's own line below in place of its
export const lineKeys: readonly KeyBinding[] = [...defaultKeymap, indentWithTab].flatMap(({ run, shift, ...binding }) => {
  const under = (command: Command | undefined) => {
    const acts = ACTS.get(command)
    return command === undefined || acts === undefined ? undefined : ruled(command === insertBlankLine ? lineBelow : command, acts)
  }
  const [plain, shifted] = [under(run), under(shift)]
  return plain === undefined && shifted === undefined ? [] : [{ ...binding, ...plain && { run: plain }, ...shifted && { shift: shifted } }]
})
