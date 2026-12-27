import { describe, expect, it } from 'vitest'
import { type Arrangement, type Box, EDITOR, fit, HEAD, type Key, MAX_WINDOWS, type Node, shelve, shelveWindow, showView } from '../frontend/editor/layout/grid/index.ts'
import { shape } from '../frontend/editor/layout/grid/tree.ts'
import { GridPage } from '../frontend/editor/layout/grid-page/controller.ts'
import { FOLD_MS, OPEN_MS } from '../frontend/editor/layout/grid-page/motion.ts'
import { leftControls, OUTLINES, openedOf, outlinesOf, waitersOf } from '../frontend/editor/layout/grid-page/queue-layout.ts'
import type { ViewInfo } from '../frontend/editor/layout/grid-page/shapes.ts'
import { clockOf, column, FILES, FOOT, LINKS, leaf, NOTE, pageOf, plain, row, SEARCH, stored, tabbed, view, WIDE } from './grid-page-fixture.ts'

// The queue with no DOM: where its outlines and cards stand, what waits as one window, what moves and what brings one back.
// The page's clock is faked

const tall = { width: 260, height: 750 }
const inside = (inner: Box, outer: Box) => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height
const queueOf = (grid: GridPage) => grid.snapshot().queue
const item = (grid: GridPage, id: Key) => queueOf(grid).items.find(each => each.id === id)!
const boxesOf = (grid: GridPage) => [...grid.snapshot().fitted.windows].sort(([a], [b]) => a.localeCompare(b))

describe('the outlines at rest', () => {
  it('draws the first six at one scale, stacked low against the bottom of the left edge', () => {
    const { boxes, button } = outlinesOf(Array.from({ length: 8 }, () => tall), WIDE, [])
    expect(boxes).toHaveLength(OUTLINES)
    expect(new Set(boxes.map(each => `${each.width}x${each.height}`)).size).toBe(1)
    expect(boxes.every(each => inside(each, button))).toBe(true)
    expect(button.x).toBe(0)
    expect(button.y + button.height).toBe(WIDE.height)
  })

  it('moves to a free part of the edge, never over a control of hetu’s', () => {
    const { button } = outlinesOf([tall, tall], WIDE, [{ from: 700, to: 776 }, { from: 0, to: 24 }])
    expect(button.y + button.height).toBeLessThanOrEqual(700)
    expect(button.y).toBeGreaterThanOrEqual(24)
  })

  it('counts the heads, strips and dividers at the left edge as controls, and no other', () => {
    const box = (x: number, y: number, height: number) => ({ x, y, width: 24, height })
    const fitted = {
      windows: new Map([[FILES, box(0, 0, 300)], [EDITOR, box(200, 0, 776)]]),
      strips: new Map([[LINKS, { ...box(0, 309, 467), edge: 'left' as const }]]),
      dividers: [{ axis: 'column' as const, index: 0, path: [], box: box(0, 300, 9) }], queued: [],
    }
    expect(leftControls(fitted as never, new Map([[FILES, { rows: 2, tabs: [], more: null }]]), () => 100)).toEqual([
      { from: 0, to: 2 * HEAD }, { from: 309, to: 409 }, { from: 300, to: 309 },
    ])
  })
})

describe('the open queue', () => {
  it('draws the cards at 0.6 at most, wrapped in rows inside the room', () => {
    const { scale, boxes } = openedOf(Array.from({ length: 8 }, () => ({ width: 700, height: 200 })), WIDE)
    expect(scale).toBeLessThanOrEqual(0.6)
    expect(boxes.every(each => inside(each, { x: 0, y: 0, ...WIDE }))).toBe(true)
    expect(new Set(boxes.map(each => each.y)).size).toBeGreaterThan(1)
  })

  it('scrolls when the least scale is still too tall', () => {
    expect(openedOf(Array.from({ length: 30 }, () => tall), { width: 700, height: 500 }).height).toBeGreaterThan(500)
  })
})

describe('what waits as one window', () => {
  const was = { box: { x: 0, y: 0, width: 0.2, height: 1 }, px: { width: 260, height: 776 }, beside: {}, tabs: [FILES, LINKS], shown: LINKS }
  const arrangement: Arrangement = stored(NOTE, { shelf: [{ key: FILES, by: 'hand', was }, { key: LINKS, by: 'hand', was }] })

  it('keeps views that left as tabs of one window together, the one that was shown in front', () => {
    expect(waitersOf(arrangement, [], () => true)).toEqual([{ id: FILES, keys: [FILES, LINKS], shown: LINKS, by: 'hand', inTree: false, was }])
  })

  it('leaves out a view whose plugin runs nothing', () => {
    expect(waitersOf(arrangement, [], key => key !== LINKS)).toMatchObject([{ keys: [FILES], shown: FILES }])
    expect(waitersOf(arrangement, [], () => false)).toEqual([])
  })

  it('counts a window left in the tree with no room once, with all its tabs', () => {
    expect(waitersOf(stored(row(NOTE, tabbed(LINKS, FILES, LINKS))), [LINKS], () => true)).toEqual([{ id: LINKS, keys: [FILES, LINKS], shown: LINKS, by: 'room', inTree: true }])
    expect(waitersOf(stored(row(NOTE, tabbed(LINKS, FILES, LINKS))), [LINKS], key => key === FILES)).toMatchObject([{ keys: [FILES], shown: FILES }])
    expect(waitersOf(stored(row(NOTE, leaf(LINKS))), [LINKS], () => false)).toEqual([])
  })
})

describe('a window of several that waits', () => {
  it('waits as one still once a view put away before it is back, with nothing kept of what it was', () => {
    const whole = shelveWindow(shelve(stored(row(tabbed(FILES, FILES, SEARCH), NOTE, leaf(LINKS))), LINKS), FILES)
    const ids = (arrangement: Arrangement) => waitersOf(arrangement, [], () => true).map(each => each.keys)
    expect(ids(whole)).toEqual([[LINKS], [FILES, SEARCH]])
    const done = showView(whole, LINKS, fit(whole, () => ({}), WIDE), () => ({}))
    expect(done.ok && ids(done.arrangement)).toEqual([[FILES, SEARCH]])
  })
})

describe('the queue moving on the page', () => {
  const make = (reduced = false, views: ViewInfo[] = [view(FILES), view(LINKS)]) => {
    const { clock, after } = clockOf(reduced)
    return { ...pageOf(stored(row(leaf(FILES), NOTE, leaf(LINKS))), views, WIDE, clock), after, views }
  }

  it('shrinks a window put away into its outline, from the body it stood as', () => {
    const { grid, after, box } = make()
    const stood = box(FILES)!
    grid.putAway(FILES)
    expect(item(grid, FILES)).toMatchObject({ show: 1, box: { ...stood, y: stood.y + HEAD, height: stood.height - HEAD } })
    after(FOLD_MS / 2)
    expect(item(grid, FILES).box.width).toBeLessThan(stood.width)
    after(FOLD_MS)
    expect(item(grid, FILES).show).toBe(0)
    expect(inside(item(grid, FILES).box, queueOf(grid).button)).toBe(true)
    expect(queueOf(grid).moving).toBe(false)
  })

  it('opens and closes on the clock, and at once with reduced motion', () => {
    const { grid, after } = make()
    grid.putAway(FILES)
    after(FOLD_MS + 1)
    grid.openQueue(true)
    expect(queueOf(grid)).toMatchObject({ open: true, moving: true, veil: 0 })
    after(OPEN_MS + 1)
    expect(queueOf(grid)).toMatchObject({ moving: false, veil: 1 })
    grid.openQueue(false)
    expect(queueOf(grid)).toMatchObject({ open: false, moving: true, veil: 1 })
    after(FOLD_MS + 1)
    expect(queueOf(grid)).toMatchObject({ moving: false, veil: 0 })

    const still = make(true).grid
    still.putAway(FILES)
    still.openQueue(true)
    expect(queueOf(still)).toMatchObject({ open: true, moving: false, veil: 1 })
  })

  it('takes an item from where it stands as the queue is closed half open', () => {
    const { grid, after } = make()
    grid.putAway(FILES)
    after(FOLD_MS + 1)
    grid.openQueue(true)
    after(OPEN_MS / 2)
    const half = item(grid, FILES).box
    grid.openQueue(false)
    expect(item(grid, FILES).box).toEqual(half)
  })

  it('goes back to its window as it is brought back, and is gone once it is there', () => {
    const { grid, after, box } = make()
    grid.putAway(FILES)
    after(FOLD_MS + 1)
    grid.openQueue(true)
    after(OPEN_MS + 1)
    grid.bringBack(FILES)
    expect(queueOf(grid)).toMatchObject({ open: false, count: 0, moving: true })
    expect(item(grid, FILES)).toMatchObject({ leaving: true, show: 1 })
    after(OPEN_MS - 1)
    expect(Math.abs(item(grid, FILES).box.width - box(FILES)!.width)).toBeLessThan(2)
    after(2)
    expect(queueOf(grid)).toMatchObject({ items: [], moving: false, veil: 0 })
  })

  it('drops an item whose plugin closes the view on its way back', () => {
    const { grid, after, run, views } = make()
    grid.putAway(FILES)
    after(FOLD_MS + 1)
    grid.bringBack(FILES)
    after(10)
    expect(item(grid, FILES).leaving).toBe(true)
    run(views.filter(each => each.key !== FILES))
    expect(queueOf(grid).items).toEqual([])
  })

  it('moves nothing by itself as the app window is resized', () => {
    const { grid, resize } = make()
    grid.putAway(FILES)
    grid.openQueue(true)
    resize(1000)
    expect(queueOf(grid)).toMatchObject({ open: true, moving: false, veil: 1 })
  })

  it('closes once its last window goes, and does not open with none', () => {
    const { grid, run, views } = make(true)
    grid.openQueue(true)
    expect(queueOf(grid).open).toBe(false)
    grid.putAway(FILES)
    grid.openQueue(true)
    run(views.filter(each => each.key !== FILES))
    expect(queueOf(grid)).toMatchObject({ open: false, count: 0, items: [], veil: 0 })
    run(views)
    expect(queueOf(grid)).toMatchObject({ open: false, count: 1 })
  })

  it('gives way to the map, and the map to it', () => {
    const { grid } = make(true)
    grid.putAway(FILES)
    grid.openQueue(true)
    grid.arrange(true)
    expect([queueOf(grid).open, grid.snapshot().arranging]).toEqual([false, true])
    grid.openQueue(true)
    expect([queueOf(grid).open, grid.snapshot().arranging]).toEqual([true, false])
  })

  it('uses no window under it for a press while it is open', () => {
    const { grid, box } = make(true)
    grid.putAway(FILES)
    grid.openQueue(true)
    const { current } = grid.snapshot()
    const at = box(LINKS)!
    grid.pressedAt({ x: at.x + 5, y: at.y + 5 })
    expect(grid.snapshot().current).toBe(current)
  })
})

describe('a window brought back', () => {
  const root = row(column(leaf(FILES), leaf(FOOT)), NOTE, leaf(LINKS))
  const views = [view(FILES), view(FOOT), view(LINKS), view(SEARCH)]
  const make = () => pageOf(stored(root), views, WIDE, clockOf(true).clock)

  it('stands where it stood, in one step that is taken back', () => {
    const { grid, writes } = make()
    const before = boxesOf(grid)
    grid.putAway(FOOT)
    const away = JSON.stringify(writes.at(-1))
    grid.bringBack(FOOT)
    expect(boxesOf(grid)).toEqual(before)
    expect(grid.snapshot()).toMatchObject({ undo: true, current: FOOT })
    expect(plain(grid.snapshot().said)).toBe('footnotes is back')
    expect(grid.focusWanted()).toBe(FOOT)
    expect(grid.undo()).toBe(true)
    expect(JSON.stringify(writes.at(-1))).toBe(away)
    expect(grid.snapshot().waiting.map(each => each.key)).toEqual([FOOT])
  })

  // A title is a plugin's own text, on its card and in the bar
  it('is named with its owner where its title reads as another’s or as hetu’s own words', () => {
    const { grid } = pageOf(stored(root), [view(FILES, { title: 'Links', name: 'Links' }), view(FOOT, { title: 'the queue', name: 'the queue' }), view(LINKS, { title: 'Links', name: 'Links' }), view(SEARCH)], WIDE, clockOf(true).clock)
    for (const id of [FILES, FOOT, LINKS]) grid.putAway(id)
    expect([FILES, FOOT, LINKS].map(id => [item(grid, id).title, item(grid, id).owner])).toEqual([['Links', 'file-explorer'], ['the queue', 'footnotes'], ['Links', 'links']])
    const said = [LINKS, FOOT].map(id => {
      grid.bringBack(id)
      return grid.snapshot().said
    })
    expect(said).toEqual(['links · \u2068Links\u2069 is back', 'footnotes · \u2068the queue\u2069 is back'])
  })

  it('stands where its outline stood, whatever changed meanwhile', () => {
    const { grid, box } = make()
    grid.putAway(FOOT)
    grid.putAway(LINKS)
    grid.putAway(FILES)
    for (const id of [LINKS, FOOT, FILES]) {
      grid.openQueue(true)
      grid.pointAt(id)
      const outline = queueOf(grid).preview!
      grid.bringBack(id)
      expect(queueOf(grid).open, id).toBe(false)
      expect(box(id), id).toEqual(outline)
      expect(queueOf(grid).preview).toBeNull()
    }
  })

  it('stays in the open queue with no room for it, and nothing older is taken back', () => {
    const narrow = pageOf(stored(NOTE, { shelf: [{ key: LINKS, by: 'hand' }] }), [view(LINKS)], { width: 330, height: 200 }, clockOf(true).clock)
    const { grid, writes } = narrow
    grid.openQueue(true)
    grid.bringBack(LINKS)
    expect(queueOf(grid)).toMatchObject({ open: true, count: 1 })
    expect(grid.snapshot().undo).toBe(false)
    expect(plain(grid.snapshot().said)).toBe('links stays in the queue: no room for it')
    expect(writes).toEqual([])
  })

  it('sends no other window away as a tab of one that would then ask for more', () => {
    const WIDE_VIEW = 'p/wide'
    const { grid, box } = pageOf(stored(row(leaf(LINKS), leaf(FILES), NOTE), { shelf: [{ key: WIDE_VIEW, by: 'hand' }] }),
      [view(LINKS), view(FILES), view(WIDE_VIEW, { size: { width: { min: 400 } } })], { width: 960, height: 420 }, clockOf(true).clock)
    grid.bringBack(WIDE_VIEW)
    expect([box(LINKS), box(FILES)].every(each => each !== undefined)).toBe(true)
    expect(grid.snapshot().waiting.map(each => each.key).filter(key => key !== WIDE_VIEW)).toEqual([])
  })

  it('changes nothing for a window that no longer waits', () => {
    const { grid } = make()
    grid.putAway(FOOT)
    const before = grid.snapshot()
    grid.bringBack(FILES)
    expect(grid.snapshot()).toMatchObject({ said: before.said, undo: true, arrangement: before.arrangement })
  })

  it('stands in its whole column again beside two that were put away before it and came back first', () => {
    const { grid, box } = pageOf(stored(row(column(NOTE, leaf(FOOT)), leaf(LINKS))), [view(FOOT), view(LINKS)])
    const stood = [EDITOR, FOOT, LINKS].map(key => box(key))
    for (const key of [FOOT, LINKS]) grid.putAway(key)
    for (const key of [FOOT, LINKS]) grid.bringBack(key)
    expect([EDITOR, FOOT, LINKS].map(key => box(key))).toEqual(stood)
  })

  it('is said to be back by the title it has now, changed since its outline was drawn', () => {
    const files = view(FILES)
    const { grid, run } = pageOf(stored(row(leaf(FILES), NOTE)), [files])
    grid.putAway(FILES)
    grid.openQueue(true)
    grid.pointAt(FILES)
    run([{ ...files, title: 'Renamed' }])
    grid.bringBack(FILES)
    expect(plain(grid.snapshot().said)).toContain('Renamed')
  })

  it('says its frame reloaded itself where nothing of it shows for that, and not that it wasn’t opened', () => {
    const { grid, sync } = (() => {
      let size: { width: number, height: number } | 'removed' | null = null
      const grid = new GridPage({ save: () => {}, kept: () => [], measure: words => words.length * 7.2, drawnSize: () => size })
      grid.sync([view(FILES)], ['n1'], WIDE)
      grid.load(stored(row(leaf(FILES), NOTE)))
      grid.putAway(FILES)
      return { grid, sync: (now: typeof size) => { size = now; grid.redraw() } }
    })()
    expect(item(grid, FILES)).toMatchObject({ opened: false, removed: false })
    sync({ width: 260, height: 750 })
    expect(item(grid, FILES)).toMatchObject({ opened: true, removed: false })
    sync('removed')
    expect(item(grid, FILES)).toMatchObject({ opened: true, removed: true })
  })

  // The click and the outline before it, with as many windows as a tree holds. Every fit asks each window's size
  it('asks a size so many times at most with 64 windows, the click with no place worked out again', () => {
    const keys = Array.from({ length: MAX_WINDOWS - 1 }, (_, i) => `plugin-${i}/view`)
    const rows: Node[] = []
    for (let i = 0; i < keys.length; i += 8) rows.push(column(...keys.slice(i, i + 8).map(leaf)))
    let asks = 0
    const size = { width: { min: 60, preferred: 100 }, height: { min: 40, preferred: 80 } }
    const views = keys.map(key => Object.defineProperty(view(key), 'size', { get: () => { asks++; return size } }))
    const { grid } = pageOf(stored(row(NOTE, ...rows)), views, { width: 2400, height: 1400 }, clockOf(true).clock)
    const id = keys[10]!
    grid.putAway(id)
    grid.openQueue(true)
    const counted = (act: () => void) => {
      asks = 0
      act()
      return asks
    }
    const [outline, click] = [counted(() => grid.pointAt(id)), counted(() => grid.bringBack(id))]
    expect(grid.snapshot().fitted.windows.has(id)).toBe(true)
    // About 3,900 each, and the click about twice that where it works its place out anew
    expect([outline > 0, outline < 6000, click < 6000]).toEqual([true, true, true])
  })
})

describe('windows brought back from the queue on the page', () => {
  const stackOf = (keys: readonly Key[], sizes?: number[]): Node => ({ kind: 'split', axis: 'column', children: keys.map(leaf), ...(sizes === undefined ? {} : { sizes }) })
  // Put away one after the other and brought back in the order given, by the queue or as their shortcuts do
  const gone = (root: Node, away: readonly Key[], back: readonly Key[], by: 'bringBack' | 'show') => {
    const page = pageOf(stored(root), [FILES, SEARCH, LINKS].map(key => view(key)))
    const tall = () => [FILES, SEARCH, LINKS].map(key => page.box(key)?.height)
    const before = tall()
    for (const key of away) page.grid.putAway(key)
    for (const key of back) page.grid[by](key)
    return { before, after: tall() }
  }

  it.each(['bringBack', 'show'] as const)('are as tall in their stack as before, whichever left it last and alone: %s', by => {
    const two = row(stackOf([FILES, SEARCH]), NOTE, leaf(LINKS))
    expect(gone(two, [FILES, SEARCH], [FILES, SEARCH], by)).toEqual({ before: [384, 383, 776], after: [384, 383, 776] })
    const three = gone(row(stackOf([FILES, SEARCH, LINKS]), NOTE), [FILES, SEARCH, LINKS], [FILES, SEARCH, LINKS], by)
    expect(three.after).toEqual(three.before)
    const byHand = gone(row(stackOf([FILES, SEARCH], [200, 567]), NOTE, leaf(LINKS)), [FILES, SEARCH], [FILES, SEARCH], by)
    expect(byHand).toEqual({ before: [200, 567, 776], after: [200, 567, 776] })
  })

  it('stand where they stood round one whose plugin closed and opened again meanwhile', () => {
    const IMAGES = 'images/images'
    const root = column(row(leaf(FILES), column(NOTE, leaf(FOOT))), leaf(LINKS), leaf(IMAGES))
    const views = [FILES, FOOT, LINKS, IMAGES].map(key => view(key))
    const page = pageOf(stored(root), views, { width: 1280, height: 1400 })
    page.run(views.slice(1))
    page.grid.putAway(FOOT)
    page.grid.putAway(LINKS)
    page.run(views)
    page.grid.bringBack(LINKS)
    page.grid.bringBack(FOOT)
    expect(shape(page.root())).toBe(shape(root))
  })
})
