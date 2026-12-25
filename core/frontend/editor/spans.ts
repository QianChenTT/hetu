import type { EditorSelection } from '@codemirror/state'
import type { Mark } from '../../api/editor.ts'

// Where what the drawer draws over the note's text sits, a table or a picture, and what of it a caret or another mark
// meets. drawFrom is where it is drawn from
export type Span = { drawFrom: number, to: number }

// Those whose edges no mark hides text or puts a widget over, nor holds with more. spans are in the order of the text and
// none reaches into another
export function unbroken<T extends Span>(spans: T[], marks: readonly Mark[]): T[] {
  if (spans.length === 0) return spans
  const over = marks.filter(mark => mark.kind === 'hide' || mark.kind === 'widget').sort((a, b) => a.from - b.from)
  let next = 0
  let reach = -1
  // The furthest end of those starting before pos, asked for places in order
  const reachBefore = (pos: number) => {
    for (; next < over.length && over[next].from < pos; next++) reach = Math.max(reach, over[next].to)
    return reach
  }
  return spans.filter(({ drawFrom, to }) => reachBefore(drawFrom) <= drawFrom && reachBefore(to) <= to)
}

// Whether the selection shows the text under the span: a cursor in it or at its edges, or an end strictly inside
export function holdsCaret({ drawFrom, to }: Span, selection: EditorSelection): boolean {
  return selection.ranges.some(({ anchor, head, empty }) => (empty ? head >= drawFrom && head <= to : [anchor, head].some(end => end > drawFrom && end < to)))
}

// The last of what is in the order of the text that starts before a place, as starts says it of each
export function lastBefore<T>(sorted: readonly T[], starts: (one: T) => boolean): T | undefined {
  let low = 0
  let high = sorted.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (starts(sorted[middle])) low = middle + 1
    else high = middle
  }
  return sorted[low - 1]
}

// The last span starting at the place or before it that holds it, its edges included. spans are in the order of the text
export function spanOver<T extends Span>(spans: readonly T[], pos: number): T | undefined {
  const last = lastBefore(spans, span => span.drawFrom <= pos)
  return last !== undefined && pos <= last.to ? last : undefined
}
