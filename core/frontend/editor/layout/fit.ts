import type { LayoutView } from '../../../api/ui.ts'

// Folding in hetu's own layout. Sizes are CSS, so Chromium resolves them as the window changes. When the minimums don't
// fit, sides open greedily in rank order and the rest fold to rails, so the lowest-ranked goes first and the human can
// predict what goes: an optimal packing could fold a view the human uses a lot to fit two small ones. A side folded
// before opens only a margin past the width it needs, so a window near the edge doesn't flicker

export type Side = 'left' | 'right'

export const MAIN_MIN = 320
export const SIDE_MIN = 160
export const SIDE_DEFAULT = 240
export const RAIL = 36
export const UNFOLD_MARGIN = 48
// A plugin's declared minimum counts at most this share of the window, or every plugin would claim a large one
export const HINT_SHARE = 0.4
export const ITEM_MIN = 80
// The bottom panel under the note: its height at first, its least and the least it leaves what main shows
export const BOTTOM_DEFAULT = 200
export const BOTTOM_MIN = 80
export const EDITOR_MIN = 120
// The status row and the row +n opens: the gap between two items, the padding on both sides and the width each row's
// button is drawn at
export const ROW_GAP = 8
export const ROW_PADDING = 16
export const MORE_BUTTON = 40
export const NEXT_BUTTON = 48

// What a side needs open: its views' largest minimum, each held to the share of the window
export function sideMin(views: readonly LayoutView[], width: number): number {
  let need = 0
  for (const view of views) need = Math.max(need, Math.min(view.size.width?.min ?? SIDE_MIN, HINT_SHARE * width))
  return Math.round(need)
}

// The sides that fold. rank is the side's best view's place in the ranking, lower first
export function fit(input: { width: number, sides: readonly { side: Side, min: number, rank: number }[], folded: ReadonlySet<Side> }): Set<Side> {
  const { width, sides } = input
  const need = (open: readonly { side: Side, min: number }[]) =>
    MAIN_MIN + open.reduce((sum, each) => sum + each.min, 0) + RAIL * (sides.length - open.length)
  const open: { side: Side, min: number }[] = []
  for (const each of [...sides].sort((a, b) => a.rank - b.rank)) {
    const margin = input.folded.has(each.side) ? UNFOLD_MARGIN : 0
    if (need([...open, each]) + margin <= width) open.push(each)
  }
  return new Set(sides.filter(each => !open.includes(each)).map(each => each.side))
}

export type SizedItem = { key: string, min: number }

// The items the status row shows in rank order, the rest folded behind a +n button it keeps room for
export function fitItems(items: readonly SizedItem[], width: number): { shown: string[], folded: string[] } {
  const count = fitting(items, width) === items.length ? items.length : fitting(items, width - MORE_BUTTON - ROW_GAP)
  const keys = items.map(item => item.key)
  return { shown: keys.slice(0, count), folded: keys.slice(count) }
}

// The folded items in pages of one row, each item on one page. The row always keeps room for the button that turns them,
// and an item wider than a page is alone on its own at the page's width
export function pagesOf(items: readonly SizedItem[], width: number): SizedItem[][] {
  const room = Math.max(0, width - NEXT_BUTTON - ROW_GAP)
  const pages: SizedItem[][] = []
  for (let at = 0; at < items.length;) {
    const count = Math.max(1, fitting(items.slice(at), room))
    pages.push(items.slice(at, at + count).map(({ key, min }) => ({ key, min: Math.min(min, room) })))
    at += count
  }
  return pages
}

// How many of the first items a row this wide holds, with the gaps between them
function fitting(items: readonly SizedItem[], width: number): number {
  let used = 0
  for (const [at, item] of items.entries()) {
    used += item.min + (at === 0 ? 0 : ROW_GAP)
    if (used > width) return at
  }
  return items.length
}
