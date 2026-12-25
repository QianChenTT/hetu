// The four columns' arrangement as the window's settings hold it: its shape and its one reader. The column layout reads it by
// this and so does the grid, which reads one stored before it, so nothing here leans on the column layout
import * as z from 'zod'
import { MAX_VIEW_SIZE } from '../../../api/manifest.ts'
import { MAX_ARRANGED, viewKey } from '../settings.ts'

export type Side = 'left' | 'right'
export type Column = Side | 'main' | 'bottom'
export type Place = { column: Column, order: number, byHand: boolean }
export type Arrangement = {
  places: Record<string, Place>
  widths: Record<Side, number>
  // The bottom panel's height and whether it is open or folded to its tab strip
  bottom: { height: number, open: boolean }
  // The view each column shows. main holds a view's key, null for the current note
  active: { left: string | null, right: string | null, main: string | null, bottom: string | null }
  hidden: string[]
  // When each view was last shown by the human, as a counter
  recent: Record<string, number>
}

export const SIDE_DEFAULT = 240
export const BOTTOM_MIN = 80
export const BOTTOM_DEFAULT = 200
export const COLUMNS = ['left', 'main', 'right', 'bottom'] as const satisfies readonly Column[]

export function emptyArrangement(): Arrangement {
  return {
    places: {},
    widths: { left: SIDE_DEFAULT, right: SIDE_DEFAULT },
    bottom: { height: BOTTOM_DEFAULT, open: true },
    active: { left: null, right: null, main: null, bottom: null },
    hidden: [],
    recent: {},
  }
}

// Places, recent views and hidden views keyed by view as owner/view, so a key such as __proto__ or constructor names no
// view and refuses the map it is in
const keyed = <T extends z.ZodType>(value: T) =>
  z.record(viewKey, value).refine(held => Object.keys(held).length <= MAX_ARRANGED).catch(() => ({}))
// A column shows the view it showed, main the current note when it showed none
const shown = viewKey.nullable().catch(null)
const size = (fallback: number, least = 0) => z.int().min(least).max(MAX_VIEW_SIZE).catch(fallback)

// What the settings hold, parsed once as it is read. A field of another shape or past its bounds is read as it starts,
// each a new value, since the layout changes what it holds in place
const stored = z.object({
  places: keyed(z.object({ column: z.enum(COLUMNS), order: z.int().min(0).max(MAX_ARRANGED), byHand: z.boolean().catch(false) })),
  widths: z.object({ left: size(SIDE_DEFAULT), right: size(SIDE_DEFAULT) }).catch(() => ({ left: SIDE_DEFAULT, right: SIDE_DEFAULT })),
  bottom: z.object({ height: size(BOTTOM_DEFAULT, BOTTOM_MIN), open: z.boolean().catch(true) }).catch(() => ({ height: BOTTOM_DEFAULT, open: true })),
  active: z.object({ left: shown, right: shown, main: shown, bottom: shown }).catch(() => ({ left: null, right: null, main: null, bottom: null })),
  hidden: z.array(viewKey).max(MAX_ARRANGED).catch(() => []),
  recent: keyed(z.int().min(0)),
})

export function readColumns(value: unknown): Arrangement {
  const parsed = stored.safeParse(typeof value === 'object' && value !== null ? value : {})
  return parsed.success ? parsed.data : emptyArrangement()
}
