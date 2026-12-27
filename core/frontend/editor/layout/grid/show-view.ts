// Showing a view: unfolded, its tab picked, or placed from the queue where it left or where a view of its kind arrives
import type { Arrangement, Dropped, Edge, Fitted, Key, Node, Options, Place, Size, Waiting } from './types.ts'
import { EDITOR, sideOr } from './types.ts'
import { AXIS, settle, without2 } from './drop.ts'
import { beside, besideRoot, besideRun, besideSpan, besideUp, has, join, pathTo, pick, splitAt, stamped, tabsOf, tidy, windowOf, windowsOf } from './tree.ts'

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
  // The windows it stood along. When the one its place names left, another of them stands for it
  const stood = shelf.find(w => w.key === key)?.was?.beside ?? {}
  const along = own === undefined || own.edge === 'tab' ? [] : stood[ACROSS[own.edge]] ?? []
  const other = own !== undefined && !has(root, own.near) ? along.find(each => has(root, each)) : undefined
  if (own !== undefined && other !== undefined) place = { ...own, near: other }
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
    const past = Object.values(stood).flat().filter(each => !along.includes(each))
    return besidePlace(root, { ...place, edge: place.edge }, key, along, past)
  }
  // Under the editor's own window only, or a column at the edge
  const side = sideOr(options.side, sizeOf(key))
  return side === 'under' ? beside(root, EDITOR, key, 'column', false) : besideRoot(root, key, side === 'left')
}

const ACROSS = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' } as const

// Beside the window or the part a place names. As a view leaves from under a row of windows, the row can become one with what
// stands beside it. Then the part a place names is only the windows the view stood along, or with those not known, the ones
// from the named one up to the note, which a place not named by the note says the part never held. A part named by the note is
// counted from how deep the note stood. Once the count leads past a window the view stood along, or to one that stood on
// another side of it (past), the part is the note and what is left of the windows it stood along
function besidePlace(root: Node, { near, edge, up = 0 }: Place & { edge: Edge }, key: Key, along: readonly Key[], past: readonly Key[]): Node {
  const [axis, first] = [AXIS[edge], edge === 'left' || edge === 'top']
  if (near === EDITOR && along.length > 0) {
    const path = pathTo(root, EDITOR)!
    const part = splitAt(root, path.slice(0, Math.max(0, path.length - up)))
    const holds = (each: Key) => (part === null ? each === EDITOR : has(part, each))
    const left = along.filter(each => has(root, each))
    if (left.some(each => !holds(each)) || past.some(holds)) return besideSpan(root, [EDITOR, ...left], key, axis, first)
  }
  if (near !== EDITOR && up > 0) {
    const known = along.some(each => each !== near && has(root, each)) || along.includes(near)
    if (known) return besideRun(root, near, part => windowsOf(part).some(leaf => tabsOf(leaf).some(each => along.includes(each))), key, axis, first)
    const path = pathTo(root, near)!
    const part = splitAt(root, path.slice(0, Math.max(0, path.length - up)))
    if (part !== null && has(part, EDITOR)) return besideRun(root, near, each => !has(each, EDITOR), key, axis, first, true)
  }
  return besideUp(root, near, up, key, axis, first)
}
