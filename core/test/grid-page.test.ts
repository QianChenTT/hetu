import { describe, expect, it } from 'vitest'
import { EDITOR, leavesOf, STRIP } from '../frontend/editor/layout/grid/index.ts'
import { MAX_WINDOWS } from '../frontend/editor/layout/grid/index.ts'
import { emptyArrangement } from '../frontend/editor/layout/stored-columns.ts'
import { column, FILES, FOOT, HISTORY, leaf, LINKS, NOTE, pageOf, row, SEARCH, stored, tabbed, view, WIDE } from './grid-page-fixture.ts'

const files = view(FILES)
const search = view(SEARCH)
const links = view(LINKS)
const foot = view(FOOT)
const history = view(HISTORY)
const THREE = stored(row(leaf(FILES), column(NOTE, leaf(FOOT)), leaf(LINKS)))

describe('the windows a page draws', () => {
  it('are the stored ones at the size each view asks for, the note taking the rest', () => {
    const page = pageOf(THREE, [files, links, foot])
    expect(page.windows()).toEqual([EDITOR, FILES, FOOT, LINKS].sort())
    expect(page.box(FILES)).toEqual({ x: 0, y: 0, width: 260, height: 776 })
    expect(page.box(LINKS)!.width).toBe(280)
    expect(page.box(FOOT)!.height).toBe(200)
    expect(page.box(EDITOR)!.width).toBe(1280 - 260 - 280 - 18)
  })

  it('never pass the most a view asks for by themselves, however wide the room', () => {
    const page = pageOf(THREE, [files, links, foot], { width: 3000, height: 900 })
    expect([page.box(FILES)!.width, page.box(LINKS)!.width]).toEqual([260, 280])
  })

  it('are worked out from every view while nothing is stored, whatever order they start in, until the person acts', () => {
    const all = [files, links, foot, search]
    const page = pageOf(null, [])
    for (let at = 1; at <= all.length; at++) page.run(all.slice(0, at))
    expect(page.root()).toEqual(row(tabbed(FILES, FILES, SEARCH), column(NOTE, leaf(FOOT)), leaf(LINKS)))
    expect(pageOf(null, [...all].reverse()).root()).toEqual(page.root())
    page.grid.pick(SEARCH)
    page.run([...all, history])
    // One that comes after is a tab of the window of its side, behind the shown one
    expect(page.root()).toEqual(row(tabbed(SEARCH, FILES, SEARCH), column(NOTE, leaf(FOOT)), tabbed(LINKS, LINKS, HISTORY)))
  })

  it('are drawn as strips where they were stored folded, which reads back whole, until the person shows the view', () => {
    const page = pageOf({ ...THREE, folded: [FOOT] }, [files, links, foot])
    expect(page.windows()).not.toContain(FOOT)
    expect(page.grid.snapshot().fitted.strips.get(FOOT)).toMatchObject({ height: STRIP, edge: 'bottom' })
    page.grid.putAway(LINKS)
    expect(page.writes.at(-1)!.folded).toEqual([FOOT])
    const again = pageOf(page.writes.at(-1), [files, links, foot])
    expect([...again.grid.snapshot().fitted.strips]).toEqual([...page.grid.snapshot().fitted.strips])
    page.grid.show(FOOT)
    expect(page.windows()).toContain(FOOT)
    expect(page.writes.at(-1)!.folded).toEqual([])
  })

  it('stay folded in any order their plugins start in', () => {
    for (const order of [[files, links, foot], [foot, links, files], [links, files, foot]]) {
      const page = pageOf({ ...THREE, folded: [FOOT, FILES] }, [])
      order.forEach((_, at) => page.run(order.slice(0, at + 1)))
      expect([...page.grid.snapshot().fitted.strips.keys()].sort()).toEqual([FILES, FOOT])
      page.grid.putAway(LINKS)
      expect(page.writes.at(-1)!.folded.sort()).toEqual([FILES, FOOT])
    }
  })
})

describe('a view that comes by itself', () => {
  it('stands on the side its manifest names, whatever height it declares', () => {
    const side = (named: 'left' | 'right' | 'under') => pageOf(stored(NOTE), [view(FOOT, { side: named })]).root()
    expect([side('left'), side('right'), side('under')]).toEqual([row(leaf(FOOT), NOTE), row(NOTE, leaf(FOOT)), column(NOTE, leaf(FOOT))])
  })

  it('waits when it would take the note under its reading size, and comes once the window grew', () => {
    const page = pageOf(stored(row(leaf(FILES), NOTE)), [files, links], { width: 1000, height: 700 })
    // A tab of the left window, as no window of its own has room
    expect(page.root()).toEqual(row(tabbed(FILES, FILES, LINKS), NOTE))
    const alone = pageOf(stored(NOTE), [links], { width: 850, height: 700 })
    expect([alone.windows(), alone.waits()]).toEqual([[EDITOR], [[LINKS, 'room']]])
    alone.resize(1000)
    expect([alone.windows(), alone.waits()]).toEqual([[EDITOR, LINKS], []])
  })

  it('goes on waiting once its plugin closed it with no window and opens it again after another was put away', () => {
    const slim = view(FILES, { size: { width: { min: 160, preferred: 160 } } })
    const page = pageOf({ ...THREE, recent: { [LINKS]: 1 } }, [slim, links, foot])
    page.resize(850)
    expect(page.waits()).toEqual([[FILES, 'room']])
    page.run([links, foot])
    page.grid.putAway(LINKS)
    page.run([slim, links, foot])
    expect([page.windows(), page.waits().sort()]).toEqual([[EDITOR, FOOT].sort(), [[FILES, 'room'], [LINKS, 'hand']]])
  })

  it('goes on waiting as another plugin starts or stops', () => {
    const page = pageOf(stored(NOTE), [links], { width: 850, height: 700 })
    page.run([links, view('a/one', { opens: true })])
    page.run([links])
    expect(page.waits()).toEqual([[LINKS, 'room']])
  })

  it('nor for the room a plugin leaves as it closes its view', () => {
    const page = pageOf(stored(row(NOTE, leaf(LINKS))), [links, files], { width: 1000, height: 700 })
    expect(page.waits()).toEqual([[FILES, 'room']])
    page.run([files])
    expect([page.windows(), page.waits()]).toEqual([[EDITOR], [[FILES, 'room']]])
    page.resize(1100)
    expect(page.windows()).toEqual([EDITOR, FILES])
  })

  it('gets no room by its plugin closing and opening it, only by the window growing', () => {
    const page = pageOf(stored(row(NOTE, leaf(LINKS))), [links, files], { width: 1000, height: 700 })
    page.grid.putAway(LINKS)
    // Closed and opened again twice, with the room free all along
    for (let times = 0; times < 2; times++) {
      page.run([links])
      page.run([links, files])
      expect([page.windows(), page.waits().sort()]).toEqual([[EDITOR], [[FILES, 'room'], [LINKS, 'hand']]])
    }
    page.resize(1100)
    expect(page.windows()).toEqual([EDITOR, FILES])
    // Once it stands, a close and an open bring it straight back
    page.run([links])
    page.run([links, files])
    expect(page.windows()).toEqual([EDITOR, FILES])
  })

  it('nor after closing while it waited for room that was freed meanwhile', () => {
    const page = pageOf(stored(row(NOTE, leaf(LINKS))), [links, files], { width: 1000, height: 700 })
    page.run([links])
    page.grid.putAway(LINKS)
    page.run([links, files])
    expect([page.windows(), page.waits().sort()]).toEqual([[EDITOR], [[FILES, 'room'], [LINKS, 'hand']]])
  })

  it('nor as another plugin starts or stops after a start with nothing stored, but as the window grows', () => {
    const wide = view('p/wide', { side: 'left', size: { width: { min: 400 } } })
    const slim = view('p/slim', { size: { width: { min: 160, preferred: 160 } } })
    const page = pageOf(null, [slim, wide], { width: 800, height: 900 })
    expect([page.windows(), page.waits().sort()]).toEqual([[EDITOR], [[slim.key, 'room'], [wide.key, 'room']]])
    // The slim one has room on its own from now on
    page.grid.putAway(wide.key)
    expect(page.waits().sort()).toEqual([[slim.key, 'room'], [wide.key, 'hand']])
    for (const running of [[slim, wide, foot], [slim, wide], [slim, wide, foot]]) {
      page.run(running)
      expect(page.waits().sort()).toEqual([[slim.key, 'room'], [wide.key, 'hand']])
    }
    page.resize(1000)
    expect(page.waits()).toEqual([[wide.key, 'hand']])
  })

  it('takes no window past the most the page holds', () => {
    const page = pageOf(stored(row(...Array.from({ length: MAX_WINDOWS - 1 }, (_, i) => leaf(`p/v${i}`)), NOTE)), [...Array.from({ length: MAX_WINDOWS - 1 }, (_, i) => view(`p/v${i}`)), view(FOOT)], { width: 20_000, height: 900 })
    expect(page.windows()).toHaveLength(MAX_WINDOWS)
    expect(page.waits()).toEqual([[FOOT, 'room']])
  })

  it('nor any that waited, as the page starts or its window grows', () => {
    const [stand, wait] = [Array.from({ length: 60 }, (_, i) => `p/v${i}`), Array.from({ length: 200 }, (_, i) => `p/w${i}`)]
    const saved = stored(row(...stand.map(leaf), NOTE), { shelf: wait.map(key => ({ key, by: 'room' as const })) })
    const page = pageOf(saved, [...stand, ...wait].map(key => view(key)), { width: 40_000, height: 900 })
    expect(page.windows()).toHaveLength(MAX_WINDOWS)
    page.resize(60_000)
    expect(page.windows()).toHaveLength(MAX_WINDOWS)
  })
})

describe('a view put away', () => {
  it('leaves its room to the note and waits until it is asked for', () => {
    const page = pageOf(THREE, [files, links, foot])
    const before = page.box(FILES)
    page.grid.putAway(LINKS)
    expect(page.windows()).not.toContain(LINKS)
    expect(page.box(FILES)).toEqual(before)
    expect(page.box(EDITOR)!.width).toBe(1280 - 260 - 9)
    page.resize(2000)
    page.run([files, links, foot, search])
    expect(page.waits()).toEqual([[LINKS, 'hand']])
    page.grid.show(LINKS)
    expect(page.box(LINKS)!.x).toBeGreaterThan(page.box(EDITOR)!.x)
    expect(page.waits()).toEqual([])
  })

  it('shows the tab beside it', () => {
    const page = pageOf(stored(row(tabbed(FILES, FILES, SEARCH), NOTE)), [files, search])
    page.grid.putAway(FILES)
    expect(page.root()).toEqual(row(leaf(SEARCH), NOTE))
  })

  it('from under a row of two comes back under them, never under the note too', () => {
    const root = row(column(row(leaf(FILES), leaf(SEARCH)), leaf(FOOT)), NOTE)
    const page = pageOf(stored(root), [files, search, foot], { width: 1600, height: 900 })
    page.grid.putAway(FOOT)
    page.grid.show(FOOT)
    expect(page.root()).toEqual(root)
  })

  it('moves no window but the note’s, though the others are narrower than they ask for, until the app window changes', () => {
    const page = pageOf(stored(row(leaf(SEARCH), leaf(FILES), NOTE, leaf(LINKS))), [files, search, links], { width: 1100, height: 700 })
    const before = [page.box(SEARCH), page.box(FILES)]
    expect(before[1]!.width).toBeLessThan(260)
    page.grid.putAway(LINKS)
    expect([page.box(SEARCH), page.box(FILES)]).toEqual(before)
    page.resize(1600)
    page.resize(1100)
    expect(page.box(FILES)!.width).toBe(260)
  })

  it('keeps with it what its window was', () => {
    const page = pageOf(THREE, [files, links, foot])
    page.grid.putAway(LINKS)
    expect(page.writes.at(-1)!.shelf).toEqual([expect.objectContaining({ key: LINKS, by: 'hand', was: expect.objectContaining({ px: { width: 280, height: 776 }, tabs: [LINKS] }) })])
  })

  it('joins another window when it is asked for and no window of its own has room', () => {
    const page = pageOf(stored(row(leaf(FILES), column(NOTE, leaf(FOOT)))), [files, foot], { width: 900, height: 700 })
    page.grid.putAway(FOOT)
    page.resize(900, 480)
    page.grid.show(FOOT)
    expect(page.root()).toEqual(row(tabbed(FOOT, FILES, FOOT), NOTE))
  })

  it('that waits in its window is a tab of another when it is asked for and has no room, standing once', () => {
    const page = pageOf(stored(row(leaf(FILES), column(NOTE, leaf(FOOT)), leaf(LINKS))), [files, links, foot], { width: 820, height: 676 })
    page.kept.push(LINKS, FOOT)
    page.run([files, links, foot])
    expect(page.waits()).toEqual([[FILES, 'room']])
    page.grid.show(FILES)
    expect(leavesOf(page.root()).sort()).toEqual([EDITOR, FILES, FOOT, LINKS])
    expect(page.root()).toEqual(row(column(NOTE, tabbed(FILES, FOOT, FILES)), leaf(LINKS)))
    expect(leavesOf(pageOf(page.writes.at(-1), [files, links, foot]).root()).sort()).toEqual([EDITOR, FILES, FOOT, LINKS])
  })

  it('gives no view that waits for room its own', () => {
    const page = pageOf({ ...stored(row(leaf(FILES), NOTE, leaf(LINKS))), recent: { [LINKS]: 5 } }, [files, links], { width: 820, height: 676 })
    expect(page.waits()).toEqual([[FILES, 'room']])
    page.grid.putAway(LINKS)
    expect(page.windows()).toEqual([EDITOR])
    page.resize(1500)
    expect(page.windows()).toEqual([EDITOR, FILES])
  })

  it('that lost its window to a smaller app window returns only while the note keeps its reading size', () => {
    const page = pageOf(stored(row(leaf(FILES), NOTE)), [files])
    page.resize(640)
    expect(page.waits()).toEqual([[FILES, 'room']])
    page.resize(700)
    expect(page.waits()).toEqual([[FILES, 'room']])
    page.resize(900)
    expect(page.waits()).toEqual([])
  })

  it('is none for the note, a view that waits or one no plugin runs', () => {
    const page = pageOf(THREE, [files, foot])
    page.grid.putAway(EDITOR)
    page.grid.putAway(LINKS)
    page.grid.show(LINKS)
    page.grid.show(FILES)
    expect(page.writes).toEqual([])
  })
})

describe('a view whose plugin isn’t running', () => {
  const root = { ...row(tabbed(SEARCH, FILES, SEARCH), column(NOTE, leaf(FOOT)), leaf(LINKS)), sizes: [300, null, 333] } as ReturnType<typeof row>

  it('has no window, hides no running view behind its tab and isn’t said to wait', () => {
    const page = pageOf(stored(root), [files])
    expect(page.windows()).toEqual([EDITOR, FILES])
    expect(page.waits()).toEqual([])
  })

  it('stands again as it stood once its plugin runs, whatever order the plugins start in', () => {
    const all = [files, search, links, foot]
    const whole = pageOf(stored(root), all)
    expect(whole.root()).toEqual(root)
    for (const order of [[0, 1, 2, 3], [3, 2, 1, 0], [2, 0, 3, 1], [1, 3, 0, 2]]) {
      const page = pageOf(stored(root), [])
      for (let at = 1; at <= order.length; at++) page.run(order.slice(0, at).map(each => all[each]!))
      expect(page.root()).toEqual(root)
      expect(page.grid.snapshot().fitted).toEqual(whole.grid.snapshot().fitted)
    }
  })

  it('is kept in what an act writes, and stands again after it', () => {
    const page = pageOf(stored(root), [files, search, foot])
    page.grid.putAway(FOOT)
    const written = page.writes.at(-1)!
    expect(written.shelf.map(each => each.key).sort()).toEqual([FOOT, LINKS].sort())
    // In this run and in the next
    page.run([files, search, foot, links])
    for (const each of [page, pageOf(written, [files, search, foot, links])]) {
      expect(each.box(LINKS)!.x).toBeGreaterThan(each.box(EDITOR)!.x)
      expect(each.waits()).toEqual([[FOOT, 'hand']])
    }
  })

  it('keeps its place through a tab the person picks', () => {
    const page = pageOf(stored(root), [files, search, foot])
    page.grid.pick(FILES)
    expect(page.writes.at(-1)!.root).toEqual({ ...root, children: [tabbed(FILES, FILES, SEARCH), ...(root as { children: unknown[] }).children.slice(1)] })
  })

  it('that its plugin closed hands the side it held on to the views that wait for its tabs', () => {
    const [a, b, c] = ['p/a', 'p/b', 'p/c'].map(key => view(key)) as [ReturnType<typeof view>, ReturnType<typeof view>, ReturnType<typeof view>]
    const page = pageOf(stored(row(NOTE, tabbed('p/a', 'p/a', 'p/b', 'p/c'))), [a, b, c])
    for (const key of ['p/a', 'p/b', 'p/c']) page.grid.putAway(key)
    page.grid.show('p/b')
    page.run([a, c])
    page.grid.show('p/a')
    expect(page.root()).toEqual(row(NOTE, leaf('p/a')))
    page.run([a, b, c])
    expect(page.root()).toEqual(row(NOTE, expect.objectContaining({ tabs: expect.arrayContaining(['p/a', 'p/b']) })))
  })
})

describe('a view with a shortcut of its own', () => {
  const open = view('quick-open/open', { opens: true, side: 'left' })
  const all = [files, links, foot, open]

  it('has no place until it is asked for', () => {
    for (const saved of [null, THREE]) {
      const page = pageOf(saved, all)
      expect(leavesOf(page.root())).not.toContain(open.key)
      expect(page.waits()).toEqual([])
    }
  })

  it('never comes back by itself once it waits for room, as the page starts or its window grows', () => {
    const saved = stored(row(leaf(FILES), NOTE), { shelf: [{ key: open.key, by: 'room', place: { near: FILES, edge: 'tab' } }] })
    const page = pageOf(saved, [files, open], { width: 900, height: 700 })
    expect(leavesOf(page.root())).not.toContain(open.key)
    page.resize(1600)
    expect(leavesOf(page.root())).not.toContain(open.key)
    expect(page.waits()).toEqual([[open.key, 'room']])
    page.grid.show(open.key)
    expect(page.windows()).toContain(open.key)
  })

  it('comes in front of the tabs of its side and gives them back exactly as it closes', () => {
    const page = pageOf(THREE, all)
    const before = page.grid.snapshot().fitted
    page.grid.show(open.key)
    expect(page.root()).toEqual(row(tabbed(open.key, FILES, open.key), column(NOTE, leaf(FOOT)), leaf(LINKS)))
    page.grid.putAway(open.key)
    expect(page.grid.snapshot().fitted).toEqual(before)
    expect(page.waits()).toEqual([])
    expect(page.writes.at(-1)!.shelf).toEqual([])
  })

  it('leaves its window as it closes, though it was a tab behind another when it was asked for', () => {
    const page = pageOf(THREE, all)
    page.grid.show(open.key)
    page.grid.pick(FILES)
    page.grid.show(open.key)
    page.grid.putAway(open.key)
    expect(page.root()).toEqual(THREE.root)
  })

  it('gives back the room it took from a view that had to wait for it', () => {
    const page = pageOf(stored(row(NOTE, leaf(LINKS))), [links, open], { width: 700, height: 700 })
    expect(page.windows()).toEqual([EDITOR, LINKS])
    page.grid.show(open.key)
    expect(page.windows()).toContain(open.key)
    page.grid.putAway(open.key)
    expect(page.windows()).toEqual([EDITOR, LINKS])
  })

  it('is put away like any other once something else moved, and comes back where it stood', () => {
    const page = pageOf(THREE, all)
    page.grid.show(open.key)
    page.grid.putAway(LINKS)
    page.grid.putAway(open.key)
    expect(page.root()).toEqual(row(leaf(FILES), column(NOTE, leaf(FOOT))))
    page.grid.show(open.key)
    expect(page.root()).toEqual(row(tabbed(open.key, FILES, open.key), column(NOTE, leaf(FOOT))))
  })
})

describe('what is written', () => {
  const newer = { ...THREE, version: 3 }

  it.each([['nothing stored', null], ['the grid’s own', THREE], ['a newer hetu’s', newer], ['the columns’', { ...emptyArrangement(), places: { [FILES]: { column: 'left', order: 0, byHand: false } } }], ['a broken one', { version: 2, root: 7 }]])(
    'is nothing before the person’s act: %s', (_what, saved) => {
      const page = pageOf(saved, [files], { width: 820, height: 676 })
      // A start, an arrival, a plugin closing its view and starting again, a window smaller, then grown and what waited back
      page.run([files, links, foot])
      page.run([files, foot])
      page.run([files, links, foot, search, history])
      page.resize(700)
      page.resize(1900, 1000)
      expect(page.waits()).toEqual([])
      page.kept.push(LINKS)
      page.run([files, links, foot, search, view(HISTORY, { title: 'Renamed' })])
      page.grid.flush()
      expect(page.writes).toEqual([])
    })

  it('is each act of the person’s, once', () => {
    const page = pageOf(stored(row(tabbed(FILES, FILES, SEARCH), NOTE)), [files, search])
    page.grid.pick(SEARCH)
    page.grid.putAway(SEARCH)
    page.grid.show(SEARCH)
    page.grid.flush()
    expect(page.writes).toHaveLength(3)
    // And read back as it stands
    expect(pageOf(page.writes.at(-1), [files, search]).root()).toEqual(page.root())
  })

  it('is nothing for a press on the tab that shows already', () => {
    const page = pageOf({ ...newer, root: 7 }, [files, search])
    const [shown] = page.windows().filter(key => key !== EDITOR)
    page.grid.pick(shown!)
    page.grid.flush()
    expect(page.writes).toEqual([])
  })

  it('is a use alone only over the grid’s own', () => {
    for (const [saved, count] of [[THREE, 1], [newer, 0], [null, 0]] as const) {
      const page = pageOf(saved, [files, links, foot])
      page.grid.pressedAt({ x: 10, y: 100 })
      page.grid.flush()
      page.grid.flush()
      expect(page.writes).toHaveLength(count)
    }
  })
})

describe('the use of a view', () => {
  it('keeps it when room runs out, the one used longest ago waiting', () => {
    const page = pageOf(THREE, [files, links, foot])
    const press = (key: string) => page.grid.pressedAt({ x: page.box(key)!.x + 5, y: page.box(key)!.y + 5 })
    press(FILES)
    press(LINKS)
    expect(page.grid.snapshot().current).toBe(LINKS)
    page.resize(850)
    expect(page.waits()).toEqual([[FILES, 'room']])
  })

  it('counts before anything was arranged too', () => {
    const page = pageOf(null, [files, links])
    page.grid.pressedAt({ x: page.box(LINKS)!.x + 5, y: 5 })
    page.run([files, links, view('p/other', { side: 'under' })])
    page.resize(1130)
    page.grid.putAway('p/other')
    expect(page.writes.at(-1)!.recent).toMatchObject({ [LINKS]: 1 })
  })

  it('never outranks a view the person keeps on screen', () => {
    const page = pageOf(stored(row(leaf(FILES), NOTE, leaf(LINKS))), [files, links], { width: 820, height: 676 })
    expect(page.waits()).toEqual([[LINKS, 'room']])
    page.kept.push(LINKS)
    page.run([files, links])
    expect(page.waits()).toEqual([[FILES, 'room']])
  })
})

describe('what the page is told', () => {
  it('draws nothing again when it is told the same, or a room of nothing', () => {
    const page = pageOf(THREE, [files, links, foot])
    let draws = 0
    page.grid.subscribe(() => draws++)
    page.run([files, links, foot])
    page.resize(0, 0)
    expect(draws).toBe(0)
    page.resize(WIDE.width - 1, WIDE.height)
    expect(draws).toBe(1)
  })
})
