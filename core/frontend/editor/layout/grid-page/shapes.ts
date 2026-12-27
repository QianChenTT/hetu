import type { Arrangement, Axis, Box, Fitted, Key, Options, Room, Side, Size, SizeOf, Zone } from '../grid/index.ts'
import type { Drawer } from './motion.ts'
import type { Clock } from './slide.ts'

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

// What an act makes of the arrangement and the views the person named by it, in the words it is said by, '' for one that isn't
// said and can't be taken back. focus is the window or strip it leaves focus on where the act takes away what holds it
export type Act = { arrangement: Arrangement, named: Key[], said: string, focus?: Key | undefined }

// Where what is carried would be dropped and what that does. box is where it would stand, or the part of a window that refuses it,
// line the place among a window's tabs, both null or absent where neither is drawn. words says what it costs or why it is
// refused, act is null for a drop that does nothing, and home that it stands there already
export type Over = { target: Key | 'shelf', zone: Zone, at?: number, line?: Box, box: Box | null, words: string, act: Act | null, home: boolean }
// A window or a tab in the person's hand, by the pointer or picked up by a key. whole says every tab of its window goes with
// it, waits that it comes from the queue, name is the sentence beside the pointer and fitting the windows it would fit as they are
export type InHand = { view: Key, whole: boolean, by: 'pointer' | 'keys', waits: boolean, name: string, owner: string, over: Over | null, fitting: readonly Key[] }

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
  // The head keeps one row while its window moves though its words don't fit, so its control is left out until it stands
  tight?: true
}

// The room a card's name has, the width of its column, and whether the owner goes under the title
export type CardLabel = { width: number, two: boolean }

// A window that waits, as the queue is told of it
export type Waiting = {
  id: Key
  keys: Key[]
  shown: Key
  title: string
  owner: string
  reason: string
  // The instance drawing the shown view
  instance: string
  // Its plugin isn't running
  down: boolean
  // Whether its view was laid since the start, so there is something of it to show
  opened: boolean
  // Whether its frame was taken out for loading anew, so nothing of it shows till its plugin opens the view again
  removed: boolean
  // The body its card is drawn from, px
  shape: { width: number, height: number }
}

export type QueueItem = Waiting & {
  // Where the item is drawn now, in the room's px
  box: Box
  // How much it is a card rather than an outline, and how much of its view shows in it, 0 to 1
  card: number
  show: number
  // On its way back to its window, where the view isn't laid until it arrives
  leaving: boolean
  // Past the outlines that are drawn
  hidden: boolean
  // The room its name has as a card, kept while it goes back to an outline
  label?: CardLabel
}

export type QueueView = {
  count: number
  open: boolean
  moving: boolean
  items: QueueItem[]
  // The one button at rest, over the outlines and the count
  button: Box
  // How far the page behind is blurred and darkened, 0 to 1
  veil: number
}

export type GridSnapshot = {
  arrangement: Arrangement
  fitted: Fitted
  room: Room
  views: ReadonlyMap<Key, ViewInfo>
  notes: readonly string[]
  waiting: Waits[]
  // The queue as it is drawn, and where a press on the card under the pointer or focus would put its window
  queue: QueueView & { preview: Box | null }
  // Each window's head, by the view it shows
  heads: ReadonlyMap<Key, Head>
  // The view the person used last, whose window's head shows its control
  current: Key | null
  // The windows closing to a strip or opening from one, by the view each shows
  drawers: ReadonlyMap<Key, Drawer>
  // How many views stand behind each strip's own, a closing window's among them, 0 where the strip leaves them unsaid
  behind: ReadonlyMap<Key, number>
  // The way the divider in the pointer's hand moves, or that a window is, null for none
  dragging: Axis | 'window' | null
  carried: InHand | null
  // Whether the map of the windows stands over them
  arranging: boolean
  // Whether the windows move, by a pointer or by themselves
  moving: boolean
  // Where the note's text stands in its window, px from its left edge, null with no note drawn
  textLeft: number | null
  // What the line in the bar says of the last act, '' for nothing, and whether it can be taken back
  said: string
  undo: boolean
}

export type GridOptions = {
  // What the window's settings keep: the person's arrangement or, once their first act is taken back, what they held before it
  save(value: unknown): void
  // The views the person keeps on screen, which wait for room last
  kept(): readonly Key[]
  // A word's width in the head's face, px
  measure: Measure
  // What an instance's view was last laid at, null when it never was, removed once its frame was taken out. Absent, none was
  drawnSize?(instance: string): { width: number, height: number } | 'removed' | null
  // The clock windows move by themselves on, absent where they never do
  clock?: Clock
  // Whether focus is on the line's Undo, whose step then stays
  undoHeld?(): boolean
}
