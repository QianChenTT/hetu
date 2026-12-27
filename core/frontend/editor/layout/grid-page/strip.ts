import { type Box, type Edge, HEAD } from '../grid/index.ts'
import type { Measure } from './shapes.ts'

// A folded window's strip from its box and the words in it, with no DOM: `[+]` and the view's name, then `+n` for the window's
// other views. All lengths run along the strip, px

export type StripBox = Box & { edge: Edge }

export const sideStrip = (edge: Edge): boolean => edge === 'left' || edge === 'right'

// How many views `+n` counts, 0 where it is left off: for a window of one, and on a strip too short for it beside `[+]` and 2
// cells each of the title and the owner, as neither is cut to nothing
export function behindStrip(box: StripBox, others: number, measure: Measure): number {
  const side = sideStrip(box.edge)
  const cell = measure('0')
  const plus = side ? HEAD : measure(`+${others}`) + 2 * cell
  const lead = side ? HEAD : 4 * cell
  return others > 0 && (side ? box.height : box.width) - plus >= lead + 6 * cell ? others : 0
}
