import { describe, expect, it } from 'vitest'
import { EDITOR, MAX_SPLIT_DEPTH, MAX_WINDOWS, drop, fit, fits, fold, onBorder, shelve, editorWith, unfold, verdictOf, zoneAt } from './index.ts'
import type { Arrangement, Dropped, Key, Node } from './index.ts'
import { column, leaf, row, sizeOf, withRoot } from './fixture.ts'

const room = { width: 1920, height: 1080 }
const base = (): Arrangement => withRoot(row(leaf('files'), leaf(EDITOR), leaf('links')))
const dropOn = (a: Arrangement, key: string, target: string, zone: Parameters<typeof drop>[3], size = room): Dropped =>
  drop(a, key, target, zone, fit(a, sizeOf, size), sizeOf)
const ok = (d: Dropped): Arrangement => { if (!d.ok) throw new Error(`refused: ${d.why}`); return d.arrangement }

describe('zoneAt', () => {
  const box = { x: 100, y: 50, width: 400, height: 300 }
  it('takes the smaller of a fifth and 48 px per side, left, right, top, bottom, else the middle', () => {
    expect(zoneAt(box, { x: 110, y: 200 })).toBe('left')
    expect(zoneAt(box, { x: 490, y: 200 })).toBe('right')
    expect(zoneAt(box, { x: 300, y: 60 })).toBe('top')
    expect(zoneAt(box, { x: 300, y: 340 })).toBe('bottom')
    expect(zoneAt(box, { x: 300, y: 200 })).toBe('middle')
    expect(zoneAt(box, { x: 147, y: 200 })).toBe('left')
    expect(zoneAt(box, { x: 149, y: 200 })).toBe('middle')
  })
  it('tests left before top in a corner', () => {
    expect(zoneAt(box, { x: 105, y: 55 })).toBe('left')
  })
  it('uses a fifth of a small box', () => {
    const flat = { x: 0, y: 0, width: 400, height: 200 }
    expect(zoneAt(flat, { x: 200, y: 39 })).toBe('top')
    expect(zoneAt(flat, { x: 200, y: 41 })).toBe('middle')
    expect(zoneAt(flat, { x: 200, y: 161 })).toBe('bottom')
  })
  it('has no side zones on an axis a box is too small to split', () => {
    const narrow = { x: 0, y: 0, width: 200, height: 400 }
    expect(zoneAt(narrow, { x: 5, y: 200 })).toBe('middle')
    expect(zoneAt(narrow, { x: 100, y: 5 })).toBe('top')
    const short = { x: 0, y: 0, width: 400, height: 150 }
    expect(zoneAt(short, { x: 200, y: 5 })).toBe('middle')
    expect(zoneAt(short, { x: 5, y: 75 })).toBe('left')
  })
  it('is the middle for a point outside the box', () => {
    expect(zoneAt(box, { x: 0, y: 0 })).toBe('middle')
  })
})

describe('fits', () => {
  const size = { width: { min: 200, max: 400 }, height: { min: 120 } }
  it('is true inside both ranges and a missing max is unbounded', () => {
    expect(fits(size, { x: 0, y: 0, width: 300, height: 5000 })).toBe(true)
    expect(fits(size, { x: 0, y: 0, width: 200, height: 120 })).toBe(true)
    expect(fits(size, { x: 0, y: 0, width: 400, height: 120 })).toBe(true)
  })
  it('is false past either end of either range', () => {
    expect(fits(size, { x: 0, y: 0, width: 199, height: 300 })).toBe(false)
    expect(fits(size, { x: 0, y: 0, width: 401, height: 300 })).toBe(false)
    expect(fits(size, { x: 0, y: 0, width: 300, height: 119 })).toBe(false)
  })
})

describe('drop', () => {
  it('middle from the shelf: the view joins the target’s tabs and is shown, nothing else leaving', () => {
    const a = ok(dropOn({ ...base(), shelf: [{ key: 'search', by: 'hand' }] }, 'search', 'links', 'middle'))
    expect(a.root).toEqual(row(leaf('files'), leaf(EDITOR), { kind: 'leaf', key: 'search', tabs: ['links', 'search'] }))
    expect(a.shelf).toEqual([])
    expect(a.byHand).toContain('search')
    expect(a.recent.search).toBeGreaterThan(0)
  })

  it('middle from another window joins it and the window it left goes', () => {
    const a = ok(dropOn(base(), 'files', 'links', 'middle'))
    expect(a.root).toEqual(row(leaf(EDITOR), { kind: 'leaf', key: 'files', tabs: ['links', 'files'] }))
    expect(a.shelf).toEqual([])
  })

  it('the note takes no tabs and is none, and never goes to the shelf', () => {
    expect(dropOn(base(), EDITOR, 'files', 'middle')).toEqual({ ok: false, why: 'note-alone' })
    const shelfed = { ...base(), shelf: [{ key: 'search', by: 'hand' as const }] }
    expect(dropOn(shelfed, 'search', EDITOR, 'middle')).toEqual({ ok: false, why: 'note-alone' })
    expect(drop(base(), EDITOR, 'shelf', 'middle', fit(base(), sizeOf, room), sizeOf)).toEqual({ ok: false, why: 'editor-stays' })
  })

  it('a side drop in a split of the same axis joins that split', () => {
    const a = ok(dropOn({ ...base(), shelf: [{ key: 'history', by: 'hand' }] }, 'history', 'files', 'right'))
    expect(a.root).toEqual(row(leaf('files'), leaf('history'), leaf(EDITOR), leaf('links')))
    expect(a.shelf).toEqual([])
  })

  it('a side drop of the other axis makes a split of the target', () => {
    const a = ok(dropOn({ ...base(), shelf: [{ key: 'search', by: 'hand' }] }, 'search', EDITOR, 'bottom'))
    expect(a.root).toEqual(row(leaf('files'), column(leaf(EDITOR), leaf('search')), leaf('links')))
    const b = ok(dropOn({ ...base(), shelf: [{ key: 'search', by: 'hand' }] }, 'search', EDITOR, 'top'))
    expect(b.root).toEqual(row(leaf('files'), column(leaf('search'), leaf(EDITOR)), leaf('links')))
  })

  it('removes the dragged leaf from where it was and collapses a split left with one child', () => {
    const a = withRoot(row(leaf('files'), column(leaf(EDITOR), leaf('search')), leaf('links')))
    const moved = ok(dropOn(a, 'search', 'files', 'left'))
    expect(moved.root).toEqual(row(leaf('search'), leaf('files'), leaf(EDITOR), leaf('links')))
  })

  it('put on the shelf by hand: out of the tree, onto the shelf, ranked by hand', () => {
    const a = withRoot(row(leaf('files'), column(leaf(EDITOR), leaf('search')), leaf('links')))
    const d = drop(a, 'search', 'shelf', 'middle', fit(a, sizeOf, room), sizeOf)
    const next = ok(d)
    expect(next.root).toEqual(row(leaf('files'), leaf(EDITOR), leaf('links')))
    expect(next.shelf).toEqual([{ key: 'search', by: 'hand', place: { near: EDITOR, edge: 'bottom' } }])
    expect(next.byHand).toEqual(['search'])
  })

  it('refuses onto itself', () => {
    expect(dropOn(base(), 'files', 'files', 'left')).toEqual({ ok: false, why: 'same-place' })
    expect(dropOn(base(), 'files', 'files', 'middle')).toEqual({ ok: false, why: 'same-place' })
  })

  it('refuses a side drop that puts the view back where it is', () => {
    expect(dropOn(base(), 'files', EDITOR, 'left')).toEqual({ ok: false, why: 'same-place' })
  })

  it('refuses too-small when the split would push the new window under its minimum, and changes nothing', () => {
    const a = { ...base(), shelf: [{ key: 'footnotes', by: 'hand' as const }] }
    const small = { width: 1280, height: 500 }
    const before = JSON.stringify(a)
    expect(dropOn(a, 'footnotes', EDITOR, 'bottom', small)).toEqual({ ok: false, why: 'too-small' })
    expect(JSON.stringify(a)).toBe(before)
    const roomy = { width: 1280, height: 520 }
    expect(dropOn(a, 'footnotes', EDITOR, 'bottom', roomy).ok).toBe(true)
  })

  it('takes a join that leaves the joined views room enough', () => {
    const wide = (key: string) => key === 'tall' ? { height: { min: 700 } } : sizeOf(key)
    const a = withRoot(row(leaf('files'), leaf(EDITOR), leaf('tall')))
    const r = { width: 1920, height: 1000 }
    const none = drop(a, 'files', 'tall', 'middle', fit(a, wide, r), wide)
    expect(none.ok).toBe(true)
  })

  it('History right of Files at 900 sends Links to the queue and says so, at 1280 nobody waits', () => {
    const a = { ...base(), shelf: [{ key: 'history', by: 'hand' as const }] }
    const nine = dropOn(a, 'history', 'files', 'right', { width: 900, height: 700 })
    expect(nine.ok && nine.pushed).toEqual(['links'])
    const next = ok(dropOn(a, 'history', 'files', 'right', { width: 1280, height: 800 }))
    const f = fit(next, sizeOf, { width: 1280, height: 800 })
    expect(f.queued).toEqual([])
    expect(f.windows.get(EDITOR)!.width).toBeGreaterThanOrEqual(480)
  })

  it('a drop that leaves a third window queued by room is taken: only the new and the target count', () => {
    const a = { ...withRoot(row(leaf('files'), leaf(EDITOR), leaf('links'))), shelf: [{ key: 'history', by: 'hand' as const }] }
    const next = ok(dropOn(a, 'history', EDITOR, 'right', { width: 1000, height: 800 }))
    expect(fit(next, sizeOf, { width: 1000, height: 800 }).queued).toEqual(['links'])
  })

  it('a view taken from the shelf is off the shelf, and beside a sized window it comes unsized, the others keeping theirs', () => {
    const a: Arrangement = {
      ...base(),
      root: { kind: 'split', axis: 'row', children: [leaf('files'), leaf(EDITOR), leaf('links')], sizes: [220, null, 240] },
      shelf: [{ key: 'search', by: 'hand' }, { key: 'history', by: 'hand' }],
    }
    const next = ok(dropOn(a, 'search', 'links', 'left'))
    expect(next.shelf).toEqual([{ key: 'history', by: 'hand' }])
    expect(next.root).toMatchObject({ sizes: [220, null, null, 240] })
  })

  it('in a split with no note, a view dropped beside a sized window takes half of its size', () => {
    const a: Arrangement = {
      ...base(),
      root: { kind: 'split', axis: 'row', children: [leaf(EDITOR), { kind: 'split', axis: 'column', children: [leaf('files'), leaf('links')], sizes: [300, 200] }] },
      shelf: [{ key: 'search', by: 'hand' }],
    }
    const next = ok(dropOn(a, 'search', 'files', 'bottom'))
    expect(next.root).toMatchObject({ children: [expect.anything(), { sizes: [150, 150, 200] }] })
  })
})

describe('shelve and unfold', () => {
  it('shelve puts a view on the shelf by hand and the editor is refused', () => {
    const a = shelve(base(), 'files')
    expect(a.root).toEqual(row(leaf(EDITOR), leaf('links')))
    expect(a.shelf).toEqual([{ key: 'files', by: 'hand', place: { near: EDITOR, edge: 'left' } }])
    expect(shelve(base(), EDITOR)).toEqual(base())
    expect(shelve(a, 'files')).toEqual(a)
  })
  it('unfold brings a folded window back and leaves others alone', () => {
    const a = { ...base(), folded: ['files', 'links'] }
    expect(unfold(a, 'files').folded).toEqual(['links'])
    expect(unfold(base(), 'files')).toEqual(base())
  })
  it('editorWith seeds the views left of the editor', () => {
    expect(editorWith(['files']).root).toEqual({ kind: 'split', axis: 'row', children: [leaf('files'), leaf(EDITOR)] })
  })
})

describe('fold and shelve', () => {
  it('fold puts a window in place on its strip, never the editor', () => {
    const a = withRoot(row(leaf('files'), leaf(EDITOR)))
    expect(fold(a, 'files').folded).toEqual(['files'])
    expect(fold(a, EDITOR)).toBe(a)
    expect(fold(fold(a, 'files'), 'files').folded).toEqual(['files'])
    const f = fit(fold(a, 'files'), sizeOf, { width: 1280, height: 800 })
    expect(f.strips.get('files')).toMatchObject({ width: 28, edge: 'left' })
    expect(f.windows.has('files')).toBe(false)
  })

  it('putting a view away is no use of it', () => {
    const a = withRoot(row(leaf('files'), leaf(EDITOR)))
    expect(shelve(a, 'files').recent).toEqual({})
  })
})

describe('what a box is to a view', () => {
  const size = { width: { min: 200, max: 400 }, height: { min: 120 } }
  it('fits inside both ranges, is tight under a minimum and wide past a max', () => {
    expect(verdictOf(size, { x: 0, y: 0, width: 300, height: 500 })).toBe('fits')
    expect(verdictOf(size, { x: 0, y: 0, width: 199, height: 500 })).toBe('tight')
    expect(verdictOf(size, { x: 0, y: 0, width: 300, height: 100 })).toBe('tight')
    expect(verdictOf(size, { x: 0, y: 0, width: 871, height: 500 })).toBe('wide')
    expect(fits(size, { x: 0, y: 0, width: 300, height: 500 })).toBe(true)
    expect(fits(size, { x: 0, y: 0, width: 871, height: 500 })).toBe(false)
  })
})

describe('the outer border', () => {
  const area = { width: 1252, height: 776 }
  it('is a band along every outer edge, corners included', () => {
    expect(onBorder(area, { x: 5, y: 300 })).toBe(true)
    expect(onBorder(area, { x: 1247, y: 300 })).toBe(true)
    expect(onBorder(area, { x: 600, y: 3 })).toBe(true)
    expect(onBorder(area, { x: 600, y: 773 })).toBe(true)
    expect(onBorder(area, { x: 2, y: 2 })).toBe(true)
    expect(onBorder(area, { x: 1250, y: 774 })).toBe(true)
  })
  it('is not the inside, and not outside the area', () => {
    expect(onBorder(area, { x: 600, y: 300 })).toBe(false)
    expect(onBorder(area, { x: 40, y: 40 })).toBe(false)
    expect(onBorder(area, { x: -3, y: 300 })).toBe(false)
    expect(onBorder(area, { x: 600, y: 790 })).toBe(false)
  })
})

describe('a window’s own side zones', () => {
  it('are there though the window is too narrow to hold a middle beside them', () => {
    const box = { x: 0, y: 0, width: 251, height: 600 }
    expect(zoneAt(box, { x: 30, y: 300 }, true)).toBe('left')
    expect(zoneAt(box, { x: 230, y: 300 }, true)).toBe('right')
    expect(zoneAt(box, { x: 125, y: 300 }, true)).toBe('middle')
    expect(zoneAt(box, { x: 30, y: 300 })).toBe('middle')
  })
})

describe('what the storage can hold', () => {
  // Splits in splits, a window beside each, down to the note
  const nested = (depth: number): Node => {
    let node: Node = leaf(EDITOR)
    for (let i = depth; i >= 1; i--) node = { kind: 'split', axis: i % 2 === 1 ? 'row' : 'column', children: [leaf(`p/v${i}`), node] }
    return node
  }
  const huge = { width: 100_000, height: 100_000 }
  const onto = (root: Node, zone: 'left' | 'top') => {
    const arrangement = withRoot(root, { shelf: [{ key: 'links', by: 'hand' }] })
    const done = drop(arrangement, 'links', EDITOR, zone, fit(arrangement, sizeOf, huge), sizeOf)
    return done.ok ? 'ok' : done.why
  }

  it('is all a drop makes: splits as deep as that and none deeper', () => {
    // Along the way of the split the note stands in it nests no deeper
    expect(onto(nested(MAX_SPLIT_DEPTH), 'left')).toBe('too-deep')
    expect(onto(nested(MAX_SPLIT_DEPTH), 'top')).toBe('ok')
    expect(onto(nested(MAX_SPLIT_DEPTH - 1), 'top')).toBe('ok')
  })

  it('and no more windows than it reads back', () => {
    const many = (count: number) => row(leaf(EDITOR), ...Array.from({ length: count - 1 }, (_, i) => leaf(`p/w${i}`)))
    expect(onto(many(MAX_WINDOWS), 'left')).toBe('too-many')
    expect(onto(many(MAX_WINDOWS - 1), 'left')).toBe('ok')
  })
})
