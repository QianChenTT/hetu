// Showing a view: unfolded, its tab picked, or placed from the queue where it left or where a view of its kind arrives
import type { Arrangement, Dropped, Fitted, Key, Node, Options, Place, Size, Waiting } from './types.ts'
import { EDITOR } from './types.ts'
import { AXIS, settle, without2 } from './drop.ts'
import { beside, besideRoot, besideUp, has, join, pick, stamped, tidy, windowOf } from './tree.ts'

// Show a view where it was: a view queued for room has its leaf in the tree and needs only to rank first, so the
// lowest ranked shown views give way. A view on the shelf goes where it left from when that is still in the tree, else where a
// view of its kind arrives (under the editor's own window when it declares a height, else a column at the edge). One behind
// another tab is picked. Nothing the person didn't name is moved but the views sent to the queue, named in pushed. With stamp
// false it comes by itself: it takes no shown view's place
export function showView(arrangement: Arrangement, key: Key, fitted: Fitted, sizeOf: (key: Key) => Size, options: Options = {}): Dropped {
  if (key === EDITOR) return { ok: false, why: 'same-place' }
  const own = windowOf(arrangement.root, key)
  if (own !== null && !fitted.queued.includes(key)) {
    const folded = arrangement.folded.includes(own.key)
    if (!folded && own.key === key) return { ok: false, why: 'same-place' }
    const next = pick({ ...arrangement, folded: arrangement.folded.filter(k => k !== own.key) }, key)
    return { ok: true, pushed: [], landing: fitted.strips.get(own.key) ?? fitted.windows.get(own.key) ?? null, arrangement: next }
  }
  let root: Node = arrangement.root
  if (own === null) root = spot(arrangement.root, arrangement.shelf, key, sizeOf, options)
  let next: Arrangement = {
    ...arrangement,
    root: tidy(root),
    shelf: without2(arrangement.shelf, key),
    recent: options.stamp === false ? arrangement.recent : stamped(arrangement.recent, key),
  }
  if (options.stamp !== false) next = pick(next, key)
  const shown = windowOf(next.root, key)!.key
  next = { ...next, folded: next.folded.filter(k => k !== shown) }
  return settle(next, [key], key, fitted, sizeOf, options)
}

// Where a view with no place of its own goes, and where a remembered place sends it
function spot(root: Node, shelf: readonly Waiting[], key: Key, sizeOf: (key: Key) => Size, options: Options): Node {
  let place: Place | undefined = shelf.find(w => w.key === key)?.place
  // Its neighbour waits too: the neighbour's own place, one hop
  if (place && !has(root, place.near)) {
    const near = place.near
    place = shelf.find(w => w.key === near)?.place
  }
  if (place && has(root, place.near)) {
    if (place.edge === 'tab') return join(root, place.near, [key], place.at, options.stamp === false ? undefined : key)
    return besideUp(root, place.near, place.up ?? 0, key, AXIS[place.edge], place.edge === 'left' || place.edge === 'top')
  }
  // A view that declares a height reads with the note: under the editor's own window only. Else it is a column at the edge
  if (sizeOf(key).height !== undefined) return beside(root, EDITOR, key, 'column', false)
  return besideRoot(root, key, (options.side ?? 'left') === 'left')
}
