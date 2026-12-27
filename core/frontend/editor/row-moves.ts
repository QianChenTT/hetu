import { EditorSelection, type SelectionRange } from '@codemirror/state'
import { BlockType, EditorView } from '@codemirror/view'
import { restingPlace } from './hidden-rules.ts'

// A move up or down by the rows drawn, for every key that makes one: the arrows, Page Up and Page Down and their Mac keys,
// with Shift or without. CodeMirror's own asks where a line's first character is drawn, going up, or its last, going down,
// and takes the line for blank space when it is drawn nowhere. The first character of a quote's or a heading's line is its
// hidden marker, so ArrowUp went past every such line at once (@codemirror/view 6.43.15 to 6.44.5, posAtCoords). Here the
// place under each point on the way is asked for, which is always one drawn

// How far apart the points looked at are, in heights of a line of text. Less than any row is high, so none is passed
const STEP = 1 / 3

type Edge = { left: number, top: number, bottom: number }

// Where the end of a selection that moves is drawn. At hidden text it is drawn on neither side of its place, so where a
// caret there would rest is read
function drawnAt(view: EditorView, { head, assoc, empty, from }: SelectionRange, forward: boolean): Edge | null {
  const side = assoc || ((empty ? forward : head === from) ? 1 : -1)
  const at = view.coordsAtPos(head, side) ?? view.coordsAtPos(head, side > 0 ? -1 : 1)
  if (at !== null) return at
  const rest = restingPlace(view, head, !forward)
  return view.coordsAtPos(rest, 1) ?? view.coordsAtPos(rest, -1)
}

// The place a row away from start, or on the first row past distance, at the column the moves began in. At the note's edge
// its end or its start
function moveByRows(view: EditorView, start: SelectionRange, forward: boolean, distance?: number): SelectionRange {
  const { state } = view
  if (start.head === (forward ? state.doc.length : 0)) return EditorSelection.cursor(start.head, start.assoc)
  const content = view.contentDOM.getBoundingClientRect()
  const step = view.defaultLineHeight * STEP * (forward ? 1 : -1)
  const at = drawnAt(view, start, forward)
  const line = view.lineBlockAt(start.head)
  const goal = start.goalColumn ?? (at === null ? Math.min(content.width, view.defaultCharacterWidth * (start.head - line.from)) : at.left - content.left)
  const top = view.documentTop
  const edge = at === null ? (forward ? line.bottom : line.top) + top : forward ? at.bottom : at.top
  // What is drawn on the start's own row, a picture beside its text too, however far up it reaches, reaches this height
  const own = at === null ? edge : (at.top + at.bottom) / 2
  for (let y = edge + (distance === undefined ? step : forward ? distance : -distance); ; y += step) {
    if (forward ? y > content.bottom : y < content.top) return forward ? EditorSelection.cursor(state.doc.length, -1) : EditorSelection.cursor(0, 1)
    // A drawn table is gone past. One at the note's edge is answered for every height past it too, so never back to it
    const block = view.elementAtHeight(y - top)
    if (block.type !== BlockType.Text) {
      y = forward ? Math.max(y, block.bottom + top) : Math.min(y, block.top + top)
      continue
    }
    const { pos, assoc } = view.posAndSideAtCoords({ x: content.left + goal, y }, false)
    const place = view.coordsAtPos(pos, assoc)
    const undrawn = pos < view.viewport.from || pos > view.viewport.to
    if (place === null ? !undrawn : forward ? place.top <= own || place.top + place.bottom <= 2 * edge : place.bottom >= own || place.top + place.bottom >= 2 * edge) continue
    // The rules then bring a caret to where it rests and a selection's end to what the selection takes. Which of the two a key
    // moves isn't known here, as Shift starts from a caret too
    return EditorSelection.cursor(pos, assoc, undefined, goal)
  }
}

// CodeMirror's view with its moves up and down made by the rows drawn, which its commands and hetu's tables ask it for
export class RowView extends EditorView {
  override moveVertically(start: SelectionRange, forward: boolean, distance?: number): SelectionRange {
    return moveByRows(this, start, forward, distance)
  }
}
