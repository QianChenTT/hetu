// Showing a view: dropped from the queue onto a window, asked back, or arriving by itself
import { describe, expect, it } from 'vitest'
import { showView, drop, EDITOR, fit, leavesOf, pick, shelve, shelveWindow, windowOf } from './index.ts'
import type { Arrangement, Dropped, Key, Size } from './index.ts'
import { column, leaf, row, sizeOf, withRoot } from './fixture.ts'

const NINE = { width: 900, height: 700 }
const crowded = (extra: Partial<Arrangement> = {}): Arrangement => withRoot(
  row(leaf('files'), leaf('search'), column(leaf(EDITOR), row(leaf('footnotes'), leaf('images'))), leaf('links'), leaf('history')),
  { recent: { files: 6, footnotes: 5, history: 4, images: 3, links: 2, search: 1 }, ...extra },
)
const ok = (d: Dropped): Extract<Dropped, { ok: true }> => { if (!d.ok) throw new Error(`refused: ${d.why}`); return d }

describe('a waiting view dropped on a window', () => {
  it('joins the target’s tabs and moves nobody else, the editor stays where it is', () => {
    const a = crowded()
    const f = fit(a, sizeOf, NINE)
    const waiting = f.queued[0]!
    const target = [...f.windows.keys()].find(k => k !== EDITOR && k !== 'footnotes')!
    const done = ok(drop(a, waiting, target, 'middle', f, sizeOf))
    const after = fit(done.arrangement, sizeOf, NINE)
    const [was, now] = [f.windows.get(EDITOR)!, after.windows.get(EDITOR)!]
    expect(Math.abs(was.x - now.x)).toBeLessThanOrEqual(2)
    expect(Math.abs(was.width - now.width)).toBeLessThanOrEqual(2)
    expect(now.y).toBe(was.y)
    expect(done.arrangement.shelf).toEqual([])
    expect(after.queued).toEqual(f.queued.filter(k => k !== waiting))
    expect(done.pushed).toEqual([])
    expect(leavesOf(done.arrangement.root)).toContain(target)
  })

  it('never takes the editor’s window, whichever way the view waits', () => {
    const a = crowded()
    const f = fit(a, sizeOf, NINE)
    expect(drop(a, f.queued[0]!, EDITOR, 'middle', f, sizeOf)).toEqual({ ok: false, why: 'note-alone' })
    const shelved = shelve(a, 'links')
    expect(drop(shelved, 'links', EDITOR, 'middle', fit(shelved, sizeOf, NINE), sizeOf)).toEqual({ ok: false, why: 'note-alone' })
    const roomy = withRoot(row(leaf('files'), leaf(EDITOR), leaf('links')))
    expect(drop(roomy, 'files', EDITOR, 'middle', fit(roomy, sizeOf, { width: 1920, height: 1080 }), sizeOf)).toEqual({ ok: false, why: 'note-alone' })
  })

  it('names the views a drop sends to the queue and the box the view lands in', () => {
    const a = withRoot(row(leaf('files'), leaf(EDITOR), leaf('links')), { shelf: [{ key: 'history', by: 'hand' }] })
    const room = { width: 1000, height: 800 }
    const done = ok(drop(a, 'history', EDITOR, 'right', fit(a, sizeOf, room), sizeOf))
    // Links declares the larger minimum of the two, so it is the one that waits
    expect(done.pushed).toEqual(['links'])
    expect(done.landing).toMatchObject({ width: expect.any(Number) })
    expect(done.landing!.width).toBeGreaterThanOrEqual(200)
  })
})

describe('bring a view back', () => {
  it('a view queued for room ranks first and the lowest ranked shown view gives way', () => {
    const a = crowded()
    const f = fit(a, sizeOf, NINE)
    const waiting = f.queued[0]
    const done = ok(showView(a, waiting, f, sizeOf))
    const after = fit(done.arrangement, sizeOf, NINE)
    expect(after.queued).not.toContain(waiting)
    expect(done.pushed.length).toBeGreaterThan(0)
    expect(done.pushed).not.toContain(waiting)
    expect(done.arrangement.shelf).toEqual([])
    expect(done.arrangement.root).toEqual(a.root)
  })

  it('a view on the shelf returns beside the window it left from', () => {
    const a = withRoot(row(leaf('files'), column(leaf(EDITOR), leaf('footnotes')), leaf('links')))
    const away = shelve(a, 'footnotes')
    expect(away.shelf[0]).toMatchObject({ key: 'footnotes', by: 'hand', place: { near: EDITOR, edge: 'bottom' } })
    const room = { width: 1280, height: 800 }
    const back = ok(showView(away, 'footnotes', fit(away, sizeOf, room), sizeOf))
    expect(back.arrangement.root).toEqual(a.root)
    expect(back.arrangement.shelf).toEqual([])
  })

  it('a view that stood beside a split of several windows returns beside that split, not beside one of its windows', () => {
    const a = withRoot(row(leaf('files'), column(leaf(EDITOR), leaf('footnotes')), leaf('links')))
    const away = shelve(a, 'links')
    expect(away.shelf[0]?.place).toEqual({ near: EDITOR, up: 1, edge: 'right' })
    const back = ok(showView(away, 'links', fit(away, sizeOf, { width: 1440, height: 800 }), sizeOf))
    expect(back.arrangement.root).toEqual(a.root)
  })

  it('is refused when the view would still wait with every other view gone, and changes nothing', () => {
    const a = withRoot(row(leaf('files'), leaf(EDITOR)), { shelf: [{ key: 'links', by: 'hand' }] })
    const small = { width: 500, height: 700 }
    const before = JSON.stringify(a)
    expect(showView(a, 'links', fit(a, sizeOf, small), sizeOf)).toEqual({ ok: false, why: 'too-small' })
    expect(JSON.stringify(a)).toBe(before)
  })

  it('opens a folded window and says a shown one is already there', () => {
    const a = withRoot(row(leaf('files'), leaf(EDITOR)), { folded: ['files'] })
    const f = fit(a, sizeOf, { width: 1280, height: 800 })
    expect(ok(showView(a, 'files', f, sizeOf)).arrangement.folded).toEqual([])
    const b = withRoot(row(leaf('files'), leaf(EDITOR)))
    expect(showView(b, 'files', fit(b, sizeOf, { width: 1280, height: 800 }), sizeOf)).toEqual({ ok: false, why: 'same-place' })
  })
})

describe('the views of one window back from the shelf', () => {
  const room = { width: 1440, height: 900 }
  const show = (a: Arrangement, key: Key) => ok(showView(a, key, fit(a, sizeOf, room), sizeOf)).arrangement

  it('a window put away whole comes back as one window in every order, left of the note as it stood', () => {
    const a = withRoot(row({ kind: 'leaf', key: 'files', tabs: ['files', 'search', 'history'] }, leaf(EDITOR)))
    const away = shelveWindow(a, 'files')
    // The tabs after each order of showing them. The last order is out of the order they stood in: a place keeps where a
    // view stood among the tabs, not which of those still away stood before it
    for (const [order, tabs] of [
      [['files', 'search', 'history'], ['files', 'search', 'history']],
      [['files', 'history', 'search'], ['files', 'search', 'history']],
      [['search', 'files', 'history'], ['files', 'search', 'history']],
      [['search', 'history', 'files'], ['files', 'search', 'history']],
      [['history', 'files', 'search'], ['files', 'search', 'history']],
      [['history', 'search', 'files'], ['files', 'history', 'search']],
    ] as const) {
      const back = order.reduce<Arrangement>(show, away)
      const own = windowOf(back.root, order[2])!
      expect([own.key, own.tabs]).toEqual([order[2], tabs])
      expect(back.root).toMatchObject({ axis: 'row', children: [own, leaf(EDITOR)] })
    }
  })

  it('tabs put away one at a time come back between the ones still on screen, the others still away', () => {
    const a = withRoot(row({ kind: 'leaf', key: 'files', tabs: ['files', 'search', 'history'] }, leaf(EDITOR)))
    const away = shelve(shelve(a, 'files'), 'history')
    expect(windowOf(show(away, 'history').root, 'history')!.tabs).toEqual(['search', 'history'])
  })

  describe('a view that stood under a window of tabs comes back under it when the tab it stood by is still away', () => {
    const a = withRoot(row(column({ kind: 'leaf', key: 'files', tabs: ['files', 'search'] }, leaf('history')), leaf(EDITOR)))
    const under = row(column(leaf('search'), leaf('history')), leaf(EDITOR))

    it('the whole window put away after it', () => {
      const away = shelveWindow(shelve(a, 'history'), 'files')
      expect(show(show(away, 'search'), 'history').root).toStrictEqual(under)
    })

    it('that one tab put away after it', () => {
      expect(show(shelve(shelve(a, 'history'), 'files'), 'history').root).toStrictEqual(under)
    })
  })

  it('a view joining a folded window opens it, and no tab of it folds it again', () => {
    const a = withRoot(column(leaf(EDITOR), { kind: 'leaf', key: 'footnotes', tabs: ['footnotes', 'links'] }), { folded: ['footnotes'] })
    const shown = show(shelve(a, 'links'), 'links')
    expect(shown.folded).toEqual([])
    expect(fit(pick(shown, 'footnotes'), sizeOf, room).strips.size).toBe(0)
  })

  it('a view bound for a window on screen joins it and leaves the others bound where they were', () => {
    const a = withRoot(row(leaf('files'), leaf(EDITOR)), {
      shelf: [{ key: 'search', by: 'hand', place: { near: 'files', edge: 'tab' } }, { key: 'links', by: 'hand', place: { near: 'search', edge: 'tab' } }],
    })
    const back = show(a, 'links')
    expect(windowOf(back.root, 'links')!.tabs).toEqual(['files', 'links'])
    expect(back.shelf).toEqual([a.shelf[0]])
  })

  it('places that name each other are read once and the view arrives where its kind does', () => {
    const a = withRoot(row(leaf('files'), leaf(EDITOR)), {
      shelf: [{ key: 'search', by: 'hand', place: { near: 'links', edge: 'tab' } }, { key: 'links', by: 'hand', place: { near: 'search', edge: 'tab' } }],
    })
    const back = show(show(a, 'search'), 'links')
    expect(windowOf(back.root, 'links')!.tabs).toEqual(['search', 'links'])
  })
})

describe('where a view arrives', () => {
  const room = { width: 1440, height: 900 }
  const arrive = (a: Arrangement, key: Key, side?: 'left' | 'right') => ok(showView(a, key, fit(a, sizeOf, room), sizeOf, { side })).arrangement

  it('a view that declares a height goes under the editor’s own window only', () => {
    const a = arrive(arrive(withRoot(row(leaf('history'), leaf(EDITOR)), { shelf: [{ key: 'footnotes', by: 'hand' }, { key: 'images', by: 'hand' }] }), 'footnotes'), 'images')
    const f = fit(a, sizeOf, room)
    const history = f.windows.get('history')!
    for (const key of ['footnotes', 'images']) expect(f.windows.get(key)!.x).toBeGreaterThanOrEqual(history.x + history.width)
    expect(f.windows.get(EDITOR)!.x).toBe(f.windows.get('footnotes')!.x)
  })

  it('a view that declares a width only is a column at the edge, the side asked for', () => {
    const base = withRoot(column(leaf(EDITOR), leaf('footnotes')), { shelf: [{ key: 'links', by: 'hand' }, { key: 'history', by: 'hand' }] })
    const right = arrive(base, 'links', 'right')
    const f = fit(right, sizeOf, room)
    expect(f.windows.get('links')).toMatchObject({ height: 900, x: expect.any(Number) })
    expect(f.windows.get('links')!.x).toBeGreaterThan(f.windows.get(EDITOR)!.x)
    const left = fit(arrive(right, 'history'), sizeOf, room)
    expect(left.windows.get('history')).toMatchObject({ x: 0, height: 900 })
  })
})

describe('a view arriving by itself leaves the note its reading size', () => {
  const one = withRoot(row(leaf('files'), leaf(EDITOR)), { shelf: [{ key: 'search', by: 'room' }] })

  it('is refused when the note would go under its reading size, named note-first', () => {
    const room = { width: 1000, height: 700 }
    const f = fit(one, sizeOf, room)
    expect(f.windows.get(EDITOR)!.width).toBeGreaterThanOrEqual(640)
    expect(showView(one, 'search', f, sizeOf, { keepNote: true })).toEqual({ ok: false, why: 'note-first' })
    // A person's own press is not held to it, the note may go to its minimum
    expect(ok(showView(one, 'search', f, sizeOf)).landing).not.toBeNull()
  })

  it('arrives with exactly 600 px left for the note and waits with 599', () => {
    // Files 260, Search 280 and two dividers of 9 beside the note
    const arriving = (width: number) => showView(one, 'search', fit(one, sizeOf, { width, height: 700 }), sizeOf, { keepNote: true })
    const done = ok(arriving(1158))
    expect(fit(done.arrangement, sizeOf, { width: 1158, height: 700 }).windows.get(EDITOR)!.width).toBe(600)
    expect(arriving(1157)).toEqual({ ok: false, why: 'note-first' })
  })

  it('is taken when the note keeps its reading size', () => {
    const room = { width: 1500, height: 800 }
    const done = ok(showView(one, 'search', fit(one, sizeOf, room), sizeOf, { keepNote: true }))
    expect(done.pushed).toEqual([])
    expect(fit(done.arrangement, sizeOf, room).windows.get(EDITOR)!.width).toBeGreaterThanOrEqual(640)
  })
})

describe('the side a view first stands on', () => {
  const alone = withRoot(leaf(EDITOR))
  const room = { width: 1440, height: 900 }
  const at = (size: Size, side?: 'left' | 'right' | 'under') => {
    const of = (key: Key) => (key === 'new' ? size : sizeOf(key))
    return ok(showView(alone, 'new', fit(alone, of, room), of, side === undefined ? {} : { side })).arrangement.root
  }

  it('is the one its manifest names, whatever height it declares', () => {
    expect(at({ height: { preferred: 200 } }, 'right')).toEqual(row(leaf(EDITOR), leaf('new')))
    expect(at({ height: { preferred: 200 } }, 'left')).toEqual(row(leaf('new'), leaf(EDITOR)))
    expect(at({ width: { preferred: 200 } }, 'under')).toEqual(column(leaf(EDITOR), leaf('new')))
  })

  it('is under the note with none named and a height declared, which a height with nothing in it is not', () => {
    expect(at({ height: { preferred: 200 } })).toEqual(column(leaf(EDITOR), leaf('new')))
    expect(at({ height: {} })).toEqual(row(leaf('new'), leaf(EDITOR)))
    expect(at({})).toEqual(row(leaf('new'), leaf(EDITOR)))
  })
})
