// The editor window's calls and events over the preload's bridge, shared by the shell, the notes and the drawer. The
// core answers each call once on the window's way in and numbers each event, which the link acks once, before any
// handler runs, so a handler that throws or calls again never holds the window's credits

import { defaultLimits } from '../../api/limits.ts'
import { newBudget, spend } from '../../api/rate.ts'
import type { WindowBridge } from '../preload/window-bridge.ts'

export type Reply = { ok: boolean, result?: unknown, refusal?: { code: string, reason?: string } }

// from names where a moved note came from, on luoshu.changed at the move's new end. maximized is whether this window
// is, on core.window
export type CoreEvent = { topic: string, path?: string, from?: string, maximized?: boolean }

type Heard = {
  v?: unknown, kind?: unknown, id?: unknown, ok?: unknown, result?: unknown, refusal?: unknown, topic?: unknown, seq?: unknown, path?: unknown, from?: unknown,
  maximized?: unknown
}

// The calls plugins cause, by what they send, draw, bind and drag. The core drops what the window sends over its rate, so
// these are paced and leave room for every other call, the human's own, which goes at once whatever waits
const PLUGINS: ReadonlySet<string> = new Set([
  'gate.reach', 'editor.image', 'core.views', 'editor.shortcuts', 'editor.viewKeys', 'editor.frame', 'editor.frameGone', 'editor.dragToken',
])
// They go at PACE a second after a burst of BURST, so at most both together in any second: four fifths of the rate
const PACE = defaultLimits.messagesPerSecond * 0.4
const BURST = defaultLimits.messagesPerSecond * 0.4
// The calls of one plugin that may wait. One past it is refused throttled, as the core refuses one it has no room for
const MAX_WAITING = 1000
const PUMP_MS = 20
// What opening a note asks the core: its read, its drafts under each of their keys and their list
export const OPEN_CALLS = 8

// What a waiting call is to its plugin's views: one they wait for, its own reach and a frame's URL, or a check of a note
type Kind = 'view' | 'check' | 'other'

function kindOf(action: string, path: unknown): Kind {
  if (action === 'gate.reach') return path === undefined ? 'view' : 'check'
  return action === 'editor.frame' ? 'view' : 'other'
}

// A turn waiting for room: the kind of the call it sends, none for one asked by turn(), what it costs of the room and what
// it does once it has it or can't wait
type Turn = { kind?: Kind, cost: number, go: () => void, refuse: () => void }

export class CoreLink {
  private readonly bridge: WindowBridge
  private id = 0
  private readonly pending = new Map<number, (reply: Reply) => void>()
  private readonly handlers = new Map<string, ((event: CoreEvent) => void)[]>()
  private started = false
  private readonly budget = newBudget()
  // By the plugin that caused them, each served one in turn, so one that asks much holds up its own alone
  private readonly waiting = new Map<string, Turn[]>()
  // The plugins whose last turn went to what a view waits for
  private readonly viewed = new Set<string>()

  constructor(bridge: WindowBridge) {
    this.bridge = bridge
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.bridge.listen(message => this.heard(message))
  }

  // onBehalf names whom the window acts for, which the call's audit record keeps. by is the plugin that caused the call,
  // where its arguments don't name it
  call(action: string, args?: unknown, options: { onBehalf?: string, by?: string } = {}): Promise<Reply> {
    const id = ++this.id
    const answered = new Promise<Reply>(resolve => this.pending.set(id, resolve))
    const message: Record<string, unknown> = { v: 1, kind: 'call', id, action, args }
    if (options.onBehalf !== undefined) message.onBehalf = options.onBehalf
    if (!PLUGINS.has(action)) this.bridge.send(message)
    else {
      const { plugin, path } = (args ?? {}) as { plugin?: unknown, path?: unknown }
      this.paced(options.by ?? (typeof plugin === 'string' ? plugin : ''), {
        kind: kindOf(action, path), cost: 1, go: () => this.bridge.send(message), refuse: () => this.settle(id, { ok: false, refusal: { code: 'throttled' } }),
      })
    }
    return answered
  }

  // Room for work a plugin or a start causes that makes about cost calls which look like the human's, as opening a note
  // does. False when too much of that one's waits already
  turn(plugin: string, cost: number): Promise<boolean> {
    return new Promise(resolve => this.paced(plugin, { cost, go: () => resolve(true), refuse: () => resolve(false) }))
  }

  // The plugin ended, so the turns it waits for come to nothing. The page's own calls about it go on
  ended(plugin: string): void {
    const own = this.waiting.get(plugin)
    if (own === undefined) return
    const calls = own.filter(turn => turn.kind !== undefined)
    if (calls.length > 0) this.waiting.set(plugin, calls)
    else this.waiting.delete(plugin)
    for (const turn of own) if (turn.kind === undefined) turn.refuse()
  }

  private paced(plugin: string, turn: Turn): void {
    if (this.waiting.size === 0) {
      if (this.room(turn)) return turn.go()
      setTimeout(() => this.pump(), PUMP_MS)
    }
    const own = this.waiting.get(plugin) ?? []
    if (own.length >= MAX_WAITING) return turn.refuse()
    this.waiting.set(plugin, own)
    own.push(turn)
  }

  private room({ cost }: Turn): boolean {
    return spend(this.budget, performance.now(), cost, PACE, BURST)
  }

  // Which of a plugin's takes its turn: the first. When that is a check of a note, what its views wait for goes ahead of it
  // and of all else waiting before it, or they stay blank until each open note was checked. Never two turns running, so a
  // plugin asking for frames without end still has its checks sent. What it passes may be a frame gone, which only ends
  // that URL's token in main once the frame is already out of the page
  private next(plugin: string, own: Turn[]): number {
    if (own[0]!.kind !== 'check' || this.viewed.has(plugin)) return 0
    return Math.max(0, own.findIndex(turn => turn.kind === 'view'))
  }

  // What waits as far as there is room, one of each plugin's in turn and each plugin's in the order it was asked, what
  // its views wait for aside
  private pump(): void {
    for (const [plugin, own] of this.waiting) {
      const at = this.next(plugin, own)
      if (!this.room(own[at]!)) break
      this.waiting.delete(plugin)
      const [turn] = own.splice(at, 1)
      if (turn!.kind === 'view') this.viewed.add(plugin)
      else this.viewed.delete(plugin)
      turn!.go()
      // Behind the others, which this loop comes to again
      if (own.length > 0) this.waiting.set(plugin, own)
    }
    if (this.waiting.size > 0) setTimeout(() => this.pump(), PUMP_MS)
  }

  private settle(id: number, reply: Reply): void {
    const settle = this.pending.get(id)
    this.pending.delete(id)
    settle?.(reply)
  }

  subscribe(topics: string[]): Promise<Reply> {
    return this.call('events.subscribe', { topics })
  }

  on(topic: string, handler: (event: CoreEvent) => void): void {
    const list = this.handlers.get(topic) ?? []
    list.push(handler)
    this.handlers.set(topic, list)
  }

  private heard(message: unknown): void {
    if (typeof message !== 'object' || message === null) return
    const got = message as Heard
    if (got.kind === 'reply' && typeof got.id === 'number') {
      const refusal = got.refusal as Reply['refusal']
      this.settle(got.id, got.ok === true ? { ok: true, result: got.result } : { ok: false, refusal })
      return
    }
    if (got.kind !== 'event' || typeof got.topic !== 'string') return
    // The window fell past its credits and these topics' events were lost, core.status and core.security among them
    // maybe. Each topic's handlers hear it with no path, so each reads again what it can't know changed
    if (got.topic === 'events.dropped') {
      const topics = (message as { topics?: unknown }).topics
      if (Array.isArray(topics)) for (const topic of topics) if (typeof topic === 'string') this.tell({ topic })
      return
    }
    if (typeof got.seq === 'number') this.bridge.send({ v: 1, kind: 'ack', seq: got.seq })
    if (typeof got.path !== 'string') return this.tell(typeof got.maximized === 'boolean' ? { topic: got.topic, maximized: got.maximized } : { topic: got.topic })
    this.tell(typeof got.from === 'string' ? { topic: got.topic, path: got.path, from: got.from } : { topic: got.topic, path: got.path })
  }

  private tell(event: CoreEvent): void {
    for (const handler of this.handlers.get(event.topic) ?? []) {
      try {
        handler(event)
      } catch (err) {
        console.error(`a handler for ${event.topic} failed`, err)
      }
    }
  }
}
