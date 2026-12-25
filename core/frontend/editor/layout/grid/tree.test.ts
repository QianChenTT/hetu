import { describe, expect, it } from 'vitest'
import { EDITOR, fit } from './index.ts'
import { beside, tidy, without } from './tree.ts'
import { column, leaf, row, sizeOf, withRoot } from './fixture.ts'

describe('tree edits', () => {
  it('removing a leaf collapses a split left with one child into its parent', () => {
    expect(without(row(leaf('files'), column(leaf(EDITOR), leaf('search'))), 'search')).toEqual(row(leaf('files'), leaf(EDITOR)))
  })
  it('removing the last leaf leaves nothing', () => {
    expect(without(leaf('files'), 'files')).toBeNull()
  })
  it('a split inside a split of its own axis merges into it each child keeping its own size', () => {
    const inner = { kind: 'split' as const, axis: 'row' as const, children: [leaf('a'), leaf('b')], sizes: [120, null] }
    const merged = tidy({ kind: 'split', axis: 'row', children: [inner, leaf('c')], sizes: [500, 210] })
    expect(merged).toEqual({ kind: 'split', axis: 'row', children: [leaf('a'), leaf('b'), leaf('c')], sizes: [120, null, 210] })
  })
  it('beside a root leaf makes a split on that axis', () => {
    expect(beside(leaf(EDITOR), EDITOR, 'files', 'row', true)).toEqual(row(leaf('files'), leaf(EDITOR)))
  })
  it('without the editor in a split the spare room is spread evenly', () => {
    const f = fit(withRoot(row(leaf('history'), leaf('links'))), sizeOf, { width: 1000, height: 500 })
    expect(f.windows.get('history')!.width + f.windows.get('links')!.width + 9).toBe(1000)
    expect(f.windows.get('history')!.width).toBeGreaterThan(300)
  })
})
