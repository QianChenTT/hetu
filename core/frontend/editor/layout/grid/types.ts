import type { ViewRange, ViewSize } from '../../../../api/view-size.ts'

// The grid's shapes: the screen is a split tree whose leaves are windows, one view each, the editor one
// window of its own. Pure data, no DOM. The page draws what fit() returns and never decides a size itself

// A view's key, `owner/view` as the arrangement keys it today, or EDITOR for the one note editor
export type Key = string
export const EDITOR: Key = 'editor'

// A view's size as its manifest declares it, in px, every part optional, and one axis of it
export type Range = ViewRange
export type Size = ViewSize

// Where a view first stands: beside the note or under it
export type Side = 'left' | 'right' | 'under'

// The side its manifest names, else under the note for a view that says how high it is and the left for any other
export const sideOr = (side: Side | undefined, { height }: ViewSize): Side =>
  side ?? (height !== undefined && Object.values(height).some(px => px !== undefined) ? 'under' : 'left')

// row: children side by side, left to right. column: children stacked, top to bottom
export type Axis = 'row' | 'column'

// A window: the view it shows and, with two or more views, the order of its tabs, which holds that view. The editor's window
// never has tabs and no tabs hold the editor
export type Leaf = { kind: 'leaf', key: Key, tabs?: Key[] }
// sizes holds each child's px along the split's axis, or null until the person sized it, absent when none is sized. The child
// holding the note never has one: it takes what the others leave
export type Split = { kind: 'split', axis: Axis, children: Node[], sizes?: (number | null)[] }
export type Node = Leaf | Split

export type Edge = 'left' | 'right' | 'top' | 'bottom'

// Where a view stood when it left the tree: beside this window, on this side of it, or (edge 'tab') in its tabs at `at`.
// `up` levels of splits above it when the
// neighbour was a split of several windows (0 or none for the window itself). A view brought back from the shelf goes there
// when that window is still in the tree
export type Place = { near: Key, edge: Edge | 'tab', up?: number, at?: number }

// Why a view is on the shelf: put away by hand (stays until moved), or waiting for room: it arrived with none, or it lost
// its room later. A view that loses its room stays in the tree until the person's next act, then waits on the shelf by room
// (hold.ts)
// was is what the window it left was, which bringing it back fits it by (return.ts)
export type Waiting = { key: Key, by: 'hand' | 'room', place?: Place, was?: Was }

// box is the window's box as shares of the room, px its size then, beside the windows touching each side, tabs the views of the
// window in order and shown the one it showed
export type Was = { box: Box, px: { width: number, height: number }, beside: Partial<Record<Edge, Key[]>>, tabs: Key[], shown: Key }

// The px each window was drawn at when the person last acted, and the room it was drawn in (kept-sizes.ts)
export type KeptSizes = { room: { width: number, height: number }, px: Record<Key, { width?: number, height?: number }> }

// What is stored: the tree, the shelf in order, the folded windows, those px, when each view was last used (a press or a key
// in it, or the person moving it) and which the person placed by hand
export type Arrangement = {
  version: 2
  held?: KeptSizes
  root: Node
  shelf: Waiting[]
  folded: Key[]
  recent: Record<Key, number>
  byHand: Key[]
}

export type Box = { x: number, y: number, width: number, height: number }
// One divider fit() drew: the split it sits in (a path of child indexes from the root), the child before it, its box
// (the 9 px band) and how far it can move either way from where it is, in px. owner is the side whose window a drag changes,
// the one away from the note, absent where the split holds no note and the drag trades between both sides. still is a line
// between the strips of a part folded whole, which moves nothing
export type Divider = { path: number[], index: number, axis: Axis, box: Box, less: number, more: number, owner?: 'before' | 'after', still?: true }

export type Fitted = {
  // Every shown window's box, the editor's included
  windows: Map<Key, Box>
  // Every folded window's strip and the edge it folded to
  strips: Map<Key, Box & { edge: Edge }>
  dividers: Divider[]
  // Views whose leaf is in the tree but didn't fit this time, lowest ranked first (shelved by room)
  queued: Key[]
  // Where each window in a split folds toward and its least along that way, which its drawer is drawn from
  folds?: Map<Key, { edge: Edge, least: number }>
}

// Where on a window a drop lands: its middle joins its tabs, its drawn tabs join at that place, a side splits
export type Zone = 'middle' | 'tab' | Edge

// A drop's answer: the new arrangement, the views it sends to the queue for room that the person didn't name and the box the
// moved view gets, or why it was refused (the arrangement unchanged)
export type Dropped =
  | { ok: true, arrangement: Arrangement, pushed: Key[], landing: Box | null }
  | { ok: false, why: 'too-small' | 'same-place' | 'editor-stays' | 'note-alone' | 'note-first' | 'too-deep' | 'too-many' }

// What a box is to a view: inside its ranges, under its minimum or past its max
export type Verdict = 'fits' | 'tight' | 'wide'

// What fit and drop are told besides the arrangement: the views the person keeps on screen (they wait for room last), the side
// a view with no remembered place arrives on, which its size says when absent, with stamp false that bringing a view in is no
// use of it, so a view that starts running ranks as unused until the person uses it, and with keepNote that a view coming in
// by itself is refused when it would take the note under its reading size
// With tried it is only asked whether the view fits, so nothing that waits is measured anew
export type Options = { kept?: readonly Key[], side?: Side, stamp?: boolean, keepNote?: boolean, tried?: boolean, pulled?: Pulled }

// The windows a drag holds under their least, drawn at these px and stored nowhere
export type Pulled = ReadonlyMap<Key, number>

// Windows a tree holds at most, the note's among them. The fit tries every window against every other, so a tree of hundreds
// would hold the page for seconds each time it is drawn
export const MAX_WINDOWS = 64
// How many splits deep a tree may nest, which is as deep as a stored one is read back
export const MAX_SPLIT_DEPTH = 32

// The numbers, px
export const DIVIDER = 9
export const STRIP = 28
export const EDITOR_SIZE: Size = { width: { min: 480, preferred: 760 }, height: { min: 384 } }
export const VIEW_MIN_WIDTH = 160
export const VIEW_MIN_HEIGHT = 120
// What a view that arrives or returns by itself leaves the note: it never takes the note under this, only the person can.
// The note's own minimum stays EDITOR_SIZE's
export const NOTE_ARRIVE = { width: 600, height: 384 }
// The note's width under which the start layout puts no window of its own on the right
export const NOTE_BESIDE_TWO = 640
// The least a window is, whatever its views declare: a cut tab and `+n` across, two head rows and a row of body down
export const FLOOR_WIDTH = 96
export const FLOOR_HEIGHT = 72
// The band along the grid area's outer border where a dropped view goes to the queue, px. Narrow, as a window's head
// stands in the top band and a press there must not be a throw
export const BORDER = 16
// A divider dragged on past a folded strip by this much sends the view to the queue: half the strip again
export const SQUISH = STRIP / 2
// A strip folded at an outer edge has nothing past it, so its divider dragged this far toward the edge, measured from where the
// drag began, sends the view to the queue. It is under the strip's own width so a divider pressed at its
// strip's side can reach it with the pointer still on the screen
export const SQUISH_AT_EDGE = 21
// A folded strip's divider dragged away from it this far opens it at the earliest, so a shaky press is no open.
// A strip opens no sooner than the pointer is where its edge would be at the window's minimum, so the divider never jumps ahead
export const OPEN_DRAG = 8
// How far a drag must travel from where it began, or leave its own window, before the outer border can take it, so a slip on a
// window's head at the edge is no throw to the queue
export const SLIP = 24
// The height of a window's head row, which the border never counts as over its own window
export const HEAD = 24
// A plugin's declared minimum counts at most this share of the window on each axis, or one plugin could claim the screen
export const HINT_SHARE = 0.4
// A drop zone's band: this share of the target or BAND_MAX px, the smaller (dockview)
export const BAND_SHARE = 0.2
export const BAND_MAX = 48
