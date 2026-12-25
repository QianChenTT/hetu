import type { Change } from '../../api/changes.ts'
import type { FolderLeave } from '../router/header.ts'

// The namespaces an editor window that hasn't closed its notes is refused in once the folder went from under them.
// Its storage goes on, where a late save becomes a draft
const REFUSED = ['luoshu', 'lock']

export type LeaveHost = {
  // Whether a pick of this folder leaves another one
  leaves(folder: string): boolean
  // Whether an editor window hears that the folder is leaving
  heard(): boolean
  // Tells the editor windows the folder is leaving
  begin(): FolderLeave
  // The longest a pick waits for them
  capMs: number
}

// What a pick of another notes folder does before it takes its turn among the changes: the editor windows save and
// close their notes in the folder before, for at most capMs. Picks go one at a time here and every other change goes
// on meanwhile, a revoke among them. A quit drops the pick that waits and each one after it
export class FolderWait {
  private readonly host: LeaveHost
  private queue: Promise<unknown> = Promise.resolve()
  // How many picks wait or are under way
  private picks = 0
  private leave: FolderLeave | null = null
  private over = false
  private readonly quit = Promise.withResolvers<void>()

  constructor(host: LeaveHost) {
    this.host = host
  }

  // Runs turn, which takes the change's turn and applies it. For a pick of another folder check runs first, which
  // throws for one that couldn't apply, so no note closes for it. Then the wait, then turn, which has to look again at
  // whatever may have moved meanwhile. Each window told hears how it ended whatever turn did. With no pick before it and
  // no window to wait for, turn runs at once, so the pick keeps its place among the changes
  ahead<T>(change: Change, check: () => Promise<void>, turn: () => Promise<T>): Promise<T> {
    if (change.kind !== 'luoshu.pick') return turn()
    const start = () => this.one(change.folder, check, turn)
    const run = this.picks === 0 ? start() : this.queue.then(start)
    this.picks++
    const ended = () => { this.picks-- }
    // The caller gets run and its error, the next pick only waits for it
    this.queue = run.then(ended, ended)
    return run
  }

  private async one<T>(folder: string, check: () => Promise<void>, turn: () => Promise<T>): Promise<T> {
    this.refuseOnceQuitting()
    if (!this.host.leaves(folder)) return turn()
    const heard = this.host.heard()
    if (heard) {
      await check()
      this.refuseOnceQuitting()
    }
    const leave = this.host.begin()
    this.leave = leave
    try {
      if (heard) {
        await this.closed(leave)
        this.refuseOnceQuitting()
      }
      return await turn()
    } finally {
      this.leave = null
      leave.end()
    }
  }

  // Every window closed its notes or is gone, the cap passed or a quit began
  private async closed(leave: FolderLeave): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const cap = new Promise<void>(resolve => {
      timer = setTimeout(resolve, this.host.capMs)
    })
    try {
      await Promise.race([leave.closed, cap, this.quit.promise])
    } finally {
      clearTimeout(timer)
    }
  }

  // Throws once a quit began, asked again right before the pick is written
  refuseOnceQuitting(): void {
    if (this.over) throw { code: 'stopped' }
  }

  // The folder is another one from here on
  swapped(): void {
    this.leave?.swapped(REFUSED)
  }

  quitting(): void {
    this.over = true
    this.quit.resolve()
  }
}
