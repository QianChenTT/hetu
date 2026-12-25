// What a box is to a view's declared size, for the drop overlay and the windows a carried view fits
import type { Box, Size, Verdict } from './types.ts'
import { FLOOR_HEIGHT, FLOOR_WIDTH, VIEW_MIN_HEIGHT, VIEW_MIN_WIDTH } from './types.ts'

// Whether a box is inside a view's width and height ranges. A missing minimum is the least a view gets, a missing max is
// unbounded
export function fits(size: Size, box: Box): boolean {
  return verdictOf(size, box) === 'fits'
}

// `tight` under a minimum on either axis (a declared minimum the window's share cap lowered, or a drop that squeezes it),
// else `wide` past a max on either axis, else `fits`
export function verdictOf(size: Size, box: Box): Verdict {
  if (box.width < Math.max(FLOOR_WIDTH, size.width?.min ?? VIEW_MIN_WIDTH) || box.height < Math.max(FLOOR_HEIGHT, size.height?.min ?? VIEW_MIN_HEIGHT)) return 'tight'
  const max = (value: number, limit: number | undefined) => limit !== undefined && value > limit
  if (max(box.width, size.width?.max) || max(box.height, size.height?.max)) return 'wide'
  return 'fits'
}
