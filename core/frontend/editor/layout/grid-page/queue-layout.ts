import { type Arrangement, type Box, DIVIDER, type Fitted, HEAD, type Key, type Size, tabsOf, type Was, windowOf } from '../grid/index.ts'
import type { CardLabel, Head, Measure } from './shapes.ts'
import { sideStrip } from './strip.ts'

// Where the queue's windows stand, with no DOM: which views wait together as one window, the small outlines at the left edge,
// low against the bottom corner and clear of hetu's own controls, and the cards over the blurred page once it is open

// A window that waits: its running views in tab order and the one it showed. inTree is a window the arrangement still holds,
// waiting for room, else it is on the shelf
export type Waiter = { id: Key, keys: Key[], shown: Key, by: 'hand' | 'room', inTree: boolean, was?: Was }

// Views that left as one window wait as one: they kept the same tabs and the same box
const together = (was: Was): string => JSON.stringify([was.tabs, was.px])

// A view whose plugin runs nothing waits unseen, as nothing could bring it back
export function waitersOf(arrangement: Arrangement, queued: readonly Key[], runs: (view: Key) => boolean): Waiter[] {
  const waiters: Waiter[] = []
  const groups = new Map<string, Waiter>()
  const byKey = new Map<Key, Waiter>()
  for (const entry of arrangement.shelf) {
    if (!runs(entry.key)) continue
    const sign = entry.was !== undefined && entry.was.tabs.length > 1 ? together(entry.was) : null
    // With nothing kept of its window, a view that waits as a tab of another waits with it
    const mate = sign !== null ? groups.get(sign) : entry.was === undefined && entry.place?.edge === 'tab' ? byKey.get(entry.place.near) : undefined
    if (mate !== undefined) {
      mate.keys.push(entry.key)
      if (entry.was?.shown === entry.key) mate.shown = entry.key
      byKey.set(entry.key, mate)
      continue
    }
    const waiter: Waiter = { id: entry.key, keys: [entry.key], shown: entry.key, by: entry.by, inTree: false, ...(entry.was === undefined ? {} : { was: entry.was }) }
    waiters.push(waiter)
    byKey.set(entry.key, waiter)
    if (sign !== null) groups.set(sign, waiter)
  }
  const taken = new Set(byKey.keys())
  for (const key of queued) {
    const leaf = windowOf(arrangement.root, key)
    if (leaf === null || taken.has(leaf.key)) continue
    taken.add(leaf.key)
    // One just closed may stand in the tree still
    const keys = tabsOf(leaf).filter(runs)
    if (keys.length > 0) waiters.push({ id: leaf.key, keys, shown: keys.includes(leaf.key) ? leaf.key : keys[0]!, by: 'room', inTree: true })
  }
  return waiters
}

export type Shape = { width: number, height: number }

// A waiting window's shape, its head left out as its name stands over the card: the body it had, else what it would ask for
export function shapeOf(waiter: Waiter, size: Size, room: Shape): Shape {
  const px = waiter.was?.px ?? { width: size.width?.preferred ?? 260, height: size.height?.preferred ?? room.height }
  return { width: Math.max(1, Math.min(px.width, room.width)), height: Math.max(1, Math.min(px.height, room.height) - HEAD) }
}

// How many outlines are drawn at rest
export const OUTLINES = 6
const OUTLINE_SCALE = 0.065
const OUTLINE_WIDEST = 30
const OUTLINE_GAP = 5
const OUTLINE_PAD = 5
const COUNT = 16

export type Outlines = { boxes: Box[], button: Box }

export type Span = { from: number, to: number }

// The stretches of the left edge hetu's own controls stand in: each head, a strip's words and the divider between two stacked
// windows. words is how long a side strip's are
export function leftControls(fitted: Fitted, heads: ReadonlyMap<Key, Head>, words: (view: Key) => number): Span[] {
  const spans: Span[] = []
  const span = (from: number, length: number) => spans.push({ from, to: from + length })
  for (const [key, box] of fitted.windows) if (box.x === 0) span(box.y, (heads.get(key)?.rows ?? 1) * HEAD)
  for (const [key, box] of fitted.strips) if (box.x === 0) span(box.y, sideStrip(box.edge) ? Math.min(box.height, words(key)) : box.height)
  for (const { axis, box } of fitted.dividers) if (axis === 'column' && box.x === 0) span(box.y, DIVIDER)
  return spans
}

// The lowest top at which a block this tall meets none of the spans, or null
function freeTop(height: number, room: number, spans: readonly Span[]): number | null {
  let top = room - height
  while (top >= 0) {
    const met = spans.filter(each => each.from < top + height && each.to > top)
    if (met.length === 0) return top
    top = Math.min(...met.map(each => each.from)) - height
  }
  return null
}

// The outlines of the first windows, each its own shape at one shared scale, stacked with the count under them. Smaller where
// the free part of the edge is short
export function outlinesOf(shapes: readonly Shape[], room: Shape, spans: readonly Span[]): Outlines {
  const shown = shapes.slice(0, OUTLINES)
  if (shown.length === 0) return { boxes: [], button: { x: 0, y: room.height, width: 0, height: 0 } }
  let scale = Math.min(OUTLINE_SCALE, OUTLINE_WIDEST / Math.max(...shown.map(each => each.width)))
  for (let tries = 0; ; tries++) {
    const sizes = shown.map(each => ({ width: Math.max(6, Math.round(each.width * scale)), height: Math.max(5, Math.round(each.height * scale)) }))
    const height = sizes.reduce((a, each) => a + each.height + OUTLINE_GAP, 0) + COUNT + OUTLINE_PAD
    const width = Math.max(14, ...sizes.map(each => each.width)) + 2 * OUTLINE_PAD
    const top = freeTop(height, room.height, spans)
    if (top === null && tries < 6) {
      scale *= 0.75
      continue
    }
    let y = (top ?? room.height - height) + OUTLINE_PAD
    const boxes = sizes.map(each => {
      const box = { x: OUTLINE_PAD, y, ...each }
      y += each.height + OUTLINE_GAP
      return box
    })
    return { boxes, button: { x: 0, y: top ?? room.height - height, width, height } }
  }
}

const CARD_MOST = 0.6
const CARD_LEAST = 0.3
const CARD_PAD = 40
const CARD_GAP = 32
// A line of a card's name, and the room between the name and its card
const CARD_LINE = 20
const CARD_LIFT = 4

// What stands over a card: the title, the owner id ('' when the title says it) and the other tabs waiting with it
export type CardName = { title: string, owner: string, more: number }
export type Named = { names: readonly CardName[], measure: Measure }

export type Opened = { scale: number, boxes: Box[], labels: CardLabel[], height: number }

const labelHeight = (label: CardLabel): number => CARD_LIFT + CARD_LINE * (label.two ? 2 : 1)

// What the title's line and the owner take: a title that is the owner id too is never cut, the same as an owner
function widthsOf(name: CardName | undefined, measure: Measure): { least: number, title: number, one: number, owned: boolean } {
  if (name === undefined) return { least: 0, title: 0, one: 0, owned: false }
  const cell = measure('0')
  const title = Math.ceil(measure(name.title) + (name.more > 0 ? cell + measure(`+${name.more}`) : 0))
  const owner = Math.ceil(measure(name.owner))
  return name.owner === '' ? { least: title, title, one: title, owned: false } : { least: owner, title, one: Math.ceil(title + cell + owner), owned: true }
}

// The cards at one shared scale, wrapped in rows and centred, smaller until they fit and scrolled when they can't. Each stands
// in a column as wide as the wider of it and its owner id. A title still cut takes what its row has left
export function openedOf(shapes: readonly Shape[], room: Shape, named: Named = { names: [], measure: () => 0 }): Opened {
  const across = room.width - 2 * CARD_PAD
  const words = shapes.map((_, i) => widthsOf(named.names[i], named.measure))
  const packed = (scale: number) => {
    const cards = shapes.map((shape, i) => {
      const [width, height] = [Math.round(shape.width * scale), Math.round(shape.height * scale)]
      return { width, height, column: Math.max(width, Math.min(words[i]!.least, across)), words: words[i]! }
    })
    const rows: (typeof cards)[] = []
    let taken = Infinity
    for (const card of cards) {
      if (taken + CARD_GAP + card.column > across) {
        rows.push([card])
        taken = card.column
      } else {
        rows.at(-1)!.push(card)
        taken += CARD_GAP + card.column
      }
    }
    const labelled = rows.map(row => {
      let spare = across - row.reduce((a, each) => a + each.column + CARD_GAP, -CARD_GAP)
      const cells = row.map(card => {
        const more = Math.max(0, Math.min(spare, card.words.title - card.column))
        spare -= more
        const column = card.column + more
        return { card, label: { width: column, two: card.words.owned && card.words.one > column } }
      })
      return { cells, name: Math.max(...cells.map(each => labelHeight(each.label))), tall: Math.max(...row.map(each => each.height)) }
    })
    const total = labelled.reduce((a, row) => a + row.name + row.tall + CARD_GAP, -CARD_GAP)
    return { rows: labelled, total }
  }
  let scale = CARD_MOST
  while (scale > CARD_LEAST && (packed(scale).total > room.height - 2 * CARD_PAD || shapes.some(each => each.width * scale > across))) scale = Math.round((scale - 0.02) * 100) / 100
  const { rows, total } = packed(scale)
  const boxes: Box[] = []
  const labels: CardLabel[] = []
  let y = Math.max(CARD_PAD, Math.round((room.height - total) / 2))
  for (const row of rows) {
    let x = Math.round((room.width - row.cells.reduce((a, each) => a + each.label.width + CARD_GAP, -CARD_GAP)) / 2)
    for (const { card, label } of row.cells) {
      boxes.push({ x, y: y + row.name, width: card.width, height: card.height })
      labels.push(label)
      x += label.width + CARD_GAP
    }
    y += row.name + row.tall + CARD_GAP
  }
  return { scale, boxes, labels, height: Math.max(room.height, total + 2 * CARD_PAD) }
}
