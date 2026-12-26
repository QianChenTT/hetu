import { EDITOR, type Key, shelve, windowOf } from '../grid/index.ts'
import type { Act, Stand } from './shapes.ts'
import { drawnNow } from './outcome.ts'
import { titleOf } from './words.ts'

// The person puts a view away: it waits on the queue until they bring it back, and the tab beside it shows. null for the note,
// which stays, and for a view in no window
export function putAway(stand: Stand, view: Key): Act | null {
  if (view === EDITOR || windowOf(stand.arrangement.root, view) === null) return null
  return { arrangement: shelve(drawnNow(stand), view), named: [view], said: `${titleOf(stand.arrangement, stand.views, view)}: to the queue` }
}
