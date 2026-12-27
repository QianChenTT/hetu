// Waiting for room as something the arrangement keeps. A view the window had no room for stays
// in the tree with no window until the room is there, which would hand it every pixel a person frees by putting another view
// away. So when the person acts, the views waiting that way are put on the shelf by room, and they return only when the
// window grows, and then only while the note keeps its reading size
import type { Arrangement, Key, Options } from './types.ts'
import { EDITOR, NOTE_ARRIVE } from './types.ts'
import type { Room, SizeOf } from './fit.ts'
import { fit, rankOrder } from './fit.ts'
import { showView } from './show-view.ts'
import { has, pick, shelve, shelveWindow, tabsOf, windowOf, windowsOf } from './tree.ts'

// The views named, those still in the tree, moved to the shelf as waiting for room with the place each stood in. A window
// whose views are all named goes whole
export function shelveForRoom(arrangement: Arrangement, keys: readonly Key[]): Arrangement {
  const named = new Set(keys)
  let next = arrangement
  for (const key of keys) {
    const own = key === EDITOR ? null : windowOf(next.root, key)
    if (own === null) continue
    next = tabsOf(own).every(each => named.has(each)) ? shelveWindow(next, key, 'room') : shelve(next, key, 'room')
  }
  return next
}

// The views that were waiting for room and have a window again in this fit, because the room grew or something was freed,
// held on the shelf again while the note would be under its reading size with them: the lowest ranked goes first
export function keepWaiting(arrangement: Arrangement, waiting: readonly Key[], sizeOf: SizeOf, room: Room, options: Options = {}): Arrangement {
  let next = arrangement
  for (let guard = 0; guard <= waiting.length; guard++) {
    const fitted = fit(next, sizeOf, room, options)
    const note = fitted.windows.get(EDITOR)
    const back = waiting.filter(key => has(next.root, key) && !fitted.queued.includes(key))
    if (back.length === 0 || !note || note.width >= NOTE_ARRIVE.width) return next
    const rank = rankOrder(next, sizeOf, options)
    next = shelveForRoom(next, [[...back].sort(rank)[0] as Key])
  }
  return next
}

// The room grew: each view waiting on the shelf for room comes back, highest ranked first, to the place it left, when it fits
// with no other view pushed out and the note keeping its reading size. Only the views `may` allows are tried, the `most`
// highest ranked of them, as each costs a fit or two. Returns the views that came back
export function regrow(arrangement: Arrangement, sizeOf: SizeOf, room: Room, options: Options = {}, may: (key: Key) => boolean = () => true, most = Infinity): { arrangement: Arrangement, back: Key[] } {
  const rank = rankOrder(arrangement, sizeOf, options)
  const held = arrangement.shelf.filter(each => each.by === 'room' && may(each.key))
  const tabbed = new Set(held.filter(each => each.place?.edge === 'tab').map(each => each.key))
  // Those with a side of their own first, so a window stands before its other tabs look for it
  const waiting = held.map(each => each.key).sort(rank).reverse().slice(0, most).sort((a, b) => Number(tabbed.has(a)) - Number(tabbed.has(b)))
  let next = arrangement
  const back: Key[] = []
  for (const key of waiting) {
    const fitted = fit(next, sizeOf, room, options)
    const shown = (tried: boolean) => showView(next, key, fitted, sizeOf, { ...options, stamp: false, keepNote: true, tried })
    // Each step hetu is made larger by tries every view that waits, so the others are measured only for one that comes back
    const fits = shown(true)
    if (!fits.ok || fits.pushed.length > 0) continue
    const done = shown(false)
    next = done.ok && done.pushed.length === 0 ? done.arrangement : fits.arrangement
    back.push(key)
  }
  // A window that came back whole shows the tab used last, which is the one it showed
  for (const leaf of windowsOf(next.root)) {
    const tabs = tabsOf(leaf)
    if (tabs.length < 2 || !tabs.every(each => back.includes(each))) continue
    const used = [...tabs].sort((a, b) => (next.recent[b] ?? 0) - (next.recent[a] ?? 0))[0] as Key
    if ((next.recent[used] ?? 0) > 0) next = pick(next, used)
  }
  return { arrangement: next, back }
}
