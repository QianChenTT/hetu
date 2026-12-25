// The arrangement the window's storage holds, read back: the grid's own (version 2), or the four columns' read once into a
// tree. Storage is read as untrusted. The tree is taken whole or not at all, everything beside it part by part, so a broken
// part costs only itself and the math never gets a tree it can't hold. What is past a limit waits on the shelf before
// anything lays the tree out
import * as z from 'zod'
import { MAX_ARRANGED, viewKey } from '../../settings.ts'
import { type Arrangement, EDITOR, editorWith, type KeptSizes, type Key, type Leaf, leavesOf, type Node, type Place, rankOrder, shelveForRoom, tabsOf, tidy, type Waiting, windowsOf } from '../grid/index.ts'
import { BOTTOM_DEFAULT, type Column, readColumns, SIDE_DEFAULT } from '../stored-columns.ts'

// Windows the tree read back holds at most, the note's among them. The fit tries every window against every other, so a
// tree of hundreds would hold the page for seconds each time it is drawn
export const MAX_WINDOWS = 64
// Views a stored tree may name. Past it the tree is broken, which bounds what reading a hostile one costs
export const MAX_READ_VIEWS = 4 * MAX_ARRANGED
// How many splits deep a stored tree may nest
export const MAX_SPLIT_DEPTH = 32
// The most a stored size may be, px
export const MAX_PX = 1_000_000
// The newest stamp read back. One near the largest safe integer would leave no room for the next, so every later use would tie
export const MAX_STAMP = 1_000_000_000_000

const key = z.union([z.literal(EDITOR), viewKey])
const px = z.number().min(0).max(MAX_PX)

const windowShape = z.object({ kind: z.literal('leaf'), key, tabs: z.array(viewKey).min(2).max(MAX_READ_VIEWS).optional() })
  .refine(leaf => leaf.tabs === undefined || leaf.tabs.includes(leaf.key), 'the shown view among the tabs')
const splitShape = z.object({
  kind: z.literal('split'),
  axis: z.enum(['row', 'column']),
  // Read one by one by readNode, which counts how deep it is
  children: z.array(z.unknown()).min(2).max(MAX_READ_VIEWS + 1),
  sizes: z.unknown().optional(),
})

// A window's place or size in shares of the room. In a room narrower than every least width a window stands past it, so the
// bound is only there to keep the number sane
const share = z.number().min(0).max(MAX_PX)
const side = z.array(key).max(MAX_ARRANGED).optional()
const place = z.object({
  near: key,
  edge: z.enum(['left', 'right', 'top', 'bottom', 'tab']),
  up: z.int().min(0).max(MAX_SPLIT_DEPTH).optional(),
  at: z.int().min(0).max(MAX_ARRANGED).optional(),
}).refine(at => at.edge !== 'tab' || at.near !== EDITOR, 'the editor has no tabs')
const was = z.object({
  box: z.object({ x: share, y: share, width: share, height: share }),
  px: z.object({ width: px, height: px }),
  beside: z.object({ left: side, right: side, top: side, bottom: side }),
  tabs: z.array(viewKey).min(1).max(MAX_ARRANGED),
  shown: viewKey,
})
const waiting = z.object({ key: viewKey, by: z.enum(['hand', 'room']), place: z.unknown().optional(), was: z.unknown().optional() })
const room = z.object({ width: px, height: px })
const stamp = z.int().min(0).max(MAX_STAMP)

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

function read<T>(shape: z.ZodType<T>, value: unknown): T | undefined {
  const parsed = shape.safeParse(value)
  return parsed.success ? parsed.data : undefined
}

// The entries that read among the last MAX_ARRANGED of a list, the others left out
function listOf<T>(shape: z.ZodType<T>, value: unknown): T[] {
  if (!Array.isArray(value)) return []
  return value.slice(-MAX_ARRANGED).flatMap(each => read(shape, each) ?? [])
}

// Names with no stamp past MAX_ARRANGED: those of views in the tree are kept first, then the last stored, in stored order
function namesOf(value: unknown, inTree: ReadonlySet<Key>): Key[] {
  if (!Array.isArray(value)) return []
  const standing = new Set(value.filter((each): each is Key => each !== EDITOR && inTree.has(each as Key)).slice(-MAX_ARRANGED))
  const others = [...new Set(listOf(viewKey, value))].filter(each => !inTree.has(each))
  const room = MAX_ARRANGED - standing.size
  const kept = new Set([...standing, ...(room > 0 ? others.slice(-room) : [])])
  return [...new Set(value.filter((each): each is Key => kept.has(each as Key)))]
}

// The entries whose name and value both read, the others left out. A name such as __proto__ or constructor is no view's
function recordOf<T>(name: z.ZodType<string>, entries: readonly [string, unknown][], entry: (value: unknown) => T | undefined): Record<string, T> {
  return Object.fromEntries(entries.flatMap(([each, held]): [string, T][] => {
    const kept = entry(held)
    return kept === undefined || !name.safeParse(each).success ? [] : [[each, kept]]
  }))
}

// The last MAX_ARRANGED entries of a map, in stored order
const lastOf = (value: unknown): [string, unknown][] => (isObject(value) ? Object.entries(value).slice(-MAX_ARRANGED) : [])

// When each view was used, past MAX_ARRANGED the latest used
function readRecent(value: unknown): Record<Key, number> {
  let entries = isObject(value) ? Object.entries(value) : []
  if (entries.length > MAX_ARRANGED) {
    entries = entries.filter((each): each is [string, number] => stamp.safeParse(each[1]).success)
      .sort(([, a], [, b]) => (b as number) - (a as number))
      .slice(0, MAX_ARRANGED)
  }
  return recordOf(key, entries, each => read(stamp, each))
}

// A tree, or null when any part of it is broken, a view is in it twice, it nests past MAX_SPLIT_DEPTH or names more than
// MAX_READ_VIEWS views. It stops at the first of these, so a value that nests without end or repeats one part many times over
// costs little. seen gathers the views read, the editor among them
function readNode(value: unknown, depth: number, seen: Set<Key>): Node | null {
  const leaf = read(windowShape, value)
  if (leaf !== undefined) {
    for (const each of tabsOf(leaf)) {
      if (seen.has(each)) return null
      seen.add(each)
    }
    if (seen.size > MAX_READ_VIEWS + 1) return null
    return leaf
  }
  const split = depth < MAX_SPLIT_DEPTH ? read(splitShape, value) : undefined
  if (split === undefined) return null
  const children: Node[] = []
  for (const each of split.children) {
    const child = readNode(each, depth + 1, seen)
    if (child === null) return null
    children.push(child)
  }
  const { kind, axis, sizes } = split
  // Sizes of another count say nothing of which child each belongs to. One that is no size leaves its child unsized
  if (!Array.isArray(sizes) || sizes.length !== children.length) return { kind, axis, children }
  return { kind, axis, children, sizes: sizes.map(each => read(px, each) ?? null) }
}

function readHeld(value: unknown): KeptSizes | undefined {
  if (!isObject(value)) return undefined
  const drawnIn = read(room, value.room)
  if (drawnIn === undefined) return undefined
  return {
    room: drawnIn,
    px: recordOf(viewKey, lastOf(value.px), each => {
      if (!isObject(each)) return undefined
      const [width, height] = [read(px, each.width), read(px, each.height)]
      return { ...(width === undefined ? {} : { width }), ...(height === undefined ? {} : { height }) }
    }),
  }
}

// The shelf's entries, one a view and none for a view the tree holds. Where a view stood and what its window was are each read
// on their own: without them it still waits and comes back where a view of its kind arrives
function readShelf(value: unknown, inTree: ReadonlySet<Key>): Waiting[] {
  const taken = new Set(inTree)
  return listOf(waiting, value).flatMap(entry => {
    if (taken.has(entry.key)) return []
    taken.add(entry.key)
    const [stood, kept] = [read(place, entry.place), read(was, entry.was)]
    return [{ key: entry.key, by: entry.by, ...(stood === undefined ? {} : { place: stood }), ...(kept === undefined ? {} : { was: kept }) }]
  })
}

// The tree without these views, in one pass, gathering what each window that shows another view now showed before
function without(node: Node, gone: ReadonlySet<Key>, renamed: Map<Key, Key>): Node | null {
  if (node.kind === 'leaf') {
    const rest = tabsOf(node).filter(each => !gone.has(each))
    if (rest.length === 0) return null
    const shown = rest.includes(node.key) ? node.key : rest[0]!
    renamed.set(node.key, shown)
    return rest.length === 1 ? { kind: 'leaf', key: shown } : { kind: 'leaf', key: shown, tabs: rest }
  }
  const children: Node[] = []
  const sizes: (number | null)[] = []
  node.children.forEach((child, at) => {
    const kept = without(child, gone, renamed)
    if (kept === null) return
    children.push(kept)
    sizes.push(node.sizes?.[at] ?? null)
  })
  return children.length === 0 ? null : { ...node, children, ...(node.sizes === undefined ? {} : { sizes }) }
}

// The views put on the shelf for room, the first named first. The shelf keeps MAX_ARRANGED, so those before the last that
// many are taken out all at once: moving each would cost the square of their number to no end
function waitFor(arrangement: Arrangement, views: readonly Key[]): Arrangement {
  const moved = views.slice(-MAX_ARRANGED)
  if (moved.length === views.length) return shelveForRoom(arrangement, moved)
  const renamed = new Map<Key, Key>()
  // The note's window always stays, so a tree is left
  const root = tidy(without(arrangement.root, new Set(views.slice(0, -MAX_ARRANGED)), renamed)!)
  const folded = arrangement.folded.flatMap(each => renamed.get(each) ?? [])
  return shelveForRoom({ ...arrangement, root, folded }, moved)
}

// The windows past MAX_WINDOWS, then the views past MAX_ARRANGED, put on the shelf for room, the least recently used first
// and never the note. Past MAX_ARRANGED entries the shelf loses its oldest
function withinLimits(arrangement: Arrangement): Arrangement {
  let next = arrangement
  const windows = windowsOf(next.root)
  if (windows.length > MAX_WINDOWS) {
    const rank = rankOrder(next, () => ({}))
    const past = windows.filter(leaf => leaf.key !== EDITOR).sort((a, b) => rank(a.key, b.key)).slice(0, windows.length - MAX_WINDOWS)
    next = waitFor(next, past.flatMap(tabsOf))
  }
  const views = leavesOf(next.root).filter(each => each !== EDITOR)
  if (views.length > MAX_ARRANGED) {
    const used = (view: Key) => next.recent[view] ?? 0
    next = waitFor(next, views.sort((a, b) => used(a) - used(b)).slice(0, views.length - MAX_ARRANGED))
  }
  if (next === arrangement) return arrangement
  return { ...next, shelf: next.shelf.slice(-MAX_ARRANGED) }
}

// A stored arrangement of version 2, or null for another version and for a tree that is broken or lacks the editor
export function readArrangement(value: unknown): Arrangement | null {
  if (!isObject(value) || value.version !== 2) return null
  const seen = new Set<Key>()
  const root = readNode(value.root, 0, seen)
  if (root === null || !seen.has(EDITOR)) return null
  const held = readHeld(value.held)
  return withinLimits({
    version: 2,
    ...(held === undefined ? {} : { held }),
    // The note's part never keeps a size, whatever was stored
    root: tidy(root),
    shelf: readShelf(value.shelf, seen),
    folded: namesOf(value.folded, seen),
    recent: readRecent(value.recent),
    // The editor is in byHand once moved and is left out: byHand only ranks which window waits first and the note's never does
    byHand: namesOf(value.byHand, seen),
  })
}

// The columns' arrangement as a tree, read as the columns themselves read it. Each side is one window beside the note, its views
// the tabs they were and the one it showed shown. The bottom panel's views and those that shared main with the note are one
// window under it, folded when the panel was. A width or height other than the one a column starts at is kept as the window's px.
// A hidden view waits on the shelf by hand, to return among the tabs of its column's window. With no view of that column shown,
// the first hidden one returns to its side of the note and the later ones among its tabs. null when no view was placed or hidden
export function fromColumns(value: unknown): Arrangement | null {
  const columns = readColumns(value)
  const hidden = new Set(columns.hidden)
  // Views of one order keep the order they were stored in
  const inColumn = (column: Column): Key[] => Object.entries(columns.places)
    .filter(([each, at]) => at.column === column && !hidden.has(each))
    .sort(([, a], [, b]) => a.order - b.order)
    .map(([each]) => each)
  const windowOf = (keys: Key[], shown: string | null): Leaf | null => {
    const [first] = keys
    if (first === undefined) return null
    const shows = shown !== null && keys.includes(shown) ? shown : first
    return keys.length === 1 ? { kind: 'leaf', key: shows } : { kind: 'leaf', key: shows, tabs: keys }
  }
  const sized = (size: number, start: number): number | null => (size === start ? null : size)

  const { active, bottom, widths } = columns
  const [panel, main] = [inColumn('bottom'), inColumn('main')]
  const mainShown = active.main !== null && main.includes(active.main) ? active.main : null
  const under = windowOf([...panel, ...main], mainShown ?? active.bottom)
  const left = windowOf(inColumn('left'), active.left)
  const right = windowOf(inColumn('right'), active.right)
  if (left === null && right === null && under === null && hidden.size === 0) return null

  const note: Node = { kind: 'leaf', key: EDITOR }
  const middle: Node = under === null ? note : { kind: 'split', axis: 'column', children: [note, under], sizes: [null, sized(bottom.height, BOTTOM_DEFAULT)] }
  const children: Node[] = [middle]
  const sizes: (number | null)[] = [null]
  if (left !== null) { children.unshift(left); sizes.unshift(sized(widths.left, SIDE_DEFAULT)) }
  if (right !== null) { children.push(right); sizes.push(sized(widths.right, SIDE_DEFAULT)) }

  const homes: Record<Column, Leaf | null> = { left, right, main: under, bottom: under }
  // A side stands beside the note and whatever is under it, also what comes back under it first: one split up from the note
  const beside: Record<Column, Place> = {
    left: { near: EDITOR, edge: 'left', up: 1 },
    right: { near: EDITOR, edge: 'right', up: 1 },
    main: { near: EDITOR, edge: 'bottom' },
    bottom: { near: EDITOR, edge: 'bottom' },
  }
  // The first hidden view of a place with no window, which the later ones of that place stand among the tabs of. The bottom
  // panel and main are one place, the window under the note
  const firsts = new Map<Column, Key>()
  const shelf = [...hidden].map((each): Waiting => {
    const column = columns.places[each]?.column
    if (column === undefined) return { key: each, by: 'hand' }
    const stands = column === 'main' ? 'bottom' : column
    const near = homes[column]?.key ?? firsts.get(stands)
    if (near !== undefined) return { key: each, by: 'hand', place: { near, edge: 'tab' } }
    firsts.set(stands, each)
    return { key: each, by: 'hand', place: beside[column] }
  })
  return {
    version: 2,
    root: tidy(children.length === 1 ? middle : { kind: 'split', axis: 'row', children, sizes }),
    shelf,
    folded: under !== null && panel.length > 0 && !bottom.open && mainShown === null ? [under.key] : [],
    recent: recordOf(viewKey, Object.entries(columns.recent), each => read(stamp, each)),
    byHand: Object.entries(columns.places).filter(([, at]) => at.byHand).map(([each]) => each),
  }
}

// from says what storage held. With none (nothing, a broken tree or another version, a newer hetu's among them) the arrangement
// is the editor alone, the start layout takes its place, and nothing may be written until the person changes something: until
// then what storage holds stays as it is
export type Opened = { arrangement: Arrangement, from: 'grid' | 'columns' | 'none' }

export function openArrangement(saved: unknown): Opened {
  const grid = readArrangement(saved)
  if (grid !== null) return { arrangement: grid, from: 'grid' }
  // The columns never wrote a version, so a value with one is never theirs
  const columns = isObject(saved) && Object.hasOwn(saved, 'places') && !Object.hasOwn(saved, 'version') ? fromColumns(saved) : null
  if (columns !== null) return { arrangement: columns, from: 'columns' }
  return { arrangement: editorWith(), from: 'none' }
}
