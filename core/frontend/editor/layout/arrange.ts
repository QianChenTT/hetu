import type { LayoutState, LayoutView, UiNode } from '../../../api/ui.ts'
import { BOTTOM_DEFAULT, BOTTOM_MIN, EDITOR_MIN, ITEM_MIN, MAIN_MIN, MORE_BUTTON, NEXT_BUTTON, RAIL, ROW_GAP, ROW_PADDING, type Side, SIDE_DEFAULT, sideMin } from './fit.ts'
import type { MorePage } from './more-row.ts'

// hetu's own layout: three columns, left, main and right, over a status row, and a bottom panel under what main shows.
// A side and the bottom show one view at a time with the others as tabs, main shows the current note or a view the
// human picked with every note and main view as tabs, and the status row holds items in rank order. The bottom panel
// folds to its tab strip. The human's arrangement is kept by view as owner/view, since instance ids
// change with each editor page. Titles are the drawer's: the layout places them and never learns a note's path or a
// title set while running

export type Column = Side | 'main' | 'bottom'
export type Place = { column: Column, order: number, byHand: boolean }
export type Arrangement = {
  places: Record<string, Place>
  widths: Record<Side, number>
  // The bottom panel's height and whether it is open or folded to its tab strip
  bottom: { height: number, open: boolean }
  // The view each column shows. main holds a view's key, null for the current note
  active: { left: string | null, right: string | null, main: string | null, bottom: string | null }
  hidden: string[]
  // When each view was last shown by the human, as a counter
  recent: Record<string, number>
}

export function emptyArrangement(): Arrangement {
  return {
    places: {},
    widths: { left: SIDE_DEFAULT, right: SIDE_DEFAULT },
    bottom: { height: BOTTOM_DEFAULT, open: true },
    active: { left: null, right: null, main: null, bottom: null },
    hidden: [],
    recent: {},
  }
}

export function keyOf(view: Pick<LayoutView, 'owner' | 'view'>): string {
  return `${view.owner}/${view.view}`
}

// Favorites in their order, then views placed by hand, then the most recently shown, then the plugin's hint, then name.
// A hint orders only views the human never touched, since by then recent use ranks them first
export function rank(views: readonly LayoutView[], arrangement: Arrangement): LayoutView[] {
  const score = (view: LayoutView) => {
    const key = keyOf(view)
    return [
      view.favorite ?? Number.MAX_SAFE_INTEGER,
      arrangement.places[key]?.byHand === true ? 0 : 1,
      -(arrangement.recent[key] ?? 0),
      -(view.priority ?? 0),
    ]
  }
  return [...views].sort((a, b) => {
    const [x, y] = [score(a), score(b)]
    for (let at = 0; at < x.length; at++) if (x[at] !== y[at]) return (x[at] as number) - (y[at] as number)
    return keyOf(a) < keyOf(b) ? -1 : keyOf(a) > keyOf(b) ? 1 : 0
  })
}

// Views that read with the note, placed under it at first: hetu-plugins' footnotes, images and links. A manifest names
// no place, so the layout keeps the list
export const UNDER_THE_NOTE: ReadonlySet<string> = new Set(['footnotes/footnotes', 'images/images', 'links/links'])

// Each new view goes to the bottom when it reads with the note, else to the side holding fewer, left on a tie. A view
// the human placed never moves. Items stay in the status row. A new view with a shortcut of its own starts hidden, until
// its key or the views menu shows it, and while hidden it counts for no side, so it takes no other view's place
export function place(arrangement: Arrangement, views: readonly LayoutView[]): Arrangement {
  const places = { ...arrangement.places }
  const placed = views.filter(view => view.kind === 'view')
  const keys = new Set(placed.map(keyOf))
  const byShortcut = new Set(placed.filter(view => view.opens).map(keyOf))
  const hidden = [...arrangement.hidden, ...[...byShortcut].filter(key => places[key] === undefined && !arrangement.hidden.includes(key))]
  const counts = (key: string) => keys.has(key) && !(byShortcut.has(key) && hidden.includes(key))
  const count = (column: Column) => Object.entries(places).filter(([key, at]) => counts(key) && at.column === column).length
  for (const key of keys) {
    if (places[key] !== undefined) continue
    const column: Column = UNDER_THE_NOTE.has(key) ? 'bottom' : count('left') <= count('right') ? 'left' : 'right'
    places[key] = { column, order: count(column), byHand: false }
  }
  return { ...arrangement, places, hidden }
}

// A view dropped onto a column's zone, x from 0 to 1 across it: put among the column's views at that point and marked
// placed by hand, shown there, and no longer what the column it left shows
export function dropView(arrangement: Arrangement, views: readonly LayoutView[], key: string, zone: Column, x: number): Arrangement {
  const from = arrangement.places[key]?.column
  const others = columnViews(arrangement, views, zone).filter(each => keyOf(each) !== key)
  const at = Math.round(x * others.length)
  const keys = [...others.slice(0, at).map(keyOf), key, ...others.slice(at).map(keyOf)]
  const places = { ...arrangement.places }
  keys.forEach((each, order) => {
    places[each] = { column: zone, order, byHand: each === key ? true : places[each]?.byHand ?? false }
  })
  const active = { ...arrangement.active }
  if (from !== undefined && from !== zone && active[from] === key) active[from] = null
  active[zone] = key
  return { ...arrangement, places, active }
}

// The views of a column in their order, hidden ones left out, one instance per entry
export function columnViews(arrangement: Arrangement, views: readonly LayoutView[], column: Column): LayoutView[] {
  return views
    .filter(view => view.kind === 'view' && arrangement.places[keyOf(view)]?.column === column && !arrangement.hidden.includes(keyOf(view)))
    .sort((a, b) => (arrangement.places[keyOf(a)]?.order ?? 0) - (arrangement.places[keyOf(b)]?.order ?? 0) || (a.instance < b.instance ? -1 : 1))
}

const border = '1px solid var(--hetu-color-border)'
const tabStrip = {
  display: 'flex', 'flex-direction': 'row', height: '28px', 'min-height': '28px', overflow: 'hidden',
  'background-color': 'var(--hetu-color-surface)', 'border-bottom': border,
}
const tabStyle = (active: boolean) => ({
  display: 'flex', 'min-width': '0', width: '160px', 'max-width': '200px',
  'border-right': border, opacity: active ? '1' : '0.7',
})

// A column with no view in it, drawn as a thin strip at its edge so a view can always be dragged back to it
export const STRIP = 16
function dropStrip(zone: 'left' | 'right' | 'bottom'): UiNode {
  const dashed = '1px dashed var(--hetu-color-border)'
  const edge: Record<string, string> = zone === 'left' ? { 'border-right': dashed } : zone === 'right' ? { 'border-left': dashed } : { 'border-top': dashed }
  const size: Record<string, string> = zone === 'bottom' ? { height: `${STRIP}px`, 'min-height': `${STRIP}px` } : { width: `${STRIP}px`, 'min-width': `${STRIP}px`, height: '100%' }
  return { kind: 'box', id: `drop-${zone}`, style: { ...size, ...edge, 'background-color': 'var(--hetu-color-surface)' } }
}

// The zone of an empty column: a band along its edge wider than the strip and laid over main, drawn after main so the
// core, which takes the last zone drawn under the pointer, lands a drop near the edge there and not in main. It draws
// nothing and takes no pointer, so what is under it still takes clicks. Its parent is positioned
export const DROP_BAND = 48
function dropBand(zone: 'left' | 'right' | 'bottom'): UiNode {
  const at: Record<string, string> = zone === 'bottom'
    ? { left: '0', right: '0', bottom: '0', height: `${DROP_BAND}px` }
    : { top: '0', bottom: '0', [zone]: '0', width: `${DROP_BAND}px` }
  return { kind: 'box', id: `band-${zone}`, zone, style: { position: 'absolute', 'pointer-events': 'none', ...at } }
}

// The ids of the layout's tab strips, the three columns' and the bottom panel's
export const STRIP_IDS = ['tabs-left', 'tabs-right', 'tabs-main', 'tabs-bottom'] as const
const stripId = (column: Column): (typeof STRIP_IDS)[number] => `tabs-${column}`

// What a divider of the layout resizes, in plain words, from the ids of the two children it sits between. Null for a
// split the layout didn't draw
export function dividerName(before: string | undefined, after: string | undefined): string | null {
  const named = (id: string | undefined) => (id === 'col-left' || id === 'rail-left' ? 'left side' : id === 'col-right' || id === 'rail-right' ? 'right side' : id === 'col-bottom' ? 'bottom panel' : null)
  const name = named(before) ?? named(after)
  return name === null ? null : `Resize ${name}`
}

function tab(id: string, of: string, active: boolean): UiNode {
  return { kind: 'box', id: `tab-${id}`, style: tabStyle(active), children: [{ kind: 'title', id: `t-${id}`, of, style: { flex: '1', 'min-width': '0' } }] }
}

function sideColumn(side: Side, views: readonly LayoutView[], active: string | null): UiNode {
  const shown = views.find(view => keyOf(view) === active) ?? views[0]
  return {
    kind: 'box',
    id: `col-${side}`,
    zone: side,
    style: { display: 'flex', 'flex-direction': 'column', 'min-width': '0', height: '100%' },
    children: [
      { kind: 'box', id: stripId(side), style: tabStrip, children: views.map(view => tab(view.instance, view.instance, view === shown)) },
      ...(shown === undefined ? [] : [{ kind: 'slot', id: `s-${shown.instance}`, instance: shown.instance, style: { flex: '1', 'min-height': '0' } } as UiNode]),
    ],
  }
}

function rail(side: Side, views: readonly LayoutView[]): UiNode {
  return {
    kind: 'box',
    id: `rail-${side}`,
    zone: side,
    style: { display: 'flex', 'flex-direction': 'column', width: `${RAIL}px`, height: '100%', 'background-color': 'var(--hetu-color-surface)' },
    children: views.map(view => ({ kind: 'title', id: `rt-${view.instance}`, of: view.instance, style: { height: '28px', 'border-bottom': border } }) as UiNode),
  }
}

// What main shows with the bottom panel under it: open, a resizable split whose top takes what the panel leaves, folded,
// only the panel's tab strip. With no bottom view, what main shows over the bottom's drop strip and band
function underTheNote(shown: UiNode, arrangement: Arrangement, views: readonly LayoutView[]): UiNode {
  if (views.length === 0) {
    return {
      kind: 'box',
      id: 'under',
      style: { position: 'relative', display: 'flex', 'flex-direction': 'column', flex: '1', 'min-height': '0' },
      children: [shown, dropStrip('bottom'), dropBand('bottom')],
    }
  }
  const active = views.find(view => keyOf(view) === arrangement.active.bottom) ?? views[0]!
  const { open } = arrangement.bottom
  const toggle: UiNode = {
    kind: 'button', id: 'bottom-toggle', text: open ? '▾' : '▴', tip: open ? 'Fold the panel' : 'Open the panel',
    style: { 'margin-left': 'auto', width: '28px', border: '0', 'background-color': 'transparent', color: 'var(--hetu-color-muted)', cursor: 'pointer' },
  }
  const panel: UiNode = {
    kind: 'box',
    id: 'col-bottom',
    zone: 'bottom',
    style: { display: 'flex', 'flex-direction': 'column', 'min-height': '0', height: '100%', 'border-top': border },
    children: [
      { kind: 'box', id: stripId('bottom'), style: tabStrip, children: [...views.map(view => tab(view.instance, view.instance, open && view === active)), toggle] },
      ...(open ? [{ kind: 'slot', id: `s-${active.instance}`, instance: active.instance, style: { flex: '1', 'min-height': '0' } } as UiNode] : []),
    ],
  }
  if (!open) {
    return {
      kind: 'box', id: 'under', style: { display: 'flex', 'flex-direction': 'column', flex: '1', 'min-height': '0' },
      children: [shown, { ...panel, style: { ...panel.style, height: '28px', flex: '0 0 auto' } } as UiNode],
    }
  }
  return {
    kind: 'split',
    id: 'rows',
    direction: 'column',
    resizable: true,
    style: { flex: '1', 'min-height': '0' },
    // The panel's border is inside the height the split sets, so it draws at that height
    children: [shown, { ...panel, style: { ...panel.style, 'box-sizing': 'border-box' } } as UiNode],
    sizes: [0, arrangement.bottom.height],
    min: [EDITOR_MIN, BOTTOM_MIN],
  }
}

// The status row, with the row +n opens above it while more holds a page of the folded items
function itemRows(items: readonly LayoutView[], foldedItems: ReadonlySet<string>, more: MorePage | null): UiNode[] {
  const slotOf = (instance: string, min: number): UiNode => ({ kind: 'slot', id: `s-${instance}`, instance, style: { 'min-width': `${min}px`, height: '100%' } })
  const shownItems = items.filter(view => !foldedItems.has(view.instance))
  const folds = items.length - shownItems.length
  const row = { display: 'flex', 'flex-direction': 'row', 'align-items': 'center', gap: `${ROW_GAP}px`, height: '24px', 'border-top': border, padding: `0 ${ROW_PADDING / 2}px` }
  // Drawn at the width the fold counts, whatever its text
  const rowButton = (id: string, text: string, tip: string, width: number, disabled = false): UiNode => ({ kind: 'button', id, text, tip, disabled, style: { flex: `0 0 ${width}px`, padding: '0' } })
  const status: UiNode = {
    kind: 'box',
    id: 'status',
    style: row,
    children: [
      ...shownItems.map(view => slotOf(view.instance, view.size.min ?? ITEM_MIN)),
      ...(folds === 0 ? [] : [rowButton('more', `+${folds}`, 'More items', MORE_BUTTON)]),
    ],
  }
  // The button comes first and stays with one page, disabled, so it is under the pointer from page to page and an item
  // added or dropped doesn't take the button's place while something is folded
  const moreRow: UiNode[] = more === null ? [] : [{
    kind: 'box',
    id: 'more-items',
    style: row,
    children: [
      rowButton('more-next', 'Next', `More items, page ${more.at + 1} of ${more.of}`, NEXT_BUTTON, more.of < 2),
      ...more.items.map(item => slotOf(item.key, item.min)),
    ],
  }]
  return [...moreRow, status]
}

// The window's skeleton. folded holds the sides drawn as rails and the items behind the +n button, more the page of them
// in the row above the status row while it is open. The row is in the column's flow, so it covers nothing, and an item
// off the page has no slot, so it is hidden as any view with none is
export function skeleton(arrangement: Arrangement, state: LayoutState, folded: ReadonlySet<Side>, foldedItems: ReadonlySet<string>, more: MorePage | null = null): UiNode {
  const live = state.views
  const main = columnViews(arrangement, live, 'main')
  const mainView = main.find(view => keyOf(view) === arrangement.active.main)
  const mainTabs: UiNode[] = [
    ...state.editors.map(id => tab(id, id, mainView === undefined && state.current === id)),
    ...main.map(view => tab(view.instance, view.instance, view === mainView)),
  ]
  const shownInMain: UiNode = mainView !== undefined
    ? { kind: 'slot', id: `s-${mainView.instance}`, instance: mainView.instance, style: { flex: '1', 'min-height': '0' } }
    : { kind: 'editor', id: 'editor', instance: 'current', style: { flex: '1', 'min-height': '0' } }
  const mainColumn: UiNode = {
    kind: 'box',
    id: 'col-main',
    zone: 'main',
    style: { display: 'flex', 'flex-direction': 'column', 'min-width': '0', height: '100%' },
    children: [
      { kind: 'box', id: stripId('main'), style: tabStrip, children: mainTabs },
      underTheNote(shownInMain, arrangement, columnViews(arrangement, live, 'bottom')),
    ],
  }

  // Main takes what the sides leave, which a split's size of 0 says
  const sideOf = (side: Side) => {
    const views = columnViews(arrangement, live, side)
    if (views.length === 0) return []
    return [folded.has(side)
      ? { node: rail(side, views), size: RAIL, min: RAIL }
      : { node: sideColumn(side, views, arrangement.active[side]), size: arrangement.widths[side], min: sideMin(views, state.width) }]
  }
  const columns = [...sideOf('left'), { node: mainColumn, size: 0, min: MAIN_MIN }, ...sideOf('right')]
  const split: UiNode = columns.length === 1
    ? { ...mainColumn, style: { ...mainColumn.style, flex: '1', 'min-width': '0' } }
    : {
      kind: 'split',
      id: 'columns',
      direction: 'row',
      resizable: true,
      style: { flex: '1', 'min-width': '0' },
      children: columns.map(column => column.node),
      sizes: columns.map(column => column.size),
      min: columns.map(column => column.min),
    }
  // An empty side is a drop strip at its edge, its zone a band drawn last
  const isEmpty = (side: Side) => columnViews(arrangement, live, side).length === 0
  const stripIfEmpty = (side: Side) => (isEmpty(side) ? [dropStrip(side)] : [])
  const bandIfEmpty = (side: Side) => (isEmpty(side) ? [dropBand(side)] : [])
  const body: UiNode = {
    kind: 'box',
    id: 'body',
    style: { position: 'relative', display: 'flex', 'flex-direction': 'row', flex: '1', 'min-height': '0' },
    children: [...stripIfEmpty('left'), split, ...stripIfEmpty('right'), ...bandIfEmpty('left'), ...bandIfEmpty('right')],
  }

  const items = live.filter(view => view.kind === 'item' && !arrangement.hidden.includes(keyOf(view)))
  return {
    kind: 'box',
    id: 'root',
    style: { display: 'flex', 'flex-direction': 'column', height: '100%' },
    children: items.length === 0 ? [body] : [body, ...itemRows(items, foldedItems, more)],
  }
}

// The ids of the columns the skeleton's split holds, in order, for a resize's sizes. None with one column
export function splitColumns(tree: UiNode): string[] {
  const kids = (node: UiNode) => (node as { children?: UiNode[] }).children ?? []
  const find = (node: UiNode): UiNode | null => (node.id === 'columns' ? node : kids(node).map(find).find(found => found !== null) ?? null)
  const columns = find(tree)
  return columns === null ? [] : kids(columns).map(child => child.id)
}
