import { coreTopic, type FolderLeavingState } from '../../api/actions.ts'
import { isEditorWindow, VERSION, type Caller } from '../../api/envelope.ts'
import type { FolderLeave } from './header.ts'

// A way in, as far as a leave reads it
type Way = { readonly caller: Caller }

// What one load of the editor window was told and what it owes. told is the last pick it was told of, closed the last
// one it said its notes are closed for. owes is the pick that took the folder away from it, 0 once it said its notes
// are closed for that pick or a later one and read the id of the folder picked since
type Load = { told: number, closed: number, owes: number, read: boolean }

// The notes folder about to be left. Each editor window that hears core.folderLeaving is told under a number of this
// pick and says once its notes are closed. Kept by way in, so what a load owes ends with its way at a reload, a crash
// or a close: the next load is another way, holds no text of the folder before and owes nothing. An answer counts only
// on a way that was told and only for a pick it was told of
export class Leaving<W extends Way> {
  private pick = 0
  private open: { pick: number, waiting: Set<W>, done: () => void } | null = null
  // The namespaces a load that owes is refused in
  private refused: readonly string[] = []
  private readonly loads = new Map<W, Load>()
  // Sends to one way if it subscribed to the topic, outside its credits, and answers whether it did
  private readonly tell: (way: W, topic: string, message: unknown) => boolean

  constructor(tell: (way: W, topic: string, message: unknown) => boolean) {
    this.tell = tell
  }

  // One leave at a time, which the plugins manager holds to
  begin(ways: Iterable<W>): FolderLeave {
    const { promise: closed, resolve: done } = Promise.withResolvers<void>()
    const pick = ++this.pick
    const open = { pick, waiting: new Set<W>(), done }
    this.open = open
    for (const way of ways) this.join(way)
    if (open.waiting.size === 0) done()
    let state: FolderLeavingState = 'stays'
    return {
      closed,
      swapped: namespaces => {
        state = 'swapped'
        this.refused = namespaces
        for (const load of this.loads.values()) {
          if (load.told !== pick) continue
          load.owes = pick
          load.read = false
        }
      },
      end: () => {
        if (this.open !== open) return
        this.open = null
        for (const [way, load] of this.loads) if (load.told === pick) this.say(way, pick, state)
      },
    }
  }

  // Tells an editor window that hears the topic of the leave under way, one that subscribes in the middle of it too, so
  // a page loaded meanwhile is no way around it
  join(way: W): void {
    if (this.open === null || !isEditorWindow(way.caller)) return
    const { pick, waiting } = this.open
    const load = this.loads.get(way)
    if (load?.told === pick || !this.say(way, pick, 'leaving')) return
    if (load === undefined) this.loads.set(way, { told: pick, closed: 0, owes: 0, read: false })
    else load.told = pick
    waiting.add(way)
  }

  // The load on this way closed its notes for a pick. False for one it was never told of, which counts for nothing. One
  // of an earlier pick ends no later one's wait
  closed(way: W, pick: number): boolean {
    const load = this.loads.get(way)
    if (load === undefined || pick > load.told) return false
    load.closed = Math.max(load.closed, pick)
    this.lift(load)
    if (pick === this.open?.pick) this.gone(way, this.open)
    return true
  }

  // The load on this way was answered the id of the folder picked now
  read(way: W): void {
    const load = this.loads.get(way)
    if (load === undefined) return
    load.read = true
    this.lift(load)
  }

  // Whether a call in this namespace is refused, since the load may still hold text of the folder before
  refuses(way: W, namespace: string): boolean {
    return (this.loads.get(way)?.owes ?? 0) > 0 && this.refused.includes(namespace)
  }

  // A way that ended will never answer
  drop(way: W): void {
    this.loads.delete(way)
    if (this.open !== null) this.gone(way, this.open)
  }

  private gone(way: W, open: { waiting: Set<W>, done: () => void }): void {
    open.waiting.delete(way)
    if (open.waiting.size === 0) open.done()
  }

  private lift(load: Load): void {
    if (load.read && load.closed >= load.owes) load.owes = 0
  }

  private say(way: W, pick: number, state: FolderLeavingState): boolean {
    return this.tell(way, coreTopic.folderLeaving, { v: VERSION, kind: 'event', topic: coreTopic.folderLeaving, pick, state })
  }
}
