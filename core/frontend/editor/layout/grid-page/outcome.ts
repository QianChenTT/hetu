import { type Arrangement, has, keepDrawn, type Key, remembered, shelveForRoom } from '../grid/index.ts'
import type { Act, Stand } from './shapes.ts'

// What stands around an act: every window keeps the px it is drawn at through it, what waited for room goes on waiting, as
// only a window that grew gives room back, and a window that left keeps what it was, which bringing it back fits it by

// The arrangement an act starts from
export const drawnNow = ({ arrangement, fitted, room }: Stand): Arrangement => keepDrawn(arrangement, fitted, room)

// The act as it is taken
export function settled(stand: Stand, { arrangement, named }: Act): Act {
  const { fitted, room, sizeOf } = stand
  const freed = fitted.queued.filter(key => !named.includes(key) && has(arrangement.root, key))
  return { named, arrangement: remembered(shelveForRoom(arrangement, freed), stand.arrangement, fitted, room, sizeOf) }
}
