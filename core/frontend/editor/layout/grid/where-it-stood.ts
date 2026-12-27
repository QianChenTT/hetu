// Where a view that waits stood, found in the tree as it is now. The one reader of what the queue keeps of a view's place: a
// view that comes back by itself, one its shortcut or the menu asks for and one brought back from the queue all start here
import type { Arrangement, Edge, Key, Node, Place, Waiting } from './types.ts'
import { EDITOR } from './types.ts'
import { AXIS } from './drop.ts'
import { besideRun, besideSpan, besideUp, has, join, pathTo, splitAt, tabsOf, windowsOf } from './tree.ts'

const placesOf = (shelf: readonly Waiting[]) => new Map(shelf.map(w => [w.key, w.place]))

// The shelf as this view comes off it. A view that waits for the tabs of one that waits too leads there, through any number
// of them, to the view that holds the place of them all. Once this view is back without that one, it holds the place: that
// one and every view bound for it go to this view's tabs, so each joins it whatever the order they are shown in
export function regrouped(arrangement: Arrangement, key: Key): Waiting[] {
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

const ACROSS = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' } as const

// The tree with the view where it stood, null for one with no place that leads to a window on screen. Among tabs it is the one
// shown where `shows` says so
export function whereItStood(root: Node, shelf: readonly Waiting[], key: Key, shows: boolean): Node | null {
  const entries = new Map(shelf.map(each => [each.key, each]))
  const own = entries.get(key)?.place
  const standsFor = (view: Key): Key | null => {
    const seen = new Set<Key>()
    let at: Key | undefined = view
    while (at !== undefined && !has(root, at) && !seen.has(at)) {
      seen.add(at)
      at = entries.get(at)?.place?.near
    }
    return at !== undefined && has(root, at) ? at : null
  }
  // Its neighbour waits too: the neighbour's own place, and so on to one that stands. Stored places may name each other. What
  // each stood along goes with its place, as that says which windows the place spans
  const passed = new Set<Key>()
  for (let at = entries.get(key); at?.place !== undefined && !passed.has(at.key); at = entries.get(at.place.near)) {
    passed.add(at.key)
    const { place } = at
    const stood = at.was?.beside ?? {}
    const along = place.edge === 'tab' ? [] : stood[ACROSS[place.edge]] ?? []
    // When the window its place names left, another of those it stood along stands for it
    const near = has(root, place.near) ? place.near : along.find(each => has(root, each))
    if (near === undefined) continue
    if (place.edge === 'tab') {
      // A view that stood on a side of its neighbour keeps that side when the neighbour leads to the tabs of a window that stands
      if (own!.edge !== 'tab') return besidePlace(root, { ...own!, edge: own!.edge, near }, key, [], [])
      return join(root, near, [key], place.at, shows ? key : undefined)
    }
    // One of them that waits is stood for by the window its own place leads to, as the row it left closed round it,
    // never by one that stood on another side
    const past = Object.values(stood).flat().filter(each => !along.includes(each))
    const standing = new Set(along.map(standsFor).filter(each => each !== null && !past.includes(each))) as Set<Key>
    return besidePlace(root, { ...place, edge: place.edge, near }, key, [...standing], past)
  }
  return null
}

// Beside the window or the part a place names. The part is counted from the window named, by how deep that stood, which every
// window that leaves or comes back can change: a row left alone becomes one with what stands beside it. What the view stood
// along settles it. Each child of a part it stands along touches it, so a child that holds none of those joined the part
// since, and so did one that stood on another side of it (past). Then the part is the windows it stood along and those between
// them. With those not known, a part not named by the note never held it
function besidePlace(root: Node, { near, edge, up = 0 }: Place & { edge: Edge }, key: Key, along: readonly Key[], past: readonly Key[]): Node {
  const [axis, first] = [AXIS[edge], edge === 'left' || edge === 'top']
  if (near === EDITOR && along.length > 0) {
    const path = pathTo(root, EDITOR)!
    const part = splitAt(root, path.slice(0, Math.max(0, path.length - up)))
    const holds = (node: Node | null, each: Key) => (node === null ? each === EDITOR : has(node, each))
    const left = along.filter(each => has(root, each))
    const joined = part !== null && part.axis !== axis && part.children.some(child => !left.some(each => has(child, each)))
    if (joined || left.some(each => !holds(part, each)) || past.some(each => holds(part, each))) return besideSpan(root, [EDITOR, ...left], key, axis, first)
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
