import type { EditorState, Line } from '@codemirror/state'
import { EditorView } from '@codemirror/view'

// The deletes the browser makes itself, as no binding of CodeMirror's or of the rules for hidden text has their key. On a Mac
// the system turns keys into these, the human's own key bindings among them, so they are told by what the browser says it is
// about to do and not by a list of keys. On Windows every such key has a binding

// How far a delete goes from the caret. A row is one of a wrapped line's
export type Reach = 'char' | 'word' | 'row' | 'line'
export type Delete = { forward: boolean, reach: Reach }

const DELETES = new Map<string, Delete>([
  ['deleteContentBackward', { forward: false, reach: 'char' }],
  ['deleteContentForward', { forward: true, reach: 'char' }],
  ['deleteWordBackward', { forward: false, reach: 'word' }],
  ['deleteWordForward', { forward: true, reach: 'word' }],
  ['deleteSoftLineBackward', { forward: false, reach: 'row' }],
  ['deleteSoftLineForward', { forward: true, reach: 'row' }],
  ['deleteHardLineBackward', { forward: false, reach: 'line' }],
  ['deleteHardLineForward', { forward: true, reach: 'line' }],
])
const WORD = /[\p{L}\p{N}]/u

export const deleteOf = (inputType: string): Delete | undefined => DELETES.get(inputType)

// Whether the browser is to delete a range it chose while the editor has a caret. An input method, dictation and the system's
// text services select what they replace or take away right before they say so, and that text is not what is beside the caret
export function aimsItself(view: EditorView): boolean {
  const selection = view.contentDOM.ownerDocument.getSelection()
  return selection !== null && !selection.isCollapsed && view.contentDOM.contains(selection.anchorNode)
}

// The lines the browser may change as it deletes from the caret, null at the note's edge, where nothing is left to take. Where
// it takes a line break it makes one line of both and puts what is drawn of them in it as text, so all of both count. A
// word's delete takes the white space, the signs and the line breaks before the word with it
export function linesOf(state: EditorState, { forward, reach }: Delete): { from: number, to: number } | null {
  const { doc } = state
  const { head } = state.selection.main
  if (head === (forward ? doc.length : 0)) return null
  const own = doc.lineAt(head)
  const next = (line: Line) => doc.line(Math.min(Math.max(line.number + (forward ? 1 : -1), 1), doc.lines))
  let last = reach === 'word' ? own : next(own)
  if (reach === 'word' && !WORD.test(forward ? own.text.slice(head - own.from) : own.text.slice(0, head - own.from))) {
    do last = next(last)
    while (!WORD.test(last.text) && last.number !== (forward ? doc.lines : 1))
  }
  return { from: Math.min(own.from, last.from), to: Math.max(own.to, last.to) }
}

// Whether something stands in place of the text on the lines, such as a drawn table, which the browser would take whole
export const replacedOn = (view: EditorView, { from, to }: { from: number, to: number }): boolean => view.state.facet(EditorView.decorations).some(given => {
  let found = false
  ;(typeof given === 'function' ? given(view) : given).between(from, to, (_from, _to, { spec }) => {
    found ||= spec.widget !== undefined
    return found ? false : undefined
  })
  return found
})
