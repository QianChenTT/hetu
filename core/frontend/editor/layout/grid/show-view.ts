// Showing a view: unfolded, its tab picked, or placed from the queue where it left (where-it-stood.ts) or where a view of its
// kind arrives
import type { Arrangement, Dropped, Fitted, Key, Node, Options, Size } from './types.ts'
import { EDITOR, sideOr } from './types.ts'
import { roomOf } from './fit.ts'
import { settle, without2 } from './drop.ts'
import { beside, besideRoot, pick, stamped, tabsOf, tidy, windowOf } from './tree.ts'
import { backWhereItStood, regrouped } from './where-it-stood.ts'

// Show a view where it was: a view queued for room has its leaf in the tree and needs only to rank first, so the
// lowest ranked shown views give way. A view on the shelf goes where it left from when that is still in the tree, else where
// the neighbours it waits for lead: each one that waits too hands on its own place, up to one that stands. With none it goes
// where a view of its side arrives (under the editor's own window, else a column at the edge). One
// behind another tab is picked. Nothing the person didn't name is moved but the views sent to the queue, named in pushed.
// With stamp false it comes by itself: it takes no shown view's place
export function showView(arrangement: Arrangement, key: Key, fitted: Fitted, sizeOf: (key: Key) => Size, options: Options = {}): Dropped {
  if (key === EDITOR) return { ok: false, why: 'same-place' }
  const own = windowOf(arrangement.root, key)
  if (own !== null && !fitted.queued.includes(key)) {
    const folded = arrangement.folded.includes(own.key)
    if (!folded && own.key === key) return { ok: false, why: 'same-place' }
    const next = pick({ ...arrangement, folded: arrangement.folded.filter(k => k !== own.key) }, key)
    return { ok: true, pushed: [], landing: fitted.strips.get(own.key) ?? fitted.windows.get(own.key) ?? null, arrangement: next }
  }
  const back = own === null ? backWhereItStood(arrangement, key, options.stamp !== false, { fitted, room: roomOf(fitted), sizeOf, options }) : arrangement
  const { root, shelf } = back ?? { root: arrives(arrangement.root, key, sizeOf, options), shelf: regrouped(arrangement, key) }
  let next: Arrangement = {
    ...arrangement,
    root: tidy(root),
    shelf: without2(shelf, key),
    recent: options.stamp === false ? arrangement.recent : stamped(arrangement.recent, key),
  }
  if (options.stamp !== false) next = pick(next, key)
  // By every tab, since a view that joins a folded window leaves that window named by the view shown before
  const opened = tabsOf(windowOf(next.root, key)!)
  next = { ...next, folded: next.folded.filter(k => !opened.includes(k)) }
  return settle(next, [key], key, fitted, sizeOf, options)
}

// Where a view with no place of its own goes: under the editor's own window only, or a column at the edge
function arrives(root: Node, key: Key, sizeOf: (key: Key) => Size, options: Options): Node {
  const side = sideOr(options.side, sizeOf(key))
  return side === 'under' ? beside(root, EDITOR, key, 'column', false) : besideRoot(root, key, side === 'left')
}
