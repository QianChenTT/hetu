import { type Arrangement, type Box, type Divider, dragEnd, dragged, EDITOR, type Fitted, has, type Key, leavesOf, type Node } from '../grid/index.ts'
import { splitAt } from '../grid/tree.ts'
import { drawnNow } from './outcome.ts'
import type { Act, Stand } from './shapes.ts'
import { offsetOf } from './slide.ts'
import { list, inWords } from './words.ts'

// A divider in the person's hand and the step an arrow key gives it. While it is held nothing is kept: every move is worked out
// from where the drag began, so one called off leaves what stood, and one let go is a single act

export type Boxes = Pick<Fitted, 'windows' | 'strips'>

// The window or strip on each side of a divider, the one that shares most of its length where several do
export function sidesOf({ axis, box }: Divider, { windows, strips }: Boxes): { before: Key | null, after: Key | null } {
  const row = axis === 'row'
  const beside = (edge: (each: Box) => number, line: number): Key | null => {
    let best: { key: Key, shared: number } | null = null
    for (const [key, each] of [...windows, ...strips]) {
      if (Math.abs(edge(each) - line) > 1) continue
      const shared = row
        ? Math.min(box.y + box.height, each.y + each.height) - Math.max(box.y, each.y)
        : Math.min(box.x + box.width, each.x + each.width) - Math.max(box.x, each.x)
      if (shared > 0 && (best === null || shared > best.shared)) best = { key, shared }
    }
    return best?.key ?? null
  }
  return {
    before: beside(each => (row ? each.x + each.width : each.y + each.height), row ? box.x : box.y),
    after: beside(each => (row ? each.x : each.y), row ? box.x + box.width : box.y + box.height),
  }
}

export const dividerId = ({ path, index }: Divider): string => `${path.join('.')}:${index}`

// The divider by the views on its two sides, which stays its own as others come and go and take its number
export function dividerKey(root: Node, { path, index }: Divider): string {
  const { children = [] } = splitAt(root, path) ?? {}
  return JSON.stringify([index, index + 1].map(i => (children[i] === undefined ? [] : leavesOf(children[i]))))
}

export class Divide {
  readonly divider: Divider
  // The grid the drag is measured from
  readonly from: Stand
  // How far the divider was drawn from where that grid has it, as one taken while the windows moved
  private readonly offset: number
  private delta = 0
  arrangement: Arrangement
  // The windows held under their least, at these px
  pulled: ReadonlyMap<Key, number> = new Map()

  // stand is where the windows are or are going, shown what is drawn
  constructor(stand: Stand, shown: Fitted, divider: Divider) {
    this.divider = divider
    this.from = { ...stand, arrangement: drawnNow(stand) }
    this.offset = offsetOf(divider, shown, stand.fitted)
    this.arrangement = this.from.arrangement
    this.to(0)
  }

  // The divider delta px from where it was pressed
  to(delta: number): void {
    this.delta = delta + this.offset
    const now = dragged(this.from.arrangement, this.divider, this.delta, this.from.fitted, this.from.sizeOf)
    this.arrangement = now.arrangement
    this.pulled = now.pulled
  }

  // Let go: a window under its least folds or springs back. null where the drag leaves everything as it was drawn
  end(fit: (arrangement: Arrangement) => Fitted): Act | null {
    const { arrangement, fitted, sizeOf, views } = this.from
    const next = dragEnd(arrangement, this.divider, this.delta, fitted, sizeOf)
    const after = fit(next)
    if (drawnAlike(fitted, after)) return null
    const title = (view: Key) => inWords(arrangement, views, view)
    return dragAct(arrangement, next, title) ?? { arrangement: next, named: [], said: resizedSaid(arrangement.root, this.divider, fitted, after, title) }
  }
}

// One press of an arrow key, null where the divider can't move that way
export function stepAct(stand: Stand, divider: Divider, by: number): Arrangement | null {
  const from = drawnNow(stand)
  const next = dragEnd(from, divider, by, stand.fitted, stand.sizeOf)
  return JSON.stringify(next) === JSON.stringify(from) ? null : next
}

// Whether two layouts draw the same: every window and strip in the same box
export function drawnAlike(a: Fitted, b: Fitted): boolean {
  const boxes = ({ windows, strips, queued }: Fitted) => JSON.stringify([[...windows].sort(), [...strips].sort(), queued])
  return boxes(a) === boxes(b)
}

// A drag that folded, opened or threw views to the queue, null for one that only sized
function dragAct(from: Arrangement, to: Arrangement, title: (view: Key) => string): Act | null {
  const folded = to.folded.filter(view => !from.folded.includes(view))
  const opened = from.folded.filter(view => !to.folded.includes(view) && has(to.root, view))
  const queued = to.shelf.map(each => each.key).filter(view => !from.shelf.some(each => each.key === view))
  const names = (views: Key[]) => list(views.map(title))
  const act = { arrangement: to, named: [...folded, ...opened, ...queued] }
  if (queued.length > 0) return { ...act, said: `${names(queued)}: to the queue` }
  if (folded.length > 0) return { ...act, said: `${names(folded)} folded, a press opens it`, focus: opened[0] ?? folded[0] }
  return opened.length > 0 ? { ...act, said: `${names(opened)} opened`, focus: opened[0] } : null
}

// What a divider that only sized says: the windows it sized. The note and what stands with it in the divider's split are left
// out, as they take what the others leave
export function resizedSaid(root: Node, { path }: Divider, from: Fitted, to: Fitted, title: (view: Key) => string): string {
  const withNote = splitAt(root, path)?.children.find(child => has(child, EDITOR))
  const riding = new Set(withNote === undefined ? [EDITOR] : leavesOf(withNote))
  const sized = [...to.windows].filter(([key, box]) => {
    const was = from.windows.get(key)
    return !riding.has(key) && was !== undefined && (was.width !== box.width || was.height !== box.height)
  })
  return `${sized.length === 0 ? 'Windows' : list(sized.map(([key]) => title(key)))} resized`
}
