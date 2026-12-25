// The arrangement while the person has stored none: views that declare a height share one window under the note, the rest one
// window on the left, and those of the right side one of their own when the note keeps its width with it, else they are tabs of
// the left one. It is computed from the whole set of views each time, so the order plugins start in changes nothing
import type { Arrangement, Key, Node, Options } from './types.ts'
import { EDITOR, NOTE_BESIDE_TWO } from './types.ts'
import { fit, type Room, type SizeOf } from './fit.ts'
import { arrangementOf, windowFor } from './tree.ts'

// A view as the start layout reads it: the manifest's priority and the side it belongs on
export type Arriving = { key: Key, priority: number | null, side: 'left' | 'right' }

export function startLayout(views: readonly Arriving[], sizeOf: SizeOf, room: Room, options: Options = {}): Arrangement {
  // Priority high to low, then key, the first of a window shown
  const order = [...views].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  const reads = (view: Arriving) => sizeOf(view.key).height !== undefined
  const keys = (test: (view: Arriving) => boolean) => order.filter(test).map(view => view.key)
  const under = keys(reads)
  const arranged = (left: Key[], right: Key[]): Arrangement => {
    const note: Node = { kind: 'leaf', key: EDITOR }
    const middle: Node = under.length === 0 ? note : { kind: 'split', axis: 'column', children: [note, windowFor(under)] }
    const row = [...(left.length > 0 ? [windowFor(left)] : []), middle, ...(right.length > 0 ? [windowFor(right)] : [])]
    return arrangementOf(row.length === 1 ? middle : { kind: 'split', axis: 'row', children: row })
  }
  const right = keys(view => !reads(view) && view.side === 'right')
  if (right.length > 0) {
    const two = arranged(keys(view => !reads(view) && view.side === 'left'), right)
    const fitted = fit(two, sizeOf, room, options)
    if (fitted.queued.length === 0 && (fitted.windows.get(EDITOR)?.width ?? 0) >= NOTE_BESIDE_TWO) return two
  }
  return arranged(keys(view => !reads(view)), [])
}
