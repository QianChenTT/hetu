// Drops: the zone a point is in, and what a view dropped on a window's zone or on the queue (the shelf) does to the arrangement
import type { Arrangement, Axis, Box, Dropped, Edge, Fitted, Key, Node, Options, Size, Zone } from './types.ts'
import { unheld } from './kept-sizes.ts'
import { BAND_MAX, BAND_SHARE, BORDER, EDITOR, MAX_SPLIT_DEPTH, MAX_WINDOWS, NOTE_ARRIVE, VIEW_MIN_HEIGHT, VIEW_MIN_WIDTH } from './types.ts'
import { lay, roomOf } from './fit.ts'
import { beside, depthOf, has, join, refolded, removeWindow, reorder, shape, shelve, shelveWindow, stamped, tabsOf, tidy, windowFor, windowOf, windowsOf, without, withHand } from './tree.ts'

// dockview's bands: the smaller of a share of the box and a px cap, per side, tested left, right, top, bottom. A box that
// can't hold two bands and a minimum on an axis has no side zones on that axis. own: the box is the carried tab's own window of
// several, where the middle does nothing, so no room is kept for one and the sides are there at any size
export function zoneAt(box: Box, point: { x: number, y: number }, own = false): Zone {
  const { x, y } = point
  if (x < box.x || y < box.y || x > box.x + box.width || y > box.y + box.height) return 'middle'
  const bandX = Math.min(BAND_SHARE * box.width, BAND_MAX)
  const bandY = Math.min(BAND_SHARE * box.height, BAND_MAX)
  const wide = own || box.width >= 2 * bandX + VIEW_MIN_WIDTH
  const tall = own || box.height >= 2 * bandY + VIEW_MIN_HEIGHT
  if (wide && x - box.x < bandX) return 'left'
  if (wide && box.x + box.width - x < bandX) return 'right'
  if (tall && y - box.y < bandY) return 'top'
  if (tall && box.y + box.height - y < bandY) return 'bottom'
  return 'middle'
}

// Whether a point of the grid area is in the band along its outer border, corners included: a view let go there goes to the
// queue
export function onBorder(room: { width: number, height: number }, point: { x: number, y: number }): boolean {
  const { x, y } = point
  if (x < 0 || y < 0 || x > room.width || y > room.height) return false
  return x < BORDER || y < BORDER || room.width - x < BORDER || room.height - y < BORDER
}

export const AXIS: Record<Edge, Axis> = { left: 'row', right: 'row', top: 'column', bottom: 'column' }

// A drop's options: whole when a window is carried with all its tabs, waiting the views in tab order of one that comes from the
// shelf, at where among the drawn tabs it lands (zone 'tab')
export type DropOptions = Options & { whole?: boolean, waiting?: readonly Key[], at?: number }

export function without2(shelf: Arrangement['shelf'], key: Key) {
  return shelf.filter(w => w.key !== key)
}

// The arrangement laid again: refused when the views the person named (the moved ones, and the window they went to) wouldn't be
// shown or the minimums overflow, or when no storage would read it back, else taken with the views that went to the queue for room and weren't named
export function settle(next: Arrangement, named: Key[], moved: Key, before: Fitted, sizeOf: (key: Key) => Size, options: Options): Dropped {
  if (depthOf(next.root) > MAX_SPLIT_DEPTH) return { ok: false, why: 'too-deep' }
  if (windowsOf(next.root).length > MAX_WINDOWS) return { ok: false, why: 'too-many' }
  const laid = lay(next, sizeOf, roomOf(before), options)
  if (laid.overflow || named.some(k => laid.fitted.queued.includes(k))) return { ok: false, why: 'too-small' }
  if (options.keepNote) {
    // A view coming in by itself pushes no other view out and leaves the note its reading size, or what it had if that was less
    if (laid.fitted.queued.some(k => !before.queued.includes(k))) return { ok: false, why: 'too-small' }
    const was = before.windows.get(EDITOR)
    const now = laid.fitted.windows.get(EDITOR)
    if (was && now && (now.width < Math.min(NOTE_ARRIVE.width, was.width) - 0.5 || now.height < Math.min(NOTE_ARRIVE.height, was.height) - 0.5)) return { ok: false, why: 'note-first' }
  }
  const pushed = laid.fitted.queued.filter(k => !before.queued.includes(k) && !named.includes(k))
  const shown = windowOf(next.root, moved)?.key ?? moved
  return { ok: true, arrangement: next, pushed, landing: laid.fitted.windows.get(shown) ?? null }
}

// Move a view, or with `whole` its window with every tab, onto a window's zone or onto the shelf.
// A middle drop joins the target's tabs at the end and is shown, a tab drop joins at that place, or within its own window moves
// the tab. A folded target stays folded. A side drop takes a view out of a window of several, its own window included. The
// editor's window takes no tabs, and no drop moves the editor but its own. A drop that sends views to the queue for room that
// the person didn't name takes them and names them in pushed, so the page can say so before the release
export function drop(arrangement: Arrangement, key: Key, target: Key | 'shelf', zone: Zone, fitted: Fitted, sizeOf: (key: Key) => Size, options: DropOptions = {}): Dropped {
  const own = windowOf(arrangement.root, key)
  const waiting = own === null || fitted.queued.includes(key)
  const whole = options.whole === true && own !== null && !waiting
  const views = whole ? tabsOf(own) : own === null ? [...options.waiting ?? [key]] : [key]

  if (target === 'shelf') {
    if (key === EDITOR) return { ok: false, why: 'editor-stays' }
    if (own === null) {
      if (arrangement.shelf.some(w => w.key === key)) return { ok: false, why: 'same-place' }
      return { ok: true, pushed: [], landing: null, arrangement: { ...arrangement, shelf: [...arrangement.shelf, { key, by: 'hand' }], byHand: withHand(arrangement, [key]) } }
    }
    const next = whole ? shelveWindow(arrangement, key) : shelve(arrangement, key)
    // The editor always stays, so the tree is never empty here
    if (next === arrangement) return { ok: false, why: 'editor-stays' }
    return { ok: true, pushed: [], landing: null, arrangement: next }
  }

  const into = windowOf(arrangement.root, target)
  if (into === null) return { ok: false, why: 'same-place' }
  const self = own === into
  const alone = own !== null && tabsOf(own).length === 1
  const joins = zone === 'middle' || zone === 'tab'
  // The note's window takes no tabs and is no tab
  if (joins && !self && (into.key === EDITOR || key === EDITOR)) return { ok: false, why: 'note-alone' }
  if (self && (zone === 'middle' || whole || (alone && zone !== 'tab'))) return { ok: false, why: 'same-place' }

  // The tree without what moves
  const lifted = (): Node | null => own === null ? arrangement.root : whole ? removeWindow(arrangement.root, key) : without(arrangement.root, key)
  let folded = own === null ? arrangement.folded : whole ? arrangement.folded.filter(k => k !== own.key) : refolded(arrangement.folded, arrangement.root, key)
  const shelf = views.reduce(without2, arrangement.shelf)
  let root: Node
  let named: Key[] = [...views]
  let anchor: Key = target
  if (self && zone === 'tab') {
    root = reorder(arrangement.root, key, options.at ?? tabsOf(into).length)
    folded = arrangement.folded
  } else {
    // A side of its own window stands beside what is left of it
    if (self) anchor = tabsOf(into).find(each => each !== key) as Key
    const kept = lifted()
    if (!kept || !has(kept, anchor)) return { ok: false, why: 'same-place' }
    if (joins) {
      const was = windowOf(kept, anchor)!.key
      root = join(kept, anchor, views, zone === 'tab' ? options.at : undefined, key)
      folded = folded.map(k => k === was ? key : k)
    } else {
      root = beside(kept, anchor, whole ? own! : own === null ? windowFor(views, key) : key, AXIS[zone as Edge], zone === 'left' || zone === 'top')
    }
    named = [...views, anchor]
  }
  root = tidy(root)
  if (shape(root) === shape(arrangement.root) && shelf.length === arrangement.shelf.length && !(waiting && own !== null)) return { ok: false, why: 'same-place' }

  const next: Arrangement = {
    ...arrangement,
    root,
    shelf,
    folded,
    byHand: withHand(arrangement, views),
    recent: stamped(arrangement.recent, key),
  }
  return settle(unheld(next, views), named, key, fitted, sizeOf, options)
}

// A view coming in by itself as a tab of `target`'s window, at the end and behind the shown one, judged as any arrival
export function joinIn(arrangement: Arrangement, key: Key, target: Key, fitted: Fitted, sizeOf: (key: Key) => Size, options: Options = {}): Dropped {
  if (!has(arrangement.root, target) || target === EDITOR) return { ok: false, why: 'same-place' }
  const next: Arrangement = { ...arrangement, root: join(arrangement.root, target, [key]), shelf: without2(arrangement.shelf, key) }
  return settle(next, [key], key, fitted, sizeOf, options)
}
