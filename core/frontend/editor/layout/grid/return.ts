// A view brought back from the queue by the person, since the screen has changed meanwhile: what is kept as it leaves, and the
// place it gets when it returns. Back among the tabs it stood with, else where it stood (where-it-stood.ts) while that is right
// still and no other loses its room, else the drop place that the real fit scores best, else a tab of the nearest window. No
// DOM, no saving
import type { Arrangement, Box, Edge, Fitted, Key, Node, Options, Side, Size, Was } from './types.ts'
import { DIVIDER, EDITOR, EDITOR_SIZE, MAX_SPLIT_DEPTH, MAX_WINDOWS } from './types.ts'
import { hasRoomForAll, lay, type Room, type SizeOf } from './fit.ts'
import { shelveForRoom } from './hold.ts'
import { besideUp, depthOf, has, join, pathTo, replacedAt, splitAt, stamped, tabsOf, tidy, windowFor, windowOf, windowsOf } from './tree.ts'
import { backWhereItStood, regrouped } from './where-it-stood.ts'

// What makes one place better than another, lowest score wins
export const WEIGHTS = {
  // How far the window's centre is from where it was, in shares of the room
  centre: 1,
  // How far its width and height are from what they were, in shares of the room
  shape: 0.6,
  // The room taken from windows other than the note, as a share of the room
  taken: 2,
  // Off the score when the old neighbours stand beside it again on the old sides
  neighbour: 0.3,
}

const SIDES: readonly Edge[] = ['left', 'right', 'top', 'bottom']
const NEAR = 2

const boxesOf = (fitted: Fitted): Map<Key, Box> => new Map<Key, Box>([...fitted.windows, ...fitted.strips])

// The windows touching this one on each side
export function besideOf(fitted: Fitted, key: Key): Was['beside'] {
  const all = boxesOf(fitted)
  const box = all.get(key)
  const beside: Was['beside'] = {}
  if (box === undefined) return beside
  for (const [other, at] of all) {
    if (other === key) continue
    const across = at.y < box.y + box.height && at.y + at.height > box.y
    const along = at.x < box.x + box.width && at.x + at.width > box.x
    const side: Edge | null = across && Math.abs(at.x + at.width + DIVIDER - box.x) <= 1 ? 'left'
      : across && Math.abs(box.x + box.width + DIVIDER - at.x) <= 1 ? 'right'
        : along && Math.abs(at.y + at.height + DIVIDER - box.y) <= 1 ? 'top'
          : along && Math.abs(box.y + box.height + DIVIDER - at.y) <= 1 ? 'bottom' : null
    if (side !== null) beside[side] = [...(beside[side] ?? []), other].sort()
  }
  return beside
}

// What each view newly put in the queue by `next` keeps of the window it left: that window's box in `before`, its neighbours
// and the tabs it stood with. A view that had no window on screen keeps nothing
export function remembered(next: Arrangement, before: Arrangement, fitted: Fitted, room: Room, sizeOf: SizeOf, options: Options = {}): Arrangement {
  const old = new Set(before.shelf.map(each => each.key))
  let changed = false
  const shelf = next.shelf.map(entry => {
    if (old.has(entry.key) || entry.was !== undefined) return entry
    const own = windowOf(before.root, entry.key)
    if (own === null || fitted.queued.includes(own.key)) return entry
    // A strip's shape is the window it was folded from
    const laid = fitted.strips.has(own.key) ? lay({ ...before, folded: before.folded.filter(key => key !== own.key) }, sizeOf, room, options).fitted : fitted
    const box = laid.windows.get(own.key)
    if (box === undefined || room.width === 0 || room.height === 0) return entry
    changed = true
    const was: Was = {
      box: { x: box.x / room.width, y: box.y / room.height, width: box.width / room.width, height: box.height / room.height },
      px: { width: box.width, height: box.height },
      beside: besideOf(laid, own.key),
      tabs: tabsOf(own),
      shown: own.key,
    }
    return { ...entry, was }
  })
  return changed ? { ...next, shelf } : next
}

export type Returned =
  | { ok: true, arrangement: Arrangement, landing: Box, how: 'same-spot' | 'tabs' | 'placed' | 'joined' }
  | { ok: false }

export type Coming = {
  // The window coming back: its views in tab order and the one shown
  keys: readonly Key[]
  shown: Key
  // What it kept as it left, absent for a view that never had a place
  was?: Was
  // The side a view with no place starts on
  side: Side
}

type Asked = { arrangement: Arrangement, fitted: Fitted, room: Room, sizeOf: SizeOf, options: Options }

// Where the window wants to be: the box it had, else its preferred size on the side it would start
function target({ keys, was, side }: Coming, { fitted, room, sizeOf }: Asked): Box {
  if (was !== undefined) return { x: was.box.x * room.width, y: was.box.y * room.height, width: was.box.width * room.width, height: was.box.height * room.height }
  const size: Size = sizeOf(keys[0] as Key)
  const width = Math.min(size.width?.preferred ?? 260, room.width)
  const note = fitted.windows.get(EDITOR)
  if (side === 'under' && note !== undefined) {
    const height = Math.min(size.height?.preferred ?? 200, room.height)
    return { x: note.x, y: note.y + note.height - height, width: note.width, height }
  }
  return { x: side === 'left' ? 0 : room.width - width, y: 0, width, height: room.height }
}

// The new window given its px along the split it went into. Beside the note the others keep theirs and the note gives, in a
// split without it the window it was cut from gives what the new one takes
function sized(root: Node, coming: Coming, want: Box, before: Fitted): Node {
  const path = pathTo(root, coming.shown)
  if (path === null || path.length === 0) return root
  const parentPath = path.slice(0, -1)
  const parent = splitAt(root, parentPath)
  if (parent === null) return root
  const at = path[path.length - 1]!
  const dim = parent.axis === 'row' ? 'width' : 'height'
  const px = Math.round(coming.was?.px[dim] ?? want[dim])
  const sizes: (number | null)[] = parent.children.map((_, i) => parent.sizes?.[i] ?? null)
  if (!has(parent, EDITOR)) {
    parent.children.forEach((child, i) => {
      if (i === at) return
      const boxes = windowsOf(child).map(leaf => before.windows.get(leaf.key)).filter((box): box is Box => box !== undefined)
      if (boxes.length === 0) return
      const start = Math.min(...boxes.map(box => (dim === 'width' ? box.x : box.y)))
      sizes[i] = Math.max(...boxes.map(box => (dim === 'width' ? box.x + box.width : box.y + box.height))) - start
    })
    const from = at > 0 ? at - 1 : at + 1
    if (sizes[from] != null) sizes[from] = Math.max(0, sizes[from]! - px - DIVIDER)
  }
  sizes[at] = px
  return replacedAt(root, parentPath, { ...parent, sizes })
}

// How many places are laid out and scored, as each costs a fit and a tree of many windows has thousands. Past it a place far
// from where the window was goes unseen, which its distance would rarely have let win
export const MOST_PLACES = 96
// How many windows are tried for a tab when no place is left, each a fit too
const MOST_JOINS = 16

type Spot = { near: Key, up: number, edge: Edge, away: number }

// The trees a window can be put into: beside each window and each split above it, on each side, the sides nearest to where it
// was, in tree order
function places(root: Node, coming: Coming, want: Box, fitted: Fitted): Node[] {
  const boxes = boxesOf(fitted)
  const goal = { x: want.x + want.width / 2, y: want.y + want.height / 2 }
  const spots: Spot[] = []
  // Each part of the tree once, named by its first window, with the box round what it draws
  const walk = (node: Node): { first: Key, up: number, box: Box | null } => {
    const own = node.kind === 'leaf' ? { first: node.key, up: 0, box: boxes.get(node.key) ?? null } : node.children.map(child => walk(child))
      .reduce((all, each, i) => ({ ...(i === 0 ? { first: each.first, up: each.up + 1 } : all), box: round(all.box, each.box) }), { first: '' as Key, up: 0, box: null as Box | null })
    const { first, up, box } = own
    if (box !== null) {
      for (const edge of SIDES) {
        const x = edge === 'left' ? box.x : edge === 'right' ? box.x + box.width : box.x + box.width / 2
        const y = edge === 'top' ? box.y : edge === 'bottom' ? box.y + box.height : box.y + box.height / 2
        spots.push({ near: first, up, edge, away: Math.hypot(x - goal.x, y - goal.y) })
      }
    }
    return own
  }
  walk(root)
  const tried = new Set([...spots].sort((a, b) => a.away - b.away).slice(0, MOST_PLACES))
  const leaf = windowFor(coming.keys, coming.shown)
  const seen = new Set<string>()
  const found: Node[] = []
  for (const spot of spots) {
    if (!tried.has(spot)) continue
    const { near, up, edge } = spot
    const next = tidy(besideUp(root, near, up, leaf, edge === 'left' || edge === 'right' ? 'row' : 'column', edge === 'left' || edge === 'top'))
    const shape = JSON.stringify(next)
    if (seen.has(shape)) continue
    seen.add(shape)
    found.push(next)
  }
  return found
}

// The box round two, either of which may draw nothing
function round(a: Box | null, b: Box | null): Box | null {
  if (a === null || b === null) return a ?? b
  const [left, top] = [Math.min(a.x, b.x), Math.min(a.y, b.y)]
  const [right, bottom] = [Math.max(a.x + a.width, b.x + b.width), Math.max(a.y + a.height, b.y + b.height)]
  return { x: left, y: top, width: right - left, height: bottom - top }
}

// The room the other windows lose, the note's aside
function taken(before: Fitted, after: Fitted, room: Room): number {
  let lost = 0
  for (const [key, box] of before.windows) {
    if (key === EDITOR) continue
    const now = after.windows.get(key)
    lost += Math.max(0, box.width * box.height - (now === undefined ? 0 : now.width * now.height))
  }
  return lost / (room.width * room.height)
}

// The share of the old sides where an old neighbour stands beside it again
function neighbours(was: Was, now: Was['beside']): number {
  const sides = SIDES.filter(side => (was.beside[side]?.length ?? 0) > 0)
  if (sides.length === 0) return 0
  return sides.filter(side => was.beside[side]!.some(key => now[side]?.includes(key))).length / sides.length
}

const sameSides = (a: Was['beside'], b: Was['beside']): boolean => SIDES.every(side => (a[side] ?? []).join() === (b[side] ?? []).join())

// The arrangement with the views off the shelf, unfolded and counted as used
function placedBy(arrangement: Arrangement, root: Node, coming: Coming, shelf = regrouped(arrangement, coming.keys[0]!)): Arrangement {
  return {
    ...arrangement,
    root,
    shelf: shelf.filter(each => !coming.keys.includes(each.key)),
    folded: arrangement.folded.filter(key => !coming.keys.includes(key)),
    recent: stamped(arrangement.recent, coming.shown),
  }
}

export function returnTo(coming: Coming, asked: Asked): Returned {
  const { fitted, room, sizeOf, options } = asked
  // What waits in the tree for room goes on waiting on the shelf, as at any act, so only what is on screen is tried
  const arrangement = shelveForRoom(asked.arrangement, fitted.queued)
  const want = target(coming, asked)
  const centre = (box: Box) => ({ x: (box.x + box.width / 2) / room.width, y: (box.y + box.height / 2) / room.height })
  // The note keeps its least, or what it has when it is under that already
  const note = fitted.windows.get(EDITOR)
  const least = { width: Math.min(EDITOR_SIZE.width!.min!, note?.width ?? 0), height: Math.min(EDITOR_SIZE.height!.min!, note?.height ?? 0) }
  // Whether a place sends another window to wait, or the one coming back
  const sends = (after: Fitted): boolean => after.queued.some(key => !fitted.queued.includes(key) || coming.keys.includes(key))
  // A place is out when it folds or queues another window or takes the note under its least
  const judged = (next: Arrangement): Fitted | null => {
    if (windowsOf(next.root).length > MAX_WINDOWS || depthOf(next.root) > MAX_SPLIT_DEPTH || !hasRoomForAll(next, sizeOf, room)) return null
    const { fitted: after, overflow } = lay(next, sizeOf, room, options)
    const now = after.windows.get(EDITOR)
    if (overflow || now === undefined || now.width < least.width - 0.5 || now.height < least.height - 0.5) return null
    if (sends(after)) return null
    if ([...after.strips.keys()].some(key => !fitted.strips.has(key))) return null
    return after
  }

  const stood = backWhereItStood({ ...arrangement, shelf: arrangement.shelf.filter(each => each.key === coming.keys[0] || !coming.keys.includes(each.key)) }, coming.keys[0]!, true)
  // The window it stood among tabs with is still there: back among them
  const mates = (coming.was?.tabs ?? []).filter(key => !coming.keys.includes(key) && has(arrangement.root, key) && !fitted.queued.includes(key))
  if (mates.length > 0) {
    const mate = mates[0]!
    const at = coming.was!.tabs.indexOf(coming.keys[0]!)
    const among = stood !== null && windowOf(stood.root, coming.keys[0]!) === windowOf(stood.root, mate)
    const root = among ? tidy(join(stood.root, coming.keys[0]!, coming.keys.slice(1), undefined, coming.shown)) : join(arrangement.root, mate, coming.keys, at < 0 ? undefined : at, coming.shown)
    const next = placedBy(arrangement, root, coming, among ? stood.shelf : undefined)
    const own = windowOf(root, coming.shown)!
    const opened = { ...next, folded: next.folded.filter(key => !tabsOf(own).includes(key)) }
    const after = lay(opened, sizeOf, room, options).fitted
    const box = after.windows.get(own.key)
    // Its tabs may ask for more room than the window has now
    if (box !== undefined && !sends(after)) return { ok: true, arrangement: opened, landing: box, how: 'tabs' }
  }

  // A place is right only while, on each side where windows it stood beside are on screen, one of them is beside it again
  const again = (was: Was, now: Was['beside']) => SIDES.every(side => {
    const there = (was.beside[side] ?? []).filter(key => has(arrangement.root, key))
    return there.length === 0 || there.some(key => now[side]?.includes(windowOf(arrangement.root, key)!.key) === true)
  })
  if (stood !== null) {
    const whole = tidy(join(stood.root, coming.keys[0]!, coming.keys.slice(1), undefined, coming.shown))
    // One whose size nobody kept takes what its kind does
    const next = placedBy(arrangement, coming.was === undefined ? whole : sized(whole, coming, want, fitted), coming, stood.shelf)
    const after = judged(next)
    const box = after?.windows.get(coming.shown)
    const { was } = coming
    if (after != null && box !== undefined && (was === undefined || again(was, besideOf(after, coming.shown)))) {
      return { ok: true, arrangement: next, landing: box, how: 'same-spot' }
    }
  }

  let best: { score: number, arrangement: Arrangement, landing: Box } | null = null
  for (const place of places(arrangement.root, coming, want, fitted)) {
    const next = placedBy(arrangement, sized(place, coming, want, fitted), coming)
    const after = judged(next)
    const box = after?.windows.get(coming.shown)
    if (after == null || box === undefined) continue
    const beside = besideOf(after, coming.shown)
    const { was } = coming
    // Nothing changed around it: the same neighbours on every side, and the width or the height it had
    if (was !== undefined && sameSides(was.beside, beside) && (Math.abs(box.width - was.px.width) <= NEAR || Math.abs(box.height - was.px.height) <= NEAR)) {
      return { ok: true, arrangement: next, landing: box, how: 'same-spot' }
    }
    const a = centre(box)
    const b = centre(want)
    const score = WEIGHTS.centre * Math.hypot(a.x - b.x, a.y - b.y)
      + WEIGHTS.shape * (Math.abs(box.width - want.width) / room.width + Math.abs(box.height - want.height) / room.height)
      + WEIGHTS.taken * taken(fitted, after, room)
      - (was === undefined ? 0 : WEIGHTS.neighbour * neighbours(was, beside))
    // Ties go to the first in tree order
    if (best === null || score < best.score - 1e-9) best = { score, arrangement: next, landing: box }
  }
  if (best !== null) return { ok: true, arrangement: best.arrangement, landing: best.landing, how: 'placed' }

  // No place left: a tab of the nearest window that takes one
  const goal = centre(want)
  const near = [...fitted.windows, ...fitted.strips].filter(([key]) => key !== EDITOR)
    .sort(([, a], [, b]) => Math.hypot(centre(a).x - goal.x, centre(a).y - goal.y) - Math.hypot(centre(b).x - goal.x, centre(b).y - goal.y))
  for (const [key] of near.slice(0, MOST_JOINS)) {
    const root = join(arrangement.root, key, coming.keys, undefined, coming.shown)
    const next = placedBy(arrangement, root, coming)
    const own = windowOf(root, coming.shown)!
    const opened = { ...next, folded: next.folded.filter(each => !tabsOf(own).includes(each)) }
    const laid = lay(opened, sizeOf, room, options).fitted
    const box = laid.windows.get(own.key)
    if (box !== undefined && !sends(laid)) return { ok: true, arrangement: opened, landing: box, how: 'joined' }
  }
  return { ok: false }
}
