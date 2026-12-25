// Showing a view: unfolded, its tab picked, or placed from the queue where it left or where a view of its kind arrives
import type { Arrangement, Dropped, Fitted, Key, Node, Options, Place, Size, Waiting } from './types.ts'
import { EDITOR } from './types.ts'
import { AXIS, settle, without2 } from './drop.ts'
import { beside, besideRoot, besideUp, has, join, pick, stamped, tabsOf, tidy, windowOf } from './tree.ts'

// Show a view where it was: a view queued for room has its leaf in the tree and needs only to rank first, so the
// lowest ranked shown views give way. A view on the shelf goes where it left from when that is still in the tree, else where
// the neighbours it waits for lead: each one that waits too hands on its own place, up to one that stands. With none it goes
// where a view of its kind arrives (under the editor's own window when it declares a height, else a column at the edge). One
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
  let root: Node = arrangement.root
  if (own === null) root = spot(arrangement.root, arrangement.shelf, key, sizeOf, options)
  let next: Arrangement = {
    ...arrangement,
    root: tidy(root),
    shelf: without2(own === null ? regrouped(arrangement, key) : arrangement.shelf, key),
    recent: options.stamp === false ? arrangement.recent : stamped(arrangement.recent, key),
  }
  if (options.stamp !== false) next = pick(next, key)
  // By every tab, since a view that joins a folded window leaves that window named by the view shown before
  const opened = tabsOf(windowOf(next.root, key)!)
  next = { ...next, folded: next.folded.filter(k => !opened.includes(k)) }
  return settle(next, [key], key, fitted, sizeOf, options)
}

const placesOf = (shelf: readonly Waiting[]) => new Map(shelf.map(w => [w.key, w.place]))

// The shelf as this view comes off it. A view that waits for the tabs of one that waits too leads there, through any number
// of them, to the view that holds the place of them all. Once this view is back without that one, it holds the place: that
// one and every view bound for it go to this view's tabs, so each joins it whatever the order they are shown in
function regrouped(arrangement: Arrangement, key: Key): Waiting[] {
  const { root, shelf } = arrangement
  const places = placesOf(shelf)
  const waitsFor = (place: Place | undefined) => (place?.edge === 'tab' && !has(root, place.near) ? place.near : undefined)
  let holder = key
  const passed = new Set([key])
  for (let next = waitsFor(places.get(holder)); next !== undefined && !passed.has(next); next = waitsFor(places.get(holder))) {
    holder = next
    passed.add(holder)
  }
  const last = places.get(holder)
  // A view that leads to a window on screen joins it, and so does every other view that leads there
  if (holder === key || (last?.edge === 'tab' && has(root, last.near))) return shelf
  const boundFor = new Map<Key, Key[]>()
  for (const [each, place] of places) {
    const near = waitsFor(place)
    if (near !== undefined) boundFor.set(near, [...boundFor.get(near) ?? [], each])
  }
  // A set is walked in the order it grows, and takes each view once
  const bound = new Set([holder])
  for (const each of bound) for (const other of boundFor.get(each) ?? []) bound.add(other)
  // A view that had a tab before its place among them leaves the holder to stand first
  const first = (places.get(key)?.at ?? 0) > 0 ? { at: 0 } : {}
  return shelf.map((w): Waiting => {
    if (!bound.has(w.key)) return w
    const at = w.key === holder ? first : w.place?.at === undefined ? {} : { at: w.place.at }
    return { ...w, place: { near: key, edge: 'tab', ...at } }
  })
}

// Where a view with no place of its own goes, and where a remembered place sends it
function spot(root: Node, shelf: readonly Waiting[], key: Key, sizeOf: (key: Key) => Size, options: Options): Node {
  const places = placesOf(shelf)
  const own = places.get(key)
  let place = own
  // Its neighbour waits too: the neighbour's own place, and so on to one that stands. Stored places may name each other
  const passed = new Set([key])
  while (place && !has(root, place.near) && !passed.has(place.near)) {
    passed.add(place.near)
    place = places.get(place.near)
  }
  // A view that stood on a side of its neighbour keeps that side when the neighbour leads to the tabs of a window that stands
  if (own && own.edge !== 'tab' && place?.edge === 'tab' && has(root, place.near)) place = { ...own, near: place.near }
  if (place && has(root, place.near)) {
    if (place.edge === 'tab') return join(root, place.near, [key], place.at, options.stamp === false ? undefined : key)
    return besideUp(root, place.near, place.up ?? 0, key, AXIS[place.edge], place.edge === 'left' || place.edge === 'top')
  }
  // A view that declares a height reads with the note: under the editor's own window only. Else it is a column at the edge
  if (sizeOf(key).height !== undefined) return beside(root, EDITOR, key, 'column', false)
  return besideRoot(root, key, (options.side ?? 'left') === 'left')
}
