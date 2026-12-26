import { type Arrangement, type Dropped, EDITOR, joinIn, type Key, markUsed, pick, placed, shelve, shelveForRoom, showView, windowsOf } from '../grid/index.ts'
import { arrival } from './arrive.ts'
import { standing } from './held.ts'
import { drawnNow } from './outcome.ts'
import type { Act, Stand } from './shapes.ts'

// The person asks for a view: where it stood, else where a view of its side arrives, in front of its tabs. With no room for
// a window it is a tab of another. null when it is in front already or there is nowhere for it
export function show(found: Stand, view: Key): Act | null {
  const stand = { ...found, arrangement: drawnNow(found) }
  const { arrangement, fitted, sizeOf } = stand
  if (!stand.views.has(view)) return null
  let done: Dropped = placed(arrangement, view) ? showView(arrangement, view, fitted, sizeOf, stand.options(view)) : arrival(stand, view, true)
  if (!done.ok && done.why === 'same-place') return null
  // One that waits in its window leaves it before it joins another, so it stands once
  const out = shelveForRoom(arrangement, [view])
  for (const { key } of windowsOf(arrangement.root)) {
    if (done.ok) break
    if (key !== EDITOR && !fitted.queued.includes(key)) done = joinIn(out, view, key, fitted, sizeOf, stand.options(view))
  }
  return done.ok ? { arrangement: markUsed(pick(done.arrangement, view), view), named: [view] } : null
}

// What stood before each view its shortcut brought, put back as that view closes, the views that gave it room among it. Once
// anything else moved it is put away like any other
export class Covered {
  private readonly under = new Map<Key, { before: Arrangement, after: string }>()

  shown(view: Key, before: Arrangement, after: Arrangement): void {
    this.under.set(view, { before, after: standing(after) })
  }

  // null when something else moved since
  putBack(view: Key, now: Arrangement): Act | null {
    const last = this.under.get(view)
    this.under.delete(view)
    if (last === undefined || last.after !== standing(now)) return null
    // It may have been a tab behind the one it covered
    return { arrangement: shelve({ ...last.before, recent: now.recent }, view), named: [] }
  }
}
