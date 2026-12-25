// The views, declared sizes and tree builders the grid's tests share
import type { Arrangement, Box, Key, Node, Size } from './types.ts'
import { EDITOR, EDITOR_SIZE } from './types.ts'

export const SIZES: Record<Key, Size> = {
  files: { width: { min: 160, preferred: 260, max: 400 } },
  search: { width: { min: 160, preferred: 280, max: 420 } },
  links: { width: { min: 200, preferred: 280, max: 400 } },
  footnotes: { width: { min: 160 }, height: { min: 120, preferred: 200 } },
  images: { width: { min: 160 }, height: { min: 120 } },
  history: { width: { min: 200, preferred: 300 } },
}

export const sizeOf = (key: Key): Size => key === EDITOR ? EDITOR_SIZE : SIZES[key] ?? {}

export const leaf = (key: Key): Node => ({ kind: 'leaf', key })
export const row = (...children: Node[]): Node => ({ kind: 'split', axis: 'row', children })
export const column = (...children: Node[]): Node => ({ kind: 'split', axis: 'column', children })
export const withRoot = (root: Node, extra: Partial<Arrangement> = {}): Arrangement =>
  ({ version: 2, root, shelf: [], folded: [], recent: {}, byHand: [], ...extra })

export const boxes = (windows: Map<Key, Box>) => Object.fromEntries([...windows].map(([k, b]) => [k, [b.x, b.y, b.width, b.height]]))

