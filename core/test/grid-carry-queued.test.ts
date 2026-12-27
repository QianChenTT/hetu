import { describe, expect, it } from 'vitest'
import { EDITOR, type Key, leavesOf, type Node } from '../frontend/editor/layout/grid/index.ts'
import { offMap, onMap } from '../frontend/editor/layout/grid-page/map-room.ts'
import { clockOf, column, FILES, FOOT, HISTORY, leaf, LINKS, NOTE, pageOf, plain, row, SEARCH, stored, tabbed, view } from './grid-page-fixture.ts'

// A waiting window carried out of the queue and dropped, by its card, by its block on the map and by keys, with no DOM

type Page = ReturnType<typeof pageOf>
const LARGE = { width: 1700, height: 1000 }
const START = { x: 400, y: 300 }
const page = (root: Node = row(leaf(FILES), column(NOTE, leaf(FOOT)), leaf(LINKS)), room = LARGE, keys: Key[] = [FILES, FOOT, LINKS]) => pageOf(stored(root), keys.map(key => view(key)), room, clockOf(true).clock)
const shape = (node: Node): unknown => (node.kind === 'leaf' ? node.tabs ?? node.key : { [node.axis]: node.children.map(shape) })
const queue = ({ grid }: Page) => grid.snapshot().queue
const waits = ({ grid }: Page) => grid.snapshot().waiting.map(each => each.key)
const said = ({ grid }: Page) => [plain(grid.snapshot().said), grid.snapshot().undo]
const middle = (page: Page, key: Key) => {
  const box = page.size(key)!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

describe('a card dragged out of the open queue', () => {
  it('shuts it at once, moves nothing and drops as any window, taken back in one step', () => {
    const { clock } = clockOf()
    const all = pageOf(stored(row(leaf(FILES), column(NOTE, leaf(FOOT)), leaf(LINKS))), [FILES, FOOT, LINKS].map(key => view(key)), LARGE, clock)
    all.grid.putAway(LINKS)
    all.grid.openQueue(true)
    const before = JSON.stringify([...all.grid.snapshot().fitted.windows])
    const writes = all.writes.length
    all.grid.carryQueued(LINKS, START)
    expect(queue(all)).toMatchObject({ open: false, moving: false, veil: 0, count: 1 })
    expect(all.grid.snapshot().carried).toMatchObject({ view: LINKS, waits: true, over: null })
    all.grid.carryTo({ ...middle(all, FILES), y: all.size(FILES)!.height - 20 })
    const { box } = all.grid.snapshot().carried!.over!
    expect([JSON.stringify([...all.grid.snapshot().fitted.windows]), all.writes.length, waits(all)]).toEqual([before, writes, [LINKS]])
    all.grid.carryEnd()
    expect([shape(all.root()), all.box(LINKS), waits(all), all.writes.length]).toEqual([{ row: [{ column: [FILES, LINKS] }, { column: [EDITOR, FOOT] }] }, box, [], writes + 1])
    expect([said(all), all.grid.focusWanted(), all.grid.snapshot().current]).toEqual([['links moved under files', true], LINKS, LINKS])
    expect(all.grid.undo()).toBe(true)
    expect(waits(all)).toEqual([LINKS])
  })

  it('stays waiting, with nothing written, when it is called off or let go at the border, on nothing or on the note', () => {
    for (const ends of ['called off', 'border', 'nowhere', 'note']) {
      const all = page()
      all.grid.putAway(LINKS)
      const kept = JSON.stringify(all.grid.snapshot().arrangement)
      const writes = all.writes.length
      all.grid.openQueue(true)
      all.grid.carryQueued(LINKS, START)
      all.grid.carryTo(ends === 'border' ? { x: 700, y: LARGE.height - 2 } : ends === 'nowhere' ? { x: -40, y: 200 } : middle(all, EDITOR))
      if (ends === 'border') expect(all.grid.snapshot().carried!.over).toMatchObject({ home: true, words: '', act: null })
      if (ends === 'called off') all.grid.callOff()
      else all.grid.carryEnd()
      expect([ends, JSON.stringify(all.grid.snapshot().arrangement), all.writes.length, waits(all), queue(all).open]).toEqual([ends, kept, writes, [LINKS], false])
      expect(said(all), ends).toEqual([{ 'called off': 'Drag called off, nothing changed', border: 'Nothing changed', nowhere: 'Nothing changed', note: 'links: the note keeps its own window, drop at its side' }[ends], false])
    }
  })

  it('brings every tab it left with, in their order and its own shown, beside a window or among its tabs', () => {
    for (const side of [true, false]) {
      const all = page(row(tabbed(SEARCH, FILES, SEARCH, HISTORY), NOTE, leaf(LINKS)), LARGE, [FILES, SEARCH, HISTORY, LINKS])
      all.grid.carryFrom(SEARCH, true, START)
      all.grid.carryTo({ x: 800, y: LARGE.height - 2 })
      all.grid.carryEnd()
      expect(queue(all).items.map(each => [each.keys, each.shown])).toEqual([[[FILES, SEARCH, HISTORY], SEARCH]])
      all.grid.openQueue(true)
      all.grid.carryQueued(queue(all).items[0]!.id, START)
      const to = middle(all, LINKS)
      all.grid.carryTo(side ? { ...to, y: LARGE.height - 20 } : to)
      const { box } = all.grid.snapshot().carried!.over!
      all.grid.carryEnd()
      expect(shape(all.root())).toEqual({ row: [EDITOR, side ? { column: [LINKS, [FILES, SEARCH, HISTORY]] } : [LINKS, FILES, SEARCH, HISTORY]] })
      expect([all.box(SEARCH), waits(all)]).toEqual([box, []])
    }
  })

  it('takes one that waits in the tree for room', () => {
    const all = page(row(leaf(FILES), NOTE, leaf(LINKS), leaf(HISTORY)), { width: 700, height: 600 }, [FILES, LINKS, HISTORY])
    const [id] = waits(all)
    expect(leavesOf(all.root())).toContain(id)
    all.grid.openQueue(true)
    all.grid.carryQueued(id!, START)
    const target = [FILES, LINKS, HISTORY].find(key => all.box(key) !== undefined)!
    all.grid.carryTo(middle(all, target))
    all.grid.carryEnd()
    expect([all.grid.tabsWith(id!), all.box(id!) !== undefined]).toEqual([[target, id], true])
  })

  it('is no drag of one its plugin closed meanwhile', () => {
    const all = page()
    all.grid.putAway(LINKS)
    all.grid.openQueue(true)
    all.run([view(FILES), view(FOOT)])
    all.grid.carryQueued(LINKS, START)
    expect(all.grid.snapshot().carried).toBeNull()
  })
})

describe('a window that waits, on the map', () => {
  it('is picked up by a key from the queue, aimed by the arrows and dropped, which ends the map', () => {
    const all = page()
    all.grid.putAway(LINKS)
    all.grid.arrange(true)
    all.grid.carryQueued(LINKS, null)
    expect([said(all)[0], all.grid.snapshot().arranging, all.grid.snapshot().carried!.by]).toEqual(['links picked up', true, 'keys'])
    all.grid.steer('left', false)
    all.grid.steer('right', false)
    expect(all.grid.snapshot().carried!.over).toMatchObject({ target: FILES, zone: 'middle' })
    all.grid.steer('down', false)
    all.grid.carryEnd()
    expect([shape(all.root()), all.grid.snapshot().arranging]).toEqual([{ row: [{ column: [FILES, LINKS] }, { column: [EDITOR, FOOT] }] }, false])
  })

  it('has a column of its own at the left, which takes a window dropped on it to the queue', () => {
    const all = page()
    all.grid.arrange(true)
    expect(onMap(all.grid.snapshot(), { x: 0, y: 0, ...LARGE })).toEqual({ x: 0, y: 0, ...LARGE })
    all.grid.arrange(false)
    all.grid.putAway(LINKS)
    all.grid.arrange(true)
    const state = all.grid.snapshot()
    expect(onMap(state, { x: 0, y: 0, ...LARGE })).toEqual({ x: 208, y: 0, width: LARGE.width - 208, height: LARGE.height })
    const { x, y, width, height } = onMap(state, all.box(FILES)!)
    const back = offMap(state, { x: x + width / 2, y: y + height / 2 })
    expect([back.x, back.y]).toEqual([expect.closeTo(middle(all, FILES).x), middle(all, FILES).y])
    // One that stands goes to wait there, and one that waits is there already
    all.grid.carryQueued(LINKS, START)
    all.grid.carryTo(offMap(state, { x: 100, y: 500 }))
    expect(all.grid.snapshot().carried!.over).toMatchObject({ target: 'shelf', home: true })
    all.grid.callOff()
    all.grid.carryFrom(FILES, true, START)
    all.grid.carryTo(offMap(state, { x: 100, y: 500 }))
    expect(all.grid.snapshot().carried!.over).toMatchObject({ target: 'shelf', words: 'to the queue' })
    all.grid.carryTo(offMap(state, { x: -2, y: 500 }))
    expect(all.grid.snapshot().carried!.over).toBeNull()
    all.grid.carryTo(offMap(state, { x: 2, y: 500 }))
    all.grid.carryEnd()
    expect(waits(all)).toEqual([LINKS, FILES])
  })
})
