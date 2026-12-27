import { FewAtOnce } from '../lib/few-at-once.ts'
import type { Draft } from './drafts.ts'
import { NoteRefused, type Read } from './note-types.ts'

// The notes a start opens: each one holding a draft, with it offered, kept apart from the notes' own reads and saves

// The notes opened at once at a start, few of the window's calls under way, which are capped
const OPENS = 4
// What reading a note's drafts asks the core, under each of their keys
const KEY_CALLS = 4
// What opening one asks: its read, then its keys again
const OPEN = 1 + KEY_CALLS
// What one whose draft is the note's own text asks on top, to drop it
const LANDED = 3
// What one whose note is not there asks on top, to take its draft aside and offer it on a gone tab
const GONE = 5

// Why a start leaves a note unopened: its draft is the note's own text
export const landedDraft = new NoteRefused('landed')

export type StartParts = {
  // Runs at each core.security from now on
  later(run: () => void): void
  // Waits for room in the window's rate for about cost calls
  turn(cost: number): Promise<unknown>
  // The paths holding drafts, null while they can't be read
  list(): Promise<ReadonlySet<string> | null>
  keptFor(path: string): Promise<Draft[] | null>
  unlist(path: string): Promise<void>
  // Offers the draft on the tab open at the path, when it couldn't be read before. True when a tab is or was on the path,
  // whose note the human may since have closed, renamed or deleted
  offerOpen(path: string): Promise<boolean>
  open(path: string, here: (resolved: string) => Promise<boolean>, leave: (read: Read) => Promise<boolean>): Promise<string>
  openGone(path: string): Promise<string | null>
  dropLanded(path: string, text: string): Promise<boolean>
}

export class StartNotes {
  private readonly parts: StartParts
  // The opens of a start, those waiting for one of them to end too
  private readonly opens = new FewAtOnce(OPENS)

  constructor(parts: StartParts) {
    this.parts = parts
  }

  // shown hears of the one kept last of those opened and whether a later core.security pass opened it. A path refused
  // with no word on where its note is keeps its entry and is tried once more on the next core.security, as is a list
  // refused here
  async openDrafts(shown: (instance: string, late: boolean) => void): Promise<void> {
    const late = (instance: string) => shown(instance, true)
    const refused: string[] = []
    const listed = await this.parts.list()
    let unread = listed === null
    this.parts.later(() => {
      const again = refused.splice(0)
      if (again.length > 0) void this.reopenEach(again, [], late)
      if (!unread) return
      unread = false
      void this.parts.list().then(paths => this.reopenEach([...paths ?? []], refused, late))
    })
    await this.reopenEach([...listed ?? []], refused, instance => shown(instance, false))
  }

  // The draft kept last first, a few at once, so one slow read holds no other back, and each in its turn, since the core
  // drops what a window sends over its rate. A path with no draft leaves the list
  private async reopenEach(paths: readonly string[], refused: string[], shown: (instance: string) => void): Promise<void> {
    const found: { path: string, kept: Draft[], at: number }[] = []
    await Promise.all(paths.map(path => this.opens.run(async () => {
      await this.parts.turn(KEY_CALLS)
      const kept = await this.parts.keptFor(path)
      if (kept === null) refused.push(path)
      else if (kept.length === 0) {
        // Read once more and the list written
        await this.parts.turn(KEY_CALLS + 1)
        await this.parts.unlist(path)
      } else found.push({ path, kept, at: Math.max(...kept.map(draft => draft.at)) })
    })))
    found.sort((a, b) => b.at - a.at)
    // What each came to, null for one not opened. The first opened is shown once none before it is under way
    const opened: (string | null | undefined)[] = found.map(() => undefined)
    let told = false
    await Promise.all(found.map(({ path, kept }, n) => this.opens.run(async () => {
      await this.parts.turn(OPEN)
      opened[n] = await this.reopenOne(path, kept, refused)
      const last = opened.find(instance => instance !== null)
      if (told || last == null) return
      told = true
      shown(last)
    })))
  }

  // A path a tab is or was on is left alone, an open tab there offered a draft it couldn't read. One whose only draft is
  // the note's own text stays closed and one whose note is not there opens as a gone tab
  private async reopenOne(path: string, kept: readonly Draft[], refused: string[]): Promise<string | null> {
    if (await this.parts.offerOpen(path)) return null
    // A path that resolves to another one is no longer where the note is
    let elsewhere = false
    const here = async (resolved: string) => !(elsewhere = resolved !== path)
    const leave = async ({ text }: Read) => {
      if (kept.length !== 1 || kept[0]!.text !== text) return false
      await this.parts.turn(LANDED)
      return this.parts.dropLanded(path, text)
    }
    return this.parts.open(path, here, leave).catch(async (err: unknown) => {
      if (err === landedDraft) return null
      if (elsewhere || (err as NoteRefused).code === 'not-found') {
        await this.parts.turn(GONE)
        return this.parts.openGone(path)
      }
      refused.push(path)
      return null
    })
  }
}
