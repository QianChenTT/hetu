import { isDeepStrictEqual } from 'node:util'
import { describe, expect, it } from 'vitest'
import { type Arrangement, EDITOR, fit, type Key, leavesOf, type Node, regrow, remembered, returnTo, shelve, shelveForRoom, showView, type Size, tidy } from '../frontend/editor/layout/grid/index.ts'
import { arrangementOf, shape, tabsOf, windowOf, without } from '../frontend/editor/layout/grid/tree.ts'
import { column, FILES, FOOT, HISTORY, leaf, LINKS, NOTE, row, SEARCH, tabbed } from './grid-page-fixture.ts'

// Views put away in any order and brought back in any order: after each one that comes back the windows stand as they did at the
// start, without the ones still away

const IMAGES = 'images/images'
const ROOM = { width: 2400, height: 1500 }
const WANTS: Record<Key, Size> = {
  [FILES]: { width: { min: 160, preferred: 260 } }, [SEARCH]: { width: { min: 160, preferred: 280 } }, [LINKS]: { width: { min: 200, preferred: 280 } },
  [FOOT]: { height: { min: 120, preferred: 200 } }, [HISTORY]: { width: { min: 200, preferred: 300 } },
}
const sizeOf = (key: Key): Size => WANTS[key] ?? {}
const laid = (arrangement: Arrangement) => fit(arrangement, sizeOf, ROOM)
const away = (arrangement: Arrangement, key: Key) => remembered(shelve(arrangement, key), arrangement, laid(arrangement), ROOM, sizeOf)

const orders = (views: readonly Key[], many: number): Key[][] =>
  many === 0 ? [[]] : views.flatMap(view => orders(views.filter(each => each !== view), many - 1).map(rest => [view, ...rest]))

// Thousands of orders a tree, in seconds
const WALK = 60_000

const TREES: Record<string, Node> = {
  'a row with two under the note': row(leaf(FILES), leaf(SEARCH), column(NOTE, row(leaf(FOOT), leaf(IMAGES))), leaf(LINKS), leaf(HISTORY)),
  'one under a row that holds the note': row(leaf(HISTORY), column(row(leaf(FILES), NOTE), leaf(LINKS))),
  'two under a row that holds the note': column(row(leaf(FILES), column(NOTE, leaf(FOOT))), leaf(LINKS), leaf(IMAGES)),
  'a stack beside the note': row(column(leaf(FILES), leaf(SEARCH)), column(NOTE, leaf(FOOT)), leaf(LINKS)),
  'parts four deep': row(column(row(leaf(FILES), leaf(SEARCH)), leaf(LINKS)), column(NOTE, row(leaf(FOOT), column(leaf(IMAGES), leaf(HISTORY))))),
  'a stack of three': row(column(leaf(FILES), leaf(SEARCH), leaf(HISTORY)), NOTE),
  'a stack of three sized by hand': row({ kind: 'split', axis: 'column', children: [leaf(FILES), leaf(SEARCH), leaf(HISTORY)], sizes: [250, 420, 812] }, NOTE),
  'a stack sized by hand on both axes': row({ kind: 'split', axis: 'column', children: [row(leaf(FILES), leaf(SEARCH)), leaf(HISTORY)], sizes: [900, 591] }, NOTE, leaf(LINKS)),
  'tabs beside a stack': row(tabbed(FILES, FILES, SEARCH), column(NOTE, leaf(FOOT)), leaf(LINKS)),
}

const ROADS: Record<string, (from: Arrangement, key: Key) => Arrangement | null> = {
  'asked for by their shortcuts or by themselves': (from, key) => {
    const done = showView(from, key, laid(from), sizeOf)
    return done.ok ? done.arrangement : null
  },
  'brought back from the queue': (from, key) => {
    const was = from.shelf.find(each => each.key === key)!.was
    const done = returnTo({ keys: [key], shown: key, side: 'left', ...(was === undefined ? {} : { was }) }, { arrangement: from, fitted: laid(from), room: ROOM, sizeOf, options: {} })
    return done.ok ? done.arrangement : null
  },
}

// Every window's box, by all of its tabs
const boxes = (arrangement: Arrangement) => Object.fromEntries([...laid(arrangement).windows].map(([key, box]) => [[...tabsOf(windowOf(arrangement.root, key)!)].sort().join(), box]))
// Which tab shows is not what is asked here
const stands = (node: Node): string => shape(node).replace(/[^(),]*\[([^\]]*)\]/g, '[$1]')

describe.each(Object.entries(ROADS))('views %s', (_, back) => {
  it.each(Object.entries(TREES))('stand where they stood, each as large as it was once all are back, after any four or fewer went and came in any order: %s', (_, root) => {
    const wrong: string[] = []
    const start = boxes(arrangementOf(root))
    // Each view that waits brought back next, and from there each of the rest
    const comes = (from: Arrangement, waits: readonly Key[], told: string): void => {
      for (const key of waits) {
        const rest = waits.filter(each => each !== key)
        const want = stands(tidy(rest.reduce<Node>((node, each) => without(node, each)!, root)))
        const after = back(from, key)
        const got = after === null ? 'refused' : stands(after.root)
        if (got !== want) wrong.push(`${told} ${key}: ${got}, not ${want}`)
        else comes(after!, rest, `${told} ${key}`)
        if (after !== null && rest.length === 0 && !isDeepStrictEqual(boxes(after), start)) wrong.push(`${told} ${key}: ${JSON.stringify(boxes(after))}, not ${JSON.stringify(start)}`)
      }
    }
    for (const many of [1, 2, 3, 4]) {
      for (const out of orders(leavesOf(root).filter(key => key !== EDITOR), many)) comes(out.reduce(away, arrangementOf(root)), out, `${out.join(' then ')}, back`)
    }
    expect(wrong).toEqual([])
  }, WALK)
})

describe('a view brought back with nothing kept of its window', () => {
  it('goes to its place', () => {
    const root = row(leaf(FILES), column(NOTE, leaf(FOOT)), leaf(LINKS))
    const from = shelve(arrangementOf(root), FOOT)
    expect(ROADS['brought back from the queue']!(from, FOOT)!.root).toEqual(root)
  })
})

// What a window keeps of its size counts from the windows beside it, one that came back by itself among them
it.each(Object.entries(ROADS))('a window is as large as it was once another whose plugin closed meanwhile is back: views %s', (_, back) => {
  const start = arrangementOf(row(column(leaf(FILES), leaf(SEARCH)), NOTE))
  const closed = remembered(shelveForRoom(start, [SEARCH]), start, laid(start), ROOM, sizeOf)
  const opened = regrow(away(closed, FILES), sizeOf, ROOM)
  expect(opened.back).toEqual([SEARCH])
  expect(boxes(back(opened.arrangement, FILES)!)).toEqual(boxes(start))
})
