// The editor window's calls and events over the preload's bridge, shared by the shell, the notes and the drawer. The
// core answers each call once on the window's way in and numbers each event, which the link acks once, before any
// handler runs, so a handler that throws or calls again never holds the window's credits

import type { WindowBridge } from '../preload/window-bridge.ts'

export type Reply = { ok: boolean, result?: unknown, refusal?: { code: string, reason?: string } }

// from names where a moved note came from, on luoshu.changed at the move's new end. maximized is whether this window
// is, on core.window. pick and state are the pick of another notes folder and how it stands, on core.folderLeaving
export type CoreEvent = { topic: string, path?: string, from?: string, maximized?: boolean, pick?: number, state?: string }

type Heard = {
  v?: unknown, kind?: unknown, id?: unknown, ok?: unknown, result?: unknown, refusal?: unknown, topic?: unknown, seq?: unknown, path?: unknown, from?: unknown,
  maximized?: unknown, pick?: unknown, state?: unknown
}

export class CoreLink {
  private readonly bridge: WindowBridge
  private id = 0
  private readonly pending = new Map<number, (reply: Reply) => void>()
  private readonly handlers = new Map<string, ((event: CoreEvent) => void)[]>()
  private started = false

  constructor(bridge: WindowBridge) {
    this.bridge = bridge
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.bridge.listen(message => this.heard(message))
  }

  // onBehalf names whom the window acts for, which the call's audit record keeps
  call(action: string, args?: unknown, options: { onBehalf?: string } = {}): Promise<Reply> {
    const id = ++this.id
    const answered = new Promise<Reply>(resolve => this.pending.set(id, resolve))
    const message: Record<string, unknown> = { v: 1, kind: 'call', id, action, args }
    if (options.onBehalf !== undefined) message.onBehalf = options.onBehalf
    this.bridge.send(message)
    return answered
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
      const settle = this.pending.get(got.id)
      if (settle === undefined) return
      this.pending.delete(got.id)
      const refusal = got.refusal as Reply['refusal']
      settle(got.ok === true ? { ok: true, result: got.result } : { ok: false, refusal })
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
    if (typeof got.pick === 'number' && typeof got.state === 'string') return this.tell({ topic: got.topic, pick: got.pick, state: got.state })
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
