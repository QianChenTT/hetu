// The grid's math: one seam the page calls. Pure functions over the arrangement, no DOM.
import type { Arrangement, Key, Node } from './types.ts'
import { EDITOR } from './types.ts'
import { arrangementOf, has, stamped } from './tree.ts'
export type { Room, SizeOf } from './fit.ts'
export * from './types.ts'
export { fit, rankOrder, windowSize } from './fit.ts'
export { drop, joinIn, onBorder, zoneAt } from './drop.ts'
export { showView } from './show-view.ts'
export { has, join, leavesOf, pick, reorder, shelve, shelveWindow, tabsOf, tidy, windowOf, windowsOf } from './tree.ts'
export { inOrder, startLayout, type Arriving } from './start.ts'
export { keepDrawn, unheld } from './kept-sizes.ts'
export { keepWaiting, regrow, shelveForRoom } from './hold.ts'
export { fits, verdictOf } from './verdict.ts'
export { dragEnd, dragged } from './resize.ts'
export { remembered, returnTo } from './return.ts'

// The first arrangement: the editor alone, or the given views left of it
export function editorWith(views: readonly Key[] = []): Arrangement {
  const root: Node = views.length === 0
    ? { kind: 'leaf', key: EDITOR }
    : { kind: 'split', axis: 'row', children: [...views.map((key): Node => ({ kind: 'leaf', key })), { kind: 'leaf', key: EDITOR }] }
  return arrangementOf(root)
}

// Fold a window in place to its strip (a divider's Enter, or a drag past the minimum). The editor never folds
export function fold(arrangement: Arrangement, key: Key): Arrangement {
  if (key === EDITOR || !has(arrangement.root, key) || arrangement.folded.includes(key)) return arrangement
  return { ...arrangement, folded: [...arrangement.folded, key] }
}

// Bring a folded window back at the size it had, which a fold never touches
export function unfold(arrangement: Arrangement, key: Key): Arrangement {
  if (!arrangement.folded.includes(key)) return arrangement
  return { ...arrangement, folded: arrangement.folded.filter(k => k !== key) }
}

// The person used a view: a press or a key in it. It ranks above every view used before, so when room runs out the view
// used longest ago waits first. The editor is never ranked and a view not placed is left alone
export function markUsed(arrangement: Arrangement, key: Key): Arrangement {
  if (key === EDITOR || !placed(arrangement, key)) return arrangement
  const newest = Math.max(0, ...Object.values(arrangement.recent))
  if (arrangement.recent[key] === newest && newest > 0) return arrangement
  return { ...arrangement, recent: stamped(arrangement.recent, key) }
}

// Whether the arrangement holds the view at all, in a window or waiting
export function placed(arrangement: Arrangement, key: Key): boolean {
  return has(arrangement.root, key) || arrangement.shelf.some(w => w.key === key)
}
