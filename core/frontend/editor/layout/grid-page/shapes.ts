import type { Arrangement, Fitted, Key, Options, Room, Side, Size, SizeOf } from '../grid/index.ts'

// What the grid's page is told, what each act is handed and what grid.tsx draws

// A running view the grid can place: its key, the instance drawing it and its plugin's id. title is what a window of one
// view says, name the manifest's own, which a tab keeps whatever the title is at run time. side, size and priority are the
// manifest's, and opens that a shortcut brings it, so it doesn't arrive by itself
export type ViewInfo = {
  key: Key, instance: string, owner: string, title: string, name: string, down: boolean
  priority: number | null, side: Side, size: Size, opens: boolean
}

// The grid as an act or an arrival finds it
export type Stand = {
  arrangement: Arrangement
  fitted: Fitted
  room: Room
  views: ReadonlyMap<Key, ViewInfo>
  sizeOf: SizeOf
  options(view?: Key, extra?: Options): Options
}

// What an act makes of the arrangement and the views the person named by it
export type Act = { arrangement: Arrangement, named: Key[] }

// A running view that waits and why: put away by hand, or no room
export type Waits = { key: Key, by: 'hand' | 'room' }

// How wide words are in the heads' face, px
export type Measure = (words: string) => number
export type HeadTab = { key: Key, x: number, width: number }
// A window's head: one row or two and where its tabs stand (head.ts)
export type Head = {
  rows: 1 | 2
  // The tabs on screen in the order drawn, from the head's left edge
  tabs: HeadTab[]
  // The views past the head's room, counted by +n, null when every tab is on screen
  more: { x: number, width: number, keys: Key[] } | null
}

export type GridSnapshot = {
  arrangement: Arrangement
  fitted: Fitted
  room: Room
  views: ReadonlyMap<Key, ViewInfo>
  notes: readonly string[]
  waiting: Waits[]
  // Each window's head, by the view it shows
  heads: ReadonlyMap<Key, Head>
  // The view the person used last, whose window's head shows its control
  current: Key | null
}

export type GridOptions = {
  // The person's arrangement, to keep in the window's settings
  save(arrangement: Arrangement): void
  // The views the person keeps on screen, which wait for room last
  kept(): readonly Key[]
  // A word's width in the head's face, px
  measure: Measure
}
