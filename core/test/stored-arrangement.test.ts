import { describe, expect, it } from 'vitest'
import { fakeCore } from './editor-fakes.ts'
import type { LayoutView, UiNode } from '../api/ui.ts'
import { CoreLink } from '../frontend/editor/link.ts'
import type { Arrangement as Columns } from '../frontend/editor/layout/arrange.ts'
import { column, leaf, row, withRoot } from '../frontend/editor/layout/grid/fixture.ts'
import { type Arrangement, EDITOR, fit, leavesOf, type Node, remembered, shelve, showView, windowsOf } from '../frontend/editor/layout/grid/index.ts'
import { fromColumns, MAX_PX, MAX_READ_VIEWS, MAX_SPLIT_DEPTH, MAX_STAMP, MAX_WINDOWS, openArrangement, readArrangement } from '../frontend/editor/layout/grid-page/arranged.ts'
import { startLayout } from '../frontend/editor/layout/layout.ts'
import { emptyArrangement, readColumns } from '../frontend/editor/layout/stored-columns.ts'
import { MAX_ARRANGED, Settings } from '../frontend/editor/settings.ts'

const FILES = 'file-explorer/files'
const SEARCH = 'search/search'
const LINKS = 'links/links'
const NOTES = 'footnotes/footnotes'
const HISTORY = 'note-history/history'
const tabbed = (key: string, ...tabs: string[]): Node => ({ kind: 'leaf', key, tabs })
const json = (value: unknown): unknown => JSON.parse(JSON.stringify(value))
const beside = row(leaf(FILES), leaf(EDITOR))
const view = (at: number) => `p/v${at}`

// Every field of the stored shape in use
const full: Arrangement = {
  version: 2,
  held: { room: { width: 1280, height: 775 }, px: { [FILES]: { width: 260 }, [LINKS]: { width: 300.5, height: 200 } } },
  root: { ...row(tabbed(SEARCH, FILES, SEARCH), column(leaf(EDITOR), leaf(NOTES)), leaf(LINKS)), sizes: [260, null, 300.5] } as Node,
  shelf: [
    {
      key: HISTORY, by: 'hand', place: { near: LINKS, edge: 'bottom', up: 1 },
      was: { box: { x: 0.75, y: 0, width: 0.25, height: 1 }, px: { width: 320, height: 775 }, beside: { left: [EDITOR, NOTES] }, tabs: [HISTORY], shown: HISTORY },
    },
    { key: 'images/images', by: 'room', place: { near: NOTES, edge: 'tab', at: 1 } },
  ],
  folded: [NOTES],
  recent: { [FILES]: 3, [LINKS]: 7 },
  byHand: [FILES, HISTORY],
}
// The full arrangement as storage holds it, with one part changed
const broken = (part: Record<string, unknown>): Arrangement | null => readArrangement(json({ ...full, ...part }))

describe('an arrangement of version 2', () => {
  it('reads back what was written, every field of it', () => {
    expect(readArrangement(json(full))).toStrictEqual(full)
    expect(readArrangement(json(withRoot(leaf(EDITOR))))).toStrictEqual(withRoot(leaf(EDITOR)))
    expect(openArrangement(json(full))).toStrictEqual({ arrangement: full, from: 'grid' })
  })

  it('reads a broken tree as none', () => {
    const trees: unknown[] = [
      undefined, null, 'editor', [], {}, leaf(FILES), leaf('constructor'), row(leaf(FILES), leaf(LINKS)),
      row(leaf('__proto__/x'), leaf(EDITOR)), row(leaf(EDITOR)), { ...beside, axis: 'diagonal' }, { ...beside, children: { 0: leaf(EDITOR) } },
      row(leaf(FILES), leaf(EDITOR), { kind: 'window', key: LINKS } as unknown as Node),
    ]
    for (const root of trees) expect(readArrangement({ ...full, root })).toBeNull()
  })

  it('reads a tree with a view or the editor in it twice, or the editor among tabs, as none', () => {
    const trees = [
      row(leaf(FILES), leaf(EDITOR), leaf(FILES)),
      row(leaf(EDITOR), leaf(FILES), leaf(EDITOR)),
      row(tabbed(FILES, FILES, LINKS), leaf(EDITOR), leaf(LINKS)),
      row(tabbed(FILES, FILES, FILES), leaf(EDITOR)),
      row(tabbed(FILES, FILES, EDITOR), leaf(LINKS)),
      row(tabbed(EDITOR, FILES, LINKS), leaf(SEARCH)),
      row(tabbed(SEARCH, FILES, LINKS), leaf(EDITOR)),
      row(tabbed(FILES, FILES), leaf(EDITOR)),
    ]
    for (const root of trees) expect(readArrangement(withRoot(root))).toBeNull()
  })

  it('leaves a child unsized for a size that is none and every child for sizes of another count', () => {
    const sized = (sizes: unknown) => readArrangement(withRoot({ ...row(leaf(FILES), leaf(EDITOR), leaf(LINKS)), sizes } as Node))?.root
    const unsized = row(leaf(FILES), leaf(EDITOR), leaf(LINKS))
    for (const bad of [-1, NaN, Infinity, MAX_PX + 1, 1e308, '240', {}, [240]]) expect(sized([bad, null, 300.25])).toStrictEqual({ ...unsized, sizes: [null, null, 300.25] })
    for (const bad of [[240], [240, null, 300, 10], '240', { 0: 240 }, null]) expect(sized(bad)).toStrictEqual(unsized)
    // The note's part keeps no size
    expect(sized([0, 500, MAX_PX])).toStrictEqual({ ...unsized, sizes: [0, null, MAX_PX] })
  })

  it('stops at MAX_SPLIT_DEPTH splits and MAX_READ_VIEWS views', () => {
    const nested = (depth: number) => {
      let node: Node = leaf(EDITOR)
      for (let at = 0; at < depth; at++) node = at % 2 === 0 ? row(node, leaf(view(at))) : column(node, leaf(view(at)))
      return withRoot(node)
    }
    expect(readArrangement(nested(MAX_SPLIT_DEPTH))).not.toBeNull()
    expect(readArrangement(nested(MAX_SPLIT_DEPTH + 1))).toBeNull()
    const names = Array.from({ length: MAX_READ_VIEWS }, (_, at) => view(at))
    expect(readArrangement(withRoot(row(tabbed(view(0), ...names), leaf(EDITOR))))).not.toBeNull()
    expect(readArrangement(withRoot(row(tabbed(view(0), ...names), leaf(FILES), leaf(EDITOR))))).toBeNull()
  })

  it('takes a value nested without end, one that holds itself and one part repeated many times over as none', () => {
    let deep: unknown = leaf(EDITOR)
    for (let at = 0; at < 200_000; at++) deep = { kind: 'split', axis: 'row', children: [deep, leaf(FILES)] }
    expect(readArrangement({ ...full, root: deep })).toBeNull()
    const own = { kind: 'split', axis: 'row', children: [] as unknown[] }
    own.children.push(own, own)
    expect(readArrangement({ ...full, root: own })).toBeNull()
    let many: unknown = leaf(FILES)
    for (let at = 0; at < MAX_SPLIT_DEPTH; at++) many = { kind: 'split', axis: 'row', children: [many, many] }
    expect(readArrangement({ ...full, root: many })).toBeNull()
    // Elsewhere it costs its own part
    expect(broken({ shelf: undefined, held: undefined })?.root).toStrictEqual(full.root)
    expect(readArrangement({ ...full, folded: deep, held: deep, recent: { [FILES]: deep }, shelf: [{ key: HISTORY, by: 'hand', was: deep, place: deep }] }))
      .toStrictEqual({ version: 2, root: full.root, shelf: [{ key: HISTORY, by: 'hand' }], folded: [], recent: {}, byHand: full.byHand })
  })

  it('leaves out a broken shelf entry, a second one of a view and one for a view in the tree', () => {
    const [history, images] = full.shelf
    expect(broken({ shelf: [{ key: 'x', by: 'hand' }, null, { key: 'a/b' }, { key: 'a/b', by: 'swapped' }, history, { key: HISTORY, by: 'room' }, { key: FILES, by: 'hand' }, images] }))
      .toStrictEqual(full)
    for (const shelf of [undefined, null, 'x', { 0: history }]) expect(broken({ shelf })).toStrictEqual({ ...full, shelf: [] })
  })

  it('leaves out a broken place or was, the view still waiting', () => {
    const [history, images] = full.shelf
    const places = [
      null, { near: LINKS }, { near: 'x', edge: 'left' }, { near: LINKS, edge: 'middle' }, { near: LINKS, edge: 'left', up: -1 }, { near: LINKS, edge: 'left', up: 0.5 },
      { near: LINKS, edge: 'left', up: MAX_SPLIT_DEPTH + 1 }, { near: LINKS, edge: 'tab', at: MAX_ARRANGED + 1 }, { near: EDITOR, edge: 'tab' },
    ]
    for (const place of places) expect(broken({ shelf: [{ ...history, place }, images] })?.shelf).toStrictEqual([{ key: HISTORY, by: 'hand', was: history!.was }, images])
    const kept = history!.was!
    const windows = [
      7, { ...kept, box: { ...kept.box, x: -0.5 } }, { ...kept, px: { width: -1, height: 2 } }, { ...kept, px: { width: 320 } }, { ...kept, beside: { left: 'x' } },
      { ...kept, beside: null }, { ...kept, tabs: [] }, { ...kept, tabs: [EDITOR] }, { ...kept, shown: 'x' },
    ]
    for (const was of windows) expect(broken({ shelf: [{ ...history, was }, images] })?.shelf).toStrictEqual([{ key: HISTORY, by: 'hand', place: history!.place }, images])
  })

  it('leaves out a broken name in folded and byHand and one named twice', () => {
    const names = [FILES, 'x', null, EDITOR, '__proto__/x', FILES, { a: 1 }, LINKS]
    expect(broken({ folded: names, byHand: names })).toStrictEqual({ ...full, folded: [FILES, LINKS], byHand: [FILES, LINKS] })
    expect(broken({ folded: 'x', byHand: null })).toStrictEqual({ ...full, folded: [], byHand: [] })
  })

  it('leaves out a broken stamp and one no view could reach', () => {
    const recent = JSON.parse(`{"${FILES}":3,"__proto__":{"a":1},"constructor":2,"${LINKS}":-1,"${SEARCH}":1.5,"${NOTES}":"4","${HISTORY}":${MAX_STAMP + 1}}`) as unknown
    const read = readArrangement({ ...full, recent })!
    expect(read.recent).toStrictEqual({ [FILES]: 3 })
    expect(Object.getPrototypeOf(read.recent)).toBe(Object.prototype)
    expect(broken({ recent: [1] })?.recent).toStrictEqual({})
  })

  it('leaves out the broken px it was drawn at, and all of them with no room to go by', () => {
    const { room } = full.held!
    const px = JSON.parse(`{"${FILES}":{"width":260,"height":-4},"__proto__":{"width":9},"${LINKS}":7,"x":{"width":1}}`) as unknown
    expect(readArrangement({ ...full, held: { room, px } })?.held).toStrictEqual({ room, px: { [FILES]: { width: 260 } } })
    expect(broken({ held: { room } })?.held).toStrictEqual({ room, px: {} })
    const { held: _, ...rest } = full
    for (const held of [null, 5, { px: {} }, { room: { width: 1280 }, px: {} }, { room: { width: -1, height: 2 }, px: {} }]) expect(broken({ held })).toStrictEqual(rest)
  })

  it('reads at most MAX_ARRANGED entries of each part', () => {
    const names = Array.from({ length: MAX_ARRANGED + 5 }, (_, at) => view(at))
    const read = broken({ folded: names, byHand: names, shelf: names.map(key => ({ key, by: 'hand' })), recent: Object.fromEntries(names.map((key, at) => [key, at])) })!
    expect([read.folded, read.byHand, read.shelf, Object.keys(read.recent)].map(each => each.length)).toEqual([MAX_ARRANGED, MAX_ARRANGED, MAX_ARRANGED, MAX_ARRANGED])
  })

  it('keeps the newest stamps past MAX_ARRANGED', () => {
    const names = Array.from({ length: MAX_ARRANGED + 5 }, (_, at) => view(at))
    // The first stored are the newest
    const read = broken({ recent: Object.fromEntries(names.map((key, at) => [key, names.length - at])) })!
    expect(Object.keys(read.recent)).toStrictEqual(names.slice(0, MAX_ARRANGED))
    const later = broken({ recent: Object.fromEntries(names.map((key, at) => [key, at])) })!
    expect(new Set(Object.keys(later.recent))).toStrictEqual(new Set(names.slice(5)))
  })

  it('keeps the views in the tree and then the last placed by hand past MAX_ARRANGED', () => {
    const names = Array.from({ length: MAX_ARRANGED + 5 }, (_, at) => view(at))
    for (const part of ['byHand', 'folded'] as const) {
      const read = broken({ [part]: [FILES, ...names, LINKS] })!
      expect(read[part]).toStrictEqual([FILES, ...names.slice(-(MAX_ARRANGED - 2)), LINKS])
    }
  })

  it('reads back a window that waited in a room narrower than every least width', () => {
    const room = { width: 120, height: 775 }
    const before = withRoot(column(leaf(EDITOR), row(leaf(LINKS), leaf(NOTES))))
    const sizeOf = () => ({})
    const stored = remembered(shelve(before, NOTES), before, fit(before, sizeOf, room), room, sizeOf)
    expect(stored.shelf[0]!.was!.box.x).toBeGreaterThan(1)
    expect(readArrangement(json(stored))).toStrictEqual(stored)
    // A share that is no finite number of rooms still costs the was
    for (const x of [-0.1, MAX_PX + 1, Infinity]) {
      const [entry] = stored.shelf
      const was = { ...entry!.was!, box: { ...entry!.was!.box, x } }
      expect(readArrangement({ ...stored, shelf: [{ ...entry, was }] })!.shelf[0]).not.toHaveProperty('was')
    }
  })

  it('drops a field it does not know', () => {
    expect(readArrangement(json({ ...full, theme: 'x', root: { ...full.root, weights: [1, 2, 3] } }))).toStrictEqual(full)
  })

  it('puts the windows past MAX_WINDOWS on the shelf for room, the least recently used first and never the note', () => {
    expect(MAX_WINDOWS).toBe(64)
    const windows = (count: number, recent: Record<string, number>): Arrangement =>
      ({ ...withRoot(row(leaf(EDITOR), ...Array.from({ length: count - 1 }, (_, at) => leaf(view(at))))), recent })
    expect(readArrangement(windows(MAX_WINDOWS, {}))).toStrictEqual(windows(MAX_WINDOWS, {}))
    const read = readArrangement(windows(MAX_WINDOWS + 3, { [view(0)]: 9, [view(1)]: 2, [view(2)]: 1 }))!
    expect(windowsOf(read.root)).toHaveLength(MAX_WINDOWS)
    // Never used go before used ones, in tree order
    expect(read.shelf.map(each => [each.key, each.by])).toStrictEqual([[view(3), 'room'], [view(4), 'room'], [view(5), 'room']])
    expect(read.shelf.every(each => each.place !== undefined)).toBe(true)
    expect(read.byHand).toStrictEqual([])
    expect(readArrangement(json(read))).toStrictEqual(read)
    const stamped = Object.fromEntries(Array.from({ length: MAX_WINDOWS + 1 }, (_, at) => [view(at), MAX_WINDOWS + 1 - at]))
    expect(readArrangement(windows(MAX_WINDOWS + 1, { ...stamped, [EDITOR]: 0 }))!.shelf.map(each => each.key)).toStrictEqual([view(MAX_WINDOWS - 1)])
  })

  it('puts a whole folded window of tabs on the shelf when it is the one past MAX_WINDOWS', () => {
    const others = Array.from({ length: MAX_WINDOWS - 1 }, (_, at) => view(at))
    const recent = Object.fromEntries(others.map((key, at) => [key, at + 1]))
    const root = row(leaf(EDITOR), tabbed(SEARCH, FILES, SEARCH), ...others.map(key => leaf(key)))
    const read = readArrangement({ ...withRoot(root), recent, folded: [SEARCH] })!
    expect(read.root).toStrictEqual(row(leaf(EDITOR), ...others.map(key => leaf(key))))
    expect(read.shelf).toStrictEqual([
      { key: FILES, by: 'room', place: { near: EDITOR, edge: 'right' } },
      { key: SEARCH, by: 'room', place: { near: FILES, edge: 'tab', at: 1 } },
    ])
    expect([read.folded, read.byHand]).toStrictEqual([[], []])
  })

  it('keeps every view of a row of more than MAX_ARRANGED windows, the oldest shelf entries going', () => {
    const count = MAX_ARRANGED + 100
    const sizes = [null, ...Array.from({ length: count }, (_, at) => at)]
    const wide = { ...row(leaf(EDITOR), ...Array.from({ length: count }, (_, at) => leaf(view(at)))), sizes } as Node
    const read = readArrangement({ ...withRoot(wide), shelf: [{ key: HISTORY, by: 'hand' }] })!
    // Each window still in the tree has the size it had
    expect(read.root).toMatchObject({ sizes: [null, ...sizes.slice(1 - MAX_WINDOWS)] })
    expect(windowsOf(read.root)).toHaveLength(MAX_WINDOWS)
    expect(read.shelf).toHaveLength(MAX_ARRANGED)
    expect(read.shelf.map(each => each.key)).not.toContain(HISTORY)
    expect(readArrangement(json(read))).toStrictEqual(read)
  })

  it('puts the views past MAX_ARRANGED on the shelf, the least recently used first', () => {
    const names = Array.from({ length: MAX_ARRANGED + 3 }, (_, at) => view(at))
    const stored = { ...withRoot(row(tabbed(view(0), ...names), leaf(EDITOR))), recent: { [view(0)]: 5 }, folded: [view(0)] }
    const read = readArrangement(stored)!
    expect(leavesOf(read.root)).toHaveLength(MAX_ARRANGED + 1)
    expect(read.shelf.map(each => each.key)).toStrictEqual([view(1), view(2), view(3)])
    expect(read.folded).toStrictEqual([view(0)])
    expect(readArrangement(json(read))).toStrictEqual(read)
    const all = Array.from({ length: MAX_READ_VIEWS }, (_, at) => view(at))
    const most = readArrangement({ ...withRoot(row(tabbed(view(0), ...all), leaf(EDITOR))), folded: [view(0)] })!
    expect(most.shelf.map(each => each.key)).toStrictEqual(all.slice(-2 * MAX_ARRANGED, -MAX_ARRANGED))
    expect(most.folded).toStrictEqual([view(MAX_READ_VIEWS - MAX_ARRANGED)])
    expect(readArrangement(json(most))).toStrictEqual(most)
  })

  it('gives the fit boxes of finite px that stay in the room, whatever the sizes', () => {
    const sizes = [0, 1e-300, 0.5, 240, MAX_PX, -5, NaN, null]
    for (const a of sizes) {
      for (const b of sizes) {
        const inner = { ...column(leaf(FILES), leaf(SEARCH)), sizes: [a, b] }
        const read = readArrangement({ ...full, folded: [], held: { room: { width: 1280, height: 775 }, px: { [LINKS]: { width: a } } }, root: { ...row(inner as Node, leaf(EDITOR), leaf(LINKS)), sizes: [b, a, b] } })!
        const { windows } = fit(read, () => ({}), { width: 1280, height: 775 })
        expect(windows.size).toBe(4)
        for (const box of windows.values()) {
          expect(Object.values(box).every(each => Number.isFinite(each) && each >= 0)).toBe(true)
          expect(box.x + box.width).toBeLessThanOrEqual(1280)
          expect(box.y + box.height).toBeLessThanOrEqual(775)
        }
      }
    }
  })
})

describe('another version', () => {
  it('is read as none, even with columns in it', () => {
    for (const version of [undefined, null, 0, 1, 3, '2', 2.5]) expect(readArrangement({ ...full, version })).toBeNull()
    for (const saved of [{ ...full, version: 3 }, { version: 3, places: { [FILES]: { column: 'left', order: 0 } } }]) {
      expect(openArrangement(saved)).toStrictEqual({ arrangement: withRoot(leaf(EDITOR)), from: 'none' })
    }
  })

  it('stays in storage as it is until the person changes something', async () => {
    const newer = { ...full, version: 3, more: ['x'] }
    const space = new Map<string, unknown>([['arrangement', newer]])
    const core = fakeCore({
      'storage.get': args => ({ ok: true, result: space.get((args as { key: string }).key) ?? null }),
      'storage.set': args => {
        const { key, value } = args as { key: string, value: unknown }
        space.set(key, value)
        return { ok: true, result: null }
      },
    })
    const link = new CoreLink(core.bridge)
    link.start()
    const settings = new Settings(link)
    await settings.load()
    const opened = openArrangement(settings.arrangement)
    await settings.writeArrangement()
    expect(opened.from).toBe('none')
    expect(space.get('arrangement')).toStrictEqual({ ...full, version: 3, more: ['x'] })
    // A change is kept over it
    const changed = shelve(withRoot(beside), FILES)
    settings.keepArrangement(changed)
    await settings.writeArrangement()
    expect(openArrangement(space.get('arrangement'))).toStrictEqual({ arrangement: changed, from: 'grid' })
  })
})

describe('the four columns read once into a tree', () => {
  const placed = (places: Record<string, [string, number, boolean?]>, more: Partial<Columns> = {}): unknown => json({
    ...emptyArrangement(),
    places: Object.fromEntries(Object.entries(places).map(([key, [at, order, byHand = false]]) => [key, { column: at, order, byHand }])),
    ...more,
  })
  const active = (more: Partial<Columns['active']>) => ({ active: { ...emptyArrangement().active, ...more } })

  it('makes each side a window with the tabs it had, the one it showed shown, and the bottom panel one under the note', () => {
    const saved = placed({ [SEARCH]: ['left', 1], [FILES]: ['left', 0], [LINKS]: ['right', 0], [NOTES]: ['bottom', 0] }, active({ left: SEARCH }))
    expect(openArrangement(saved)).toStrictEqual({ arrangement: withRoot(row(tabbed(SEARCH, FILES, SEARCH), column(leaf(EDITOR), leaf(NOTES)), leaf(LINKS))), from: 'columns' })
  })

  it('shows the first tab when the column showed none or one it no longer holds', () => {
    const places = { [FILES]: ['left', 0], [SEARCH]: ['left', 1], [LINKS]: ['right', 0] } as Record<string, [string, number]>
    for (const left of [null, LINKS, 'gone/gone']) expect(fromColumns(placed(places, active({ left })))?.root).toStrictEqual(row(tabbed(FILES, FILES, SEARCH), leaf(EDITOR), leaf(LINKS)))
  })

  it('puts the views that shared main with the note under it, the one main showed shown', () => {
    const places = { [NOTES]: ['bottom', 0], [LINKS]: ['main', 0] } as Record<string, [string, number]>
    expect(fromColumns(placed(places))?.root).toStrictEqual(column(leaf(EDITOR), tabbed(NOTES, NOTES, LINKS)))
    expect(fromColumns(placed(places, active({ main: LINKS, bottom: NOTES })))?.root).toStrictEqual(column(leaf(EDITOR), tabbed(LINKS, NOTES, LINKS)))
  })

  it('folds the window under the note when the panel was folded, unless main showed a view of it', () => {
    const shut = { bottom: { height: 200, open: false } }
    const places = { [NOTES]: ['bottom', 0], [LINKS]: ['main', 0] } as Record<string, [string, number]>
    expect(fromColumns(placed(places, shut))?.folded).toEqual([NOTES])
    expect(fromColumns(placed(places, { ...shut, ...active({ main: LINKS }) }))?.folded).toEqual([])
    expect(fromColumns(placed({ [LINKS]: ['main', 0] }, shut))?.folded).toEqual([])
    expect(fromColumns(placed({ [LINKS]: ['left', 0] }, shut))?.folded).toEqual([])
  })

  it('keeps a width or height the person changed and leaves the ones a column starts at to the window', () => {
    const places = { [FILES]: ['left', 0], [LINKS]: ['right', 0], [NOTES]: ['bottom', 0] } as Record<string, [string, number]>
    expect(fromColumns(placed(places, { widths: { left: 310, right: 240 }, bottom: { height: 320, open: true } }))?.root)
      .toStrictEqual({ ...row(leaf(FILES), { ...column(leaf(EDITOR), leaf(NOTES)), sizes: [null, 320] } as Node, leaf(LINKS)), sizes: [310, null, null] })
  })

  it('puts a hidden view on the shelf by hand, to return among the tabs of its column', () => {
    const saved = placed({ [FILES]: ['left', 0], [SEARCH]: ['left', 1], [LINKS]: ['right', 0] }, { hidden: [SEARCH, LINKS, 'words/count', SEARCH] })
    const read = fromColumns(saved)!
    expect(read).toStrictEqual({
      ...withRoot(beside),
      shelf: [{ key: SEARCH, by: 'hand', place: { near: FILES, edge: 'tab' } }, { key: LINKS, by: 'hand', place: { near: EDITOR, edge: 'right', up: 1 } }, { key: 'words/count', by: 'hand' }],
    })
    const back = showView(read, SEARCH, fit(read, () => ({}), { width: 1280, height: 775 }), () => ({}))
    expect(back.ok && back.arrangement.root).toStrictEqual(row(tabbed(SEARCH, FILES, SEARCH), leaf(EDITOR)))
    // With every view hidden the note is alone and they all wait
    expect(fromColumns(placed({ [FILES]: ['left', 0] }, { hidden: [FILES] }))).toStrictEqual({ ...withRoot(leaf(EDITOR)), shelf: [{ key: FILES, by: 'hand', place: { near: EDITOR, edge: 'left', up: 1 } }] })
  })

  // The arrangement read from the columns with one view hidden, then that view shown
  const broughtBack = (places: Record<string, [string, number]>, hidden: string) => {
    const read = fromColumns(placed(places, { hidden: [hidden] }))!
    const back = showView(read, hidden, fit(read, () => ({}), { width: 1280, height: 775 }), () => ({}))
    return back.ok ? back.arrangement.root : back
  }

  it('brings a hidden left side back left of the note', () => {
    expect(broughtBack({ [FILES]: ['left', 0], [LINKS]: ['right', 0] }, FILES)).toStrictEqual(row(leaf(FILES), leaf(EDITOR), leaf(LINKS)))
    expect(broughtBack({ [FILES]: ['left', 0] }, FILES)).toStrictEqual(row(leaf(FILES), leaf(EDITOR)))
    expect(broughtBack({ [FILES]: ['left', 0], [NOTES]: ['bottom', 0] }, FILES)).toStrictEqual(row(leaf(FILES), column(leaf(EDITOR), leaf(NOTES))))
    expect(broughtBack({ [FILES]: ['left', 0], [NOTES]: ['bottom', 0], [LINKS]: ['right', 0] }, FILES)).toStrictEqual(row(leaf(FILES), column(leaf(EDITOR), leaf(NOTES)), leaf(LINKS)))
  })

  it('brings a hidden right side back right of the note', () => {
    expect(broughtBack({ [FILES]: ['left', 0], [LINKS]: ['right', 0] }, LINKS)).toStrictEqual(row(leaf(FILES), leaf(EDITOR), leaf(LINKS)))
    expect(broughtBack({ [LINKS]: ['right', 0] }, LINKS)).toStrictEqual(row(leaf(EDITOR), leaf(LINKS)))
    expect(broughtBack({ [LINKS]: ['right', 0], [NOTES]: ['bottom', 0] }, LINKS)).toStrictEqual(row(column(leaf(EDITOR), leaf(NOTES)), leaf(LINKS)))
    expect(broughtBack({ [FILES]: ['left', 0], [NOTES]: ['bottom', 0], [LINKS]: ['right', 0] }, LINKS)).toStrictEqual(row(leaf(FILES), column(leaf(EDITOR), leaf(NOTES)), leaf(LINKS)))
  })

  it('brings a hidden bottom panel and a hidden view of main back under the note', () => {
    for (const at of ['bottom', 'main']) {
      expect(broughtBack({ [NOTES]: [at, 0] }, NOTES)).toStrictEqual(column(leaf(EDITOR), leaf(NOTES)))
      expect(broughtBack({ [FILES]: ['left', 0], [NOTES]: [at, 0], [LINKS]: ['right', 0] }, NOTES)).toStrictEqual(row(leaf(FILES), column(leaf(EDITOR), leaf(NOTES)), leaf(LINKS)))
    }
  })

  // The tree after these hidden views are shown again, one after another
  const shownAgain = (saved: unknown, ...keys: string[]) => keys.reduce((read, key) => {
    const back = showView(read, key, fit(read, () => ({}), { width: 1280, height: 775 }), () => ({}))
    if (!back.ok) throw new Error(`${key} did not come back`)
    return back.arrangement
  }, fromColumns(saved)!).root

  it('brings a hidden side and a hidden bottom back where the columns had them, in either order', () => {
    const under = column(leaf(EDITOR), leaf(NOTES))
    for (const [at, root] of [['left', row(leaf(FILES), under)], ['right', row(under, leaf(FILES))]] as const) {
      const saved = placed({ [FILES]: [at, 0], [NOTES]: ['bottom', 0] }, { hidden: [FILES, NOTES] })
      expect(shownAgain(saved, NOTES, FILES)).toStrictEqual(root)
      expect(shownAgain(saved, FILES, NOTES)).toStrictEqual(root)
    }
  })

  it('brings several hidden views of one side back as tabs of the first', () => {
    for (const [at, other, from] of [['left', 'right', 'left'], ['right', 'left', 'right']] as const) {
      const saved = placed({ [FILES]: [at, 0], [SEARCH]: [at, 1], [LINKS]: [other, 0] }, { hidden: [FILES, SEARCH] })
      expect(fromColumns(saved)!.shelf).toStrictEqual([
        { key: FILES, by: 'hand', place: { near: EDITOR, edge: from, up: 1 } },
        { key: SEARCH, by: 'hand', place: { near: FILES, edge: 'tab' } },
      ])
      const side = (...windows: Node[]) => (at === 'left' ? row(...windows, leaf(EDITOR), leaf(LINKS)) : row(leaf(LINKS), leaf(EDITOR), ...windows.reverse()))
      expect(shownAgain(saved, FILES, SEARCH)).toStrictEqual(side(tabbed(SEARCH, FILES, SEARCH)))
    }
  })

  it('brings hidden views of the bottom panel and of main back as tabs of one window under the note', () => {
    const saved = placed({ [NOTES]: ['bottom', 0], [LINKS]: ['main', 0] }, { hidden: [NOTES, LINKS] })
    expect(shownAgain(saved, NOTES, LINKS)).toStrictEqual(column(leaf(EDITOR), tabbed(LINKS, NOTES, LINKS)))
  })

  // Three views hidden from one side, then every way of showing them and putting them away again, seven presses deep. The
  // columns bring a view back to the side it was hidden from, among the tabs there, and show the one just asked for
  const hiddenThree = [FILES, SEARCH, HISTORY]
  const size = { width: 1280, height: 775 }
  const threeHidden = (at: 'left' | 'right') => {
    const places = { [FILES]: [at, 0], [SEARCH]: [at, 1], [HISTORY]: [at, 2], [LINKS]: [at === 'left' ? 'right' : 'left', 0] } as Record<string, [string, number]>
    return fromColumns(placed(places, { hidden: hiddenThree }))!
  }
  const wrongAfter = (at: 'left' | 'right', order: readonly string[]): string[] => {
    const wrong: string[] = []
    let arrangement = threeHidden(at)
    const done: string[] = []
    for (const key of order) {
      const back = showView(arrangement, key, fit(arrangement, () => ({}), size), () => ({}))
      if (!back.ok) return [`${done.join()} then ${key}: ${back.why}`]
      arrangement = back.arrangement
      done.push(key)
      const shownNow = hiddenThree.filter(each => leavesOf(arrangement.root).includes(each))
      const window = windowsOf(arrangement.root).find(each => each.key === key)
      const tabs = window?.tabs ?? (window === undefined ? [] : [window.key])
      const { windows } = fit(arrangement, () => ({}), size)
      const side = windows.get(key) !== undefined && (windows.get(key)!.x < windows.get(EDITOR)!.x ? 'left' : 'right')
      if ([...tabs].sort().join() !== [...shownNow].sort().join() || side !== at) wrong.push(`${done.join()}: ${side} with ${tabs.join()}`)
    }
    return wrong
  }
  const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]].map(order => order.map(i => hiddenThree[i]!))

  it('brings three hidden views of one side back as tabs of one window in every order of showing them', () => {
    for (const at of ['left', 'right'] as const) for (const order of orders) expect(wrongAfter(at, order)).toStrictEqual([])
  })

  it('brings them back so when the first one hidden is never shown again, its plugin gone', () => {
    for (const at of ['left', 'right'] as const) {
      expect(wrongAfter(at, [SEARCH, HISTORY])).toStrictEqual([])
      expect(wrongAfter(at, [HISTORY, SEARCH])).toStrictEqual([])
    }
  })

  it('brings a later view back to its side when the two before it were shown and put away again', () => {
    for (const at of ['left', 'right'] as const) {
      let arrangement = threeHidden(at)
      const show = (key: string) => {
        const back = showView(arrangement, key, fit(arrangement, () => ({}), size), () => ({}))
        if (!back.ok) throw new Error(back.why)
        arrangement = back.arrangement
      }
      show(FILES)
      show(SEARCH)
      arrangement = shelve(shelve(arrangement, FILES), SEARCH)
      show(HISTORY)
      expect(arrangement.root).toStrictEqual(at === 'left' ? row(leaf(HISTORY), leaf(EDITOR), leaf(LINKS)) : row(leaf(LINKS), leaf(EDITOR), leaf(HISTORY)))
    }
  })

  it('keeps every view on its side and in its window through any presses of show and put away', () => {
    const wrong: string[] = []
    for (const at of ['left', 'right'] as const) {
      const seen = new Set<string>()
      const walk = (arrangement: Arrangement, done: readonly string[], left: number) => {
        const state = JSON.stringify([arrangement.root, arrangement.shelf])
        if (left === 0 || wrong.length > 0 || seen.has(`${left}${state}`)) return
        seen.add(`${left}${state}`)
        for (const key of hiddenThree) {
          const here = leavesOf(arrangement.root).includes(key)
          const back = here ? null : showView(arrangement, key, fit(arrangement, () => ({}), size), () => ({}))
          const next = back === null ? shelve(arrangement, key) : back.ok ? back.arrangement : arrangement
          const trail = [...done, `${here ? 'put away' : 'show'} ${key}`]
          const together = windowsOf(next.root).filter(each => (each.tabs ?? [each.key]).some(view => hiddenThree.includes(view)))
          const { windows } = fit(next, () => ({}), size)
          const sides = together.map(each => windows.get(each.key)!.x < windows.get(EDITOR)!.x ? 'left' : 'right')
          if (back?.ok === false || together.length > 1 || sides.some(side => side !== at)) wrong.push(`${at}: ${trail.join(', ')}`)
          walk(next, trail, left - 1)
        }
      }
      walk(threeHidden(at), [], 7)
    }
    expect(wrong).toStrictEqual([])
  })

  it('keeps the stored order of views whose order ties', () => {
    expect(fromColumns(placed({ [SEARCH]: ['left', 1], [LINKS]: ['left', 0], [FILES]: ['left', 0], [HISTORY]: ['left', 0] }))?.root)
      .toStrictEqual(row(tabbed(LINKS, LINKS, FILES, HISTORY, SEARCH), leaf(EDITOR)))
  })

  it('keeps when each view was used and which the person placed', () => {
    const read = fromColumns(placed({ [FILES]: ['left', 0, true], [LINKS]: ['right', 0] }, { recent: { [LINKS]: 4, [FILES]: 2 } }))!
    expect([read.recent, read.byHand]).toStrictEqual([{ [LINKS]: 4, [FILES]: 2 }, [FILES]])
  })

  it('starts anew with no view placed or hidden and for a value that is no columns', () => {
    const fresh = { arrangement: withRoot(leaf(EDITOR)), from: 'none' }
    const values: unknown[] = [null, undefined, 5, 'x', [], {}, emptyArrangement(), { places: null }, { places: { constructor: { column: 'left', order: 0 } } }, { places: { [FILES]: { column: 'attic', order: 0 } } }]
    for (const saved of values) expect(openArrangement(saved)).toStrictEqual(fresh)
  })

  it('is read back as itself once stored, from what the column layout itself saves', () => {
    const saves: unknown[] = []
    const layout = startLayout({ draw: (_: UiNode) => {}, save: each => saves.push(json(each)), showNote: () => {} })
    const views = [FILES, SEARCH, LINKS, NOTES, HISTORY].map((key, at): LayoutView => {
      const [owner, name] = key.split('/') as [string, string]
      return { instance: `v${at + 1}`, owner, view: name, kind: 'view', size: {}, favorite: null, priority: null } as unknown as LayoutView
    })
    layout.loaded(null)
    layout.state({ views, editors: ['n1'], current: 'n1', width: 1280 } as unknown as Parameters<typeof layout.state>[0])
    layout.drop('v5', 'left', 1, 0)
    layout.drop('v2', 'main', 0, 0)
    layout.resized('rows', [500, 260])
    layout.event('bottom-toggle', 'click')
    layout.close('v1')
    expect(saves.length).toBeGreaterThanOrEqual(5)
    for (const saved of saves) {
      const opened = openArrangement(saved)
      expect(opened.from).toBe('columns')
      const views = [...JSON.stringify(opened.arrangement.root).matchAll(/"key":"([^"]+\/[^"]+)"|"tabs":\[([^\]]+)\]/g)].flatMap(found => (found[1] ?? found[2]!.replaceAll('"', '')).split(','))
      expect(new Set([...views, ...opened.arrangement.shelf.map(each => each.key)])).toEqual(new Set([FILES, SEARCH, LINKS, NOTES, HISTORY]))
      expect(readArrangement(json(opened.arrangement))).toStrictEqual(opened.arrangement)
    }
  })
})

describe('version 2 read by the column layout', () => {
  it('starts its columns anew, keeps when views were used and stores its own shape at the next change', () => {
    expect(readColumns(json(full))).toStrictEqual({ ...emptyArrangement(), recent: full.recent })
    const saves: unknown[] = []
    const layout = startLayout({ draw: () => {}, save: each => saves.push(json(each)), showNote: () => {} })
    layout.loaded(json(full))
    layout.state({
      views: [{ instance: 'v1', owner: 'file-explorer', view: 'files', kind: 'view', size: {}, favorite: null, priority: null }], editors: ['n1'], current: 'n1', width: 1280,
    } as unknown as Parameters<typeof layout.state>[0])
    expect(saves).toEqual([])
    layout.close('v1')
    expect(saves).toHaveLength(1)
    expect(saves[0]).not.toHaveProperty('version')
    expect(openArrangement(saves[0]).from).toBe('columns')
  })

  it('loses when views were used once the editor is among them', () => {
    expect(readColumns(json({ ...full, recent: { ...full.recent, [EDITOR]: 8 } })).recent).toStrictEqual({})
  })
})
