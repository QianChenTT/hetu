// A view brought back from the queue by best fit, since the screen has changed meanwhile: what is kept as it leaves, and the
// place it gets when it returns. Exactly where it was if nothing changed around it, back among the tabs it stood with, else the
// drop place that the real fit scores best, else a tab of the nearest window. No DOM, no saving
import type { Arrangement, Box, Edge, Fitted, Key, Node, Options, Size, Was } from './types.ts'
import { DIVIDER, EDITOR, EDITOR_SIZE } from './types.ts'
import { lay, type Room, type SizeOf } from './fit.ts'
import { besideUp, has, join, pathTo, replacedAt, splitAt, stamped, tabsOf, tidy, windowFor, windowOf, windowsOf } from './tree.ts'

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
  side: 'left' | 'right'
}

type Asked = { arrangement: Arrangement, fitted: Fitted, room: Room, sizeOf: SizeOf, options: Options }

// Where the window wants to be: the box it had, else its preferred size on the side it would start
function target({ keys, was, side }: Coming, { fitted, room, sizeOf }: Asked): Box {
  if (was !== undefined) return { x: was.box.x * room.width, y: was.box.y * room.height, width: was.box.width * room.width, height: was.box.height * room.height }
  const size: Size = sizeOf(keys[0] as Key)
  const width = Math.min(size.width?.preferred ?? 260, room.width)
  const note = fitted.windows.get(EDITOR)
  if (size.height !== undefined && note !== undefined) {
    const height = Math.min(size.height.preferred ?? 200, room.height)
    return { x: note.x, y: note.y + note.height - height, width: note.width, height }
  }
  return { x: side === 'left' ? 0 : room.width - width, y: 0, width, height: room.height }
}

const depth = (node: Node): number => (node.kind === 'leaf' ? 0 : 1 + Math.max(...node.children.map(depth)))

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

// Every tree a window can be put into: beside each window and each split above it, on each side, in tree order
function places(root: Node, coming: Coming): Node[] {
  const leaf = windowFor(coming.keys, coming.shown)
  const seen = new Set<string>()
  const found: Node[] = []
  for (const near of windowsOf(root)) {
    for (let up = 0; up <= depth(root); up++) {
      for (const edge of SIDES) {
        const next = tidy(besideUp(root, near.key, up, leaf, edge === 'left' || edge === 'right' ? 'row' : 'column', edge === 'left' || edge === 'top'))
        const shape = JSON.stringify(next)
        if (seen.has(shape)) continue
        seen.add(shape)
        found.push(next)
      }
    }
  }
  return found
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
function placedBy(arrangement: Arrangement, root: Node, coming: Coming): Arrangement {
  return {
    ...arrangement,
    root,
    shelf: arrangement.shelf.filter(each => !coming.keys.includes(each.key)),
    folded: arrangement.folded.filter(key => !coming.keys.includes(key)),
    recent: stamped(arrangement.recent, coming.shown),
  }
}

export function returnTo(coming: Coming, asked: Asked): Returned {
  const { arrangement, fitted, room, sizeOf, options } = asked
  const want = target(coming, asked)
  const centre = (box: Box) => ({ x: (box.x + box.width / 2) / room.width, y: (box.y + box.height / 2) / room.height })
  // The note keeps its least, or what it has when it is under that already
  const note = fitted.windows.get(EDITOR)
  const least = { width: Math.min(EDITOR_SIZE.width!.min!, note?.width ?? 0), height: Math.min(EDITOR_SIZE.height!.min!, note?.height ?? 0) }
  // A place is out when it folds or queues another window or takes the note under its least
  const judged = (next: Arrangement): Fitted | null => {
    const { fitted: after, overflow } = lay(next, sizeOf, room, options)
    const now = after.windows.get(EDITOR)
    if (overflow || now === undefined || now.width < least.width - 0.5 || now.height < least.height - 0.5) return null
    if (after.queued.some(key => !fitted.queued.includes(key) || coming.keys.includes(key))) return null
    if ([...after.strips.keys()].some(key => !fitted.strips.has(key))) return null
    return after
  }

  // The window it stood among tabs with is still there: back among them
  const mates = (coming.was?.tabs ?? []).filter(key => !coming.keys.includes(key) && has(arrangement.root, key) && !fitted.queued.includes(key))
  if (mates.length > 0) {
    const mate = mates[0]!
    const at = coming.was!.tabs.indexOf(coming.keys[0]!)
    const root = join(arrangement.root, mate, coming.keys, at < 0 ? undefined : at, coming.shown)
    const next = placedBy(arrangement, root, coming)
    const own = windowOf(root, coming.shown)!
    const opened = { ...next, folded: next.folded.filter(key => !tabsOf(own).includes(key)) }
    const box = lay(opened, sizeOf, room, options).fitted.windows.get(own.key)
    if (box !== undefined) return { ok: true, arrangement: opened, landing: box, how: 'tabs' }
  }

  let best: { score: number, arrangement: Arrangement, landing: Box } | null = null
  for (const place of places(arrangement.root, coming)) {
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
  for (const [key] of near) {
    const root = join(arrangement.root, key, coming.keys, undefined, coming.shown)
    const next = placedBy(arrangement, root, coming)
    const own = windowOf(root, coming.shown)!
    const opened = { ...next, folded: next.folded.filter(each => !tabsOf(own).includes(each)) }
    const laid = lay(opened, sizeOf, room, options).fitted
    const box = laid.windows.get(own.key)
    if (box !== undefined && !laid.queued.includes(own.key)) return { ok: true, arrangement: opened, landing: box, how: 'joined' }
  }
  return { ok: false }
}
