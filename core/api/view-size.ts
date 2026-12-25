import * as z from 'zod'

// How wide and how high a view may be, as a manifest declares it and the layout reads it

// Pixels on either axis of a view
export const MAX_VIEW_SIZE = 4096
const pixels = z.int().min(0).max(MAX_VIEW_SIZE)
export const rangeFields = { min: pixels.optional(), preferred: pixels.optional(), max: pixels.optional() }
const openRange = z.strictObject(rangeFields)
export type ViewRange = z.infer<typeof openRange>

export const OUT_OF_ORDER = 'min, preferred and max out of order'
export function inOrder({ min, preferred, max }: ViewRange): boolean {
  const set = [min, preferred, max].filter((value): value is number => value !== undefined)
  return set.every((value, at) => at === 0 || value >= (set[at - 1] as number))
}

const range = openRange.refine(inOrder, OUT_OF_ORDER)
export const viewSize = z.strictObject({ width: range.optional(), height: range.optional() })
export type ViewSize = z.infer<typeof viewSize>
