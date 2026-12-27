import { cursorMatchingBracket, cursorSyntaxLeft, cursorSyntaxRight } from '@codemirror/commands'
import { EditorSelection, findClusterBreak, type Line, type SelectionRange, type Transaction } from '@codemirror/state'
import { type Command, type DecorationSet, Direction, type EditorView, type Rect } from '@codemirror/view'
import { near, spotAt } from './hidden-text.ts'
import { picturesOver } from './picture-deletes.ts'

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

// Hebrew, Arabic and the other scripts written from right to left, and the characters that turn text that way. Asked of the
// text, since CodeMirror takes every line of more than 4,096 characters for left to right
const RIGHT_TO_LEFT = /[\u0590-\u08ff\u200f\u202b\u202e\u2067\ufb1d-\ufdff\ufe70-\ufefc\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u

// Whether two characters or widgets are drawn on one row: the middle of the lower one is within the taller one's height. The
// boxes of two rows may overlap a little where a font is higher than the row
function onOneRow(a: Rect, b: Rect): boolean {
  const [low, tall] = a.bottom - a.top < b.bottom - b.top ? [a, b] : [b, a]
  const middle = (low.top + low.bottom) / 2
  return middle > tall.top && middle < tall.bottom
}

// The place where the row drawn at the caret starts or ends, found a character at a time, or the line's when the caret isn't on
// the page. Hidden text is drawn on no row and is passed. A widget or a drawn picture is taken whole or not at all: CodeMirror
// puts an empty image before it, which can stay at the end of the row above when what follows wraps
function rowEndByCharacter(view: EditorView, sets: readonly DecorationSet[], line: Line, { head, assoc }: SelectionRange, forward: boolean): number {
  const edge = forward ? line.to : line.from
  const row = view.coordsAtPos(head, head === line.to || (assoc < 0 && head > line.from) ? -1 : 1)
  if (row === null) return edge
  let end = head
  while (end !== edge) {
    const next = view.coordsAtPos(end, forward ? 1 : -1)
    if (next !== null && !onOneRow(next, row)) break
    end = line.from + findClusterBreak(line.text, end - line.from, forward)
  }
  for (const { from, to } of [...near(sets, end, end).filter(({ widget }) => widget), ...picturesOver(view.state, { from: end, to: end })]) {
    if (from < end && to > end) end = forward ? Math.max(from, head) : Math.min(to, head)
  }
  return end
}

// Where the caret's row starts or ends. The caret's side says which row it is on where one ends and the next starts. Beside
// hidden text, which has no place on the page to ask about, the browser draws it on the row of what is seen after that text
// whatever its side, or of what is seen before it at the line's end. CodeMirror answers with the place at the row's left or
// right edge, which in right-to-left text is not where the row starts or ends
export function rowEnd(view: EditorView, sets: readonly DecorationSet[], forward: boolean): number {
  const { doc, selection: { main } } = view.state
  const { from, to } = spotAt(sets, main.head)
  const line = doc.lineAt(main.head)
  const caret = from === to ? main : to < line.to ? EditorSelection.cursor(to, 1) : EditorSelection.cursor(from, -1)
  return RIGHT_TO_LEFT.test(line.text) ? rowEndByCharacter(view, sets, line, caret, forward) : view.moveToLineBoundary(caret, forward).head
}

// The caret once the text up to its row's start or end is deleted. Where one row ends and the next starts its side says which it
// is on. It stays on the side the text went from, so the key pressed again takes the next row whole, as in the browser's own fields
export const afterRowDelete = (at: number, forward: boolean): EditorSelection => EditorSelection.create([EditorSelection.cursor(at, forward ? 1 : -1)])
