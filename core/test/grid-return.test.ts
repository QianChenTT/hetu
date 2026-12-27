import { describe, expect, it } from 'vitest'
import { type Arrangement, EDITOR, type Key, type Node, regrow, remembered, returnTo, shelve, type Size } from '../frontend/editor/layout/grid/index.ts'
import { lay } from '../frontend/editor/layout/grid/fit.ts'

// Bringing a window back from the queue by best fit: each row is a layout, a view put away, what changed while it
// waited and where it lands
const FILES = 'file-explorer/files'
const LINKS = 'links/links'
const FOOT = 'footnotes/footnotes'
const SEARCH = 'search/search'

const sizeOf = (key: Key): Size => key === EDITOR ? { width: { min: 480 }, height: { min: 384 } }
  : key === FOOT ? { width: { min: 160 }, height: { min: 96, preferred: 200 } } : { width: { min: 160, preferred: 260, max: 480 } }

const leaf = (key: Key): Node => ({ kind: 'leaf', key })
const tabbed = (...keys: Key[]): Node => ({ kind: 'leaf', key: keys[0]!, tabs: keys })
const split = (axis: 'row' | 'column', ...children: Node[]): Node => ({ kind: 'split', axis, children })
const holding = (root: Node): Arrangement => ({ version: 2, root, shelf: [], folded: [], recent: {}, byHand: [] })

const WIDE = { width: 1280, height: 775 }
const laid = (arrangement: Arrangement, room = WIDE) => lay(arrangement, sizeOf, room).fitted
// Put away, the queue keeping what the window was
const away = (arrangement: Arrangement, key: Key): Arrangement => remembered(shelve(arrangement, key), arrangement, laid(arrangement), WIDE, sizeOf)

const back = (arrangement: Arrangement, key: Key, room = WIDE, side: 'left' | 'right' | 'under' = 'left') => {
  const was = arrangement.shelf.find(each => each.key === key)?.was
  return returnTo({ keys: [key], shown: key, side, ...(was === undefined ? {} : { was }) }, { arrangement, fitted: laid(arrangement, room), room, sizeOf, options: {} })
}
const landed = (done: ReturnType<typeof back>) => done.ok ? { how: done.how, ...done.landing } : { how: 'stays' }

const SPLIT = holding(split('row', leaf(FILES), split('column', leaf(EDITOR), leaf(FOOT)), leaf(LINKS)))

const rows: { name: string, from: Arrangement, key: Key, then?: (waiting: Arrangement) => Arrangement, room?: typeof WIDE, lands: Record<string, unknown> }[] = [
  { name: 'nothing changed: the left column exactly, at its px', from: SPLIT, key: FILES, lands: { how: 'same-spot' } },
  { name: 'nothing changed: the right column exactly', from: SPLIT, key: LINKS, lands: { how: 'same-spot' } },
  { name: 'nothing changed: under the note exactly', from: SPLIT, key: FOOT, lands: { how: 'same-spot' } },
  { name: 'a neighbour went too: still under the note, on its old side', from: SPLIT, key: FOOT, then: waiting => away(waiting, LINKS), lands: { x: 269, height: 200, width: 1011 } },
  { name: 'the window it stood among tabs with is there: back among them', from: holding(split('row', tabbed(FILES, SEARCH), leaf(EDITOR))), key: SEARCH, lands: { how: 'tabs', x: 0 } },
  { name: 'its tab mate went too: a place of its own on the old side', from: holding(split('row', tabbed(FILES, SEARCH), leaf(EDITOR))), key: SEARCH, then: waiting => away(waiting, FILES), lands: { x: 0, width: 260 } },
  { name: 'it never had a place: its preferred width on the side it starts on', from: { ...holding(split('row', leaf(EDITOR), leaf(LINKS))), shelf: [{ key: FILES, by: 'hand' }] }, key: FILES, lands: { how: 'placed', x: 0, width: 260 } },
  { name: 'no room left to stand in: a tab of the nearest window', from: holding(split('row', leaf(FILES), leaf(EDITOR), leaf(LINKS))), key: FILES, room: { width: 700, height: 300 }, lands: { how: 'joined' } },
  { name: 'no window to join and no room: it stays', from: holding(split('row', leaf(FILES), leaf(EDITOR))), key: FILES, room: { width: 500, height: 400 }, lands: { how: 'stays' } },
]

describe('a window coming back from the queue', () => {
  it('goes to the side it names when it never had a place, whatever height it declares', () => {
    const waiting = (key: Key): Arrangement => ({ ...holding(split('row', leaf(EDITOR), leaf(LINKS))), shelf: [{ key, by: 'hand' }] })
    expect(landed(back(waiting(FOOT), FOOT, WIDE, 'left'))).toMatchObject({ x: 0, y: 0, height: WIDE.height })
    expect(landed(back(waiting(FOOT), FOOT, WIDE, 'under'))).toMatchObject({ x: 0, height: 200 })
  })

  it.each(rows)('$name', ({ from, key, then, room, lands }) => {
    const put = from.shelf.some(each => each.key === key) ? from : away(from, key)
    const waiting = then === undefined ? put : then(put)
    // Exactly means the very box it had
    expect(landed(back(waiting, key, room))).toMatchObject(lands.how === 'same-spot' ? { ...lands, ...laid(from).windows.get(key) } : lands)
  })

  it('takes its place off the shelf and counts as used, the others left waiting', () => {
    const done = back(away(away(SPLIT, FILES), LINKS), FILES)
    expect(done.ok && done.arrangement.shelf.map(each => each.key)).toEqual([LINKS])
    expect(done.ok && done.arrangement.recent[FILES]).toBeGreaterThan(0)
  })

  it('keeps of a window that leaves its box as shares of the room, its px, neighbours and tabs', () => {
    expect(away(SPLIT, LINKS).shelf[0]!.was).toEqual({
      box: { x: 1020 / 1280, y: 0, width: 260 / 1280, height: 1 }, px: { width: 260, height: 775 }, beside: { left: [EDITOR, FOOT] }, tabs: [LINKS], shown: LINKS,
    })
  })
})

describe('what a window that comes back costs', () => {
  // 62 windows beside the note and the one that comes, the most a tree holds
  const views = Array.from({ length: 63 }, (_, i) => `p/v${i}`)
  const columns = Array.from({ length: 16 }, (_, i) => split('column', ...views.slice(i * 4, i * 4 + 4).map(leaf)))
  const full = holding(split('row', ...columns, leaf(EDITOR)))

  // Every fit asks each window's size, so the asks count the places tried and the work of each. With no cap on the places and the
  // tabs tried they were about 337,000 and 19,500, and 567,000 where nothing takes it
  it.each([[12000, 'placed', 150_000], [1440, 'joined', 14_000], [1440, 'stays', 200_000]])('is under so many asks of a size among 64 in a room %i wide, with every place to score', (width, how, most) => {
    const room = { width, height: 900 }
    let asks = 0
    // One too wide for any window is tried as a tab of each near it
    const small = (key: Key): Size => {
      asks++
      return how === 'stays' && key === 'p/v5' ? { width: { min: 20_000 } } : {}
    }
    const gone = shelve(full, 'p/v5')
    const from = { ...gone, shelf: [{ key: 'p/v5', by: 'hand' as const }] }
    const fitted = lay(from, small, room).fitted
    const was = { box: { x: 0.1, y: 0.2, width: 0.05, height: 0.25 }, px: { width: 200, height: 220 }, beside: {}, tabs: ['p/v5'], shown: 'p/v5' }
    asks = 0
    expect(returnTo({ keys: ['p/v5'], shown: 'p/v5', side: 'left', was }, { arrangement: from, fitted, room, sizeOf: small, options: {} })).toMatchObject(how === 'stays' ? { ok: false } : { ok: true, how })
    expect(asks).toBeLessThan(most)
  })
})

describe('what a window that comes back costs while many wait', () => {
  it('measures none among more windows than a page holds, however many wait', () => {
    const views = Array.from({ length: 90 }, (_, i) => `p/v${i}`)
    let asks = 0
    const small = (): Size => {
      asks++
      return {}
    }
    const was = { box: { x: 0, y: 0, width: 0.1, height: 1 }, px: { width: 160, height: 900 }, beside: {}, tabs: [], shown: '' }
    const shelf = views.map((key, i) => ({ key, by: 'hand' as const, place: { near: i === 0 ? EDITOR : views[i - 1]!, edge: 'right' as const }, was: { ...was, tabs: [key], shown: key } }))
    const from = { ...holding(leaf(EDITOR)), shelf }
    const room = { width: 20_000, height: 900 }
    const fitted = lay(from, small, room).fitted
    asks = 0
    expect(returnTo({ keys: ['p/v0'], shown: 'p/v0', side: 'right', was: shelf[0]!.was }, { arrangement: from, fitted, room, sizeOf: small, options: {} })).toMatchObject({ ok: true })
    // About 178,000, and twice that with all of them measured
    expect(asks).toBeLessThan(250_000)
  })

  // Each step of a window made larger asks this of every view that waits, so a measure of all the others for each would stop hetu
  it('measures none for the views that come back by themselves as hetu grows', () => {
    const views = Array.from({ length: 40 }, (_, i) => `p/v${i}`)
    let asks = 0
    const wide = (key: Key): Size => {
      asks++
      return key === EDITOR ? { width: { min: 480 } } : { width: { min: 160 } }
    }
    const was = { box: { x: 0, y: 0, width: 0.1, height: 1 }, px: { width: 160, height: 900 }, beside: {}, tabs: [], shown: '' }
    const shelf = views.map((key, i) => ({ key, by: 'room' as const, place: { near: i === 0 ? EDITOR : views[i - 1]!, edge: 'right' as const }, was: { ...was, tabs: [key], shown: key } }))
    regrow({ ...holding(leaf(EDITOR)), shelf }, wide, { width: 500, height: 900 })
    // About 700, and 7,000,000 with each measured
    expect(asks).toBeLessThan(20_000)
  })
})

describe('where a window stood, once what stood beside it moved', () => {
  it('is its place no more on a side where none of those on screen is beside it, so every place is weighed', () => {
    const between = away(holding(split('row', leaf(EDITOR), leaf(LINKS), leaf(FILES))), LINKS)
    expect(back(between, LINKS)).toMatchObject({ ok: true, how: 'same-spot' })
    // Files went to the note's other side since
    expect(back({ ...between, root: split('row', leaf(FILES), leaf(EDITOR)) }, LINKS)).toMatchObject({ ok: true, how: 'placed' })
    // One that waits too says nothing of the place
    expect(back(away(between, FILES), LINKS)).toMatchObject({ ok: true, how: 'same-spot' })
  })
})
