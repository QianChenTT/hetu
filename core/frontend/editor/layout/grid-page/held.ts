import { type Arrangement, editorWith, fit, type Key, keepWaiting, leavesOf, markUsed, pick, placed, regrow, type Room, shelveForRoom, startLayout, tabsOf, unheld, windowOf, windowsOf } from '../grid/index.ts'
import { openArrangement } from './arranged.ts'
import { absentFrom, arrived, comesByItself, spareWindows } from './arrive.ts'
import type { Act, Stand } from './shapes.ts'

// The arrangement the page holds and when it is kept. A view whose plugin isn't running stands in no window: it waits on the
// shelf, and until something moves it comes back exactly where it stood, whatever order the plugins start in. Only the
// person's own act is written, never what comes, goes or makes room by itself

// How the grid sees views and room, apart from the arrangement
export type Seen = Omit<Stand, 'arrangement' | 'fitted'>

const tabsAt = (arrangement: Arrangement, key: Key): Key[] => {
  const leaf = windowOf(arrangement.root, key)
  return leaf === null ? [] : tabsOf(leaf)
}

// Where the windows stand and what waits, whatever the order of use
export const standing = ({ root, shelf }: Arrangement): string => JSON.stringify([root, shelf])

export class Held {
  now: Arrangement = editorWith()
  // The arrangement with every view where it stood, those not running too, and how `now` stood as it was worked out from it.
  // It holds for as long as nothing else moves
  private withAbsent: Arrangement = this.now
  private settledAs = standing(this.now)
  // The views running then
  private ran: ReadonlySet<Key> = new Set()
  // The views that waited on the shelf while running. They go on waiting until the window grows, closed and opened again or
  // not
  private waited: ReadonlySet<Key> = new Set()
  // The windows stored folded, which the page draws open and keeps as folded
  private folded: readonly Key[] = []
  // Whether nothing was stored that reads and the person arranged nothing since, so the start layout stands
  private fresh = false
  // Whether what storage holds is the grid's own, and whether a view was used since it was written
  private ours = false
  private used = false
  private readonly save: (arrangement: Arrangement) => void

  constructor(save: (arrangement: Arrangement) => void) {
    this.save = save
  }

  load(saved: unknown): void {
    const { arrangement, from } = openArrangement(saved)
    this.folded = arrangement.folded
    this.fresh = from === 'none'
    this.ours = from === 'grid'
    this.ran = new Set()
    this.waited = new Set()
    this.stand({ ...arrangement, folded: [] })
  }

  private stand(arrangement: Arrangement): void {
    this.now = this.withAbsent = arrangement
    this.settledAs = standing(arrangement)
  }

  // Views came or went, or the room is known: the arrangement worked out anew from the one with every view in its place
  settle(seen: Seen): void {
    const { views, room, sizeOf } = seen
    if (this.fresh) {
      const recent = this.now.recent
      const coming = [...views.values()].filter(view => !view.opens)
      this.now = { ...startLayout(coming, sizeOf, room, seen.options()), recent }
      this.ran = new Set(views.keys())
      return
    }
    if (standing(this.now) !== this.settledAs) this.withAbsent = this.now
    const { recent, held } = this.now
    const from: Arrangement = { ...this.withAbsent, recent, ...(held === undefined ? {} : { held }) }
    const arrangement = shelveForRoom(from, absentFrom(from, views))
    const stands = new Set(leavesOf(this.now.root))
    const shelved = this.now.shelf.map(each => each.key).filter(key => this.ran.has(key))
    this.waited = new Set([...[...this.waited].filter(key => !stands.has(key)), ...shelved])
    this.now = arrived({ ...seen, arrangement, fitted: fit(arrangement, sizeOf, room, seen.options()) }, key => !this.waited.has(key))
    this.settledAs = standing(this.now)
    this.ran = new Set(views.keys())
  }

  // The room changed from what it was. A window that grew gives what waits for room its room back, while the note keeps its
  // reading size
  resized(seen: Seen, was: Room, queued: readonly Key[]): void {
    if (this.fresh) return this.settle(seen)
    const { room, sizeOf, views } = seen
    const all = Object.keys(this.now.held?.px ?? {})
    if (room.width !== was.width) this.now = unheld(this.now, all, 'row')
    if (room.height !== was.height) this.now = unheld(this.now, all, 'column')
    if (room.width <= was.width && room.height <= was.height) return
    this.waited = new Set()
    const options = seen.options()
    const waiting = keepWaiting(this.now, queued, sizeOf, room, options)
    this.now = regrow(waiting, sizeOf, room, options, key => comesByItself(views, key), spareWindows(waiting)).arrangement
  }

  // The person's act, written. The window of a view they named stands open for good
  take({ arrangement, named }: Act): void {
    this.fresh = false
    const opened = new Set(named.flatMap(key => tabsAt(arrangement, key)))
    this.folded = this.folded.filter(key => !opened.has(key))
    this.stand(arrangement)
    this.write()
  }

  // A tab the person picked, picked where every view stands too, so the others still come back to their places
  pick(key: Key): void {
    const kept = standing(this.now) === this.settledAs && !this.fresh && placed(this.withAbsent, key) ? pick(this.withAbsent, key) : null
    this.fresh = false
    this.now = markUsed(pick(this.now, key), key)
    this.withAbsent = kept ?? this.now
    this.settledAs = standing(this.now)
    this.write()
  }

  // A view used, which only ranks it: true when it wasn't the newest used
  use(key: Key): boolean {
    const next = markUsed(this.now, key)
    if (next === this.now) return false
    this.now = next
    this.used = true
    return true
  }

  // The uses since the last write, kept as the window closes. A use arranges nothing, so it writes only over the grid's own: an
  // arrangement of a newer hetu or of the columns stays until the person moves something
  flush(): void {
    if (this.used && this.ours) this.write()
  }

  private write(): void {
    this.ours = true
    this.used = false
    const { recent } = this.now
    const kept = standing(this.now) === this.settledAs ? { ...this.withAbsent, recent } : this.now
    const folded = windowsOf(kept.root).filter(leaf => tabsOf(leaf).some(key => this.folded.includes(key))).map(leaf => leaf.key)
    this.save({ ...kept, folded })
  }
}
