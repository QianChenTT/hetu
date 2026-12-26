import { type Arrangement, type Fitted, has, keepDrawn, type Key, remembered, shelveForRoom } from '../grid/index.ts'
import type { Act, Stand } from './shapes.ts'
import { list, titleOf } from './words.ts'

// What stands around an act: every window keeps the px it is drawn at through it, what waited for room goes on waiting, as
// only a window that grew gives room back, and a window that left keeps what it was, which bringing it back fits it by

// The arrangement an act starts from
export const drawnNow = ({ arrangement, fitted, room }: Stand): Arrangement => keepDrawn(arrangement, fitted, room)

// The act as it is taken
export function settled(stand: Stand, act: Act): Act {
  const { arrangement, named } = act
  const { fitted, room, sizeOf } = stand
  const freed = fitted.queued.filter(key => !named.includes(key) && has(arrangement.root, key))
  return { ...act, arrangement: remembered(shelveForRoom(arrangement, freed), stand.arrangement, fitted, room, sizeOf) }
}

// The words of an act with the views it took room from, which nobody named
export function saidOf({ arrangement, fitted, views }: Stand, { said, named }: Act, after: Fitted): string {
  const out = after.queued.filter(key => !fitted.queued.includes(key) && !named.includes(key))
  return said === '' || out.length === 0 ? said : `${said}. ${list(out.map(key => titleOf(arrangement, views, key)))} ${out.length > 1 ? 'go' : 'goes'} to the queue: no room`
}
