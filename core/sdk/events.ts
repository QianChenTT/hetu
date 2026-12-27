import type { BusSignal } from '../api/envelope.ts'
import { VERSION } from '../api/version.ts'
import type { Request } from './client.ts'
import { Refused } from './refused.ts'

// A signal and maybe a path, never content. luoshu.changed and luoshu.outside go to a plugin the gate lets list the
// path, another plugin's topic as that plugin published it. luoshu.changed at a move's new end names the end it left as
// from, for a plugin the gate lets list that end too
export type PathEvent<T extends string = string> = { readonly topic: T, readonly path?: string, readonly from?: string }
// A note locked, its lock renewed with a new end, cleared or expired: whether it is locked now and when its lock ends in
// milliseconds since the epoch, null once it isn't. Never who holds it. Only a plugin that reads the note hears it, and
// an expiry only once the core noticed it, which may be late, so a plugin that must act at the end times it from until.
// After onResync names lock.changed, lock.held answers the notes the plugin follows with each end, to rebuild from
export type LockChangedEvent = { readonly topic: 'lock.changed', readonly path: string } & (
  | { readonly locked: true, readonly until: number }
  | { readonly locked: false, readonly until: null }
)
// What a handler of the topics T hears: lock.changed with its lock state, any other topic as a PathEvent of that topic,
// so a handler of a mixed list narrows by event.topic. Topics held in a string[] give PathEvent, so a handler that may
// hear lock.changed then checks 'locked' in event
export type BusEvent<T extends string = string> = T extends 'lock.changed' ? LockChangedEvent : PathEvent<T>
export type EventHandler<T extends string = string> = (event: BusEvent<T>) => void | Promise<void>

// onResync hears the topics the plugin may have missed events on, so it reads again, also once a subscription the gate
// ended is taken again. onEnded hears the topics whose
// subscription the gate ended and the refusal the SDK got subscribing again, needs-confirm when it asked the human
export type EventOptions = {
  onResync?(topics: string[]): void
  onEnded?(refused: Refused, topics: string[]): void
}

// standing names the topics the bus keeps waiting for the gate. They start on their own once it allows them
export type Subscription = { readonly topics: readonly string[], readonly standing: readonly string[], off(): Promise<void> }

const dropped: BusSignal = 'events.dropped'
const ended: BusSignal = 'events.ended'
// Handled events between acks while a burst lasts, a quarter of the fixed eventCredits
const ACK_EVERY = 64
// The last ack goes again a second after it was sent, then after 2, 4, 8 and 16 s. It goes on every ping too. The
// router drops a message over the rate unread. A lost ack that freed the last credits would hold the bus back for
// good. A repeat the bus already has changes nothing
export const RESEND_FIRST_MS = 1000
const RESENDS = 5

type Entry = {
  readonly handler: (event: PathEvent | LockChangedEvent) => void | Promise<void>
  readonly options: EventOptions
  readonly topics: ReadonlySet<string>
}

// The bus holds one subscription per half and topic, so the handlers of a topic share one. core.* goes in a call of
// its own, since a mixed call the gate refuses is refused whole
function groups(topics: readonly string[]): string[][] {
  const core = topics.filter(topic => topic.startsWith('core.'))
  const rest = topics.filter(topic => !topic.startsWith('core.'))
  return [core, rest].filter(group => group.length > 0)
}

// An event as its topic's handlers take it, null for a lock.changed that carries no lock state, which no core sends
function shaped(topic: string, message: Record<string, unknown>): PathEvent | LockChangedEvent | null {
  const { path, from, locked, until } = message
  if (topic !== 'lock.changed') {
    if (typeof path !== 'string') return { topic }
    return typeof from === 'string' ? { topic, path, from } : { topic, path }
  }
  if (typeof path !== 'string') return null
  if (locked === true && typeof until === 'number') return { topic, path, locked, until }
  return locked === false && until === null ? { topic, path, locked, until } : null
}

// One queue per half: events and signals in the order they came, each handler awaited before the next. Acks go out
// after each 64 handled and once the queue is idle, so credits count what the plugin has really handled
export class Events {
  private readonly id: string
  private readonly send: (message: unknown) => void
  private readonly request: Request
  private readonly entries = new Set<Entry>()
  // Each subscribed topic and whether the bus keeps it standing
  private readonly subscribed = new Map<string, { standing: boolean }>()
  private readonly queue: Record<string, unknown>[] = []
  private running = false
  private handled = 0
  private lastSeq = 0
  private ackedSeq = 0
  // Whether a lock.changed with no lock state was reported, once per half
  private malformed = false
  private ackTimer: ReturnType<typeof setTimeout> | null = null
  private resendTimer: ReturnType<typeof setTimeout> | null = null
  private resends = 0
  private closed = false

  constructor(id: string, send: (message: unknown) => void, request: Request) {
    this.id = id
    this.send = send
    this.request = request
  }

  async on<T extends string>(topics: T | readonly T[], handler: EventHandler<T>, options: EventOptions = {}): Promise<Subscription> {
    const list = [...new Set(typeof topics === 'string' ? [topics] : topics)]
    if (list.length === 0 || list.some(topic => typeof topic !== 'string' || topic === '')) throw new TypeError('on needs topics')
    if (typeof handler !== 'function') throw new TypeError('on needs a handler')
    // In place before the subscribe answers, so no event that follows the answer misses it
    // Only events of these topics reach it, each shaped for its topic in handle
    const entry: Entry = { handler: event => handler(event as BusEvent<T>), options, topics: new Set(list) }
    this.entries.add(entry)
    const outcomes = await Promise.allSettled(groups(list.filter(topic => !this.subscribed.has(topic))).map(async group => {
      await this.subscribe(group)
      return group
    }))
    const failed = outcomes.find(outcome => outcome.status === 'rejected')
    if (failed !== undefined) {
      // All or nothing: what this call subscribed goes again
      const made = outcomes.flatMap(outcome => outcome.status === 'fulfilled' ? outcome.value : [])
      this.entries.delete(entry)
      for (const topic of made) this.subscribed.delete(topic)
      // Topics the router still holds send events no entry here takes, the subscribe's own failure goes up
      if (made.length > 0) await this.request('events.unsubscribe', { topics: made }).catch(() => {})
      throw failed.reason
    }
    return {
      topics: list,
      standing: list.filter(topic => this.subscribed.get(topic)?.standing === true),
      off: () => this.off(entry),
    }
  }

  async publish(name: string, path?: string): Promise<void> {
    const topic = `${this.id}.${name}`
    await this.request('events.publish', path === undefined ? { topic } : { topic, path })
  }

  // An event or a signal the bus pushed
  receive(message: Record<string, unknown>): void {
    this.queue.push(message)
    if (!this.running) void this.drain()
  }

  private async subscribe(group: readonly string[]): Promise<void> {
    const result = await this.request('events.subscribe', { topics: [...group] }) as { standing?: unknown } | null
    const standing = new Set(Array.isArray(result?.standing) ? result.standing : [])
    for (const topic of group) this.subscribed.set(topic, { standing: standing.has(topic) })
  }

  private async off(entry: Entry): Promise<void> {
    if (!this.entries.delete(entry)) return
    const unused = [...entry.topics].filter(topic => this.subscribed.has(topic) && ![...this.entries].some(other => other.topics.has(topic)))
    for (const topic of unused) this.subscribed.delete(topic)
    if (unused.length > 0) await this.request('events.unsubscribe', { topics: unused })
  }

  private async drain(): Promise<void> {
    this.running = true
    if (this.ackTimer !== null) clearTimeout(this.ackTimer)
    this.ackTimer = null
    while (this.queue.length > 0) {
      await this.handle(this.queue.shift()!)
      if (this.handled >= ACK_EVERY) this.ack()
    }
    this.running = false
    // Idle: the ack waits a turn, so a burst that arrived together goes back as one
    if (this.lastSeq > this.ackedSeq) {
      this.ackTimer = setTimeout(() => {
        this.ackTimer = null
        if (!this.running) this.ack()
      }, 0)
    }
  }

  private async handle(message: Record<string, unknown>): Promise<void> {
    const { topic, seq, topics } = message
    if (topic === dropped || topic === ended) {
      const named = Array.isArray(topics) ? topics.filter((item): item is string => typeof item === 'string') : []
      if (topic === dropped) this.resync(named)
      else await this.ended(named)
      return
    }
    if (typeof topic !== 'string' || typeof seq !== 'number') return
    const event = shaped(topic, message)
    if (event === null && !this.malformed) {
      this.malformed = true
      console.error(`hetu: a ${topic} event came without its lock state and reached no handler`)
    }
    for (const entry of [...this.entries]) {
      if (event === null || !entry.topics.has(topic)) continue
      try {
        await entry.handler(event)
      } catch (err) {
        console.error(`hetu: a handler for ${topic} threw`, err)
      }
    }
    this.lastSeq = Math.max(this.lastSeq, seq)
    this.handled++
  }

  private ack(): void {
    this.handled = 0
    if (this.lastSeq <= this.ackedSeq || this.closed) return
    this.ackedSeq = this.lastSeq
    this.send({ v: VERSION, kind: 'ack', seq: this.lastSeq })
    this.resends = 0
    this.resendLater()
  }

  // The last ack again, from its timer and on each ping
  resendAck(): void {
    if (this.closed || this.ackedSeq === 0) return
    this.send({ v: VERSION, kind: 'ack', seq: this.ackedSeq })
  }

  // No ack goes out once the half stopped
  close(): void {
    this.closed = true
    for (const handle of [this.ackTimer, this.resendTimer]) if (handle !== null) clearTimeout(handle)
    this.ackTimer = null
    this.resendTimer = null
  }

  private resendLater(): void {
    if (this.resendTimer !== null) clearTimeout(this.resendTimer)
    this.resendTimer = null
    if (this.closed || this.resends >= RESENDS) return
    this.resendTimer = setTimeout(() => {
      this.resendTimer = null
      this.resendAck()
      this.resends++
      this.resendLater()
    }, RESEND_FIRST_MS * 2 ** this.resends)
  }

  private resync(topics: readonly string[], among: ReadonlySet<Entry> = this.entries): void {
    for (const entry of [...among]) {
      if (!this.entries.has(entry)) continue
      const mine = topics.filter(topic => entry.topics.has(topic))
      if (mine.length === 0 || entry.options.onResync === undefined) continue
      try {
        entry.options.onResync(mine)
      } catch (err) {
        console.error('hetu: onResync threw', err)
      }
    }
  }

  // The gate ended these subscriptions. Subscribing again once raises its ask, if it has one. Its refusal goes to
  // onEnded. A subscription taken again heard nothing in between, so the handlers there before it get onResync. One that
  // stands hears nothing yet and gets the events.dropped the bus sends when it starts
  private async ended(topics: readonly string[]): Promise<void> {
    const gone = topics.filter(topic => this.subscribed.delete(topic))
    // A handler added from here on subscribes for the first time, so it missed nothing
    const before = new Set(this.entries)
    for (const group of groups(gone)) {
      try {
        await this.subscribe(group)
        this.resync(group.filter(topic => this.subscribed.get(topic)?.standing === false), before)
      } catch (err) {
        if (!(err instanceof Refused)) {
          console.error('hetu: subscribing again failed', err)
          continue
        }
        for (const entry of [...this.entries]) {
          const mine = group.filter(topic => entry.topics.has(topic))
          if (mine.length === 0 || entry.options.onEnded === undefined) continue
          try {
            entry.options.onEnded(err, mine)
          } catch (thrown) {
            console.error('hetu: onEnded threw', thrown)
          }
        }
      }
    }
  }
}
