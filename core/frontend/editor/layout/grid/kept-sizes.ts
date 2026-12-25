// An act moves only what was touched and the note: before it, every window keeps the px it is drawn at, so a
// squeezed one doesn't spring back to what it wants when another folds, opens or goes. Kept beside the sizes, which stay what
// each window wants, and dropped on the axis the app window changes, when the squeezed ones go back toward them
import type { Arrangement, Fitted, KeptSizes, Key } from './types.ts'
import { containsEditor, type Live, liveOf, type Room } from './spans.ts'
import { extent, keysOf } from './chain.ts'
import { tabsOf, windowOf } from './tree.ts'

type Px = KeptSizes['px']
const AXIS = { row: 'width', column: 'height' } as const

// The held px that count in this room, by axis
export function heldIn(arrangement: Arrangement, room: Room): Px {
  const held = arrangement.held
  if (held === undefined) return {}
  if (held.room.width === room.width && held.room.height === room.height) return held.px
  return Object.fromEntries(Object.entries(held.px).map(([key, each]) => [key, {
    ...(held.room.width === room.width && each.width !== undefined ? { width: each.width } : {}),
    ...(held.room.height === room.height && each.height !== undefined ? { height: each.height } : {}),
  }]))
}

// The arrangement with every window beside the note keeping what it is drawn at, so it is drawn as it was. A window not on
// screen (folded or waiting) keeps what it had before
export function keepDrawn(arrangement: Arrangement, fitted: Fitted, room: Room): Arrangement {
  const px: Px = { ...heldIn(arrangement, room) }
  const walk = (live: Live) => {
    if (live.kind === 'leaf') return
    if (containsEditor(live)) {
      const row = live.axis === 'row'
      const axis = AXIS[live.axis]
      for (const kid of live.kids) {
        if (containsEditor(kid) || (kid.kind === 'leaf' && kid.folded)) continue
        const size = extent(kid, fitted, row)
        for (const key of keysOf(kid)) {
          const box = fitted.windows.get(key)
          // Only the windows that reach across the whole child say its size
          if (box === undefined || box[axis] !== size) continue
          const leaf = windowOf(arrangement.root, key)
          for (const each of leaf === null ? [key] : tabsOf(leaf)) px[each] = { ...px[each], [axis]: size }
        }
      }
    }
    live.kids.forEach(walk)
  }
  const live = liveOf(arrangement.root, new Set(fitted.queued), new Set(arrangement.folded))
  if (live !== null) walk(live)
  return { ...arrangement, held: { room: { width: room.width, height: room.height }, px } }
}

// These windows' held px forgotten, on one axis or both: the act that sized or moved them says what they are now
export function unheld(arrangement: Arrangement, keys: readonly Key[], axis?: 'row' | 'column'): Arrangement {
  const held = arrangement.held
  if (held === undefined || !keys.some(key => held.px[key] !== undefined)) return arrangement
  const px = { ...held.px }
  for (const key of keys) {
    const kept = { ...px[key] }
    if (axis !== 'column') delete kept.width
    if (axis !== 'row') delete kept.height
    px[key] = kept
  }
  return { ...arrangement, held: { ...held, px } }
}
