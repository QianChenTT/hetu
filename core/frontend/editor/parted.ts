import { Annotation, type ChangeSpec, EditorSelection, EditorState, type Extension, StateEffect, type StateEffectType, StateField, type Text, Transaction, type TransactionSpec } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import type { Spot } from './hidden-text.ts'

// A selection that goes in parts, since hidden lines in it stay (EP-19.75). hetu's own delete takes the parts itself. A
// paste, a cut, a drag, Enter, typed text and a composition's start know one stretch of text, so a change of theirs to the
// whole of it is made one to its parts, in the same step of undo

// In order, with a hidden line between each two. The first may be an empty line's, for what is put in its place
export type Parts = readonly [Spot, ...Spot[]]
export const spanOf = (parts: Parts): Spot => ({ from: parts[0].from, to: parts.at(-1)!.to })

// What an effect tells of the selection there, gone with the next change of the selection or the text
export const untilMoved = <T>(told: StateEffectType<T | null>): StateField<T | null> => StateField.define<T | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(told)) return effect.value
    return tr.docChanged || tr.selection !== undefined ? null : value
  },
})

// The settler's own moves of the selection
export const settled = Annotation.define<true>()
const NOT_HUMAN = new Set(['input.plugin', 'input.remote'])

// The parts the selection goes in, null when it goes whole, told by each act for itself. While the human drags a selection
// a plugin or another program may change the note, so the parts move with the text, whatever becomes of the selection. An act
// of the human's ends them
export const setParts = StateEffect.define<Parts | null>()
const going = StateField.define<Parts | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setParts)) return effect.value
    if (value === null || (!tr.docChanged && tr.selection === undefined) || tr.annotation(settled) === true) return value
    if (!NOT_HUMAN.has(tr.annotation(Transaction.userEvent) ?? '')) return null
    // Text put in at a part's edge is not of it
    const moved = ({ from, to }: Spot): Spot => {
      const start = tr.changes.mapPos(from, 1)
      return { from: start, to: Math.max(start, tr.changes.mapPos(to, -1)) }
    }
    const [first, ...rest] = value
    return [moved(first), ...rest.map(moved)]
  },
})
export const partsOf = (state: EditorState): Parts | null => state.field(going, false) ?? null

// Where the caret goes once a cut took the selection, in the text left, told by the cut
export const setCaretAfter = StateEffect.define<number | null>()
const caretAfterCut = untilMoved(setCaretAfter)

// The human's own, as CodeMirror names them. Enter and a composition's start are input alone, a plugin's edit is input.plugin
const ACTS = new Set(['input', 'input.type', 'input.paste', 'delete.cut', 'move.drop'])

// A change to the whole stretch, with white space beside it as Enter takes, made one to its parts. What it puts in goes
// where the first part was. A drag let go inside its own stretch changes nothing
function inParts(tr: Transaction): Transaction | readonly TransactionSpec[] {
  const { startState: state, changes } = tr
  const parts = tr.docChanged ? partsOf(state) : null
  const act = tr.annotation(Transaction.userEvent)
  if (parts === null || act === undefined || !ACTS.has(act)) return tr
  const { from, to } = spanOf(parts)
  const blank = (start: number, end: number) => !/\S/.test(state.sliceDoc(start, end))
  const made: ChangeSpec[] = []
  // What was put in for the stretch: where it stood after the change and where it starts in the text before it
  let put: { at: number, start: number, text: Text } | null = null
  changes.iterChanges((start, end, at, _end, text) => {
    if (start > from || end < to || !blank(start, from) || !blank(to, end)) {
      made.push({ from: start, to: end, insert: text })
      return
    }
    put = { at, start, text }
    const [first, ...rest] = parts
    made.push({ from: start, to: first.to, insert: text }, ...rest, { from: to, to: end })
    // A composition puts its text in after this, one step of undo with it only when something changed right there
    if (act === 'input' && start === first.to && text.length === 0) made.push({ from: start, to: start + 1, insert: state.sliceDoc(start, start + 1) })
  })
  // Told apart for the compiler, which doesn't see the callback write it
  const placed = put as { at: number, start: number, text: Text } | null
  if (placed === null) return tr
  if (act === 'move.drop' && placed.text.length > 0) return []
  const next = state.changes(made)
  const back = changes.invertedDesc
  const moved = (pos: number, side: -1 | 1) => (pos >= placed.at && pos <= placed.at + placed.text.length
    ? next.mapPos(placed.start, -1) + pos - placed.at
    : next.mapPos(back.mapPos(pos, side), side))
  const { from: low, to: high } = tr.newSelection.main
  return [{ changes: next, selection: EditorSelection.range(moved(low, -1), moved(high, 1)), effects: tr.effects, scrollIntoView: tr.scrollIntoView, userEvent: act }]
}

// A cut's change with its caret, which CodeMirror leaves where the selection was, on a hidden line too
function withCaret(tr: Transaction): Transaction | readonly TransactionSpec[] {
  const caret = tr.docChanged && tr.isUserEvent('delete.cut') ? tr.startState.field(caretAfterCut, false) ?? null : null
  return caret === null ? tr : [tr, { selection: { anchor: caret }, sequential: true }]
}

// A cut or a drag carries what goes and no hidden line that stays, each part without its last line break and with the note's own
// break between two
const carried = (text: string, state: EditorState): string =>
  partsOf(state)?.map(({ from, to }) => state.sliceDoc(from, to === state.doc.lineAt(to).from ? to - 1 : to)).join(state.lineBreak) ?? text

export const partedSelection: Extension = [
  going,
  caretAfterCut,
  // The last is asked first, so the caret is put in the text the parts left
  EditorState.transactionFilter.of(withCaret),
  EditorState.transactionFilter.of(inParts),
  EditorView.clipboardOutputFilter.of(carried),
  // One let go nowhere leaves the selection, which another act may take
  EditorView.domEventObservers({ dragend: (_event, view) => {
    if (partsOf(view.state) !== null) view.dispatch({ effects: setParts.of(null) })
  } }),
]
