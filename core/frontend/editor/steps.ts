import { cursorMatchingBracket, cursorSyntaxLeft, cursorSyntaxRight } from '@codemirror/commands'
import { EditorSelection, type SelectionRange, type Transaction } from '@codemirror/state'
import { type Command, Direction, type EditorView } from '@codemirror/view'
import type { Spot } from './hidden-text.ts'

// CodeMirror's own steps from a place, as it makes them with no text hidden. hidden-rules.ts says where the caret goes then

// Where a step from a place ends, which may be in hidden text
export type Step = (from: SelectionRange) => SelectionRange
export type KeyStep = (view: EditorView, from: SelectionRange, right: boolean) => SelectionRange

// Whether a key to the right, or to the left, goes forward in the text
export const isForward = (view: EditorView, pos: number, right: boolean): boolean => right === (view.textDirectionAt(pos) === Direction.LTR)

// The selection as a key takes it on: one made by a double click has no way of its own and grows at the end the key goes to
export const turnedTo = (range: SelectionRange, forward: boolean): SelectionRange =>
  (range.undirectional && (range.head >= range.anchor) !== forward ? EditorSelection.range(range.head, range.anchor) : range)

// The selection taken on to where a step ended, with the side of that place it came to. The next step in text of both
// directions goes by it
export const extendedTo = (range: SelectionRange, { head, goalColumn, bidiLevel, assoc }: SelectionRange): SelectionRange =>
  EditorSelection.range(range.anchor, head, goalColumn, bidiLevel ?? undefined, assoc)

// Where a command of CodeMirror's takes a caret
function placeBy(view: EditorView, command: Command, from: SelectionRange): SelectionRange {
  const state = view.state.update({ selection: EditorSelection.create([EditorSelection.cursor(from.head, from.assoc)]) }).state
  let to = from
  const stand: Pick<EditorView, 'state' | 'dispatch' | 'textDirectionAt'> = {
    state,
    dispatch: (tr: unknown) => {
      to = (tr as Transaction).newSelection.main
    },
    textDirectionAt: pos => view.textDirectionAt(pos),
  }
  command(stand as EditorView)
  return to
}

export const byCharacter: KeyStep = (view, from, right) => view.moveByChar(from, isForward(view, from.head, right))
export const byWord: KeyStep = (view, from, right) => view.moveByGroup(from, isForward(view, from.head, right))
export const byElement: KeyStep = (view, from, right) => placeBy(view, right ? cursorSyntaxRight : cursorSyntaxLeft, from)
export const bracketFrom = (view: EditorView, pos: number): number => placeBy(view, cursorMatchingBracket, EditorSelection.cursor(pos)).head

// Where the caret's row starts or ends. The caret's side says which row it is on where one ends and the next starts. Beside
// hidden text, which has no place on the page to ask about, the browser draws it on the row of what is seen after that text
// whatever its side, or of what is seen before it at the line's end
export function rowEnd(view: EditorView, { from, to }: Spot, forward: boolean): number {
  const { doc, selection: { main } } = view.state
  const caret = from === to ? main : to < doc.lineAt(main.head).to ? EditorSelection.cursor(to, 1) : EditorSelection.cursor(from, -1)
  return view.moveToLineBoundary(caret, forward).head
}
