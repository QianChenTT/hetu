import { describe, expect, it } from 'vitest'
import type { LayoutState, LayoutView, UiNode } from '../api/ui.ts'
import type { Arrangement } from '../frontend/editor/layout/arrange.ts'
import { type Layout, startLayout } from '../frontend/editor/layout/layout.ts'
import { MAX_ARRANGED } from '../frontend/editor/settings.ts'

const view = (instance: string, name: string, extra: Partial<LayoutView> = {}): LayoutView => ({
  instance, owner: 'p', view: name, kind: 'view', title: name, size: {}, priority: null, favorite: null, down: false, opens: false, ...extra,
})

const state = (over: Partial<LayoutState> = {}): LayoutState => ({
  width: 1400, height: 900, editors: ['n1'], current: 'n1', slots: {}, views: [view('v1', 'tree'), view('v2', 'board')], ...over,
})

function nodes(tree: UiNode | null): UiNode[] {
  if (tree === null) return []
  const kids = [...((tree as { children?: UiNode[] }).children ?? [])]
  return [tree, ...kids.flatMap(nodes)]
}

const columnOf = (tree: UiNode | null, instance: string) =>
  nodes(tree).find(node => node.id.startsWith('col-') && nodes(node).some(child => child.kind === 'slot' && (child as { instance?: string }).instance === instance))?.id

// The layout with what it drew last and what it kept last, loaded from saved
function started(saved: unknown = null) {
  const held = { tree: null as UiNode | null, kept: null as Arrangement | null, draws: 0, notes: [] as string[] }
  const layout = startLayout({
    draw: tree => {
      held.tree = tree
      held.draws++
    },
    save: arrangement => {
      held.kept = structuredClone(arrangement)
    },
    showNote: instance => void held.notes.push(instance),
  })
  layout.loaded(saved)
  return { layout, held }
}

describe("the drawer's layout", () => {
  it('draws the skeleton once it hears the window\'s state, the editor in main and new views in the sides', () => {
    const { layout, held } = started()
    layout.state(state())
    expect(nodes(held.tree).filter(node => node.kind === 'editor')).toEqual([expect.objectContaining({ instance: 'current' })])
    expect(columnOf(held.tree, 'v1')).toBe('col-left')
    expect(columnOf(held.tree, 'v2')).toBe('col-right')
  })

  it('draws nothing and keeps nothing before the arrangement loaded, then draws from what was kept', () => {
    const held = { tree: null as UiNode | null, kept: null as Arrangement | null }
    const layout = startLayout({ draw: tree => void (held.tree = tree), save: arrangement => void (held.kept = arrangement), showNote: () => {} })
    layout.state(state())
    layout.drop('v2', 'left', 0, 0.5)
    layout.resized('columns', [300, 860, 240])
    layout.event('bottom-toggle', 'click')
    layout.open('v1')
    layout.close('v1')
    expect(held.tree).toBeNull()
    expect(held.kept).toBeNull()
    layout.loaded({ places: { 'p/board': { column: 'left', order: 0, byHand: true } } })
    expect(columnOf(held.tree, 'v2')).toBe('col-left')
  })

  it('says a view is in front in main only while it draws one there (EP-95.2)', () => {
    const { layout, held } = started({ places: { 'p/board': { column: 'main', order: 0, byHand: true } } })
    expect(layout.viewInMain()).toBeNull()
    layout.state(state())
    // A view in main waits behind the note until the human picks it
    expect(layout.viewInMain()).toBeNull()
    layout.event('t-v2', 'click')
    expect(layout.viewInMain()).toBe('p/board')
    expect(nodes(held.tree).filter(node => node.kind === 'editor')).toEqual([])
    // Gone, it leaves the note in main though the arrangement still names it
    layout.state(state({ views: [view('v1', 'tree')] }))
    expect(layout.viewInMain()).toBeNull()
    layout.state(state())
    expect(layout.viewInMain()).toBe('p/board')
    layout.close('v2')
    expect(layout.viewInMain()).toBeNull()
    layout.open('v2')
    layout.noteOpened()
    expect(layout.viewInMain()).toBeNull()
  })

  it('moves a dropped view and keeps where the human put it', () => {
    const { layout, held } = started()
    layout.state(state())
    layout.drop('v2', 'left', 0, 0.5)
    expect(columnOf(held.tree, 'v2')).toBe('col-left')
    expect(held.kept?.places['p/board']).toEqual({ column: 'left', order: 0, byHand: true })
  })

  it('takes a drop only of a view it was told of onto a column', () => {
    const { layout, held } = started()
    layout.state(state({ views: [view('v1', 'tree'), view('v2', 'clock', { kind: 'item' })] }))
    layout.drop('v9', 'left', 0, 0)
    layout.drop('v2', 'left', 0, 0)
    layout.drop('v1', 'nowhere', 0, 0)
    expect(held.kept).toBeNull()
  })

  it('keeps the widths the human resized the sides to', () => {
    const { layout, held } = started()
    layout.state(state())
    layout.resized('columns', [300, 860, 240])
    expect(held.kept?.widths.left).toBe(300)
    expect((nodes(held.tree).find(node => node.id === 'columns') as { sizes?: number[] }).sizes?.[0]).toBe(300)
  })

  it('reads the arrangement back when it starts again', () => {
    const first = started()
    first.layout.state(state())
    first.layout.drop('v2', 'left', 1, 0)
    expect(first.held.kept?.places['p/board']?.column).toBe('left')
    const again = started(JSON.parse(JSON.stringify(first.held.kept)))
    again.layout.state(state({ views: [view('v7', 'tree'), view('v8', 'board')] }))
    expect(columnOf(again.held.tree, 'v8')).toBe('col-left')
  })

  it('reads a kept arrangement of another shape as an empty one, keeping only what has its shape', () => {
    for (const saved of [null, 'x', 7, { places: { 'p/board': { column: 'up', order: 0 } }, widths: { left: 'wide' }, hidden: [1] }]) {
      const { layout, held } = started(saved)
      layout.state(state())
      expect(columnOf(held.tree, 'v1'), JSON.stringify(saved)).toBe('col-left')
      expect(columnOf(held.tree, 'v2'), JSON.stringify(saved)).toBe('col-right')
    }
  })

  // Storage holds what JSON.parse made of the file, so a key __proto__ is an own key there. It is dropped as it is read
  it('drops a kept key __proto__ and refuses kept places or recent views holding a key that names no view', () => {
    const board = { column: 'left', order: 0, byHand: true }
    const cases: [unknown, string][] = [
      [JSON.parse('{"__proto__": {"column": "right", "order": 0}, "p/board": {"column": "left", "order": 0, "byHand": true}}'), 'col-left'],
      [{ 'p/board': board, constructor: board }, 'col-right'],
      [{ 'p/board': board, 'p/x/y': board }, 'col-right'],
    ]
    for (const [places, board2] of cases) {
      const { layout, held } = started({ places, recent: JSON.parse('{"__proto__": 3, "p/x/y": 4}') })
      layout.state(state())
      expect(columnOf(held.tree, 'v2'), JSON.stringify(places)).toBe(board2)
      layout.drop('v1', 'right', 1, 0)
      expect(Object.getPrototypeOf(held.kept?.places)).toBe(Object.prototype)
      expect(Object.keys(held.kept?.places ?? {}).sort()).toEqual(['p/board', 'p/tree'])
      expect(Object.keys(held.kept?.recent ?? {})).toEqual(['p/tree'])
    }
  })

  it(`refuses kept places, recent views and hidden views past ${MAX_ARRANGED} each, and sizes past their bounds`, () => {
    const many = Object.fromEntries(Array.from({ length: MAX_ARRANGED + 1 }, (_, at) => [`p/view${at}`, { column: 'right', order: at }]))
    const { layout, held } = started({ places: { ...many, 'p/tree': { column: 'right', order: 0 } }, widths: { left: -5, right: 99_999 }, bottom: { height: 2, open: false } })
    layout.state(state())
    expect(columnOf(held.tree, 'v1')).toBe('col-left')
    layout.resized('nothing', [])
    layout.close('v2')
    expect(held.kept?.widths).toEqual({ left: 240, right: 240 })
    expect(held.kept?.bottom).toEqual({ height: 200, open: false })
    const hidden = started({ hidden: Array.from({ length: MAX_ARRANGED + 1 }, (_, at) => `p/view${at}`).concat('p/tree') })
    hidden.layout.state(state())
    expect(columnOf(hidden.held.tree, 'v1')).toBe('col-left')
  })

  it('folds the lowest-ranked side to a rail in a narrow window and keeps a favorite open', () => {
    const { layout, held } = started()
    layout.state(state({ width: 560, views: [view('v1', 'tree'), view('v2', 'board', { favorite: 0 })] }))
    const ids = nodes(held.tree).map(node => node.id)
    expect(ids).toContain('rail-left')
    expect(ids).toContain('col-right')
  })

  it('opens a folded side from its rail, folding the other where both don\'t fit', () => {
    const { layout, held } = started()
    layout.state(state({ width: 620, views: [view('v1', 'tree'), view('v2', 'board', { favorite: 0 })] }))
    expect(nodes(held.tree).map(node => node.id)).toContain('rail-left')
    layout.event('rt-v1', 'click')
    const ids = nodes(held.tree).map(node => node.id)
    expect(ids).toContain('col-left')
    expect(ids).toContain('rail-right')
  })

  it('keeps no width a drag of a rail\'s divider pushed the other side to, and draws again', () => {
    const { layout, held } = started()
    layout.state(state({ width: 560, views: [view('v1', 'tree'), view('v2', 'board', { favorite: 0 })] }))
    const draws = held.draws
    layout.resized('columns', [200, 320, 172])
    expect(held.draws).toBe(draws + 1)
    expect(held.kept).toBeNull()
  })

  it('shows a note the human opened in main, after a view was picked there', () => {
    const { layout, held } = started()
    layout.state(state())
    layout.drop('v2', 'main', 1, 0)
    expect(nodes(held.tree).every(node => node.kind !== 'editor')).toBe(true)
    layout.state(state({ editors: ['n1', 'n2'], current: 'n2' }))
    expect(nodes(held.tree).some(node => node.kind === 'editor')).toBe(true)
  })

  it('has the editor back in main at once when told the human opened a note, the current one again included, and draws nothing with it there', () => {
    const { layout, held } = started()
    const inMain = () => nodes(held.tree).some(node => node.kind === 'editor')
    layout.noteOpened()
    layout.state(state())
    layout.drop('v2', 'main', 1, 0)
    expect(inMain()).toBe(false)
    layout.noteOpened()
    expect(inMain()).toBe(true)
    const { draws } = held
    layout.noteOpened()
    expect(held.draws).toBe(draws)
    // Where the view is kept stays
    expect(held.kept?.places['p/board']?.column).toBe('main')
  })

  it('keeps the view in front when the note behind it closed, and has the editor back when another one is picked', () => {
    const { layout } = started()
    layout.state(state({ editors: ['n1', 'n2'] }))
    layout.drop('v1', 'main', 0.5, 0.5)
    expect(layout.viewInMain()).toBe('p/tree')
    layout.state(state({ editors: ['n2'], current: 'n2' }))
    expect(layout.viewInMain()).toBe('p/tree')
    layout.state(state({ editors: [], current: null }))
    expect(layout.viewInMain()).toBe('p/tree')
    layout.state(state({ editors: ['n3'], current: 'n3' }))
    expect(layout.viewInMain()).toBeNull()
  })

  it('keeps a view the human opened when a note becomes current where none was, as a plugin\'s open makes one', () => {
    const places = { 'p/tree': { column: 'main', order: 0, byHand: true }, 'p/board': { column: 'main', order: 1, byHand: true } }
    for (const open of [(layout: Layout) => layout.open('v1'), (layout: Layout) => layout.event('t-v1', 'click')]) {
      const { layout } = started({ places })
      layout.state(state({ editors: [], current: null }))
      open(layout)
      layout.state(state({ editors: ['n3'], current: 'n3' }))
      expect(layout.viewInMain()).toBe('p/tree')
      layout.noteOpened()
      expect(layout.viewInMain()).toBeNull()
    }
    // The one the saved arrangement held gives way, as the note opened at a start shows
    const saved = started({ places, active: { main: 'p/tree' } })
    saved.layout.state(state({ editors: [], current: null }))
    saved.layout.state(state({ editors: ['n3'], current: 'n3' }))
    expect(saved.layout.viewInMain()).toBeNull()
  })

  // The window's current note is the one main shows and the layout keeps none of its own
  it('asks for a note whose tab the human clicked and shows it once it is the current one', () => {
    const { layout, held } = started()
    const tabLook = (id: string) => (nodes(held.tree).find(node => node.id === id) as { style?: { opacity?: string } }).style?.opacity
    layout.state(state({ editors: ['n1', 'n2'], current: 'n1' }))
    layout.event('t-n2', 'click')
    expect(held.notes).toEqual(['n2'])
    expect([tabLook('tab-n1'), tabLook('tab-n2')]).toEqual(['1', '0.7'])
    layout.state(state({ editors: ['n1', 'n2'], current: 'n2' }))
    expect(nodes(held.tree).filter(node => node.kind === 'editor')).toEqual([expect.objectContaining({ instance: 'current' })])
    expect([tabLook('tab-n1'), tabLook('tab-n2')]).toEqual(['0.7', '1'])
    expect(held.kept).toBeNull()
  })

  it('has the editor back in main before it asks for a note, the current one\'s tab clicked over a view included', () => {
    const { layout, held } = started()
    layout.state(state())
    layout.drop('v2', 'main', 1, 0)
    expect(nodes(held.tree).some(node => node.kind === 'editor')).toBe(false)
    const drawnWhenAsked: boolean[] = []
    held.notes.push = instance => drawnWhenAsked.push(instance === 'n1' && nodes(held.tree).some(node => node.kind === 'editor'))
    layout.event('t-n1', 'click')
    expect(drawnWhenAsked).toEqual([true])
  })

  it('asks for no note the window doesn\'t hold', () => {
    const { layout, held } = started()
    layout.event('t-n1', 'click')
    layout.state(state())
    layout.event('t-n9', 'click')
    layout.event('rt-n9', 'click')
    expect(held.notes).toEqual([])
    expect(held.draws).toBe(1)
  })

  it('hides a view the human closed and shows it again when opened, and keeps both', () => {
    const { layout, held } = started()
    layout.state(state())
    layout.close('v2')
    expect(columnOf(held.tree, 'v2')).toBeUndefined()
    expect(held.kept?.hidden).toEqual(['p/board'])
    layout.open('v2')
    expect(columnOf(held.tree, 'v2')).toBe('col-right')
    expect(held.kept?.hidden).toEqual([])
  })

  it('shows the view picked in a column by its tab', () => {
    const { layout, held } = started()
    layout.state(state({ views: [view('v1', 'tree'), view('v2', 'board'), view('v3', 'files')] }))
    expect(columnOf(held.tree, 'v1')).toBe('col-left')
    layout.event('t-v3', 'click')
    expect(columnOf(held.tree, 'v3')).toBe('col-left')
    expect(columnOf(held.tree, 'v1')).toBeUndefined()
    expect(held.kept?.active.left).toBe('p/files')
  })

  it('opens and closes the status row\'s more items without keeping it', () => {
    const items = Array.from({ length: 30 }, (_, at) => view(`v${at + 1}`, `item${at}`, { kind: 'item' }))
    const { layout, held } = started()
    layout.state(state({ width: 800, views: items }))
    expect(nodes(held.tree).some(node => node.id === 'more')).toBe(true)
    expect(nodes(held.tree).some(node => node.id === 'more-items')).toBe(false)
    layout.event('more', 'click')
    expect(nodes(held.tree).some(node => node.id === 'more-items')).toBe(true)
    expect(held.kept).toBeNull()
  })

  describe('the row +n opens', () => {
    const item = (at: number, min?: number) => view(`v${at}`, `item${String(at).padStart(2, '0')}`, { kind: 'item', size: min === undefined ? {} : { width: { min } } })
    const row = (tree: UiNode | null) => nodes(tree).find(node => node.id === 'more-items') as Extract<UiNode, { kind: 'box' }> | undefined
    const paged = (tree: UiNode | null) => (row(tree)?.children ?? []).flatMap(child => (child.kind === 'slot' ? [child.instance!] : []))
    const slots = (tree: UiNode | null) => nodes(tree).flatMap(node => (node.kind === 'slot' && node.instance !== undefined ? [node.instance] : []))

    it('shows one page of what fits, turned by the core\'s button and round to the first, each folded item on one page', () => {
      const views = Array.from({ length: 16 }, (_, at) => item(at + 1, 200))
      const { layout, held } = started()
      layout.state(state({ width: 900, views }))
      expect(row(held.tree)).toBeUndefined()
      layout.event('more', 'click')
      // 4 items of 200 px fit the status row beside its button and 4 a page beside the next one
      const seen: string[][] = []
      for (let turn = 0; turn < 3; turn++) {
        expect(row(held.tree)!.style).not.toHaveProperty('overflow-y')
        expect(row(held.tree)!.children![0]).toMatchObject({ kind: 'button', id: 'more-next', text: 'Next', tip: `More items, page ${turn + 1} of 3`, disabled: false })
        // An item off the page has no slot anywhere, so the page hides it
        expect(slots(held.tree)).toHaveLength(4 + paged(held.tree).length)
        seen.push(paged(held.tree))
        layout.event('more-next', 'click')
      }
      expect(seen.map(page => page.length)).toEqual([4, 4, 4])
      expect(new Set(seen.flat()).size).toBe(12)
      expect(paged(held.tree)).toEqual(seen[0])
      expect(held.kept).toBeNull()
      // Shut and opened again it starts at its first page
      layout.event('more-next', 'click')
      layout.event('more', 'click')
      expect(row(held.tree)).toBeUndefined()
      layout.event('more', 'click')
      expect(paged(held.tree)).toEqual(seen[0])
    })

    it('stays on the page of the item it showed first while other items come and go and the window changes', () => {
      const views = [1, 2, 3, 4, 5, 6].map(at => item(at * 2, 3000))
      const { layout, held } = started()
      layout.state(state({ width: 800, views }))
      layout.event('more', 'click')
      layout.event('more-next', 'click')
      layout.event('more-next', 'click')
      expect(paged(held.tree)).toEqual(['v6'])
      layout.state(state({ width: 800, views: [item(1, 3000), item(3, 3000), ...views] }))
      expect(paged(held.tree)).toEqual(['v6'])
      layout.state(state({ width: 500, views }))
      expect(paged(held.tree)).toEqual(['v6'])
      // That item gone, the page keeps its number
      layout.state(state({ width: 500, views: views.filter(view => view.instance !== 'v6') }))
      expect(paged(held.tree)).toEqual(['v8'])
      // One page left keeps the button, so no item takes its place
      layout.state(state({ width: 500, views: [item(2, 3000)] }))
      expect(row(held.tree)!.children).toMatchObject([{ id: 'more-next', disabled: true }, { instance: 'v2', style: { 'min-width': `${500 - 16 - 48 - 8}px` } }])
      layout.event('more-next', 'click')
      expect(paged(held.tree)).toEqual(['v2'])
      layout.state(state({ width: 500, views: [] }))
      expect(row(held.tree)).toBeUndefined()
    })
  })

  it('draws again on each state and each change, and only then', () => {
    const { layout, held } = started()
    expect(held.draws).toBe(0)
    layout.state(state())
    layout.event('nothing', 'click')
    layout.resized('elsewhere', [1, 2])
    expect(held.draws).toBe(1)
  })
})

describe("the drawer's layout's bottom panel", () => {
  const under = (instance: string, owner: string): LayoutView => ({ ...view(instance, owner), owner })
  const withPanel = (over: Partial<LayoutState> = {}) => state({ views: [view('v1', 'tree'), under('v2', 'footnotes'), under('v3', 'links')], ...over })
  const find = (tree: UiNode | null, id: string) => nodes(tree).find(node => node.id === id)
  const slotted = (tree: UiNode | null) => nodes(find(tree, 'col-bottom') ?? null).filter(node => node.kind === 'slot').map(node => (node as { instance: string }).instance)

  it('places footnotes and links under the note', () => {
    const { layout, held } = started()
    layout.state(withPanel())
    expect(slotted(held.tree)).toEqual(['v2'])
    expect(find(held.tree, 'rows')).toMatchObject({ kind: 'split', direction: 'column' })
  })

  it('folds and opens with its button and keeps it so', () => {
    const { layout, held } = started()
    layout.state(withPanel())
    layout.event('bottom-toggle', 'click')
    expect(find(held.tree, 'rows')).toBeUndefined()
    expect(slotted(held.tree)).toEqual([])
    expect(held.kept?.bottom.open).toBe(false)
    layout.event('bottom-toggle', 'click')
    expect(find(held.tree, 'rows')).toBeDefined()
  })

  it('opens when one of its tabs is clicked while folded, showing that view', () => {
    const { layout, held } = started()
    layout.state(withPanel())
    layout.event('bottom-toggle', 'click')
    layout.event('t-v3', 'click')
    expect(slotted(held.tree)).toContain('v3')
  })

  it('keeps the height the human resized it to, never under its least', () => {
    const { layout, held } = started()
    layout.state(withPanel())
    layout.resized('rows', [500, 310])
    expect((find(held.tree, 'rows') as { sizes?: number[] }).sizes?.[1]).toBe(310)
    expect(held.kept?.bottom.height).toBe(310)
    layout.resized('rows', [790, 20])
    expect((find(held.tree, 'rows') as { sizes?: number[] }).sizes?.[1]).toBe(80)
  })

  it('takes a view dropped on it', () => {
    const { layout, held } = started()
    layout.state(withPanel())
    layout.drop('v1', 'bottom', 1, 0)
    expect(slotted(held.tree)).toContain('v1')
  })

  it('reads its fold back when it starts again', () => {
    const first = started()
    first.layout.state(withPanel())
    first.layout.event('bottom-toggle', 'click')
    const again = started(JSON.parse(JSON.stringify(first.held.kept)))
    again.layout.state(withPanel())
    expect(find(again.held.tree, 'col-bottom')).toBeDefined()
    expect(find(again.held.tree, 'rows')).toBeUndefined()
  })
})
