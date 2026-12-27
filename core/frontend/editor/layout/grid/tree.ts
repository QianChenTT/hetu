// Edits to the split tree: pure, each returns a new tree and leaves its argument alone. A split left with one child
// collapses into it and a split nested in a split of its own axis merges into it, so the tree stays the shortest one
import type { Arrangement, Axis, Key, Leaf, Node, Place, Split, Waiting } from './types.ts'
import { EDITOR } from './types.ts'

// An arrangement of this tree with nothing kept yet
export function arrangementOf(root: Node): Arrangement {
  return { version: 2, root, shelf: [], folded: [], recent: {}, byHand: [] }
}

// A window's views in the order of its tabs
export function tabsOf(leaf: Leaf): Key[] {
  return leaf.tabs ?? [leaf.key]
}

// The window holding these views, showing `shown`, else the first
export function windowFor(keys: readonly Key[], shown?: Key): Leaf {
  const key = shown !== undefined && keys.includes(shown) ? shown : keys[0] as Key
  return keys.length > 1 ? { kind: 'leaf', key, tabs: [...keys] } : { kind: 'leaf', key }
}

export function windowsOf(node: Node): Leaf[] {
  return node.kind === 'leaf' ? [node] : node.children.flatMap(windowsOf)
}

// How many splits deep the tree nests, 0 for one window alone
export const depthOf = (node: Node): number => (node.kind === 'leaf' ? 0 : 1 + Math.max(...node.children.map(depthOf)))

// Every view in the tree, the hidden tabs among them
export function leavesOf(node: Node): Key[] {
  return windowsOf(node).flatMap(tabsOf)
}

export function windowOf(node: Node, key: Key): Leaf | null {
  return windowsOf(node).find(leaf => tabsOf(leaf).includes(key)) ?? null
}

export function has(node: Node, key: Key): boolean {
  return windowOf(node, key) !== null
}

// A split with these children and their sizes. A child that holds the note has none
function split(axis: Axis, children: Node[], sizes: readonly (number | null)[] = []): Split {
  const own = children.map((child, i) => (has(child, EDITOR) ? null : sizes[i] ?? null))
  return own.some(each => each !== null) ? { kind: 'split', axis, children, sizes: own } : { kind: 'split', axis, children }
}

const sizeAt = (node: Split, i: number): number | null => node.sizes?.[i] ?? null

// Collapse one-child splits and merge a child split of the parent's axis into the parent, each keeping its own size
export function tidy(node: Node): Node {
  if (node.kind === 'leaf') return node.tabs !== undefined && node.tabs.length < 2 ? { kind: 'leaf', key: node.key } : node
  const children: Node[] = []
  const sizes: (number | null)[] = []
  node.children.forEach((raw, i) => {
    const child = tidy(raw)
    if (child.kind === 'split' && child.axis === node.axis) {
      child.children.forEach((grand, k) => { children.push(grand); sizes.push(sizeAt(child, k)) })
    } else {
      children.push(child)
      sizes.push(sizeAt(node, i))
    }
  })
  if (children.length === 1) return children[0]!
  return split(node.axis, children, sizes)
}

// The tree without the window holding this view, or null when nothing is left
export function removeWindow(node: Node, key: Key): Node | null {
  const drop = (n: Node): Node | null => {
    if (n.kind === 'leaf') return tabsOf(n).includes(key) ? null : n
    const children: Node[] = []
    const sizes: (number | null)[] = []
    n.children.forEach((child, i) => {
      const kept = drop(child)
      if (kept === null) return
      children.push(kept)
      sizes.push(sizeAt(n, i))
    })
    if (children.length === 0) return null
    if (children.length === 1) return children[0]!
    return split(n.axis, children, sizes)
  }
  const kept = drop(node)
  return kept === null ? null : tidy(kept)
}

// Every window changed by `change`
function mapped(node: Node, change: (leaf: Leaf) => Leaf): Node {
  return node.kind === 'leaf' ? change(node) : { ...node, children: node.children.map(child => mapped(child, change)) }
}

// The view a window shows once `key` leaves it: the tab to its right, else the one to its left
export function nextShown(leaf: Leaf, key: Key): Key {
  const tabs = tabsOf(leaf)
  if (leaf.key !== key) return leaf.key
  const at = tabs.indexOf(key)
  return tabs[at + 1] ?? tabs[at - 1] ?? key
}

// The tree without this view. A window with other views keeps its place, and its shown view unless that was the one leaving
export function without(node: Node, key: Key): Node | null {
  const own = windowOf(node, key)
  if (own === null) return tidy(node)
  if (tabsOf(own).length === 1) return removeWindow(node, key)
  return tidy(mapped(node, leaf => leaf === own ? windowFor(tabsOf(leaf).filter(each => each !== key), nextShown(leaf, key)) : leaf))
}

// The folded windows, named by their shown view, once `key` leaves its window of `node`
export function refolded(folded: Key[], node: Node, key: Key): Key[] {
  const own = windowOf(node, key)
  if (own === null || !folded.includes(own.key)) return folded
  if (tabsOf(own).length === 1) return folded.filter(each => each !== own.key)
  return folded.map(each => each === own.key ? nextShown(own, key) : each)
}

// Views that are in no window joined to the tabs of `target`'s window at `at`, else at the end. `show` is shown, else what was
export function join(node: Node, target: Key, keys: readonly Key[], at?: number, show?: Key): Node {
  return mapped(node, leaf => {
    if (!tabsOf(leaf).includes(target)) return leaf
    const tabs = [...tabsOf(leaf)]
    tabs.splice(Math.max(0, Math.min(at ?? tabs.length, tabs.length)), 0, ...keys)
    return windowFor(tabs, show ?? leaf.key)
  })
}

// The tree with this view the one its window shows
export function pickIn(node: Node, key: Key): Node {
  return mapped(node, leaf => leaf.tabs?.includes(key) ? { ...leaf, key } : leaf)
}

// The tab moved to stand before what stands at `at` now
export function reorder(node: Node, key: Key, at: number): Node {
  return mapped(node, leaf => {
    const tabs = tabsOf(leaf)
    const from = tabs.indexOf(key)
    if (from < 0) return leaf
    const rest = tabs.filter(each => each !== key)
    rest.splice(Math.max(0, Math.min(at > from ? at - 1 : at, rest.length)), 0, key)
    return windowFor(rest, leaf.key)
  })
}

// A view shown in its window, a folded window named by it from then on
export function pick(arrangement: Arrangement, key: Key): Arrangement {
  const own = windowOf(arrangement.root, key)
  if (own === null || own.key === key) return arrangement
  return { ...arrangement, root: pickIn(arrangement.root, key), folded: arrangement.folded.map(each => each === own.key ? key : each) }
}

// A window to put somewhere: a view by itself, or a window moved whole with its tabs
const fresh = (what: Key | Leaf): Leaf => typeof what === 'string' ? { kind: 'leaf', key: what } : what

// The split with a child put at `at`, beside the child at `near`. In a split with the note it comes unsized and takes its
// preferred size from the note, else it takes half of its neighbour's size when that has one
function inserted(node: Split, at: number, near: number, added: Node): Split {
  const children = [...node.children]
  children.splice(at, 0, added)
  const sizes = node.children.map((_, i) => sizeAt(node, i))
  const own = sizes[near]
  const half = !has(node, EDITOR) && own !== null && own !== undefined ? own / 2 : null
  if (half !== null) sizes[near] = half
  sizes.splice(at, 0, half)
  return split(node.axis, children, sizes)
}

// Put `what` beside the window holding `target` on the given side. In a split of the same axis it joins that split, else the
// target becomes a two-child split of the new axis in the target's slot
export function beside(node: Node, target: Key, what: Key | Leaf, axis: Axis, first: boolean): Node {
  const added = fresh(what)
  const holds = (n: Node) => n.kind === 'leaf' && tabsOf(n).includes(target)
  const walk = (n: Node): Node => {
    if (n.kind === 'leaf') {
      if (!holds(n)) return n
      return split(axis, first ? [added, n] : [n, added])
    }
    const at = n.children.findIndex(holds)
    if (at >= 0 && n.axis === axis) return inserted(n, first ? at : at + 1, at, added)
    return { ...n, children: n.children.map(walk) }
  }
  return tidy(walk(node))
}

// The split at a path of child indexes, if there is one
export function splitAt(node: Node, path: readonly number[]): Split | null {
  let at: Node = node
  for (const i of path) {
    if (at.kind !== 'split' || i >= at.children.length) return null
    at = at.children[i]
  }
  return at.kind === 'split' ? at : null
}

// The tree with the split at a path replaced
export function replacedAt(node: Node, path: readonly number[], by: Node): Node {
  if (path.length === 0) return by
  if (node.kind !== 'split') return node
  const [i, ...rest] = path
  return { ...node, children: node.children.map((child, k) => k === i ? replacedAt(child, rest, by) : child) }
}

// A string that is equal for two trees of the same shape, views and shown views, sizes left out
export function shape(node: Node): string {
  if (node.kind === 'leaf') return node.tabs === undefined ? node.key : `${node.key}[${node.tabs.join(' ')}]`
  return `${node.axis === 'row' ? 'R' : 'C'}(${node.children.map(shape).join(',')})`
}

// Stamp a view as shown now: one past the newest stamp
export function stamped(recent: Record<Key, number>, key: Key): Record<Key, number> {
  const newest = Math.max(0, ...Object.values(recent))
  return { ...recent, [key]: newest + 1 }
}

// The views placed by hand, these among them
export function withHand(arrangement: Arrangement, keys: readonly Key[]): Key[] {
  return keys.reduce((byHand, key) => byHand.includes(key) ? byHand : [...byHand, key], arrangement.byHand)
}

// The arrangement as views leave the tree for the shelf, any entry they had there replaced
function shelved(arrangement: Arrangement, root: Node, entries: readonly Waiting[], folded: Key[], by: Waiting['by']): Arrangement {
  const keys = entries.map(entry => entry.key)
  return {
    ...arrangement,
    root,
    shelf: [...arrangement.shelf.filter(w => !keys.includes(w.key)), ...entries],
    folded,
    byHand: by === 'hand' ? withHand(arrangement, keys) : arrangement.byHand,
  }
}

// Where a view stands: among the tabs of its window when that has others, else its window's place among its siblings
export function placeOf(node: Node, key: Key): Place | undefined {
  const own = windowOf(node, key)
  if (own === null) return undefined
  const tabs = tabsOf(own)
  if (tabs.length > 1) return { near: tabs.find(each => each !== key) as Key, edge: 'tab', at: tabs.indexOf(key) }
  return sidePlace(node, key)
}

// Where a window stands among its siblings: beside the one before it, else beside the one after it, which may be a split of
// several windows (named by its first window and how many splits up it stands). undefined for a window with none (the tree is
// that window alone)
export function sidePlace(node: Node, key: Key): Place | undefined {
  if (node.kind === 'leaf') return undefined
  const at = node.children.findIndex(child => has(child, key))
  if (at < 0) return undefined
  const child = node.children[at]
  if (child.kind !== 'leaf') return sidePlace(child, key)
  const row = node.axis === 'row'
  const named = (sibling: Node) => {
    // The note never leaves, so a part that holds it is named by it. One named by another window never held it
    const note = pathTo(sibling, EDITOR)
    if (note !== null) return note.length > 0 ? { near: EDITOR, up: note.length } : { near: EDITOR }
    let up = 0
    let first = sibling
    while (first.kind === 'split') { first = first.children[0]; up++ }
    return up > 0 ? { near: first.key, up } : { near: first.key }
  }
  const before = node.children[at - 1]
  const after = node.children[at + 1]
  if (before) return { ...named(before), edge: row ? 'right' : 'bottom' }
  if (after) return { ...named(after), edge: row ? 'left' : 'top' }
  return undefined
}

// The path of child indexes from the root to a leaf, or null
export function pathTo(node: Node, key: Key, path: number[] = []): number[] | null {
  if (node.kind === 'leaf') return tabsOf(node).includes(key) ? path : null
  for (let i = 0; i < node.children.length; i++) {
    const found = pathTo(node.children[i], key, [...path, i])
    if (found) return found
  }
  return null
}

// Put `key` beside the window `target`, or beside the split `up` levels above it, on the given side. up 0 is beside
export function besideUp(node: Node, target: Key, up: number, what: Key | Leaf, axis: Axis, first: boolean): Node {
  const path = pathTo(node, target)
  if (path === null) return node
  const anchor = path.slice(0, Math.max(0, path.length - up))
  if (anchor.length === path.length || anchor.length === 0 && up === 0) return beside(node, target, what, axis, first)
  const added = fresh(what)
  if (anchor.length === 0) return tidy(split(axis, first ? [added, node] : [node, added]))
  const parentPath = anchor.slice(0, -1)
  const index = anchor[anchor.length - 1] as number
  const parent = parentPath.length === 0 ? node : splitAt(node, parentPath)
  if (parent === null || parent.kind !== 'split') return node
  const inner = parent.children[index]!
  const next: Node = parent.axis === axis
    ? inserted(parent, first ? index : index + 1, index, added)
    : { ...parent, children: parent.children.map((child, k): Node => k === index ? split(axis, first ? [added, inner] : [inner, added]) : child) }
  return tidy(replacedAt(node, parentPath, next))
}

// Put `what` along a run of windows that stand side by side: the one at `near` and those after it that `joins` takes. Where the
// run is only some of a split's children they become a part of their own, so nothing beside them is spanned
export function besideRun(node: Node, near: Key, joins: (part: Node) => boolean, what: Key | Leaf, axis: Axis, first: boolean): Node {
  const path = pathTo(node, near)
  if (path === null) return node
  for (let up = 0; ; up++) {
    const at = path.slice(0, path.length - up)
    const parentPath = at.slice(0, -1)
    const parent = at.length === 0 ? null : splitAt(node, parentPath)
    if (parent === null || parent.axis === axis) return besideUp(node, near, up, what, axis, first)
    const { children } = parent
    const from = at[at.length - 1]!
    let to = from
    while (to < children.length - 1 && joins(children[to + 1]!)) to++
    if (from === 0 && to === children.length - 1) continue
    if (from === to) return besideUp(node, near, up, what, axis, first)
    const sizes = children.map((_, i) => sizeAt(parent, i))
    const run = split(parent.axis, children.slice(from, to + 1), sizes.slice(from, to + 1))
    const part = split(axis, first ? [fresh(what), run] : [run, fresh(what)])
    const next = split(parent.axis, [...children.slice(0, from), part, ...children.slice(to + 1)], [...sizes.slice(0, from), null, ...sizes.slice(to + 1)])
    return tidy(replacedAt(node, parentPath, next))
  }
}

// Put `what` along the smallest part that holds all these views, and along no more of it than the children that hold them and
// those between
export function besideSpan(node: Node, keys: readonly Key[], what: Key | Leaf, axis: Axis, first: boolean): Node {
  const paths = keys.map(key => pathTo(node, key)).filter(path => path !== null)
  const [lead] = paths
  if (lead === undefined) return node
  let depth = 0
  while (depth < lead.length && paths.every(path => path[depth] === lead[depth])) depth++
  const at = lead.slice(0, depth)
  const part = splitAt(node, at)
  if (part === null) return besideUp(node, keys[0]!, 0, what, axis, first)
  const held = paths.map(path => path[depth]!)
  const [from, to] = [Math.min(...held), Math.max(...held)]
  if (part.axis === axis) return tidy(replacedAt(node, at, inserted(part, first ? from : to + 1, first ? from : to, fresh(what))))
  // Along all of it, it joins what holds the part, where the others keep their sizes
  if (from === 0 && to === part.children.length - 1) return besideUp(node, keys.find(key => has(node, key))!, lead.length - depth, what, axis, first)
  const sizes = part.children.map((_, i) => sizeAt(part, i))
  const spanned = split(part.axis, part.children.slice(from, to + 1), sizes.slice(from, to + 1))
  const joined = split(axis, first ? [fresh(what), spanned] : [spanned, fresh(what)])
  const next = split(part.axis, [...part.children.slice(0, from), joined, ...part.children.slice(to + 1)], [...sizes.slice(0, from), null, ...sizes.slice(to + 1)])
  return tidy(replacedAt(node, at, next))
}

// Put `key` as a column at the tree's left or right edge, spanning the whole height. In a row split it joins that row, else
// the whole tree becomes the row's other child
export function besideRoot(node: Node, key: Key, first: boolean): Node {
  const added: Node = { kind: 'leaf', key }
  if (node.kind === 'split' && node.axis === 'row') {
    const sizes = node.children.map((_, i) => sizeAt(node, i))
    return split('row', first ? [added, ...node.children] : [...node.children, added], first ? [null, ...sizes] : [...sizes, null])
  }
  return split('row', first ? [added, node] : [node, added])
}

// Put a view on the shelf (the queue) by hand, remembering where it stood. The editor stays where it is, so the arrangement
// comes back unchanged
export function shelve(arrangement: Arrangement, key: Key, by: Waiting['by'] = 'hand'): Arrangement {
  if (key === EDITOR || !has(arrangement.root, key)) return arrangement
  const root = without(arrangement.root, key)
  if (!root) return arrangement
  const place = placeOf(arrangement.root, key)
  return shelved(arrangement, root, [place ? { key, by, place } : { key, by }], refolded(arrangement.folded, arrangement.root, key), by)
}

// A whole window put on the shelf: its first tab remembers the window's place, the others stand in that one's tabs
export function shelveWindow(arrangement: Arrangement, key: Key, by: Waiting['by'] = 'hand'): Arrangement {
  const own = windowOf(arrangement.root, key)
  if (own === null || own.key === EDITOR) return arrangement
  const root = removeWindow(arrangement.root, key)
  if (!root) return arrangement
  const tabs = tabsOf(own)
  const first = tabs[0] as Key
  const side = sidePlace(arrangement.root, key)
  const entries = tabs.map((each, at): Waiting => {
    const place: Place | undefined = at === 0 ? side : { near: first, edge: 'tab', at }
    return place ? { key: each, by, place } : { key: each, by }
  })
  return shelved(arrangement, root, entries, arrangement.folded.filter(each => each !== own.key), by)
}
