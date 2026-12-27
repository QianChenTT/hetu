import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type Arrangement, EDITOR, type Key, STRIP } from '../frontend/editor/layout/grid/index.ts'
import { sidesOf } from '../frontend/editor/layout/grid-page/divide.ts'
import { behindStrip } from '../frontend/editor/layout/grid-page/strip.ts'
import { isUndo } from '../frontend/editor/layout/grid-page/undo-keys.ts'
import { SAID_MS } from '../frontend/editor/layout/grid-page/undo.ts'
import { clockOf, column, FILES, FOOT, leaf, LINKS, NOTE, pageOf, plain, row, SEARCH, stored, tabbed, view, WIDE } from './grid-page-fixture.ts'

// A divider moved, windows folded and opened by it, and the last act taken back, with no DOM

const [files, search, links, foot] = [view(FILES), view(SEARCH), view(LINKS), view(FOOT)]
const all = [files, links, foot]
const THREE = stored(row(leaf(FILES), column(NOTE, leaf(FOOT)), leaf(LINKS)))
const said = (page: ReturnType<typeof pageOf>) => [plain(page.grid.snapshot().said), page.grid.snapshot().undo]
const boxes = (page: ReturnType<typeof pageOf>) => JSON.stringify([[...page.grid.snapshot().fitted.windows].sort(), [...page.grid.snapshot().fitted.strips].sort()])
// Pressed, moved along these and let go
function drag(page: ReturnType<typeof pageOf>, divider: ReturnType<typeof page.divider>, ...to: number[]): void {
  page.grid.divideFrom(divider)
  for (const delta of to) page.grid.divideTo(delta)
  page.grid.divideEnd()
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('a divider dragged', () => {
  it('sizes its window and the note, and is written once, as it ends', () => {
    const page = pageOf(THREE, all)
    page.grid.divideFrom(page.divider())
    for (const delta of [10, 25, 40]) page.grid.divideTo(delta)
    expect([page.box(FILES)!.width, page.box(LINKS)!.width, page.writes.length]).toEqual([300, 280, 0])
    page.grid.divideEnd()
    expect([page.box(FILES)!.width, page.writes.length]).toEqual([300, 1])
    expect(said(page)).toEqual(['files resized', true])
    expect(boxes(pageOf(page.writes[0], all))).toBe(boxes(page))
  })

  it('holds a window under its least closing under the pointer, folds it past halfway and else gives its least back', () => {
    const page = pageOf(THREE, all)
    const half = (160 + STRIP) / 2
    page.grid.divideFrom(page.divider())
    page.grid.divideTo(half + 1 - 260)
    expect(page.box(FILES)!.width).toBe(half + 1)
    expect(page.grid.snapshot().drawers.get(FILES)).toMatchObject({ content: 160 })
    page.grid.divideEnd()
    expect([page.box(FILES)!.width, page.grid.snapshot().drawers.size]).toEqual([160, 0])
    drag(page, page.divider(), half - 1 - 160)
    expect(page.grid.snapshot().fitted.strips.get(FILES)).toMatchObject({ width: STRIP })
    expect(said(page)).toEqual(['files folded, a press opens it', true])
  })

  it('is nothing done when it ends where it began', () => {
    const page = pageOf(THREE, all)
    drag(page, page.divider(), 40, 0)
    expect([page.writes, ...said(page)]).toEqual([[], '', false])
  })

  it('keeps each head at its rows till it ends', () => {
    const page = pageOf(THREE, all)
    const rows = () => page.grid.snapshot().heads.get(FILES)!.rows
    expect(rows()).toBe(1)
    page.grid.divideFrom(page.divider())
    page.grid.divideTo(-85)
    expect([rows(), page.grid.snapshot().heads.get(FILES)!.tight]).toEqual([1, true])
    page.grid.divideEnd()
    expect(rows()).toBe(2)
  })
})

// Each leaves everything as it was, storage too, and says so
describe('a drag called off', () => {
  const page = () => pageOf(THREE, all)
  const ways: Record<string, (each: ReturnType<typeof page>) => void> = {
    'by its undo': each => void each.grid.undo(),
    'as the pointer is lost': each => void each.grid.callOff(),
    'as the app window is resized': each => each.resize(1270),
    'as a plugin closes a view': each => each.run([files, foot]),
    'as another plugin starts': each => each.run([...all, search]),
  }
  it.each(Object.entries(ways))('%s', (_, ends) => {
    const [dragged, plain] = [page(), page()]
    dragged.grid.divideFrom(dragged.divider())
    dragged.grid.divideTo(-150)
    ends(dragged)
    if (ends !== ways['by its undo'] && ends !== ways['as the pointer is lost']) ends(plain)
    expect(dragged.grid.snapshot().dragging).toBeNull()
    expect(boxes(dragged)).toBe(boxes(plain))
    expect([dragged.writes, ...said(dragged)]).toEqual([[], 'Drag called off, nothing changed', false])
    // What the pointer still does is of no drag
    dragged.grid.divideTo(90)
    dragged.grid.divideEnd()
    expect([boxes(dragged), dragged.writes]).toEqual([boxes(plain), []])
  })

  it('by another act, which is taken from where the drag began', () => {
    const [dragged, plain] = [page(), page()]
    dragged.grid.divideFrom(dragged.divider())
    dragged.grid.divideTo(60)
    for (const each of [dragged, plain]) each.grid.putAway(LINKS)
    expect(boxes(dragged)).toBe(boxes(plain))
  })
})

describe('the last act taken back', () => {
  const acts: Record<string, (page: ReturnType<typeof pageOf>) => void> = {
    'a drag': page => drag(page, page.divider(), 40),
    'a drag that folds': page => drag(page, page.divider(), -240),
    'a fold': page => page.grid.fold(page.divider()),
    'a put away': page => page.grid.putAway(LINKS),
  }
  // The value itself, a newer hetu's or the columns' among them, and nothing where nothing was
  const COLUMNS = { places: { [FILES]: { column: 'left', order: 0 } }, shown: {}, widths: {}, heights: {} }
  it.each(Object.entries(acts))('leaves storage with what it held before it: %s', (_, act) => {
    for (const saved of [{ ...THREE, recent: { [FILES]: 3 } }, null, { version: 9, root: 'of a newer hetu' }, COLUMNS]) {
      const page = pageOf(saved, all)
      const before = boxes(page)
      act(page)
      expect(page.writes).toHaveLength(1)
      expect(page.grid.undo()).toBe(true)
      expect([page.writes.length, page.writes.at(-1)]).toEqual([2, saved])
      expect(boxes(page)).toBe(before)
      expect(said(page)).toEqual(['Undone', false])
      expect(page.grid.undo()).toBe(false)
    }
  })

  it('leaves the start layout following the views that start, as it did before the act', () => {
    // Links has a window of its own on the right only once Files, which the start layout stood it beside, is gone
    const room = { width: 1000, height: 776 }
    const page = pageOf(null, [files, links], room)
    page.grid.fold(page.divider())
    page.grid.undo()
    page.run([links])
    expect(boxes(page)).toBe(boxes(pageOf(null, [links], room)))
    expect(page.box(LINKS)!.x).toBeGreaterThan(page.box(EDITOR)!.x)
  })

  it('keeps what came and what went since, and the tab picked since', () => {
    const page = pageOf(stored(row(tabbed(FILES, FILES, SEARCH), NOTE, leaf(LINKS))), [files, search, links])
    drag(page, page.divider(), 40)
    page.grid.pick(SEARCH)
    page.run([files, search, foot])
    page.grid.undo()
    expect(page.windows()).toEqual([EDITOR, FOOT, SEARCH].sort())
    expect(page.box(SEARCH)!.width).toBe(280)
    expect(page.writes.at(-1)!.root).toEqual(row(tabbed(SEARCH, FILES, SEARCH), NOTE, leaf(LINKS)))
    page.run([files, search, foot, links])
    expect(page.windows()).toContain(LINKS)
  })

  it('is offered for as long as its line stands', () => {
    const page = pageOf(THREE, all)
    page.grid.putAway(LINKS)
    expect(said(page)).toEqual(['links: to the queue', true])
    vi.advanceTimersByTime(SAID_MS)
    expect([...said(page), page.grid.undo(), page.windows().includes(LINKS)]).toEqual(['', false, false, false])
  })

  it('takes nothing older back over a view its shortcut brought', () => {
    const open = view('quick-open/open', { opens: true })
    const page = pageOf(THREE, [...all, open])
    drag(page, page.divider(), 40)
    page.grid.show(open.key)
    expect([...said(page), page.grid.undo()]).toEqual(['', false, false])
  })
})

describe('what an act says of others', () => {
  it('names a view that lost its room to it, which nobody named', () => {
    const wide = [view(FILES, { size: { width: { min: 300 } } }), view(LINKS, { side: 'right', size: { width: { min: 300 } } })]
    const page = pageOf(stored(row(leaf(FILES), NOTE), { shelf: [{ key: LINKS, by: 'hand' }], recent: { [FILES]: 1 } }), wide, { width: 900, height: 700 })
    page.grid.show(LINKS)
    expect(page.windows()).toEqual([EDITOR, LINKS].sort())
    expect(said(page)).toEqual(['links is back. files goes to the queue: no room', true])
  })
})

describe('a strip\'s words', () => {
  const measure = (words: string) => words.length * 7
  const side = (height: number) => ({ x: 0, y: 0, width: STRIP, height, edge: 'left' as const })
  const end = (width: number) => ({ x: 0, y: 0, width, height: STRIP, edge: 'bottom' as const })

  it('count the views behind the shown one, but for a window of one and a strip too short to say it beside a name', () => {
    expect([behindStrip(side(400), 2, measure), behindStrip(side(400), 0, measure)]).toEqual([2, 0])
    expect([behindStrip(side(90), 2, measure), behindStrip(side(89), 2, measure)]).toEqual([2, 0])
    expect([behindStrip(end(98), 2, measure), behindStrip(end(97), 2, measure)]).toEqual([2, 0])
  })
})

describe('the undo key', () => {
  const key = (more: object) => ({ key: 'z', code: 'KeyZ', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...more })

  it('is Cmd+Z on macOS and Ctrl+Z elsewhere, in capitals too, and neither with another key', () => {
    expect([isUndo(key({ metaKey: true }), true), isUndo(key({ ctrlKey: true, key: 'Z' }), false)]).toEqual([true, true])
    for (const [more, mac] of [[{ ctrlKey: true }, true], [{ metaKey: true }, false], [{ metaKey: true, shiftKey: true }, true], [{ metaKey: true, ctrlKey: true }, true], [{ ctrlKey: true, altKey: true }, false], [{}, true], [{ metaKey: true, key: 'y' }, true]] as const) {
      expect(isUndo(key(more), mac)).toBe(false)
    }
  })

  // A Russian layout types я on that key. A German one types y there, which is not Z, and Z on another key
  it('is the physical Z on a layout that types no Latin letter there, and the letter typed on one that does', () => {
    expect([isUndo(key({ metaKey: true, key: 'я' }), true), isUndo(key({ ctrlKey: true, key: 'я' }), false)]).toEqual([true, true])
    expect([isUndo(key({ metaKey: true, key: 'y' }), true), isUndo(key({ metaKey: true, code: 'KeyY' }), true)]).toEqual([false, true])
  })
})

describe('a fold while a shortcut’s view is open', () => {
  it('stands once that view goes, which gives back no more than its own room', () => {
    const open = view('quick-open/open', { opens: true })
    const page = pageOf(THREE, [...all, open])
    page.grid.show(open.key)
    page.grid.fold(page.divider(1))
    const folded = [...page.grid.snapshot().fitted.strips.keys()]
    expect(folded).toHaveLength(1)
    page.grid.putAway(open.key)
    expect([...page.grid.snapshot().fitted.strips.keys()]).toEqual(folded)
  })
})

describe('the keys on a divider', () => {
  it('move it, a run of presses being one step', () => {
    const page = pageOf(THREE, all)
    for (let i = 0; i < 3; i++) page.grid.divideStep(page.divider(), 20)
    expect([page.box(FILES)!.width, ...said(page)]).toEqual([320, 'files resized', true])
    page.grid.undo()
    expect([page.box(FILES)!.width, page.writes.at(-1)]).toEqual([260, THREE])
  })

  it('leave no step once back where they began, the one before standing again', () => {
    const page = pageOf(THREE, all)
    page.grid.putAway(LINKS)
    const [before, stands] = [page.writes.at(-1), boxes(page)]
    page.grid.divideStep(page.divider(), 20)
    page.grid.divideStep(page.divider(), -20)
    expect([page.writes.at(-1), boxes(page), ...said(page)]).toEqual([before, stands, 'links: to the queue', true])
    page.grid.undo()
    expect(page.windows()).toContain(LINKS)
  })

  it('keep the run’s step as one more meets the limit, which then puts back what stood before the run', () => {
    const page = pageOf(THREE, all)
    const before = boxes(page)
    for (let i = 0; i < 10; i++) page.grid.divideStep(page.divider(), -20)
    expect([page.box(FILES)!.width, ...said(page)]).toEqual([160, 'That divider can’t move further that way', true])
    expect(page.grid.undo()).toBe(true)
    expect([boxes(page), page.writes.at(-1)]).toEqual([before, THREE])
  })

  it('stop at a window’s least and say so, and Enter folds and opens on the px it had', () => {
    const page = pageOf(THREE, all)
    for (let i = 0; i < 5; i++) page.grid.divideStep(page.divider(), -20)
    page.grid.divideStep(page.divider(), -20)
    expect([page.box(FILES)!.width, said(page)[0]]).toEqual([160, 'That divider can’t move further that way'])
    page.grid.fold(page.divider())
    expect(page.size(FILES)!.width).toBe(STRIP)
    page.grid.fold(page.divider())
    expect(page.size(FILES)!.width).toBe(160)
  })
})

describe('what stands beside a divider, which names it', () => {
  const beside = (saved: Arrangement, views = [files, search, links, foot], index = 0, path: number[] = []) => {
    const page = pageOf(saved, views, WIDE)
    return sidesOf(page.divider(index, path), page.grid.snapshot().fitted)
  }
  const both = (before: Key, after: Key) => ({ before, after })

  it('is the window or the strip that shares most of it', () => {
    expect(beside(THREE)).toEqual(both(FILES, EDITOR))
    expect(beside({ ...THREE, folded: [FILES] })).toEqual(both(FILES, EDITOR))
  })

  it('is there for a part folded whole too, at any side of the note', () => {
    const left = stored(row(column(leaf(FILES), leaf(SEARCH)), NOTE), { folded: [FILES, SEARCH] })
    expect(beside(left, [files, search])).toEqual(both(FILES, EDITOR))
    const right = stored(row(NOTE, column(leaf(FILES), leaf(SEARCH))), { folded: [FILES, SEARCH] })
    expect(beside(right, [files, search])).toEqual(both(EDITOR, FILES))
    const under = stored(column(NOTE, row(leaf(FOOT), leaf(FILES))), { folded: [FOOT, FILES] })
    expect(beside(under, [files, foot])).toEqual(both(EDITOR, FOOT))
  })
})

describe('an app window that grew', () => {
  // Too narrow for Links, which an act sends to wait on the shelf
  const narrow = () => {
    const page = pageOf(THREE, all, { width: 700, height: 776 })
    drag(page, page.divider(), -40)
    drag(page, page.divider(), 30)
    expect([page.windows().includes(LINKS), said(page)[1]]).toEqual([false, true])
    return page
  }
  const grown: Record<string, (page: ReturnType<typeof pageOf>) => void> = {
    'wider': page => page.resize(1280),
    'wider and then as it was': page => { page.resize(1280); page.resize(700) },
  }
  it.each(Object.entries(grown))('has no step left to take back, so no undo sends a view to the queue: %s', (_, grow) => {
    const page = narrow()
    grow(page)
    const stands = boxes(page)
    expect([page.grid.undo(), boxes(page), said(page)[1]]).toEqual([false, stands, false])
  })

  it('keeps the step through a window that only shrank', () => {
    const page = pageOf(THREE, all)
    drag(page, page.divider(), 40)
    page.resize(1270)
    expect([said(page)[1], page.grid.undo()]).toEqual([true, true])
  })
})

describe('a window that grew and brought nothing back', () => {
  // As when a notice over the stage or the note's bar goes
  it.each([[1290, 776], [1280, 800]])('keeps the step beside its line: %i by %i', (width, height) => {
    const page = pageOf(THREE, all)
    drag(page, page.divider(), 40)
    page.resize(width, height)
    expect(said(page)).toEqual(['files resized', true])
    expect(page.grid.undo()).toBe(true)
    expect(page.box(FILES)!.width).toBe(260)
  })
})

describe('a press on the divider a drag moved', () => {
  it('keeps the drag’s step as it meets the limit there', () => {
    const page = pageOf(THREE, all)
    drag(page, page.divider(), 100, -100)
    expect(page.box(FILES)!.width).toBe(160)
    page.grid.divideStep(page.divider(), -20)
    expect(said(page)).toEqual(['That divider can’t move further that way', true])
    page.grid.undo()
    expect(page.box(FILES)!.width).toBe(260)
  })
})

describe('a run of presses', () => {
  it('ends where another divider takes the number of its own', () => {
    const page = pageOf(stored(row(leaf(FILES), leaf(SEARCH), NOTE)), [files, search])
    page.grid.divideStep(page.divider(), 20)
    page.run([search])
    // Search and the note now, numbered as Files and Search were
    const width = page.box(SEARCH)!.width
    page.grid.divideStep(page.divider(), 20)
    page.grid.undo()
    expect(page.box(SEARCH)!.width).toBe(width)
    // The press on the first divider still stands
    page.run([files, search])
    expect(page.box(FILES)!.width).toBe(280)
  })
})

describe('focus on the Undo button', () => {
  it('keeps the step past its time, which runs out once focus is gone', () => {
    const page = pageOf(THREE, all)
    drag(page, page.divider(), 40)
    page.focus.undo = true
    vi.advanceTimersByTime(SAID_MS * 4)
    expect(said(page)).toEqual(['files resized', true])
    page.focus.undo = false
    vi.advanceTimersByTime(SAID_MS)
    expect(said(page)).toEqual(['', false])
  })
})

// The line that says one offers no Undo, and the step before it is gone with it
describe('a line about no act that can be taken back', () => {
  const lines: Record<string, [string, (page: ReturnType<typeof pageOf>) => void]> = {
    'a drag called off': ['Drag called off, nothing changed', page => {
      page.grid.divideFrom(page.divider())
      page.grid.callOff()
    }],
    // Dragged to its least, then another divider moved, which the press has nothing to do with
    'a divider that can’t move, after another act': ['That divider can’t move further that way', page => {
      drag(page, page.divider(), -100)
      drag(page, page.divider(0, [1]), -30)
      page.grid.divideStep(page.divider(), -20)
    }],
  }
  it.each(Object.entries(lines))('drops the older step: %s', (_, [line, say]) => {
    const page = pageOf(THREE, all)
    page.grid.putAway(LINKS)
    say(page)
    expect([...said(page), page.grid.undo(), page.windows().includes(LINKS)]).toEqual([line, false, false, false])
  })
})

// With no motion no later frame is drawn, so the end of a drag has to centre the text itself
describe('the note’s text at the end of a drag', () => {
  const ends: Record<string, (page: ReturnType<typeof pageOf>) => void> = {
    'called off': page => void page.grid.callOff(),
    'sprung back': page => {
      page.grid.divideTo(-30)
      page.grid.divideTo(0)
      page.grid.divideEnd()
    },
  }
  it.each(Object.entries(ends))('is centred as it was before: %s', (_, end) => {
    const page = pageOf(THREE, all, WIDE, clockOf(true).clock)
    page.grid.reads('n1', 528, 20)
    const was = page.grid.snapshot().textLeft
    page.grid.divideFrom(page.divider())
    page.grid.divideTo(90)
    expect(page.grid.snapshot().textLeft).not.toBe(was)
    end(page)
    expect(page.grid.snapshot().textLeft).toBe(was)
  })
})
