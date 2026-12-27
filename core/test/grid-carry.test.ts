import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type Arrangement, type Box, EDITOR, HEAD, type Key, leavesOf, MAX_SPLIT_DEPTH, type Node } from '../frontend/editor/layout/grid/index.ts'
import type { Direction, Point } from '../frontend/editor/layout/grid-page/zones.ts'
import { column, FILES, FOOT, HISTORY, leaf, LINKS, NOTE, pageOf, plain, row, SEARCH, stored, tabbed, view, WIDE } from './grid-page-fixture.ts'

// A window or a tab carried and dropped, by the pointer and by keys, with no DOM

type Page = ReturnType<typeof pageOf>
const [files, search, links, foot, history] = [view(FILES), view(SEARCH), view(LINKS), view(FOOT), view(HISTORY)]
const all = [files, links, foot]
const THREE = stored(row(leaf(FILES), column(NOTE, leaf(FOOT)), leaf(LINKS)))
const TABS = stored(row(tabbed(FILES, FILES, SEARCH, HISTORY), NOTE, leaf(LINKS)))
const tabs = [files, search, history, links]
const LARGE = { width: 1700, height: 1000 }

type Part = 'middle' | 'left' | 'right' | 'top' | 'bottom'
// A point in a part of a window, past its head and off the room's border
function at(page: Page, key: Key, part: Part = 'middle'): Point {
  const box: Box = page.size(key)!
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
  return { middle: { x, y }, left: { x: box.x + 20, y }, right: { x: box.x + box.width - 20, y }, top: { x, y: box.y + 30 }, bottom: { x, y: box.y + box.height - 20 } }[part]
}
const over = (page: Page) => {
  const { over } = page.grid.snapshot().carried!
  return over === null ? null : { ...over, words: plain(over.words) }
}
const line = (page: Page) => plain(page.grid.snapshot().said)
const said = (page: Page) => [plain(page.grid.snapshot().said), page.grid.snapshot().undo]
const boxes = (page: Page) => JSON.stringify([[...page.grid.snapshot().fitted.windows].sort(), [...page.grid.snapshot().fitted.strips].sort()])
const take = (page: Page, key: Key, whole = false) => page.grid.carryFrom(key, whole, { x: (page.size(key)?.x ?? 0) + 40, y: (page.size(key)?.y ?? 0) + 10 })
function drop(page: Page, point: Point): void {
  page.grid.carryTo(point)
  page.grid.carryEnd()
}
const shape = (node: Node): unknown => (node.kind === 'leaf' ? node.tabs ?? node.key : { [node.axis]: node.children.map(shape) })

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('a window dragged', () => {
  const drops: [Part, unknown, string][] = [
    ['left', { row: [LINKS, FILES, { column: [EDITOR, FOOT] }] }, 'links moved left of files'],
    ['right', { row: [FILES, LINKS, { column: [EDITOR, FOOT] }] }, 'links moved right of files'],
    ['top', { row: [{ column: [LINKS, FILES] }, { column: [EDITOR, FOOT] }] }, 'links moved above files'],
    ['bottom', { row: [{ column: [FILES, LINKS] }, { column: [EDITOR, FOOT] }] }, 'links moved under files'],
    ['middle', { row: [[FILES, LINKS], { column: [EDITOR, FOOT] }] }, 'links joined files'],
  ]
  it.each(drops)('goes to the %s of another, in one step that is said and taken back', (part, root, words) => {
    const page = pageOf(THREE, all, LARGE)
    const before = boxes(page)
    take(page, LINKS)
    page.grid.carryTo(at(page, FILES, part))
    const { box } = over(page)!
    // Nothing moves and nothing is written until it is let go
    expect([boxes(page), page.writes]).toEqual([before, []])
    page.grid.carryEnd()
    expect(shape(page.root())).toEqual(root)
    expect(page.writes).toHaveLength(1)
    expect(said(page)).toEqual([words, true])
    // It stands where the preview showed it
    expect(page.box(LINKS)).toEqual(box)
    expect(page.grid.focusWanted()).toBe(LINKS)
    expect(page.grid.undo()).toBe(true)
    expect([boxes(page), page.writes.at(-1)]).toEqual([before, THREE])
  })

  it('goes to the queue by the room’s border, by hand', () => {
    const page = pageOf(THREE, all)
    take(page, LINKS)
    page.grid.carryTo({ x: 400, y: WIDE.height - 3 })
    expect([over(page)!.target, line(page)]).toEqual(['shelf', 'links: to the queue'])
    page.grid.carryEnd()
    expect([page.waits(), ...said(page)]).toEqual([[[LINKS, 'hand']], 'links: to the queue', true])
    expect(page.grid.focusWanted()).toBeNull()
  })

  it('isn’t thrown to the queue by a slip on a head that stands at the border', () => {
    const page = pageOf(THREE, all)
    page.grid.carryFrom(FILES, true, { x: 40, y: 6 })
    page.grid.carryTo({ x: 4, y: 20 })
    expect(over(page)).toMatchObject({ target: FILES, home: true })
    // Nor further along its own head, only at the border past it
    page.grid.carryTo({ x: 200, y: 4 })
    expect(over(page)!.target).toBe(FILES)
    page.grid.carryTo({ x: 4, y: 300 })
    expect(over(page)!.target).toBe('shelf')
  })

  it('does nothing let go over itself or outside the room, and leaves no step', () => {
    for (const point of [null, { x: -5, y: 100 }, { x: 5000, y: 100 }]) {
      const page = pageOf(THREE, all)
      take(page, LINKS)
      drop(page, point ?? at(page, LINKS))
      expect([page.writes, ...said(page), page.grid.snapshot().carried]).toEqual([[], 'Nothing changed', false, null])
    }
  })

  it('names the windows it would fit as they are', () => {
    const page = pageOf(THREE, all)
    take(page, LINKS)
    expect(page.grid.snapshot().carried!.fitting).toEqual([FILES])
  })

  it('goes whole with every tab', () => {
    const page = pageOf(TABS, tabs, LARGE)
    take(page, FILES, true)
    drop(page, at(page, LINKS, 'bottom'))
    expect(shape(page.root())).toEqual({ row: [EDITOR, { column: [LINKS, [FILES, SEARCH, HISTORY]] }] })
    expect(line(page)).toBe('files, search and history moved under links')
  })
})

describe('what a drop refuses', () => {
  function refused(page: Page, key: Key, point: Point, name: string, words: string): void {
    const before = boxes(page)
    take(page, key)
    page.grid.carryTo(point)
    expect(over(page)).toMatchObject({ act: null, words })
    page.grid.carryEnd()
    expect([page.writes, boxes(page), ...said(page)]).toEqual([[], before, `${name}: ${words}`, false])
  }

  it('says that the note takes no tab, nor is thrown away', () => {
    const page = pageOf(THREE, all)
    refused(page, LINKS, at(page, EDITOR), 'links', 'the note keeps its own window, drop at its side')
    refused(page, EDITOR, { x: 400, y: WIDE.height - 3 }, 'Editor', 'the note stays here')
  })

  it('says that there is no room', () => {
    const page = pageOf(stored(row(leaf(FILES), NOTE)), [files], { width: 1000, height: 480 })
    refused(page, FILES, at(page, EDITOR, 'bottom'), 'files', 'no room')
  })

  it('says that windows would nest too deep, before storage would cut them', () => {
    let root: Node = NOTE
    const views = [links]
    for (let i = 0; i < MAX_SPLIT_DEPTH - 1; i++) {
      const key = `p/v${i}`
      views.push(view(key, { size: {} }))
      root = i % 2 === 0 ? row(root, leaf(key)) : column(root, leaf(key))
    }
    views.push(view('p/last', { size: {} }))
    const page = pageOf(stored(column(leaf(LINKS), root, leaf('p/last'))), views, { width: 20000, height: 20000 })
    refused(page, LINKS, at(page, 'p/v0', 'bottom'), 'links', `windows nest ${MAX_SPLIT_DEPTH} deep at most`)
  })
})

describe('a tab dragged', () => {
  it('leaves its window for a side of another, the rest staying', () => {
    const page = pageOf(TABS, tabs, LARGE)
    take(page, SEARCH)
    drop(page, at(page, LINKS, 'bottom'))
    expect(shape(page.root())).toEqual({ row: [[FILES, HISTORY], EDITOR, { column: [LINKS, SEARCH] }] })
    expect(line(page)).toBe('search moved under links')
  })

  it('leaves for a side of its own window, named by a tab that stays', () => {
    const page = pageOf(TABS, tabs, LARGE)
    take(page, FILES)
    drop(page, at(page, FILES, 'bottom'))
    expect(shape(page.root())).toEqual({ row: [{ column: [[SEARCH, HISTORY], FILES] }, EDITOR, LINKS] })
    expect(line(page)).toBe('files moved under search')
  })

  it('moves along its own tabs, with a line at the place and no box', () => {
    const page = pageOf(TABS, tabs, LARGE)
    const last = page.grid.snapshot().heads.get(FILES)!.tabs.at(-1)!
    take(page, FILES)
    page.grid.carryTo({ x: last.x + last.width - 2, y: 10 })
    expect(over(page)).toMatchObject({ target: FILES, zone: 'tab', at: 3, box: null, line: { y: 0, width: 2, height: HEAD } })
    expect(line(page)).toBe('files tab 3 of 3')
    page.grid.carryEnd()
    expect(shape(page.root())).toEqual({ row: [[SEARCH, HISTORY, FILES], EDITOR, LINKS] })
    expect(said(page)).toEqual(['files moved among its tabs', true])
  })

  it('joins another window at the place among its tabs', () => {
    const page = pageOf(TABS, tabs, LARGE)
    const second = page.grid.snapshot().heads.get(FILES)!.tabs[1]!
    take(page, LINKS)
    page.grid.carryTo({ x: second.x + 2, y: 10 })
    expect(line(page)).toBe('links joins files, the note moves, tab 2 of 4')
    page.grid.carryEnd()
    expect(shape(page.root())).toEqual({ row: [[FILES, LINKS, SEARCH, HISTORY], EDITOR] })
  })

  it('never joins the note’s tabs', () => {
    const page = pageOf(TABS, tabs, LARGE)
    take(page, SEARCH)
    page.grid.carryTo({ x: page.box(EDITOR)!.x + 30, y: 10 })
    expect(over(page)).toMatchObject({ target: EDITOR, zone: 'middle', act: null })
  })
})

describe('a window picked up by a key', () => {
  const steer = (page: Page, ...ways: Direction[]) => { for (const way of ways) page.grid.steer(way, false) }

  it('is aimed by the arrows, a window’s middle and then its side, and dropped', () => {
    const page = pageOf(THREE, all, LARGE)
    page.grid.carryFrom(LINKS, true, null)
    expect(line(page)).toBe('links picked up')
    expect(page.grid.snapshot().dragging).toBeNull()
    const aims = (['left', 'left', 'left', 'left', 'left', 'right', 'down'] as const).map(way => {
      steer(page, way)
      return [over(page)!.target, over(page)!.zone]
    })
    expect(aims).toEqual([[EDITOR, 'middle'], [EDITOR, 'left'], [FILES, 'middle'], [FILES, 'left'], ['shelf', 'middle'], [FILES, 'middle'], [FILES, 'bottom']])
    page.grid.carryEnd()
    expect(shape(page.root())).toEqual({ row: [{ column: [FILES, LINKS] }, { column: [EDITOR, FOOT] }] })
  })

  it('goes along the tabs of its own window by one place a press', () => {
    const page = pageOf(TABS, tabs, LARGE)
    page.grid.carryFrom(FILES, false, null)
    const places = (['right', 'right', 'right', 'left'] as const).map(way => {
      page.grid.steer(way, true)
      return line(page)
    })
    expect(places).toEqual(['files tab 2 of 3', 'files tab 3 of 3', 'files tab 3 of 3', 'files tab 2 of 3'])
    page.grid.carryEnd()
    expect(shape(page.root())).toEqual({ row: [[SEARCH, FILES, HISTORY], EDITOR, LINKS] })
  })

  it('put down says so, with nothing changed', () => {
    const page = pageOf(THREE, all)
    page.grid.carryFrom(LINKS, true, null)
    steer(page, 'left')
    expect(page.grid.undo()).toBe(true)
    expect([page.writes, ...said(page), page.grid.snapshot().carried]).toEqual([[], 'links put down where it was', false, null])
  })
})

describe('a window dragged and called off', () => {
  // Whether the same done with no drag changes the windows
  const ends: [string, boolean, (page: Page) => void][] = [
    ['by its undo', false, page => void page.grid.undo()],
    ['as the pointer is lost', false, page => void page.grid.callOff()],
    ['as the app window is resized', true, page => page.resize(1270)],
    ['as a view closes', true, page => page.run([files, foot])],
    ['as another view starts', true, page => page.run([...all, search])],
  ]
  it.each(ends)('%s', (_, moves, end) => {
    const [dragged, plain] = [pageOf(THREE, all), pageOf(THREE, all)]
    take(dragged, LINKS)
    dragged.grid.carryTo(at(dragged, FILES, 'bottom'))
    end(dragged)
    if (moves) end(plain)
    expect([dragged.grid.snapshot().carried, dragged.grid.snapshot().dragging, ...said(dragged)]).toEqual([null, null, 'Drag called off, nothing changed', false])
    // What the pointer still does is of no drag
    drop(dragged, at(dragged, FILES, 'left'))
    expect([boxes(dragged), dragged.writes]).toEqual([boxes(plain), []])
  })

  it('by its undo takes no older step back', () => {
    const page = pageOf(THREE, all)
    page.grid.putAway(FOOT)
    take(page, LINKS)
    page.grid.undo()
    expect(page.waits()).toEqual([[FOOT, 'hand']])
  })

  // Heard while a window is picked up by a key, which leaves the dividers to the pointer
  const dividers: [string, (page: Page) => void][] = [
    ['pressed', page => page.grid.divideFrom(page.divider())],
    ['moved by an arrow', page => page.grid.divideStep(page.divider(), 20)],
    ['that folds its window', page => page.grid.fold(page.divider())],
  ]
  it.each(dividers)('by a divider %s, so one thing is in hand at a time', (_, does) => {
    const page = pageOf(THREE, all)
    page.grid.carryFrom(LINKS, true, null)
    does(page)
    expect(page.grid.snapshot().carried).toBeNull()
  })
})

describe('the map', () => {
  it('ends with what is dropped in it, and leaves focus to who closes it', () => {
    const page = pageOf(THREE, all, LARGE)
    page.grid.arrange(true)
    expect([page.grid.snapshot().arranging, line(page)]).toEqual([true, ''])
    take(page, LINKS)
    drop(page, at(page, FILES, 'bottom'))
    expect([page.grid.snapshot().arranging, page.grid.focusWanted(), page.writes.length]).toEqual([false, null, 1])
  })

  it('has no tabs to aim at and puts down what is picked up as it closes', () => {
    const page = pageOf(TABS, tabs, LARGE)
    page.grid.arrange(true)
    take(page, LINKS)
    page.grid.carryTo({ x: 30, y: 20 })
    expect(over(page)).toMatchObject({ target: FILES, zone: 'left' })
    page.grid.arrange(false)
    expect([page.grid.snapshot().carried, page.grid.snapshot().arranging, page.writes]).toEqual([null, false, []])
  })
})

describe('a window let go anywhere in the room', () => {
  const everyView = ({ root, shelf }: Arrangement) => [...leavesOf(root), ...shelf.map(each => each.key)].sort()
  it('is lost nowhere, and does what was shown', () => {
    for (let x = 2; x < WIDE.width; x += 61) for (let y = 2; y < WIDE.height; y += 47) {
      const page = pageOf(THREE, all)
      take(page, FILES)
      page.grid.carryTo({ x, y })
      const { act, box } = over(page)!
      page.grid.carryEnd()
      const when = `${x},${y}`
      expect(everyView(page.grid.snapshot().arrangement), when).toEqual([EDITOR, FILES, FOOT, LINKS].sort())
      expect(page.writes, when).toHaveLength(act === null ? 0 : 1)
      if (act !== null && box !== null) expect(page.box(FILES), when).toEqual(box)
    }
  })
})
