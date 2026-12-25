// Random trees, stored sizes, folds and drags against what a drag may never do
import { describe, expect, it } from 'vitest'
import { dragged, EDITOR, fit, fold, dragEnd, tidy, unfold, windowsOf } from './index.ts'
import type { Arrangement, Axis, Box, Divider, Fitted, Key, Node, Size } from './index.ts'
import { shape, splitAt } from './tree.ts'
import { containsEditor, type Live, liveOf, spanOf, wantOf } from './spans.ts'
import { lay } from './fit.ts'
import { withRoot } from './fixture.ts'

const sizeOf = (key: Key): Size => key === EDITOR ? { width: { min: 480, preferred: 760 }, height: { min: 384 } }
  : { width: { min: 160, preferred: 260, max: 400 }, height: { min: 120, preferred: 200, max: 400 } }

function random(seed: number) {
  let s = seed
  return (n: number): number => {
    s = (s * 1103515245 + 12345) % 2147483648
    return Math.floor(s / 2147483648 * n)
  }
}

// A size a person gave is never under what the part needs, so a stored one is raised to that
function atLeast(node: Node): Node {
  if (node.kind === 'leaf') return node
  const children = node.children.map(atLeast)
  const sizes = node.sizes?.map((px, i) => {
    const live = liveOf(children[i]!, new Set(), new Set())!
    return px === null ? null : Math.max(px, spanOf(live, node.axis, sizeOf, { width: 3200, height: 2400 }, node.axis).min)
  })
  return { ...node, children, ...(sizes === undefined ? {} : { sizes }) }
}

function arrangement(rand: (n: number) => number): Arrangement {
  let name = 0
  const build = (axis: Axis, depth: number, note: boolean): Node => {
    if (depth === 0 || (depth < 3 && rand(3) === 0)) return { kind: 'leaf', key: note ? EDITOR : `w${name++}` }
    const count = 2 + rand(3)
    const at = note ? rand(count) : -1
    const children = Array.from({ length: count }, (_, i) => build(axis === 'row' ? 'column' : 'row', depth - 1, i === at))
    const sizes = children.map((_, i) => (i === at || rand(2) === 0 ? null : 130 + rand(300)))
    return { kind: 'split', axis, children, sizes }
  }
  const root = atLeast(tidy(build(rand(2) === 0 ? 'row' : 'column', 3, true)))
  const folded = windowsOf(root).map(leaf => leaf.key).filter(key => key !== EDITOR && rand(8) === 0)
  return withRoot(root, { folded })
}

const all = (f: Fitted) => new Map<Key, Box>([...f.windows, ...f.strips])
const storedAt = (root: Node, key: Key): number | null => {
  let found: number | null = null
  const walk = (node: Node) => {
    if (node.kind === 'leaf') return
    node.children.forEach((child, i) => {
      if (child.kind === 'leaf' && child.key === key) found = node.sizes?.[i] ?? null
      walk(child)
    })
  }
  walk(root)
  return found
}
const keysIn = (node: Node): Key[] => windowsOf(node).map(leaf => leaf.key)

// The windows a drag of this divider may never resize along its axis: those outside its split, and in a split with the note
// those past the note and past the far side of the window it belongs to
function frozen(a: Arrangement, divider: Divider): Key[] {
  const split = splitAt(a.root, divider.path)!
  const inside = keysIn(split)
  const outside = keysIn(a.root).filter(key => !inside.includes(key))
  const note = split.children.findIndex(child => keysIn(child).includes(EDITOR))
  if (note < 0) return outside
  const held = split.children.map((child, i) => ({ child, i }))
  const past = note > divider.index ? held.filter(each => each.i < divider.index || each.i > note) : held.filter(each => each.i > divider.index + 1 || each.i < note)
  return [...outside, ...past.flatMap(each => keysIn(each.child))]
}

// Whether some split with the note has less room than its children want, so that what is drawn is squeezed
function squeezes(a: Arrangement, f: Fitted, room: { width: number, height: number }): boolean {
  const walk = (live: Live): boolean => {
    if (live.kind === 'leaf') return false
    if (containsEditor(live)) {
      const want = live.kids.reduce((sum, kid, i) => sum + wantOf(kid, live.axis, live.sizes[i]!, sizeOf, room), 9 * (live.kids.length - 1))
      const row = live.axis === 'row'
      const boxes = keysIn(toNode(live)).map(key => all(f).get(key)!)
      const lo = Math.min(...boxes.map(box => (row ? box.x : box.y)))
      const hi = Math.max(...boxes.map(box => (row ? box.x + box.width : box.y + box.height)))
      if (want > hi - lo + 0.5) return true
    }
    return live.kids.some(walk)
  }
  return walk(liveOf(a.root, new Set(f.queued), new Set(a.folded))!)
}
const toNode = (live: Live): Node => (live.kind === 'leaf' ? { kind: 'leaf', key: live.key } : { kind: 'split', axis: live.axis, children: live.kids.map(toNode) })

const ROOMS = [{ width: 7000, height: 6000 }, { width: 3200, height: 2400 }, { width: 2000, height: 1600 }, { width: 1400, height: 1100 }]

describe('random drags', () => {
  it('fill the room, move only what they may, keep the order, come back and store nothing for a fold', () => {
    const rand = random(7)
    let drags = 0
    for (let tree = 0; tree < 1500; tree++) {
      const a = arrangement(rand)
      const room = ROOMS[rand(ROOMS.length)]!
      const before = fit(a, sizeOf, room)
      // A tree of stacks can need more than the room with no one window whose leaving would help, which the queue lets be
      if (before.queued.length > 0 || before.dividers.length === 0 || lay(a, sizeOf, room).overflow) continue
      const boxes = all(before)
      for (let go = 0; go < 6; go++) {
        const divider = before.dividers[rand(before.dividers.length)]!
        const delta = rand(2401) - 1200
        const live = dragged(a, divider, delta, before, sizeOf)
        const done = dragEnd(a, divider, delta, before, sizeOf)
        drags++
        expect(dragged(a, divider, 0, before, sizeOf).arrangement).toBe(a)
        for (const [next, pulled] of [[live.arrangement, live.pulled], [done, new Map()]] as const) {
          // A strip squished into the queue changes the tree, which its own tests hold
          if (next.shelf.length > 0) continue
          const after = fit(next, sizeOf, room, { pulled })
          const where = `tree ${tree} ${shape(a.root)} ${JSON.stringify(a.root)} folded ${a.folded} divider ${divider.path}:${divider.index} delta ${delta} pulled ${[...pulled]}`
          expect(shape(next.root), where).toBe(shape(a.root))
          expect(after.queued, where).toEqual([])
          const drawn = all(after)
          const area = [...drawn.values(), ...after.dividers.map(d => d.box)].reduce((sum, box) => sum + box.width * box.height, 0)
          expect(area, where).toBe(room.width * room.height)
          const axis = divider.axis === 'row' ? 'width' : 'height'
          // In a room too small for every size, folding, opening or holding a window under its least changes what the others can give, so the squeeze
          // falls differently: the drawing is squeezed, the stored sizes never
          const squeezed = squeezes(a, before, room)
          if (!(squeezed && (pulled.size > 0 || String(next.folded) !== String(a.folded)))) for (const key of frozen(a, divider)) expect(drawn.get(key)![axis], `${key} ${where}`).toBe(boxes.get(key)![axis])
          const note = drawn.get(EDITOR)!
          expect(note[axis], where).toBeGreaterThanOrEqual(Math.min(boxes.get(EDITOR)![axis], axis === 'width' ? 480 : 384))
          for (const key of next.folded) if (!a.folded.includes(key)) expect(storedAt(next.root, key), `${key} ${where}`).toBe(storedAt(a.root, key))
          for (const key of next.folded) expect(unfold(next, key).root, where).toBe(next.root)
        }
      }
      for (const key of keysIn(a.root)) expect(fold(a, key).root).toBe(a.root)
    }
    expect(drags).toBeGreaterThan(1000)
  })
})
