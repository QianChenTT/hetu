import { type EditorState, StateField } from '@codemirror/state'
import type { DecorationSet } from '@codemirror/view'
import { near, opensBlock, opensList, seenOn, type Spot, spotAt, widgetOn } from './hidden-text.ts'

// Where a caret beside or in text plugins hid rests. hidden-rules.ts moves it there

export type Sets = readonly DecorationSet[]

export const widgetIn = (sets: Sets, spot: Spot): boolean => widgetOn(sets, spot, seenOn(spot.from))

// Whether a spot goes from a line's start to a line's end. One that starts at an empty line keeps that line's place
function overLines(state: EditorState, spot: Spot): boolean {
  const first = state.doc.lineAt(spot.from)
  return first.length > 0 && first.from === spot.from && (spot.to <= first.to ? first : state.doc.lineAt(spot.to)).to === spot.to
}

// Whether it goes over whole lines with nothing seen at it
export const unseenLines = (state: EditorState, sets: Sets, spot: Spot): boolean => overLines(state, spot) && !widgetIn(sets, spot)

// The empty line a spot over whole lines shows as, with only the line breaks beside it hidden: the one it ends at, or else
// the first inside it that no hidden range goes over. Null when there is none
function rowIn(state: EditorState, sets: Sets, spot: Spot): number | null {
  // Most spots are a line or two with none inside, and an arrow may ask about thousands of them
  const first = state.doc.lineAt(spot.from)
  if (first.to === spot.to) return null
  const last = state.doc.lineAt(spot.to)
  if (last.length === 0) return spot.to
  if (last.number - first.number < 2) return null
  let reach = spot.from
  for (const { from, to } of near(sets, spot.from, spot.to).sort((a, b) => a.from - b.from)) {
    if (from > spot.from && reach <= from && state.doc.lineAt(from).length === 0) return from
    reach = Math.max(reach, to)
  }
  return null
}

// Whether a spot hides whole lines, so they take no place on screen and a caret there would be drawn nowhere. One with an
// empty line that shows keeps that line's place
const hiddenWhole = (state: EditorState, sets: Sets, spot: Spot): boolean => unseenLines(state, sets, spot) && rowIn(state, sets, spot) === null

// The first spot above or below the one given, itself included, that is not lines hidden whole. Null when they reach
// the note's edge
export function spotOffHiddenLines(state: EditorState, sets: Sets, spot: Spot, up: boolean): Spot | null {
  let at = spot
  while (hiddenWhole(state, sets, at)) {
    if (up ? at.from === 0 : at.to === state.doc.length) return null
    at = spotAt(sets, up ? at.from - 1 : at.to + 1)
  }
  return at
}

// Where the caret rests in a spot: before the hidden text, so typing joins the visible text to its left, or after it
// and a widget opening the line when the spot starts its line, so typing at a heading's or an item's start stays in it.
// Chromium puts typed text there too. Before a widget that takes in the line break above a line hidden whole, where after it
// is that line. Always after a task's box, nested or quoted too, since text typed before it would end the task. On an empty
// line before the hidden text that starts at it, so typing there stays out of the lines below. After the marker of a block
// that opens an item's text or stands after spaces and all that is hidden right after it, as the ** of a bold word, where
// drawnOf makes a place for it
export function restIn(state: EditorState, sets: Sets, spot: Spot): number {
  const task = near(sets, spot.to, spot.to).find(piece => piece.task && piece.from === spot.to)
  if (task !== undefined) return task.to
  if (opensBlock(state.doc, spot)) return spot.to
  const first = state.doc.lineAt(spot.from)
  if (first.from !== spot.from || (first.length === 0 && first.to < spot.to)) return spot.from
  const widget = near(sets, spot.to, spot.to).find(piece => piece.widget && piece.from === spot.to && piece.to > piece.from)
  return widget === undefined || unseenLines(state, sets, spotAt(sets, widget.to)) ? spot.to : widget.to
}

// Whether pos is an empty line that no hidden range goes over, though one may hide the line break on either side of it
export const isSeenEmpty = (state: EditorState, sets: Sets, pos: number): boolean =>
  state.doc.lineAt(pos).length === 0 && !near(sets, pos, pos).some(piece => piece.from < pos && piece.to > pos)

// Where a change of the human's own left the caret, until neither end of the selection is there. A change of a plugin's or
// from outside keeps it
const OTHERS = ['input.plugin', 'input.remote', 'input.restore']
export const leftByTyping = StateField.define<number | null>({
  create: () => null,
  update(value, tr) {
    const { anchor, head } = tr.newSelection.main
    if (tr.docChanged && !OTHERS.some(event => tr.isUserEvent(event))) return head
    const at = value === null ? null : tr.changes.mapPos(value)
    return at === anchor || at === head ? at : null
  },
})

// A place between a list marker a widget is drawn over and its space goes on past that space, to where the item's text
// starts. A letter there would end the item, and nobody sees that the drawn bullet has a place of its own before the space.
// The caret stays when the human's own change left it there, as after the - of a list, or of a -5, typed before a space.
// A selection's end by a key goes on past it too, and one that starts there starts at the text, so what is typed over it
// leaves the bullet
export function pastBullet(state: EditorState, sets: Sets, at: number): number {
  const { from, text } = state.doc.lineAt(at)
  if (!/[ \t]/.test(text.charAt(at - from)) || state.field(leftByTyping, false) === at) return at
  const bullet = near(sets, at, at).find(piece => piece.widget && piece.to === at && piece.from < at)
  if (bullet === undefined || !opensList(text, bullet.from - from, at - from)) return at
  const next = spotAt(sets, at + 1)
  return next.from > at ? restIn(state, sets, next) : at
}

// Where a caret put at pos rests: in its spot, or off lines hidden whole, at the end of the line above them or, for one
// that travelled down, the start of the line below. On the other side when the note ends first, in its spot when the
// whole note is hidden. Hidden lines with an empty line between them show as its row, so the caret rests on that line from
// any place in them, a widget on it or not, and a letter typed there goes neither into the hidden text nor on another line.
// Never between a drawn bullet and its space
export function restAt(state: EditorState, sets: Sets, pos: number, up = true): number {
  const spot = spotAt(sets, pos)
  if (overLines(state, spot) && isSeenEmpty(state, sets, pos)) return pos
  const seen = spotOffHiddenLines(state, sets, spot, up) ?? spotOffHiddenLines(state, sets, spot, !up) ?? spot
  return pastBullet(state, sets, (overLines(state, seen) ? rowIn(state, sets, seen) : null) ?? restIn(state, sets, seen))
}
