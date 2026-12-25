import { describe, expect, it } from 'vitest'
import { EDITOR, fit, fold, dragEnd } from './index.ts'
import type { Arrangement } from './index.ts'
import { leaf, row, sizeOf, withRoot } from './fixture.ts'

// A strip's own divider: at an outer edge a strip squishes into the queue, and a strip opens with its edge under the pointer
const room = { width: 1280, height: 800 }
const drag = (a: Arrangement, index: number, delta: number) => {
  const f = fit(a, sizeOf, room)
  return dragEnd(a, f.dividers.find(each => each.index === index)!, delta, f, sizeOf)
}
const widths = (a: Arrangement) => Object.fromEntries([...fit(a, sizeOf, room).windows].map(([k, b]) => [k, b.width]))

describe('a strip folded at an outer edge squishes into the queue', () => {
  it('at the left edge, dragging its divider toward the edge by 21 px from where the drag began is enough', () => {
    const a = fold(withRoot(row(leaf('files'), leaf(EDITOR), leaf('links'))), 'files')
    expect(fit(a, sizeOf, room).strips.get('files')).toMatchObject({ x: 0, width: 28 })
    expect(drag(a, 0, -20)).toBe(a)
    const next = drag(a, 0, -21)
    expect(next.shelf).toMatchObject([{ key: 'files', by: 'hand' }])
    expect(next.folded).toEqual([])
  })

  it('at the right edge, the same from the right', () => {
    const a = fold(withRoot(row(leaf('files'), leaf(EDITOR), leaf('links'))), 'links')
    expect(drag(a, 1, 20)).toBe(a)
    expect(drag(a, 1, 21).shelf).toMatchObject([{ key: 'links', by: 'hand' }])
  })

  it('a strip between two windows still needs the pointer past the strip', () => {
    const a = fold(withRoot(row(leaf('files'), leaf('search'), leaf(EDITOR))), 'search')
    expect(drag(a, 1, -30)).toBe(a)
    expect(drag(a, 1, -42).shelf).toMatchObject([{ key: 'search', by: 'hand' }])
  })

  it('a strip at the top of a column squishes upward the same way', () => {
    const a = fold(withRoot({ kind: 'split', axis: 'column', children: [leaf('footnotes'), leaf(EDITOR)] }), 'footnotes')
    expect(drag(a, 0, -20)).toBe(a)
    expect(drag(a, 0, -21).shelf).toMatchObject([{ key: 'footnotes', by: 'hand' }])
  })
})

describe('a strip opens from its own divider with its edge under the pointer', () => {
  // Files is the window of the divider between it and the note
  const a = fold(withRoot(row(leaf('search'), leaf('files'), leaf(EDITOR))), 'files')

  it('follows the pointer from its least and never moves the window on its far side', () => {
    expect(widths(drag(a, 1, 132)).files).toBe(160)
    expect(widths(drag(a, 1, 200)).files).toBe(228)
    expect(widths(drag(a, 1, 200)).search).toBe(widths(a).search)
  })

  it('let go past halfway to its least it opens at its least, before it stays shut', () => {
    expect(drag(a, 1, 65)).toBe(a)
    expect(widths(drag(a, 1, 66)).files).toBe(160)
  })
})
