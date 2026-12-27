import { deleteMarkupBackward } from '@codemirror/lang-markdown'
import type { EditorState } from '@codemirror/state'
import type { DecorationSet } from '@codemirror/view'
import { near, seenOn } from './hidden-text.ts'

// Whether a delete of from..to, a list marker or white space beside one, takes text a plugin hid. A marker under a widget
// the human sees is not hidden, nor one its own plugin drew at a point beside it, and white space hidden beside a marker
// that is seen goes with it
function takesHidden(state: EditorState, sets: readonly DecorationSet[], from: number, to: number): boolean {
  const line = state.doc.lineAt(from)
  const pieces = near(sets, line.from, to)
  const drawn = pieces.filter(seenOn(line.from))
  const hides = pieces.filter(piece => !piece.widget && piece.from < to)
  if (!hides.some(piece => piece.to > from)) return false
  const unseen = (at: number) => !drawn.some(widget => widget.from <= at && widget.to > at) && hides.some(piece => piece.from <= at && piece.to > at
    && !drawn.some(widget => widget.from === widget.to && widget.owner === piece.owner && widget.from >= piece.from && widget.from <= piece.to))
  const last = line.from + state.sliceDoc(line.from, to).trimEnd().length - 1
  if (last < line.from) return true
  for (let at = Math.min(from, last); at <= last; at++) if (/\S/.test(state.sliceDoc(at, at + 1)) && unseen(at)) return true
  return false
}

// Whether markdown's own Backspace, which takes a list marker or the white space after it in one press, would take hidden
// text
export function markdownTakesHidden(state: EditorState, sets: readonly DecorationSet[]): boolean {
  let found = false
  deleteMarkupBackward({
    state,
    dispatch: tr => tr.changes.iterChangedRanges((from, to) => {
      found ||= takesHidden(state, sets, from, to)
    }),
  })
  return found
}
