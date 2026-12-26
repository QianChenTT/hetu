import { type Arrangement, type Dropped, EDITOR, fit, inOrder, joinIn, type Key, placed, regrow, showView, tabsOf, windowsOf } from '../grid/index.ts'
import { MAX_WINDOWS } from './arranged.ts'
import type { Stand, ViewInfo } from './shapes.ts'

// How views come in by themselves, which takes no shown view's place, ranks as no use and leaves the note its reading size

// A view with no place: a tab of the window that holds views of its side, else a window of its own there. One of the right side
// with no room for a window is a tab of the left one. stamp says the person asked for it, which holds it to none of the above
export function arrival(stand: Stand, view: Key, stamp = false): Dropped {
  const { arrangement, fitted, sizeOf, views } = stand
  const options = stand.options(view, stamp ? {} : { stamp: false, keepNote: true })
  const join = (side: string): Dropped | null => {
    const home = windowsOf(arrangement.root).find(leaf => leaf.key !== EDITOR && tabsOf(leaf).some(each => views.get(each)?.side === side))
    return home === undefined ? null : joinIn(arrangement, view, home.key, fitted, sizeOf, options)
  }
  const side = views.get(view)!.side
  const result = join(side) ?? showView(arrangement, view, fitted, sizeOf, options)
  return !result.ok && side === 'right' ? join('left') ?? result : result
}

// How many windows more the page holds, which bounds what bringing views back costs too
export const spareWindows = ({ root }: Arrangement): number => Math.max(0, MAX_WINDOWS - windowsOf(root).length)

// Whether a view comes back with nobody asking: it runs, and no shortcut of its own brings it
export const comesByItself = (views: Stand['views'], view: Key): boolean => views.get(view)?.opens === false

// The arrangement with every running view in it: first those that wait for room, then those it never held, each waiting for
// room when it has none or `back` says it goes on waiting. A view with a shortcut of its own waits for that and comes in nowhere,
// from the shelf too
export function arrived(stand: Stand, back: (view: Key) => boolean): Arrangement {
  const { views, room, sizeOf, options } = stand
  let next = regrow(stand.arrangement, sizeOf, room, options(), key => comesByItself(views, key) && back(key), spareWindows(stand.arrangement)).arrangement
  for (const { key, opens } of inOrder(views.values())) {
    if (opens || placed(next, key)) continue
    const stays = !back(key) || spareWindows(next) === 0
    const done = stays ? null : arrival({ ...stand, arrangement: next, fitted: fit(next, sizeOf, room, options()) }, key)
    next = done?.ok === true ? done.arrangement : { ...next, shelf: [...next.shelf, { key, by: 'room' }] }
  }
  return next
}

// The views of the tree whose plugin isn't running
export const absentFrom = (arrangement: Arrangement, views: ReadonlyMap<Key, ViewInfo>): Key[] =>
  windowsOf(arrangement.root).flatMap(tabsOf).filter(key => key !== EDITOR && !views.has(key))
