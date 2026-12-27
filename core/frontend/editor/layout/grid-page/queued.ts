import { type Arrangement, type Box, type Fitted, HEAD, type Key, returnTo, sideOr, windowOf } from '../grid/index.ts'
import { drawnNow } from './outcome.ts'
import { leftControls, type Outlines, outlinesOf, type Shape, shapeOf, type Waiter, waitersOf } from './queue-layout.ts'
import type { Act, Head, Measure, Stand, Waiting } from './shapes.ts'
import { inWords, list, ownerSaid, titleOf, titlesOf } from './words.ts'

// The page's side of the queue: each waiting window as it is drawn, and what bringing one back does

// The waiting window of this name, null once it no longer waits
export const waiterOf = (stand: Stand, id: Key): Waiter | null => waitersIn(stand).find(each => each.id === id) ?? null

const waitersIn = ({ arrangement, fitted, views }: Stand): Waiter[] => waitersOf(arrangement, fitted.queued, view => views.has(view))

// drawnSize is what an instance's view was last laid at, null when it never was and removed once its frame was taken out
export function queuedIn(stand: Stand, heads: ReadonlyMap<Key, Head>, measure: Measure, drawnSize: (instance: string) => Shape | 'removed' | null): { waiting: Waiting[], outlines: Outlines } {
  const { arrangement, fitted, room, views, sizeOf } = stand
  const waiters = waitersIn(stand)
  const among = titlesOf(arrangement, views)
  // The outlines go by what is stored, so nothing at the edge moves as the queue opens
  const shapes = waiters.map(waiter => shapeOf(waiter, sizeOf(waiter.shown), room))
  const waiting = waiters.map(({ id, keys, shown, by }, i): Waiting => {
    const { instance, owner, down } = views.get(shown)!
    const title = titleOf(arrangement, views, shown)
    const laid = drawnSize(instance)
    const removed = laid === 'removed'
    const drawn = removed ? null : laid
    return { id, keys, shown, title, owner: ownerSaid(title, owner, among), reason: by === 'hand' ? 'put away' : 'no room', instance, down, opened: removed || drawn !== null, removed, shape: drawn ?? shapes[i]! }
  })
  // How long a side strip's words are, from its top: `[+]`, the title, the owner and `+n`
  const words = (view: Key) => {
    const title = titleOf(arrangement, views, view)
    return 2 * HEAD + measure(`${title} ${ownerSaid(title, views.get(view)?.owner ?? '')}`)
  }
  return { waiting, outlines: outlinesOf(shapes, room, leftControls(fitted, heads, words)) }
}

const named = (stand: Stand, keys: readonly Key[]) => list(keys.map(key => inWords(stand.arrangement, stand.views, key)))

// A waiting window brought back: where it stood, else the best place left that sends no other window away. null when it no
// longer waits or no place takes it
export function bringBack(found: Stand, id: Key): Act | null {
  const waiter = waiterOf(found, id)
  if (waiter === null) return null
  const stand = { ...found, arrangement: drawnNow(found) }
  const { keys, shown, was } = waiter
  const side = sideOr(stand.views.get(shown)?.side, stand.sizeOf(shown))
  const done = returnTo({ keys, shown, side, ...(was === undefined ? {} : { was }) }, { ...stand, options: stand.options(shown) })
  if (!done.ok) return null
  return { arrangement: done.arrangement, named: keys, said: `${named(found, keys)} ${keys.length > 1 ? 'are' : 'is'} back`, focus: shown }
}

// What the line says when nothing takes it
export function staysSaid(stand: Stand, id: Key): string {
  const keys = waiterOf(stand, id)?.keys ?? []
  const many = keys.length > 1
  return keys.length === 0 ? '' : `${named(stand, keys)} ${many ? 'stay' : 'stays'} in the queue: no room for ${many ? 'them' : 'it'}`
}

// What bringing each window back would do, worked out once while the windows stand as they are: the outline before a press and
// the press itself are then the same act, and the outline costs nothing to draw again
export class Ways {
  private sign: readonly unknown[] = []
  private readonly found = new Map<Key, { act: Act | null, box: Box | null }>()
  private readonly fit: (arrangement: Arrangement) => Fitted

  constructor(fit: (arrangement: Arrangement) => Fitted) {
    this.fit = fit
  }

  of(stand: Stand, id: Key): { act: Act | null, box: Box | null } {
    const { arrangement, room, views } = stand
    const sign = [arrangement, room, views]
    if (sign.some((each, i) => each !== this.sign[i])) {
      this.sign = sign
      this.found.clear()
    }
    let way = this.found.get(id)
    if (way === undefined) {
      const act = bringBack(stand, id)
      way = { act, box: act === null ? null : this.landing(act) }
      this.found.set(id, way)
    }
    return way
  }

  // Where the act draws it. What taking it adds moves no window, as what waits for room is on the shelf in it already
  private landing({ arrangement, focus }: Act): Box | null {
    return this.fit(arrangement).windows.get(windowOf(arrangement.root, focus!)?.key ?? '') ?? null
  }
}
