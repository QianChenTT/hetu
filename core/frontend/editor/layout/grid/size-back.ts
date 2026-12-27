// The size a window gets as it comes back where it stood, and what one that waits still keeps of its own as others come back
import type { Axis, Box, Fitted, Key, Node, Was } from './types.ts'
import { DIVIDER, EDITOR } from './types.ts'
import type { Room } from './fit.ts'
import { has, pathTo, replacedAt, splitAt, windowsOf } from './tree.ts'

const DIM = { row: 'width', column: 'height' } as const
const START = { row: 'x', column: 'y' } as const

// The px a part of the tree is drawn at along an axis, null for one that draws no window
function drawnAt(part: Node, axis: Axis, { windows }: Fitted): number | null {
  const boxes = windowsOf(part).map(leaf => windows.get(leaf.key)).filter((box): box is Box => box !== undefined)
  if (boxes.length === 0) return null
  const [from, along] = [START[axis], DIM[axis]]
  return Math.max(...boxes.map(box => box[from] + box[along])) - Math.min(...boxes.map(box => box[from]))
}

// The box of a window and its px, as what waits keeps them
export function measured(box: Box, room: Room): Pick<Was, 'box' | 'px'> {
  return {
    box: { x: box.x / room.width, y: box.y / room.height, width: box.width / room.width, height: box.height / room.height },
    px: { width: box.width, height: box.height },
  }
}

// The tree with a window just put back in it as large as it was, `before` how the others were drawn without it. Beside the note
// it takes its px and the note gives. In a split without the note it takes its share and the others all give, each by what it
// was drawn at, which is how they took the room as it left
export function sizedAgain(root: Node, key: Key, was: Was, before: Fitted, room: Room, draw: (root: Node) => Fitted): Node {
  const path = pathTo(root, key) ?? []
  const at = path.at(-1)
  if (at === undefined) return root
  const own = path.slice(0, -1)
  const parent = splitAt(root, own)!
  const dim = DIM[parent.axis]
  const share = was.box[dim] * room[dim]
  const sized = (change: (size: number | null, i: number) => number | null) =>
    replacedAt(root, own, { ...parent, sizes: parent.children.map((_, i) => change(parent.sizes?.[i] ?? null, i)) })
  // Px that are what its kind gets are nobody's choice, and written down they would hold the part they are in to the px of now
  const beside = has(parent, EDITOR)
  if (beside || !parent.sizes?.some(each => each !== null)) {
    const asItsKind = sized((size, i) => (i === at ? null : size))
    const px = drawnAt(parent.children[at]!, parent.axis, draw(asItsKind))
    if (px !== null && Math.abs(px - share) <= 1) return asItsKind
  }
  if (beside) return sized((size, i) => (i === at ? was.px[dim] : size))
  const drawn = parent.children.map((child, i) => (i === at ? null : drawnAt(child, parent.axis, before)))
  const all = drawn.reduce<number>((sum, each) => sum + (each ?? 0), 0)
  if (all === 0) return root
  const left = Math.max(0, all - share - DIVIDER)
  return sized((size, i) => (i === at ? share : drawn[i] === null ? size : drawn[i]! * left / all))
}
