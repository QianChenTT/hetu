import { type Arrangement, editorWith, fit, type Key, keepWaiting, leavesOf, markUsed, pick, placed, regrow, remembered, type Room, shelveForRoom, type Size, startLayout, unheld } from '../grid/index.ts'
import { openArrangement } from './arranged.ts'
import { absentFrom, arrived, comesByItself, spareWindows } from './arrive.ts'
import type { Act, Stand } from './shapes.ts'

// The arrangement the page holds and when it is kept. A view whose plugin isn't running stands in no window: it waits on the
// shelf, and until something moves it comes back exactly where it stood, whatever order the plugins start in. Only the
// person's own act is written, never what comes, goes or makes room by itself

// What stands before an act, to put back: the arrangement with every view in its place, whether it was the start layout,
// whether storage held the grid's own, and the very value it held, null once a tab picked since is in it
export type Before = { whole: Arrangement, fresh: boolean, ours: boolean, stored: { value: unknown } | null }

// A tab the person picked since, picked there too and stored with it
export const pickedIn = ({ whole }: Before, view: Key): Before => ({ whole: placed(whole, view) ? pick(whole, view) : whole, fresh: false, ours: true, stored: null })

// How the grid sees views and room, apart from the arrangement
export type Seen = Omit<Stand, 'arrangement' | 'fitted'>

// Where the windows stand, which are folded and what waits, whatever the order of use
export const standing = ({ root, shelf, folded }: Arrangement): string => JSON.stringify([root, shelf, folded])

export class Held {
  now: Arrangement = editorWith()
  // The arrangement with every view where it stood, those not running too, and how `now` stood as it was worked out from it.
  // It holds for as long as nothing else moves
  private withAbsent: Arrangement = this.now
  private settledAs = standing(this.now)
  // The views running then
  private ran: ReadonlySet<Key> = new Set()
  // The views that waited while running, on the shelf or in the tree with no window. They go on waiting until the window grows, closed and opened again or
  // not
  private waited: ReadonlySet<Key> = new Set()
  // What each view that ran asked for, as a closed plugin says it no more
  private readonly sizes = new Map<Key, Size>()
  // Whether nothing was stored that reads and the person arranged nothing since, so the start layout stands
  private fresh = false
  // Whether what storage holds is the grid's own, and whether a view was used since it was written
  private ours = false
  private used = false
  // What storage holds, as it was read or written last
  private stored: unknown = null
  private readonly save: (value: unknown) => void

  constructor(save: (value: unknown) => void) {
    this.save = save
  }

  load(saved: unknown): void {
    const { arrangement, from } = openArrangement(saved)
    this.stored = saved ?? null
    this.fresh = from === 'none'
    this.ours = from === 'grid'
    this.ran = new Set()
    this.waited = new Set()
    this.stand(arrangement)
  }

  private stand(arrangement: Arrangement): void {
    this.now = this.withAbsent = arrangement
    this.settledAs = standing(arrangement)
  }

  // Views came or went, or the room is known: the arrangement worked out anew from the one with every view in its place.
  // queued is what the last fit left with no window
  settle(seen: Seen, queued: readonly Key[] = []): void {
    const { views, room, sizeOf } = seen
    for (const { key, size } of views.values()) this.sizes.set(key, size)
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
    const arrangement = this.withoutAbsent(from, seen)
    const stands = new Set(leavesOf(this.now.root))
    const waiting = [...this.now.shelf.map(each => each.key), ...queued].filter(key => this.ran.has(key))
    this.waited = new Set([...[...this.waited].filter(key => !stands.has(key)), ...waiting])
    this.now = arrived({ ...seen, arrangement, fitted: fit(arrangement, sizeOf, room, seen.options()) }, key => !this.waited.has(key))
    this.settledAs = standing(this.now)
    this.ran = new Set(views.keys())
  }

  // The views not running put on the shelf. One that ran keeps what its window was, as one put away does: its neighbours say
  // where it stood once others left or came back too
  private withoutAbsent(from: Arrangement, { views, room, sizeOf, options }: Seen): Arrangement {
    const gone = absentFrom(from, views)
    if (gone.length === 0) return from
    const asked = (key: Key) => (views.has(key) ? undefined : this.sizes.get(key)) ?? sizeOf(key)
    const ran = shelveForRoom(from, gone.filter(key => this.sizes.has(key)))
    return shelveForRoom(remembered(ran, from, fit(from, asked, room, options()), room, asked), gone)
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

  // The person's act, written
  take({ arrangement }: Act): void {
    this.fresh = false
    this.stand(arrangement)
    this.write()
  }

  // What stands now, for an act to be taken back to
  before(): Before {
    return { whole: this.whole(), fresh: this.fresh, ours: this.ours, stored: { value: this.stored } }
  }

  // An act taken back: what stood before it stands again, and storage holds what it held then to the byte, nothing where it
  // held nothing. The views keep their order of use, which is written later as any use is
  putBack({ whole, fresh, ours, stored }: Before): void {
    const { recent } = this.now
    this.stand({ ...whole, recent })
    this.fresh = fresh
    if (stored === null) return this.write()
    this.ours = ours
    this.used = JSON.stringify(recent) !== JSON.stringify(whole.recent)
    this.stored = stored.value
    this.save(stored.value)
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

  // What stands now with every view in its place, those not running too
  private whole(): Arrangement {
    const { recent } = this.now
    return standing(this.now) === this.settledAs ? { ...this.withAbsent, recent } : this.now
  }

  private write(): void {
    this.ours = true
    this.used = false
    this.stored = this.whole()
    this.save(this.stored)
  }
}
