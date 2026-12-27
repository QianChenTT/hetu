import { type EditorState, Facet } from '@codemirror/state'
import type { Spot } from './hidden-text.ts'

// What the keys that delete take of a picture hetu draws over its text: all of it or nothing

// The pictures hetu draws over their text, in no set of the plugins' marks. Their text isn't seen while they are drawn, which
// they are with no caret in it or at its edge
export const drawnPictures = Facet.define<(state: EditorState) => readonly Spot[]>()

// Those that reach into the span, for a span of one place those it is strictly inside
export const picturesOver = (state: EditorState, { from, to }: Spot): Spot[] =>
  state.facet(drawnPictures).flatMap(read => read(state)).filter(one => one.from < to && one.to > from)

// What a key deletes from at to other, a picture drawn right there whole. A character that reaches into one from beside it, as
// an accent right after it does, ends at its edge
export function besidePictures(state: EditorState, at: number, other: number): Spot {
  const span = { from: Math.min(at, other), to: Math.max(at, other) }
  const [over] = picturesOver(state, span)
  if (over === undefined) return span
  const edge = other > at ? over.from : over.to
  return edge === at ? { from: over.from, to: over.to } : { from: Math.min(at, edge), to: Math.max(at, edge) }
}

// The span with every drawn picture it reaches whole
export function withPictures(state: EditorState, span: Spot): Spot {
  const over = [span, ...picturesOver(state, span)]
  return { from: Math.min(...over.map(one => one.from)), to: Math.max(...over.map(one => one.to)) }
}
