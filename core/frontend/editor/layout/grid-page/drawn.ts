import { type Box, EDITOR, type Key, windowsOf } from '../grid/index.ts'
import { headOf, headViews } from './head.ts'
import type { GridSnapshot, Head, Measure, Stand, Waits } from './shapes.ts'
import { titleOf } from './words.ts'

// What is drawn of the arrangement: the boxes the fit gave, each window's head and what waits

// The windows' heads, each by the width of its window
function headsOf({ arrangement, fitted, views }: Stand, measure: Measure): Map<Key, Head> {
  const heads = new Map<Key, Head>()
  for (const leaf of windowsOf(arrangement.root)) {
    const box = fitted.windows.get(leaf.key)
    if (box === undefined || leaf.key === EDITOR) continue
    const names = headViews(leaf, key => titleOf(arrangement, views, key), key => views.get(key)?.owner ?? '')
    heads.set(leaf.key, headOf(box.width, names, leaf.key, measure))
  }
  return heads
}

export function drawn(stand: Stand, notes: readonly string[], current: Key | null, measure: Measure): GridSnapshot {
  const { arrangement, fitted, room, views } = stand
  const waiting: Waits[] = [
    ...arrangement.shelf.filter(({ key }) => views.has(key)).map(({ key, by }): Waits => ({ key, by })),
    ...fitted.queued.map((key): Waits => ({ key, by: 'room' })),
  ]
  return { arrangement, fitted, room, views, notes, waiting, heads: headsOf(stand, measure), current }
}

// The window whose box holds the point
export function windowAt(windows: ReadonlyMap<Key, Box>, { x, y }: { x: number, y: number }): Key | null {
  return [...windows].find(([, box]) => x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height)?.[0] ?? null
}
