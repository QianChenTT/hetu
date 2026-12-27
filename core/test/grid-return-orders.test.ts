import { describe, expect, it } from 'vitest'
import { type Arrangement, EDITOR, fit, type Key, leavesOf, type Node, remembered, returnTo, shelve, showView, tidy } from '../frontend/editor/layout/grid/index.ts'
import { arrangementOf, shape, without } from '../frontend/editor/layout/grid/tree.ts'
import { column, FILES, FOOT, HISTORY, leaf, LINKS, NOTE, row, SEARCH, tabbed } from './grid-page-fixture.ts'

// Views put away in any order, each brought back while the others still wait: it stands where it stood among those that
// stayed, which is the tree it left without the ones still away

const IMAGES = 'images/images'
const ROOM = { width: 2400, height: 1500 }
const sizeOf = () => ({})
const laid = (arrangement: Arrangement) => fit(arrangement, sizeOf, ROOM)
const away = (arrangement: Arrangement, key: Key) => remembered(shelve(arrangement, key), arrangement, laid(arrangement), ROOM, sizeOf)

const orders = (views: readonly Key[], many: number): Key[][] =>
  many === 0 ? [[]] : views.flatMap(view => orders(views.filter(each => each !== view), many - 1).map(rest => [view, ...rest]))

const TREES: Record<string, Node> = {
  'a row with two under the note': row(leaf(FILES), leaf(SEARCH), column(NOTE, row(leaf(FOOT), leaf(IMAGES))), leaf(LINKS), leaf(HISTORY)),
  'one under a row that holds the note': row(leaf(HISTORY), column(row(leaf(FILES), NOTE), leaf(LINKS))),
  'two under a row that holds the note': column(row(leaf(FILES), column(NOTE, leaf(FOOT))), leaf(LINKS), leaf(IMAGES)),
  'a stack beside the note': row(column(leaf(FILES), leaf(SEARCH)), column(NOTE, leaf(FOOT)), leaf(LINKS)),
  'parts four deep': row(column(row(leaf(FILES), leaf(SEARCH)), leaf(LINKS)), column(NOTE, row(leaf(FOOT), column(leaf(IMAGES), leaf(HISTORY))))),
  'tabs beside a stack': row(tabbed(FILES, FILES, SEARCH), column(NOTE, leaf(FOOT)), leaf(LINKS)),
}

const ROADS: Record<string, (from: Arrangement, key: Key) => Node | null> = {
  'asked for by its shortcut or by itself': (from, key) => {
    const done = showView(from, key, laid(from), sizeOf)
    return done.ok ? done.arrangement.root : null
  },
  'brought back from the queue': (from, key) => {
    const was = from.shelf.find(each => each.key === key)!.was
    const done = returnTo({ keys: [key], shown: key, side: 'left', ...(was === undefined ? {} : { was }) }, { arrangement: from, fitted: laid(from), room: ROOM, sizeOf, options: {} })
    return done.ok ? done.arrangement.root : null
  },
}

// Which tab shows is not what is asked here
const stands = (node: Node): string => shape(node).replace(/[^(),]*\[([^\]]*)\]/g, '[$1]')

describe.each(Object.entries(ROADS))('a view %s', (_, back) => {
  it.each(Object.entries(TREES))('stands where it stood after any three were put away: %s', (_, root) => {
    const wrong: string[] = []
    for (const many of [1, 2, 3]) {
      for (const out of orders(leavesOf(root).filter(key => key !== EDITOR), many)) {
        const from = out.reduce(away, arrangementOf(root))
        for (const key of out) {
          const want = stands(tidy(out.filter(each => each !== key).reduce<Node>((node, each) => without(node, each)!, root)))
          const after = back(from, key)
          const got = after === null ? 'refused' : stands(after)
          if (got !== want) wrong.push(`${out.join(' then ')}, back ${key}: ${got}, not ${want}`)
        }
      }
    }
    expect(wrong).toEqual([])
  })
})

describe('a view brought back with nothing kept of its window', () => {
  it('goes to its place', () => {
    const root = row(leaf(FILES), column(NOTE, leaf(FOOT)), leaf(LINKS))
    const from = shelve(arrangementOf(root), FOOT)
    expect(ROADS['brought back from the queue']!(from, FOOT)).toEqual(root)
  })
})
