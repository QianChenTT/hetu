import { type Box, EDITOR, type Fitted, type Key, tabsOf, windowsOf } from '../grid/index.ts'
import { headOf, headViews } from './head.ts'
import { type Drawer, horizontal } from './motion.ts'
import type { GridSnapshot, Head, Measure, Stand, Waits } from './shapes.ts'
import { behindStrip } from './strip.ts'
import { titleOf } from './words.ts'

// What is drawn of the arrangement: the boxes the fit gave or the ones between two fits while windows move, each window's head,
// each strip and what waits

// What the page adds to the grid as it stands
type Now = Pick<GridSnapshot, 'notes' | 'current' | 'drawers' | 'dragging' | 'carried' | 'arranging' | 'moving' | 'textLeft' | 'said' | 'undo'>

// The windows' heads, each by the width of its window. A window that closes keeps its head's width, which slides under with
// what it holds. last holds the heads drawn before while the windows move, whose rows stay till that ends
function headsOf({ arrangement, fitted, views }: Stand, drawers: ReadonlyMap<Key, Drawer>, measure: Measure, last: ReadonlyMap<Key, Head> | null): Map<Key, Head> {
  const heads = new Map<Key, Head>()
  for (const leaf of windowsOf(arrangement.root)) {
    const box = fitted.windows.get(leaf.key)
    if (box === undefined || leaf.key === EDITOR) continue
    const names = headViews(leaf, key => titleOf(arrangement, views, key), key => views.get(key)?.owner ?? '')
    const drawer = drawers.get(leaf.key)
    heads.set(leaf.key, headOf(drawer !== undefined && horizontal(drawer.fold) ? drawer.content : box.width, names, leaf.key, measure, last?.get(leaf.key)?.rows))
  }
  return heads
}

function behindOf({ arrangement, fitted }: Stand, drawers: ReadonlyMap<Key, Drawer>, measure: Measure): Map<Key, number> {
  const strips = [...fitted.strips, ...[...drawers].map(([key, { fold }]) => [key, { ...fitted.windows.get(key)!, edge: fold }] as const)]
  const others = new Map(windowsOf(arrangement.root).map(leaf => [leaf.key, tabsOf(leaf).length - 1]))
  return new Map(strips.map(([key, box]) => [key, behindStrip(box, others.get(key) ?? 0, measure)]))
}

export function drawn(stand: Stand, now: Now, measure: Measure, last: ReadonlyMap<Key, Head> | null): Omit<GridSnapshot, 'queue'> {
  const { arrangement, fitted, room, views } = stand
  const waiting: Waits[] = [
    ...arrangement.shelf.filter(({ key }) => views.has(key)).map(({ key, by }): Waits => ({ key, by })),
    ...fitted.queued.map((key): Waits => ({ key, by: 'room' })),
  ]
  return { ...now, arrangement, fitted, room, views, waiting, heads: headsOf(stand, now.drawers, measure, now.moving ? last : null), behind: behindOf(stand, now.drawers, measure) }
}

// The window whose box holds the point
export function windowAt(windows: Fitted['windows'], { x, y }: { x: number, y: number }): Key | null {
  const holds = (box: Box) => x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height
  return [...windows].find(([, box]) => holds(box))?.[0] ?? null
}
