import type { FolderLeavingState } from '../../api/actions.ts'
import { defaultLimits } from '../../api/limits.ts'
import { later } from '../lib/later.ts'
import type { CoreEvent, CoreLink, Reply } from './link.ts'
import type { ClosedTab } from './note-types.ts'
import type { Notes } from './notes.ts'

// The notes folder as the window knows it: its id, and the way from one folder to the next. The core says a folder is
// leaving, the notes are saved and closed and the core is told so. Once it said how the pick ended the id is read and
// notes open again. Without that the core refuses the window every note and lock, so both calls are made until answered

const TOPIC = 'core.folderLeaving'
// The wait before a refused call is made again, doubled each time up to the cap. Each ask for the id has the core look at
// the folder, on a drive that may not answer, so they come no closer
const AGAIN_MS = 250
const AGAIN_CAP_MS = 4000
// A message past the window's rate gets no reply, which many saves at once may bring. The answer is taken in at once by
// the core, so it goes again soon. An ask for the id is over at the core's own deadline
const ANSWER_LOST_MS = 1000
const ID_LOST_MS = defaultLimits.callDeadlineMs + 5000

// What the page does about it
export type FolderPage = {
  // The instance the human works in
  current(): string | null
  // These tabs closed. One still there stays with a text that could be neither saved nor kept, and no plugin reaches it
  closed(tabs: readonly ClosedTab[]): void
  // Notes open again. same is false once another folder is the one
  arrived(same: boolean): void
  // The tabs closed for a pick that came to nothing open again, then the notes holding drafts of the folder, as at a start,
  // which has no tabs. still answers whether that is still so, for a page that waits on something first
  reopen(tabs: readonly ClosedTab[], current: string | null, still: () => boolean): Promise<void>
}

// work's answer, or null once ms passed
async function within<T>(work: Promise<T>, ms: number): Promise<T | null> {
  const { promise, resolve } = Promise.withResolvers<null>()
  const cancel = later(() => resolve(null), ms)
  return Promise.race([work, promise]).finally(cancel)
}

export class NotesFolder {
  // The id of the folder the open notes are in, null for none. While a folder is left it is that one's until the id of
  // the one picked was read
  id: string | null = null
  private readonly link: CoreLink
  private readonly notes: Notes
  private readonly page: FolderPage
  // The pick heard of last, the one the core was told the notes are closed for, how the last ended and whether any did
  // with another folder since notes were open
  private pick = 0
  private answered = 0
  private ended = true
  private swapped = false
  // Whether notes may open, whether the way there is under way and how often it came to its end
  private here = false
  private going = false
  private arrivals = 0
  // The tabs closed on the way and the one the human was in, held until all of them opened again
  private tabs: ClosedTab[] = []
  private current: string | null = null
  private quitting = false
  // Whether an ask for the id of a folder that had none is on its way
  private asking = false
  // Settled at the next word on a pick
  private heard = Promise.withResolvers<void>()

  constructor(link: CoreLink, notes: Notes, page: FolderPage) {
    this.link = link
    this.notes = notes
    this.page = page
  }

  // Before any note is read: a load that reads one and subscribes after a swap would be neither told nor refused. The
  // topic is asked for alone, so nothing said of another keeps this one out
  async start(): Promise<void> {
    this.notes.awaitFolder(() => void this.idOfFirst())
    this.link.on(TOPIC, event => this.hear(event))
    this.link.on('core.quitting', () => {
      this.quitting = true
    })
    // The first pick leaves no folder and says nothing here
    this.link.on('core.security', () => {
      void this.idOfFirst()
    })
    await this.until(() => this.link.subscribe([TOPIC]), ANSWER_LOST_MS, () => false)
    void this.go()
  }

  private hear({ pick = 0, state }: CoreEvent): void {
    const said = state as FolderLeavingState
    if (said === 'leaving' && pick > this.pick) {
      this.pick = pick
      this.ended = false
      this.here = false
    } else if (said !== 'leaving' && pick === this.pick && !this.ended) {
      this.ended = true
      if (said === 'swapped') this.swapped = true
    } else return
    this.heard.resolve()
    this.heard = Promise.withResolvers()
    void this.go()
  }

  // From a folder's leaving, or the page's load, until notes open again. One run at a time, which goes by the last pick
  // heard of at each step: a second one that comes before the first is over is answered at once, with no note open, and
  // what was on its way for the first opens nothing
  private async go(): Promise<void> {
    if (this.here || this.going) return
    this.going = true
    while (!this.here) {
      const { pick } = this
      const over = () => pick !== this.pick
      if (this.answered !== pick) {
        await this.close()
        // Also after the swap, or the window would stay refused. invalid is a pick the core never told this load of
        await this.until(() => this.link.call('core.notesClosed', { pick }), ANSWER_LOST_MS, over)
        this.answered = pick
      } else if (!this.ended) await this.heard.promise
      else {
        const reply = await this.until(() => this.link.call('core.folderId'), ID_LOST_MS, over)
        if (reply?.ok === true) this.arrive((reply.result as { id: string | null }).id)
      }
    }
    this.going = false
  }

  private async close(): Promise<void> {
    const current = this.page.current()
    const closed = await this.notes.leave()
    this.hold(closed, current)
    this.page.closed(closed)
  }

  // Those closed now with the ones still to open again from the pick before, each in its place there
  private hold(closed: readonly ClosedTab[], current: string | null): void {
    const again = (old: ClosedTab) => closed.find(({ path, gone }) => path === old.path && gone === old.gone) ?? old
    const last = this.tabs.find(tab => tab.instance === this.current)
    this.current = current ?? (last === undefined ? this.current : again(last).instance)
    this.tabs = [...new Set([...this.tabs.map(again), ...closed])]
  }

  // The tabs open again only in the folder they were in: the pick came to nothing, or the folder now has the same id, as
  // another spelling of it has. In another folder its own drafts alone open. A folder still picked whose id can't be read
  // this time keeps the one it had. Another pick meanwhile finds the tabs still closed held
  private arrive(read: string | null): void {
    const id = read ?? (this.swapped ? null : this.id)
    const same = id !== null && this.id !== null ? id === this.id : !this.swapped
    this.id = id
    this.swapped = false
    if (!same) this.letGo()
    this.here = true
    this.arrivals++
    this.notes.arrive(same, id)
    this.page.arrived(same)
    this.reopen()
  }

  private reopen(): void {
    const { arrivals } = this
    const still = () => this.here && arrivals === this.arrivals
    if (!this.quitting) void this.page.reopen(this.tabs, this.current, still).then(() => still() && this.letGo())
  }

  private letGo(): void {
    this.tabs = []
    this.current = null
  }

  // A folder that had no id is asked for it again, one ask at a time, and its drafts open once it has one
  private async idOfFirst(): Promise<void> {
    if (!this.here || this.id !== null || this.asking) return
    const { arrivals } = this
    this.asking = true
    const reply = await within(this.link.call('core.folderId'), ID_LOST_MS)
    this.asking = false
    const id = reply?.ok === true ? (reply.result as { id: string | null }).id : null
    if (id === null || !this.here || arrivals !== this.arrivals) return
    this.id = id
    this.notes.named(id)
    this.reopen()
  }

  // The call made until it is answered ok or invalid, or over says it is asked for nothing any more, which is looked at
  // after each word on a pick too. null then
  private async until(call: () => Promise<Reply>, lostMs: number, over: () => boolean): Promise<Reply | null> {
    for (let wait = AGAIN_MS; ; wait = Math.min(wait * 2, AGAIN_CAP_MS)) {
      const asked = within(call(), lostMs)
      let reply: Reply | null | undefined
      while (reply === undefined) {
        reply = await Promise.race([asked, this.heard.promise.then(() => undefined)])
        if (over()) return null
      }
      if (reply?.ok === true || reply?.refusal?.code === 'invalid') return reply
      await within(this.heard.promise, wait)
      if (over()) return null
    }
  }
}
