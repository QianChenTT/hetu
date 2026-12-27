// Where a view that waits stood, found in the tree as it is now. The one reader of what the queue keeps of a view's place: a
// view that comes back by itself, one its shortcut or the menu asks for and one brought back from the queue all start here
import type { Arrangement, Edge, Fitted, Key, Node, Options, Place, Waiting, Was } from './types.ts'
import { EDITOR, MAX_WINDOWS } from './types.ts'
import { AXIS } from './drop.ts'
import { lay, type Room, type SizeOf } from './fit.ts'
import { measured, sizedAgain } from './size-back.ts'
import { besideRun, besideSpan, besideUp, has, join, pathTo, placeOf, sidePlace, splitAt, tabsOf, tidy, windowOf, windowsOf, without } from './tree.ts'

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

// The windows of a part that stand along one side of it
function along(node: Node, side: Edge): Key[] {
  if (node.kind === 'leaf') return [node.key]
  if (node.axis !== AXIS[side]) return node.children.flatMap(child => along(child, side))
  return along(node.children.at(side === 'left' || side === 'top' ? 0 : -1)!, side)
}

// The windows beside a view's on each side as the tree has them, with no boxes. Where its window takes only some of the length
// of what stands there it is each of those, as the px that settle which it touches aren't known here
function besideIn(root: Node, key: Key): Was['beside'] {
  const beside: Was['beside'] = {}
  const path = pathTo(root, key) ?? []
  for (const side of Object.keys(ACROSS) as Edge[]) {
    for (let up = path.length - 1; up >= 0; up--) {
      const part = splitAt(root, path.slice(0, up))!
      const next = part.children[path[up]! + (side === 'left' || side === 'top' ? -1 : 1)]
      if (part.axis !== AXIS[side] || next === undefined) continue
      beside[side] = along(next, ACROSS[side]).sort()
      break
    }
  }
  return beside
}

// How the windows are drawn before the view is back, and what that is worked out from
type Laying = { fitted: Fitted, room: Room, sizeOf: SizeOf, options: Options }

// The tree and the shelf with the view back where it stood, null for one with no place that leads to a window on screen. The
// place of a view counts from the windows there as it left, so those that left after it are put back first, the last to leave
// first, and then taken away again. What each of them keeps then counts from a tree this view stands in too, its size as well, as
// one that was alone in a row or a stack left with all of it
export function backWhereItStood(arrangement: Arrangement, key: Key, shows: boolean, laying: Laying): Pick<Arrangement, 'root' | 'shelf'> | null {
  const { root, shelf } = arrangement
  const at = new Map(shelf.map((each, i) => [each.key, i]))
  const own = shelf[at.get(key) ?? -1]
  if (own?.place === undefined) return null
  // The view whose tabs another waits for, while that one waits too
  const leader = (each: Key): Key | undefined => {
    const place = shelf[at.get(each)!]!.place
    return place?.edge === 'tab' && at.has(place.near) ? place.near : undefined
  }
  // A window that left whole is led by its first tab, so it is put back from there
  let from = at.get(key)!
  const led = new Set([key])
  for (let next = leader(key); next !== undefined && !led.has(next); next = leader(next)) {
    led.add(next)
    from = Math.min(from, at.get(next)!)
  }
  let tree = root
  const { room, sizeOf, options } = laying
  const draw = (from: Arrangement): Fitted => lay(from, sizeOf, room, options).fitted
  // The tree as it is drawn by now
  let last = { tree, fitted: laying.fitted }
  const drawn = (): Fitted => {
    if (last.tree !== tree) last = { tree, fitted: draw({ ...arrangement, root: tree }) }
    return last.fitted
  }
  // More windows than a page holds are never drawn, so none is measured among them
  const few = (of: Node) => windowsOf(of).length <= MAX_WINDOWS
  const tried = new Set<Key>()
  const put = (each: Key): void => {
    if (tried.has(each)) return
    tried.add(each)
    const first = leader(each)
    if (first !== undefined) put(first)
    const next = whereItStood(tree, shelf, each, each === key && shows)
    if (next === null) return
    const { was } = shelf[at.get(each)!]!
    // A tab takes the size of the window it joins. A view that comes by itself takes what its kind does, as it left for want of
    // room, and none is measured for it: each step hetu is made larger by asks this of every view that waits
    const sizes = shows && was !== undefined && few(next) && tabsOf(windowOf(next, each)!).length === 1
    tree = tidy(sizes ? sizedAgain(tidy(next), each, was, drawn(), room, of => draw({ ...arrangement, root: of, held: undefined })) : next)
  }
  for (let i = shelf.length - 1; i >= from; i--) put(shelf[i]!.key)
  if (!has(tree, key)) return null
  const next = [...shelf]
  const taken = new Set([key])
  for (let i = from; i < shelf.length; i++) {
    const each = shelf[i]!
    const stands = windowOf(tree, each.key)
    if (taken.has(each.key) || stands === null) continue
    // One that left whole goes whole again
    const tabs = tabsOf(stands)
    const whole = tabs[0] === each.key && tabs.slice(1).every(tab => !taken.has(tab) && at.has(tab) && leader(tab) === each.key)
    const side = whole ? sidePlace(tree, each.key) : placeOf(tree, each.key)
    const beside = besideIn(tree, each.key)
    const box = shows && few(tree) ? drawn().windows.get(stands.key) : undefined
    const now = { beside, ...(box === undefined ? {} : measured(box, room)) }
    for (const tab of whole ? tabs : [each.key]) {
      const { place: _, was, ...entry } = shelf[at.get(tab)!]!
      const place: Place | undefined = tab === each.key ? side : { near: each.key, edge: 'tab', at: tabs.indexOf(tab) }
      next[at.get(tab)!] = { ...entry, ...(place === undefined ? {} : { place }), ...(was === undefined ? {} : { was: { ...was, ...now } }) }
      taken.add(tab)
      tree = without(tree, tab) ?? tree
    }
  }
  return { root: tree, shelf: next }
}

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
    if (known) return besideSpan(root, [near, ...along.filter(each => has(root, each))], key, axis, first)
    const path = pathTo(root, near)!
    const part = splitAt(root, path.slice(0, Math.max(0, path.length - up)))
    if (part !== null && has(part, EDITOR)) return besideRun(root, near, each => !has(each, EDITOR), key, axis, first)
  }
  return besideUp(root, near, up, key, axis, first)
}
