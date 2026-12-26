import { describe, expect, it } from 'vitest'
import { showView, drop, EDITOR, fit, fold, shelveForRoom, join, joinIn, leavesOf, pick, regrow, reorder, dragEnd, shelve, shelveWindow, startLayout, verdictOf, windowSize } from './index.ts'
import type { Arrangement, Dropped, Key, Node, Size } from './index.ts'
import { column, leaf, row, sizeOf, withRoot } from './fixture.ts'
import { refolded, tidy, without } from './tree.ts'

// Tabs in a window: the tree's edits, what size a window of several is, the drops that join and take out, the
// queue's memory of a window and the start layout
const tabbed = (key: Key, ...tabs: Key[]): Node => ({ kind: 'leaf', key, tabs })
const ROOM = { width: 1600, height: 900 }
const ok = (d: Dropped): Arrangement => { if (!d.ok) throw new Error(`refused: ${d.why}`); return d.arrangement }
const at = (a: Arrangement) => fit(a, sizeOf, ROOM)
const three = (): Arrangement => withRoot(row(tabbed('files', 'files', 'search', 'links'), leaf(EDITOR)))

describe('the tree with tabs', () => {
  it('counts every tab as a view in the tree', () => {
    expect(leavesOf(three().root)).toEqual(['files', 'search', 'links', EDITOR])
  })

  it('takes a view out of a window, the one to its right shown and else the one to its left, a window of one with no tabs', () => {
    expect(without(row(tabbed('search', 'files', 'search', 'links'), leaf(EDITOR)), 'search')).toEqual(row(tabbed('links', 'files', 'links'), leaf(EDITOR)))
    expect(without(row(tabbed('links', 'files', 'links'), leaf(EDITOR)), 'links')).toEqual(row(leaf('files'), leaf(EDITOR)))
    expect(tidy(tabbed('files', 'files'))).toEqual(leaf('files'))
  })

  it('joins at a place or the end, moves a tab, and a pick carries the folded name along', () => {
    expect(join(leaf('files'), 'files', ['search'], undefined, 'search')).toEqual(tabbed('search', 'files', 'search'))
    expect(join(tabbed('a', 'a', 'b'), 'b', ['c'], 1)).toEqual(tabbed('a', 'a', 'c', 'b'))
    expect(reorder(tabbed('a', 'a', 'b', 'c'), 'a', 3)).toEqual(tabbed('a', 'b', 'c', 'a'))
    expect(reorder(tabbed('a', 'a', 'b', 'c'), 'c', 0)).toEqual(tabbed('a', 'c', 'a', 'b'))
    const folded = { ...three(), folded: ['files'] }
    expect(pick(folded, 'links').folded).toEqual(['links'])
    expect(refolded(['files'], folded.root, 'files')).toEqual(['search'])
  })
})

describe('the size of a window of several', () => {
  const sizes: Record<Key, Size> = { a: { width: { min: 100, preferred: 150, max: 200 } }, b: { width: { min: 300, preferred: 320, max: 400 } }, c: { width: { min: 0 }, height: { min: 0 } } }
  const of = (key: Key): Size => (key === EDITOR ? sizeOf(EDITOR) : sizes[key] ?? {})

  it('is the largest of each, so a pick moves nothing', () => {
    const a = withRoot(row(tabbed('a', 'a', 'b'), leaf(EDITOR)))
    const before = fit(a, of, ROOM)
    expect(before.windows.get('a')!.width).toBe(320)
    const after = fit(pick(a, 'b'), of, ROOM)
    expect(after.windows.get('b')).toEqual(before.windows.get('a'))
    expect(after.windows.get(EDITOR)).toEqual(before.windows.get(EDITOR))
    expect(windowSize(['a', 'b'], of)).toEqual({ width: { min: 300, max: 400 }, height: { min: 120 } })
  })

  it('has a floor of 96 by 72 under every declared minimum', () => {
    // A view declaring nothing but 0 still gets the floor: a window of no width would run with nothing naming it
    const a = withRoot(row(leaf('c'), leaf(EDITOR)))
    expect(fit(a, of, ROOM).windows.get('c')!.width).toBe(96)
    const squeezed = dragEnd(a, fit(a, of, ROOM).dividers[0]!, -90, fit(a, of, ROOM), of)
    expect(fit(squeezed, of, ROOM).windows.get('c')?.width ?? fit(squeezed, of, ROOM).strips.get('c')!.width).toBeGreaterThanOrEqual(28)
    expect(verdictOf(of('c'), { x: 0, y: 0, width: 95, height: 200 })).toBe('tight')
    expect(verdictOf(of('c'), { x: 0, y: 0, width: 200, height: 71 })).toBe('tight')
  })

  it('queues a window whole, every view of it', () => {
    const a = withRoot(row(tabbed('files', 'files', 'search'), leaf(EDITOR)))
    expect(fit(a, sizeOf, { width: 600, height: 700 }).queued).toEqual(['files', 'search'])
  })
})

describe('joining and taking out', () => {
  it('a whole window dropped on a middle joins all its views in order, the carried one shown', () => {
    const a = withRoot(row(tabbed('search', 'files', 'search'), leaf(EDITOR), leaf('links')))
    const next = ok(drop(a, 'search', 'links', 'middle', at(a), sizeOf, { whole: true }))
    expect(next.root).toEqual(row(leaf(EDITOR), tabbed('search', 'links', 'files', 'search')))
  })

  it('a whole window dropped on a side moves whole', () => {
    const a = withRoot(row(tabbed('files', 'files', 'search'), leaf(EDITOR), leaf('links')))
    const next = ok(drop(a, 'files', 'links', 'right', at(a), sizeOf, { whole: true }))
    expect(next.root).toEqual(row(leaf(EDITOR), leaf('links'), tabbed('files', 'files', 'search')))
  })

  it('a tab dropped on a side of its own window leaves it, on its middle nothing changes', () => {
    const a = three()
    expect(drop(a, 'files', 'files', 'middle', at(a), sizeOf)).toEqual({ ok: false, why: 'same-place' })
    expect(ok(drop(a, 'files', 'files', 'left', at(a), sizeOf)).root).toEqual(row(leaf('files'), tabbed('search', 'search', 'links'), leaf(EDITOR)))
    expect(ok(drop(a, 'links', 'files', 'bottom', at(a), sizeOf)).root).toEqual(row(column(tabbed('files', 'files', 'search'), leaf('links')), leaf(EDITOR)))
  })

  it('a tab dropped among its own tabs moves, back to its own place is no change', () => {
    const a = three()
    expect(ok(drop(a, 'links', 'files', 'tab', at(a), sizeOf, { at: 0 })).root).toEqual(row(tabbed('files', 'links', 'files', 'search'), leaf(EDITOR)))
    expect(drop(a, 'search', 'files', 'tab', at(a), sizeOf, { at: 2 })).toEqual({ ok: false, why: 'same-place' })
  })

  it('joins a folded window as its shown view, the strip staying folded', () => {
    const a = fold(withRoot(row(leaf('files'), leaf(EDITOR), leaf('links'))), 'links')
    const next = ok(drop(a, 'files', 'links', 'middle', at(a), sizeOf))
    expect(next.folded).toEqual(['files'])
    expect([...at(next).strips.keys()]).toEqual(['files'])
  })

  it('brings a view behind another tab forward, and opens its window if folded', () => {
    const a = fold(three(), 'files')
    const next = ok(showView(a, 'links', at(a), sizeOf))
    expect(next.folded).toEqual([])
    expect(at(next).windows.has('links')).toBe(true)
  })

  it('a view arriving joins at the end and takes no shown place', () => {
    const a = three()
    expect(ok(joinIn(a, 'history', 'files', at(a), sizeOf, { keepNote: true })).root).toEqual(row(tabbed('files', 'files', 'search', 'links', 'history'), leaf(EDITOR)))
  })
})

describe('the queue remembers a window of several', () => {
  it('a view put away returns as a tab at its place, shown', () => {
    const a = three()
    const away = shelve(a, 'search')
    expect(away.shelf).toEqual([{ key: 'search', by: 'hand', place: { near: 'files', edge: 'tab', at: 1 } }])
    expect(ok(showView(away, 'search', at(away), sizeOf)).root).toEqual(row(tabbed('search', 'files', 'search', 'links'), leaf(EDITOR)))
  })

  it('a window thrown whole: the first keeps the window’s place, the others stand in its tabs', () => {
    const away = shelveWindow(three(), 'files')
    expect(away.shelf).toEqual([
      { key: 'files', by: 'hand', place: { near: EDITOR, edge: 'left' } },
      { key: 'search', by: 'hand', place: { near: 'files', edge: 'tab', at: 1 } },
      { key: 'links', by: 'hand', place: { near: 'files', edge: 'tab', at: 2 } },
    ])
    expect(away.byHand).toEqual(['files', 'search', 'links'])
    // Its neighbour waits too: the neighbour's own place, one hop
    const second = ok(showView(away, 'search', at(away), sizeOf))
    expect(second.root).toEqual(row(leaf('search'), leaf(EDITOR)))
  })

  it('a window out of room comes back whole with the same tab shown', () => {
    const a = withRoot(row(tabbed('search', 'files', 'search', 'links'), leaf(EDITOR)), { recent: { search: 4, files: 2 } })
    const held = shelveForRoom(a, ['files', 'search', 'links'])
    expect(held.shelf.map(each => [each.key, each.by])).toEqual([['files', 'room'], ['search', 'room'], ['links', 'room']])
    const back = regrow(held, sizeOf, ROOM)
    expect(back.arrangement.root).toEqual(row(tabbed('search', 'files', 'search', 'links'), leaf(EDITOR)))
  })
})

describe('the start layout', () => {
  const sizes: Record<Key, Size> = {
    files: { width: { min: 160, preferred: 260, max: 400 } },
    search: { width: { min: 160, preferred: 280, max: 420 } },
    links: { width: { min: 200, preferred: 280, max: 400 } },
    history: { width: { min: 200, preferred: 300 } },
    footnotes: { height: { min: 120, preferred: 200 } },
    images: { width: { min: 160 }, height: { min: 120 } },
  }
  const of = (key: Key): Size => (key === EDITOR ? sizeOf(EDITOR) : sizes[key] ?? {})
  const views = ['search', 'images', 'history', 'files', 'footnotes', 'links'].map(key => ({ key, priority: key === 'search' ? 5 : null, side: key === 'links' || key === 'history' ? 'right' as const : key === 'images' || key === 'footnotes' ? 'under' as const : 'left' as const }))

  it('one window under the note, one left, the right views their own when the note keeps 640', () => {
    const made = startLayout(views, of, { width: 1280, height: 776 })
    expect(made.root).toEqual(row(tabbed('search', 'search', 'files'), column(leaf(EDITOR), tabbed('footnotes', 'footnotes', 'images')), tabbed('history', 'history', 'links')))
    expect(fit(made, of, { width: 1280, height: 776 }).queued).toEqual([])
    // The order the plugins started in changes nothing
    expect(startLayout([...views].reverse(), of, { width: 1280, height: 776 })).toEqual(made)
  })

  it('makes the right views tabs of the left window when the note would not keep 640', () => {
    const made = startLayout(views, of, { width: 1100, height: 776 })
    expect(made.root).toEqual(row(tabbed('search', 'search', 'files', 'history', 'links'), column(leaf(EDITOR), tabbed('footnotes', 'footnotes', 'images'))))
    expect(fit(made, of, { width: 1100, height: 776 }).queued).toEqual([])
  })

  it('goes by the side a view names and by no height it declares', () => {
    const named = [{ key: 'footnotes', priority: null, side: 'right' as const }, { key: 'files', priority: null, side: 'under' as const }]
    expect(startLayout(named, of, { width: 1280, height: 776 }).root).toEqual(row(column(leaf(EDITOR), leaf('files')), leaf('footnotes')))
  })
})
