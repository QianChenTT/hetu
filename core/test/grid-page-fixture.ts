import { type Arrangement, EDITOR, type Key, type Node, sideOr, type Size } from '../frontend/editor/layout/grid/index.ts'
import { GridPage } from '../frontend/editor/layout/grid-page/controller.ts'
import type { ViewInfo } from '../frontend/editor/layout/grid-page/shapes.ts'
import type { Clock } from '../frontend/editor/layout/grid-page/slide.ts'
import { piecesOf } from '../frontend/editor/layout/grid-page/words.ts'

// The grid's page with no DOM: a word measured as 7.2 px a character, and every arrangement it writes kept

export const FILES = 'file-explorer/files'
export const SEARCH = 'search/search'
export const LINKS = 'links/links'
export const FOOT = 'footnotes/footnotes'
export const HISTORY = 'note-history/history'

export const leaf = (key: Key): Node => ({ kind: 'leaf', key })
export const tabbed = (key: Key, ...tabs: Key[]): Node => ({ kind: 'leaf', key, tabs })
export const row = (...children: Node[]): Node => ({ kind: 'split', axis: 'row', children })
export const column = (...children: Node[]): Node => ({ kind: 'split', axis: 'column', children })
export const NOTE = leaf(EDITOR)
export const stored = (root: Node, more: Partial<Arrangement> = {}): Arrangement => ({ version: 2, root, shelf: [], folded: [], recent: {}, byHand: [], ...more })

const SHAPES: Record<Key, { size: Size, side?: ViewInfo['side'] }> = {
  [FILES]: { size: { width: { min: 160, preferred: 260, max: 400 } } },
  [SEARCH]: { size: { width: { min: 160, preferred: 280, max: 420 } } },
  [LINKS]: { size: { width: { min: 200, preferred: 280, max: 400 } }, side: 'right' },
  [FOOT]: { size: { height: { min: 120, preferred: 200 } } },
  [HISTORY]: { size: { width: { min: 200, preferred: 300 } }, side: 'right' },
}

// What the bar or a drop says, as it is read on screen
export const plain = (sentence: string) => piecesOf(sentence).map(({ text }) => text).join('')

let instances = 0
export function view(key: Key, more: Partial<ViewInfo> = {}): ViewInfo {
  const [owner, name] = key.split('/') as [string, string]
  const { size, side } = SHAPES[key] ?? { size: {} }
  return { key, instance: `v${++instances}`, owner, title: name, name, down: false, priority: null, side: sideOr(side, size), size, opens: false, ...more }
}

export const WIDE = { width: 1280, height: 776 }
// A clock that stands until it is told to go on
export function clockOf(reduced = false) {
  let now = 0
  const due: (() => void)[] = []
  const clock: Clock = { now: () => now, frame: run => void due.push(run), step: draw => draw(), reduced: () => reduced }
  return {
    clock,
    after: (ms: number) => {
      now += ms
      for (const run of due.splice(0)) run()
    },
  }
}

export function pageOf(saved: unknown, views: readonly ViewInfo[], room = WIDE, clock?: Clock) {
  const writes: Arrangement[] = []
  const kept: Key[] = []
  // Whether focus stands on the Undo button
  const focus = { undo: false }
  const grid = new GridPage({ save: each => writes.push(JSON.parse(JSON.stringify(each)) as Arrangement), kept: () => kept, measure: words => words.length * 7.2, undoHeld: () => focus.undo, ...(clock === undefined ? {} : { clock }) })
  let now = room
  let shown = views
  const tell = () => grid.sync(shown, ['n1'], now)
  tell()
  grid.load(saved)
  return {
    grid, writes, kept, focus,
    run: (next: readonly ViewInfo[]) => { shown = next; tell() },
    resize: (width: number, height = now.height) => { now = { width, height }; tell() },
    root: () => grid.snapshot().arrangement.root,
    windows: () => [...grid.snapshot().fitted.windows.keys()].sort(),
    // The divider by the split it is in and the child before it
    divider: (index = 0, path: number[] = []) => grid.snapshot().fitted.dividers.find(each => each.index === index && each.path.join() === path.join())!,
    size: (key: Key) => grid.snapshot().fitted.windows.get(key) ?? grid.snapshot().fitted.strips.get(key),
    box: (key: Key) => grid.snapshot().fitted.windows.get(key),
    waits: () => grid.snapshot().waiting.map(each => [each.key, each.by]),
  }
}
