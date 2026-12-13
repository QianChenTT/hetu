import { plainProblem } from './measure.ts'
import { pathProblem } from './paths.ts'

// The caps on what plugins draw and what a view frame sends, with no schema, so the SDK can hold to them without zod in
// its bundle

export const MAX_NODES = 10_000
export const MAX_TREE_DEPTH = 32
export const MAX_NODE_TEXT = 4000
export const MAX_OPS = 100
// Trees one plugin keeps in the drawer: its view instances and, for the layout, its skeleton
export const MAX_SURFACES = 20
export const MAX_PAYLOAD = 4096
export const MAX_CHILDREN_OF_SPLIT = 8
export const MAX_OPTIONS = 200
// A frame's message either way, as plain data
export const MAX_FRAME_MESSAGE = 64 * 1024
export const FRAME_MESSAGES_PER_SECOND = 100
// Where the editor page's frames sit, as the page tells main, with whatever a press there could hit instead, each box in
// the page's own coordinates, and the size of the page they were measured at. The boxes go in the order they are drawn,
// the lowest first: a frame on screen by the URL main served it from, anything else the page draws over the floor of
// its layout with a url of null. A frame hidden or not yet given its URL isn't among them. Past MAX_FRAME_PLACES boxes
// main takes the word as none
export type FramePlace = { url: string | null, left: number, top: number, width: number, height: number }
export type FramePlaces = { width: number, height: number, boxes: FramePlace[] }
export const MAX_FRAME_PLACES = 1024

// At most so many of something a second, counted from the first in each second
class PerSecond {
  private readonly most: number
  private readonly clock: () => number
  private second = { start: Number.NEGATIVE_INFINITY, count: 0 }

  constructor(most: number, clock: () => number) {
    this.most = most
    this.clock = clock
  }

  // true while this one is within the second's count
  take(): boolean {
    const now = this.clock()
    if (now - this.second.start >= 1000) this.second = { start: now, count: 0 }
    if (this.second.count >= this.most) return false
    this.second.count++
    return true
  }
}

// What one frame sends: JSON text of plain data within the cap, at most so many a second. Anything else is dropped.
// The drawer and the SDK's fake drawer take a frame's messages through it
export class FrameInbox {
  private readonly rate: PerSecond

  constructor(clock: () => number) {
    this.rate = new PerSecond(FRAME_MESSAGES_PER_SECOND, clock)
  }

  take(message: unknown): { ok: true, data: unknown } | { ok: false } {
    if (!this.rate.take()) return { ok: false }
    if (typeof message !== 'string' || message.length > MAX_FRAME_MESSAGE) return { ok: false }
    let data: unknown
    try {
      data = JSON.parse(message)
    } catch {
      return { ok: false }
    }
    return plainProblem(data, MAX_FRAME_MESSAGE) === null ? { ok: true, data } : { ok: false }
  }
}

// What a frame asks of hetu itself rather than of its worker: to open a note as the human's, or a token for dragging a
// note out of it, ask numbering the answer. It comes as an object on the frame's port, so no message to the worker
// reads as one
export type FrameAsk = { kind: 'open', path: string } | { kind: 'drag-token', ask: number, path: string }
export const FRAME_ASKS_PER_SECOND = 200

// What one frame asks, ok false past so many a second. Anything that is no ask is null
export type FrameAsks = (message: unknown) => { ask: FrameAsk, ok: boolean } | null

export function frameAsks(clock: () => number): FrameAsks {
  const rate = new PerSecond(FRAME_ASKS_PER_SECOND, clock)
  return message => {
    const ask = askOf(message)
    return ask === null ? null : { ask, ok: rate.take() }
  }
}

function askOf(message: unknown): FrameAsk | null {
  if (typeof message !== 'object' || message === null) return null
  const { v, kind, path, ask } = message as Record<string, unknown>
  // A note's path as the worker's editor.open takes one
  if (v !== 1 || typeof path !== 'string' || pathProblem(path) !== null) return null
  if (kind === 'open') return { kind, path }
  if (kind === 'drag-token' && typeof ask === 'number' && Number.isSafeInteger(ask) && ask >= 0) return { kind, ask, path }
  return null
}

// How long after the human pressed in a plugin's frame, or let go of that press, an open from its frames is the human's.
// After a click on its link mark in a Markdown link, one editor.open by its worker comes to the front
export const OPEN_GRACE_MS = 500
// How long an open a frame asked with no credit waits for main's push of the press behind it, which takes a path of its
// own to the page. Apart from OPEN_GRACE_MS, which counts from a press already there
export const OPEN_HOLD_MS = 50
// The most opens of one frame waiting at once: every ask its rate takes in a second, so only a burst across the turn of
// one reaches it. Past it the frame's oldest opens in the background early, which keeps their order and loses none
export const OPENS_WAITING_PER_FRAME = FRAME_ASKS_PER_SECOND

// Which plugin's frames may open one note as the human's: the plugin whose frame the human last pressed in, or pressed
// Enter in, for one open within OPEN_GRACE_MS. A press anywhere else ends it. Letting go of the press
// counts it from then, so a long press opens once too. The drawer keeps one of its own for a click on a link mark, whose
// plugin's worker may open one note in front
export class OpenCredit {
  protected readonly clock: () => number
  private credit: { owner: string, at: number, used: boolean } | null = null

  constructor(clock: () => number) {
    this.clock = clock
  }

  // A press in a frame of owner's, or anywhere else with null
  pressed(owner: string | null): void {
    this.credit = owner === null ? null : { owner, at: this.clock(), used: false }
  }

  released(owner: string | null): void {
    if (this.credit !== null && this.credit.owner === owner) this.credit.at = this.clock()
  }

  keyed(owner: string): void {
    this.pressed(owner)
  }

  // A frame of owner's went, which a stop or restart of owner makes go: a press before it counts for no later frame
  forget(owner: string): void {
    if (this.credit?.owner === owner) this.credit = null
  }

  // An open from owner's frames: true once when it is the human's
  use(owner: string): boolean {
    const credit = this.credit
    if (credit === null || credit.owner !== owner || credit.used || this.clock() - credit.at > OPEN_GRACE_MS) return false
    credit.used = true
    return true
  }
}

// Runs something once ms have passed, unless what it answers is called first
export type Later = (run: () => void, ms: number) => () => void
// human: opened as the human's. waited: the open waited for it, so what allowed it when asked may have changed
export type HeldOpen = (human: boolean, waited: boolean) => void
type Waiting = { owner: string, frame: string, at: number, run: HeldOpen, cancel: () => void }

// The press credit with the opens asked before the push of their press came. Each waits OPEN_HOLD_MS at most: a press,
// Enter or release that gives its plugin a credit by then goes to the plugin's earliest, else it opens in the
// background. Nothing else waits for one, and one frame's open in the order they were asked
export class OpenHold extends OpenCredit {
  private readonly later: Later
  // Oldest first
  private waiting: Waiting[] = []

  constructor(clock: () => number, later: Later) {
    super(clock)
    this.later = later
  }

  // An open asked by a frame of owner's, at once when it is the human's already
  open(owner: string, frame: string, run: HeldOpen): void {
    this.endOverdue()
    if (this.use(owner)) return run(true, false)
    const held = this.waiting.filter(each => each.frame === frame)
    if (held.length >= OPENS_WAITING_PER_FRAME) this.end(held[0] as Waiting, false)
    const made: Waiting = { owner, frame, at: this.clock(), run, cancel: () => {} }
    made.cancel = this.later(() => this.end(made, false), OPEN_HOLD_MS + 1)
    this.waiting.push(made)
  }

  override pressed(owner: string | null): void {
    this.endOverdue()
    super.pressed(owner)
    this.give(owner)
  }

  override released(owner: string | null): void {
    this.endOverdue()
    super.released(owner)
    this.give(owner)
  }

  // A frame went, and its opens with it
  drop(frame: string): void {
    for (const each of this.waiting) if (each.frame === frame) each.cancel()
    this.waiting = this.waiting.filter(each => each.frame !== frame)
  }

  // The credit owner just got, to its earliest open waiting
  private give(owner: string | null): void {
    const first = this.waiting.find(each => each.owner === owner)
    if (first !== undefined && this.use(first.owner)) this.end(first, true)
  }

  // A busy page runs a timer late, so a push that comes past the hold finds what it may no longer credit
  private endOverdue(): void {
    for (const each of this.waiting.filter(each => this.clock() - each.at > OPEN_HOLD_MS)) {
      // An end before this one may have ended or dropped it
      if (this.waiting.includes(each)) this.end(each, false)
    }
  }

  private end(one: Waiting, human: boolean): void {
    one.cancel()
    this.waiting = this.waiting.filter(each => each !== one)
    one.run(human, true)
  }
}

// How long a token for dragging a note out of a frame waits for its drop, and the most one plugin holds
export const DRAG_TOKEN_MS = 30 * 60 * 1000
export const DRAG_TOKENS_PER_PLUGIN = 1000
// What a frame puts as text/plain in a drag of a note, the token after it
export const DRAG_PREFIX = 'hetu-drag:'

// The token in a drag's text, null for any other text
export function dragTokenOf(text: string): string | null {
  const token = text.startsWith(DRAG_PREFIX) ? text.slice(DRAG_PREFIX.length) : ''
  return /^[0-9a-f]{32}$/.test(token) ? token : null
}
