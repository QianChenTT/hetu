// Where the room goes: a fold gives it to the note with every other window unmoved, and a drag passes a manifest's most
import { describe, expect, it } from 'vitest'
import { EDITOR, fit, fold, dragEnd, shelve, unfold } from './index.ts'
import type { Arrangement, Key } from './index.ts'
import { column, leaf, row, sizeOf, withRoot } from './fixture.ts'

const room = { width: 1600, height: 900 }
const fitted = (a: Arrangement) => fit(a, sizeOf, room)
const spans = (a: Arrangement, axis: 'width' | 'height' = 'width') => {
  const f = fitted(a)
  return Object.fromEntries([...f.windows, ...f.strips].map(([key, box]) => [key, box[axis]])) as Record<Key, number>
}
const dividerAt = (a: Arrangement, index: number, path = '') => fitted(a).dividers.find(d => d.index === index && d.path.join('.') === path)!
const drag = (a: Arrangement, index: number, delta: number, path = '') => dragEnd(a, dividerAt(a, index, path), delta, fitted(a), sizeOf)

// history | files | the note | links
const four = () => withRoot(row(leaf('history'), leaf('files'), leaf(EDITOR), leaf('links')))

describe('a fold by a drag', () => {
  it('the divider of a window dragged toward its far side folds it and only the note grows', () => {
    const before = spans(four())
    const after = drag(four(), 1, -250)
    expect(after.folded).toEqual(['files'])
    expect(spans(after)).toEqual({ ...before, files: 28, [EDITOR]: before[EDITOR]! + before.files! - 28 })
  })

  it('the divider on a window’s other side is its neighbour’s, which grows, the window sliding whole', () => {
    const before = spans(four())
    const after = drag(four(), 0, 250)
    expect(after.folded).toEqual([])
    expect(spans(after)).toEqual({ ...before, history: before.history! + 250, [EDITOR]: before[EDITOR]! - 250 })
  })

  it('the same for the window furthest from the note', () => {
    const a = withRoot(row(leaf('search'), leaf('files'), leaf('links'), leaf(EDITOR)))
    const before = spans(a)
    const after = drag(a, 0, -250)
    expect(after.folded).toEqual(['search'])
    expect(spans(after)).toEqual({ ...before, search: 28, [EDITOR]: before[EDITOR]! + before.search! - 28 })
  })

  it('a fold inside a column moves nothing outside it, though no divider was ever dragged', () => {
    const roomy = { width: 1500, height: 900 }
    const a = withRoot(row(leaf('files'), leaf('search'), column(row(leaf('links'), leaf(EDITOR)), leaf('footnotes'))))
    const f = fit(a, sizeOf, roomy)
    const after = dragEnd(a, f.dividers.find(d => d.path.join('.') === '2.0')!, -200, f, sizeOf)
    expect(after.folded).toEqual(['links'])
    const next = fit(after, sizeOf, roomy)
    expect(next.windows.get('files')).toEqual(f.windows.get('files'))
    expect(next.windows.get('search')).toEqual(f.windows.get('search'))
  })

  it('Images folded in the note’s column gives its height to the note, everything else unmoved', () => {
    const a = withRoot(row(leaf('search'), leaf('files'), column(leaf(EDITOR), leaf('images'), leaf('footnotes'))))
    const before = fitted(a)
    const after = fitted(fold(a, 'images'))
    for (const key of ['search', 'files', 'footnotes']) expect(after.windows.get(key)).toEqual(before.windows.get(key))
    expect(after.windows.get(EDITOR)!.height).toBe(before.windows.get(EDITOR)!.height + before.windows.get('images')!.height - 28)
  })

  it('a strip squished on into the queue gives its room to the note', () => {
    const a = withRoot(row(leaf('history'), leaf('files'), leaf(EDITOR), leaf('links')), { folded: ['files'] })
    const before = spans(a)
    const after = drag(a, 1, -60)
    expect(after.shelf.map(each => each.key)).toEqual(['files'])
    expect(spans(after)).toEqual({ history: before.history, [EDITOR]: before[EDITOR]! + 28 + 9, links: before.links })
  })
})

describe('a view put away', () => {
  it('leaves every other view its size and the note takes the room', () => {
    const a = four()
    const before = spans(a)
    expect(spans(shelve(a, 'links'))).toEqual({ history: before.history, files: before.files, [EDITOR]: before[EDITOR]! + before.links! + 9 })
  })
})

describe('a person’s drag passes a manifest’s most', () => {
  it('the window grows past it while the note has room, nothing folding', () => {
    const a = withRoot(row(leaf('links'), leaf('files'), leaf(EDITOR)))
    const before = spans(a)
    const after = drag(a, 0, 400)
    expect(after.folded).toEqual([])
    expect(spans(after)).toEqual({ links: before.links! + 400, files: before.files, [EDITOR]: before[EDITOR]! - 400 })
  })
})

describe('a window between the divider and the note folds once dragged half its least past what can give', () => {
  // links | (images | the note) over footnotes: images stands against the outer divider from inside a column's row
  const nested = (folded: Key[] = []) => withRoot(row(leaf('links'), column(row(leaf('images'), leaf(EDITOR)), leaf('footnotes'))), { folded })

  it('from inside a part of the split, and opens again on the px it had', () => {
    const a = nested()
    const before = spans(a)
    const after = drag(a, 0, before.editor! - 480 + 100)
    expect(after.folded).toEqual(['images'])
    expect(spans(after).images).toBe(28)
    expect(spans(after).links).toBe(before.links! + before.editor! - 480 + 100)
    expect(spans(unfold(after, 'images')).images).toBe(before.images)
  })
})
