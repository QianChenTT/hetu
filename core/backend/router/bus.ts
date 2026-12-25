import { VERSION, type BusSignal, type Caller } from '../../api/envelope.ts'
import type { LimitName } from '../../api/limits.ts'

type Send = (message: unknown) => void

// How a path event goes out now: the gate's canList decides for each subscriber, since an event says only that a name
// changed, every path passes with the gate off by the human, or every path is held back while the gate is down
export type Paths = 'ask' | 'all' | 'none'

// What the router lends the bus. key moves whenever the gate's state, whether it can be asked or the grants snapshot does,
// which is when the bus asks the gate about its subscriptions again. view is the grants snapshot number, null when unreadable
export type BusParts = {
  state(): { key: string, paths: Paths, view: number | null }
  canList(caller: Caller, path: string): boolean
  canRead(caller: Caller, path: string): boolean
  // The gate's answer on one subscription it holds: allow, refuse, which ends it, down when the gate gave no answer or
  // ask when its item asks at first use, which both hold it back until the gate allows it
  recheck(caller: Caller, topic: string): 'allow' | 'refuse' | 'down' | 'ask'
  limit(plugin: string | null, name: LimitName): number
  // Drops are counted for the core record lane. A change asking again made is recorded with the topics: subscriptions ended,
  // started once the gate allowed them, or held back to wait for the gate
  dropped(caller: Caller, why: 'credits' | 'gate-down'): void
  changed(caller: Caller, change: 'ended' | 'started' | 'waiting', topics: string[]): void
}

// A half or a window as the router names it. owner is its way in, so a way that ends takes its subscriptions and its
// credits with it and a new incarnation starts with none. plugin is whose limits apply, null for a window. A window's
// events go back the way its newest subscribe came
export type Holder = { owner: object, caller: Caller, plugin: string | null, push: Send, alive: () => boolean }

// How a core module's path event goes out: hears says whether a subscriber the gate lets list the path hears it or only
// one that reads it, fields what it carries beside the path and pathFields those of them that hold a path, as the
// contract's moduleTopics gives them
export type Delivery = {
  readonly hears: 'list' | 'read'
  readonly fields?: Readonly<Record<string, unknown>>
  readonly pathFields?: readonly string[]
}

type Subscription = {
  // Needs no gate: a plugin's own topic, or a core topic a window hears
  free: boolean
  // false while it stands, made with the gate down or held back since, waiting for the gate to allow it
  live: boolean
  // It reads again once the gate is up: a path event may have been held back from it since the gate went down, or what
  // its topic speaks of was replaced
  resync: boolean
  // The grants snapshot the gate last allowed it on, null when no gate has judged it: free, or taken with the gate off by the
  // human. A gated subscription hears anything only while this is the current grants snapshot or the gate is off
  judged: number | null
}

type Subscriber = {
  caller: Caller
  plugin: string | null
  push: Send
  alive: () => boolean
  // One subscription per topic, so a repeat replaces it
  topics: Map<string, Subscription>
  // The seq of the last event sent and the highest one acknowledged. What lies between is in flight
  sent: number
  acked: number
  // Topics whose events were dropped past the credits. Nothing more goes out until every event sent is acknowledged,
  // then one events.dropped names them
  missed: Set<string> | null
}

// core.* is path-less by rule, every other topic may carry a path
const pathless = (topic: string) => topic.startsWith('core.')

// Subscriptions, credits and delivery. An event is a topic and maybe a path, never content, lock.changed with its
// lock's state. A path reaches only subscribers the gate says may list it, or read it for a topic only readers hear. The router decides who may subscribe to and publish what before anything
// here runs
export class Bus {
  private readonly parts: BusParts
  private readonly subscribers = new Map<object, Subscriber>()
  // Subscribers by topic, live and standing, in the order they subscribed
  private readonly byTopic = new Map<string, Set<Subscriber>>()
  private key: string | null = null
  private paths: Paths = 'ask'
  private view: number | null = null
  // A subscription the gate gave no answer about, or whose item asks, waits, so the next sync asks again though the key
  // didn't move
  private unsettled = false

  constructor(parts: BusParts) {
    this.parts = parts
  }

  // Whether the half's subscriptions stay within its cap once these topics are added. A topic it holds counts once
  fits(owner: object, topics: readonly string[], cap: number): boolean {
    const held = this.subscribers.get(owner)?.topics
    let count = held?.size ?? 0
    for (const topic of topics) if (held?.has(topic) !== true) count++
    return count <= cap
  }

  // Adds the half's subscriptions or replaces those it holds. free names the topics no gate holds. With the gate down a
  // new subscription the gate holds stands until the gate allows it while one already live stays live. A standing one
  // the call's own judgement now allows starts with events.dropped. Gives back the topics left standing
  subscribe(holder: Holder, topics: readonly string[], free: ReadonlySet<string>, down: boolean): string[] {
    const subscriber = this.subscriberOf(holder)
    const standing: string[] = []
    const started: string[] = []
    // The router synced the bus before judging the call, so with the gate asked the allow was on this grants snapshot
    const judged = this.paths === 'ask' ? this.view : null
    for (const topic of topics) {
      const held = subscriber.topics.get(topic)
      if (held?.live === true) continue
      if (!free.has(topic) && down) {
        if (held === undefined) this.add(subscriber, topic, { free: false, live: false, resync: false, judged: null })
        standing.push(topic)
      } else if (held === undefined) {
        this.add(subscriber, topic, {
          free: free.has(topic), live: true, resync: this.paths === 'none' && !pathless(topic), judged: free.has(topic) ? null : judged,
        })
      } else {
        held.live = true
        held.judged = judged
        started.push(topic)
      }
    }
    if (started.length > 0) this.resync(subscriber, started)
    return standing
  }

  unsubscribe(owner: object, topics: readonly string[]): void {
    const subscriber = this.subscribers.get(owner)
    if (subscriber === undefined) return
    for (const topic of topics) this.remove(subscriber, topic)
  }

  // A way that ended takes its subscriptions and its credits with it
  drop(owner: object): void {
    const subscriber = this.subscribers.get(owner)
    if (subscriber === undefined) return
    this.subscribers.delete(owner)
    for (const topic of [...subscriber.topics.keys()]) this.remove(subscriber, topic)
  }

  // An event a plugin published on its own topic, or a core module on one of its own as delivery says, to every live
  // subscription of the topic. A path goes only to the subscribers the gate says may list it, or read it when delivery
  // says so, and to none while the gate is down. Path-less events go out whatever the gate
  publish(topic: string, path: string | undefined, delivery: Delivery = { hears: 'list' }): void {
    this.sync()
    for (const subscriber of [...this.byTopic.get(topic) ?? []]) {
      const held = subscriber.topics.get(topic)
      if (held === undefined || !held.live || !subscriber.alive()) continue
      if (path !== undefined) {
        if (this.paths === 'none') {
          held.resync = true
          this.parts.dropped(subscriber.caller, 'gate-down')
          continue
        }
        if (this.paths === 'ask' && !this.may(subscriber.caller, path, delivery.hears)) continue
      }
      this.deliver(subscriber, topic, path, this.fieldsFor(subscriber.caller, delivery))
    }
  }

  // The fields as one subscriber hears them: a field holding a path the gate doesn't let it hear as it hears the
  // event's own path is left out, so a move's end the subscriber can't list stays unnamed to it
  private fieldsFor(caller: Caller, delivery: Delivery): Readonly<Record<string, unknown>> | undefined {
    const { fields, pathFields = [] } = delivery
    if (fields === undefined || this.paths !== 'ask') return fields
    const held = pathFields.filter(name => typeof fields[name] === 'string' && !this.may(caller, fields[name], delivery.hears))
    return held.length === 0 ? fields : Object.fromEntries(Object.entries(fields).filter(([name]) => !held.includes(name)))
  }

  // A core topic, to the windows that hear it and never to a plugin, with fields when it carries them. to narrows it to
  // the windows it is about
  emit(topic: string, fields?: Readonly<Record<string, unknown>>, to: (caller: Caller) => boolean = () => true): void {
    for (const subscriber of [...this.byTopic.get(topic) ?? []]) {
      if (subscriber.caller.kind !== 'window' || subscriber.topics.get(topic)?.live !== true || !subscriber.alive()) continue
      if (to(subscriber.caller)) this.deliver(subscriber, topic, undefined, fields)
    }
  }

  // Whether a holder hears a topic now
  hears(owner: object, topic: string): boolean {
    const subscriber = this.subscribers.get(owner)
    return subscriber?.topics.get(topic)?.live === true && subscriber.alive()
  }

  // A core topic to one holder if it hears it, outside its credits: what it must hear however far behind it is. Answers
  // whether it does
  tell(owner: object, topic: string, message: unknown): boolean {
    if (!this.hears(owner, topic)) return false
    this.push(this.subscribers.get(owner)!, message)
    return true
  }

  // What a core module's topics speak of was replaced as a whole, so every live subscription of them reads again: one
  // events.dropped for each subscriber, past its credits the one it gets once it catches up. Marked before the sync, so
  // a sync that has one to send for the gate sends that one alone. One that waits for the gate is told nothing here: a
  // live one keeps its mark until the gate is up and one held back gets its events.dropped as it starts
  resyncModule(module: string): void {
    const owned = (topic: string) => topic.startsWith(`${module}.`)
    for (const subscriber of this.subscribers.values()) {
      for (const [topic, held] of subscriber.topics) if (held.live && owned(topic)) held.resync = true
    }
    this.sync()
    if (this.paths === 'none') return
    for (const subscriber of [...this.subscribers.values()]) {
      const again: string[] = []
      for (const [topic, held] of subscriber.topics) {
        if (!held.live || !held.resync || !owned(topic)) continue
        held.resync = false
        again.push(topic)
      }
      if (again.length > 0) this.resync(subscriber, again)
    }
  }

  // The subscriber is done with its events up to seq. One past its credits that has caught up gets one events.dropped
  ack(owner: object, seq: number): void {
    const subscriber = this.subscribers.get(owner)
    if (subscriber === undefined) return
    const upTo = Math.min(seq, subscriber.sent)
    if (upTo <= subscriber.acked) return
    subscriber.acked = upTo
    if (subscriber.missed === null || subscriber.acked < subscriber.sent) return
    const missed = [...subscriber.missed]
    subscriber.missed = null
    // Empty once the subscriber gave up every topic it missed events on
    if (missed.length > 0) this.signal(subscriber, 'events.dropped', missed)
  }

  // Runs before anything the gate decides here, so a change the plugins manager didn't report is still seen. While the gate is
  // down every live path subscription is marked, since a path may be held back from it. A gated subscription the gate
  // didn't allow on the current grants snapshot waits too, path-less events included. Only an exact allow counts, so a
  // narrowing made during an outage holds back what it may have taken away. Once the gate is up again, or the grants snapshot
  // moved, the bus asks about every subscription the gate holds. A refused one ends with events.ended. One the gate
  // gave no answer about, or whose item asks at first use, waits and is asked again at every sync until it is allowed
  // or refused, so a Confirm the human declined ends it. Each subscriber with a marked or newly started subscription
  // gets one events.dropped. With the gate off by the human nothing is asked and everything starts
  sync(): void {
    const { key, paths, view } = this.parts.state()
    if (key === this.key && !this.unsettled) return
    const moved = key !== this.key
    this.key = key
    this.paths = paths
    this.view = view
    this.unsettled = false
    for (const subscriber of [...this.subscribers.values()]) {
      const ended: string[] = []
      const again: string[] = []
      const started: string[] = []
      const waiting: string[] = []
      for (const [topic, held] of subscriber.topics) {
        if (paths === 'none') {
          if (held.live && !pathless(topic)) held.resync = true
          if (held.live && !held.free && held.judged !== view) {
            held.live = false
            waiting.push(topic)
          }
          continue
        }
        // A retry with the key unmoved asks only about what waits, since every live one was allowed on this grants snapshot
        if (!moved && held.live) continue
        const answer = held.free || paths === 'all' ? 'allow' : this.parts.recheck(subscriber.caller, topic)
        if (answer === 'refuse') {
          ended.push(topic)
        } else if (answer === 'down' || answer === 'ask') {
          this.unsettled = true
          if (held.live) {
            held.live = false
            waiting.push(topic)
          }
        } else {
          if (!held.free && paths === 'ask') held.judged = view
          if (!held.live) {
            held.live = true
            held.resync = false
            again.push(topic)
            if (!held.free) started.push(topic)
          } else if (held.resync) {
            held.resync = false
            again.push(topic)
          }
        }
      }
      this.end(subscriber, ended)
      if (waiting.length > 0) this.parts.changed(subscriber.caller, 'waiting', waiting)
      if (started.length > 0) this.parts.changed(subscriber.caller, 'started', started)
      if (again.length > 0) this.resync(subscriber, again)
    }
  }

  // Ends every live subscription the gate holds of each subscriber whose caller is named, with events.ended, since the
  // gate couldn't be asked about them again (D-646). A free one and one that stands run on. The next sync asks again
  // about every one that waits, since a sync that threw midway took the new key without reaching them all
  endGated(named: (caller: Caller) => boolean): void {
    this.unsettled = true
    for (const subscriber of [...this.subscribers.values()]) {
      if (!named(subscriber.caller)) continue
      this.end(subscriber, [...subscriber.topics].filter(([, held]) => held.live && !held.free).map(([topic]) => topic))
    }
  }

  private end(subscriber: Subscriber, topics: string[]): void {
    if (topics.length === 0) return
    for (const topic of topics) this.remove(subscriber, topic)
    this.signal(subscriber, 'events.ended', topics)
    this.parts.changed(subscriber.caller, 'ended', topics)
  }

  private may(caller: Caller, path: string, hears: Delivery['hears']): boolean {
    return hears === 'read' ? this.parts.canRead(caller, path) : this.parts.canList(caller, path)
  }

  // Each event takes one of the subscriber's credits. Past them it is dropped and counted, like every event after it
  // until the subscriber catches up
  private deliver(subscriber: Subscriber, topic: string, path: string | undefined, fields?: Readonly<Record<string, unknown>>): void {
    if (subscriber.missed === null && subscriber.sent - subscriber.acked >= this.parts.limit(subscriber.plugin, 'eventCredits')) {
      subscriber.missed = new Set()
    }
    if (subscriber.missed !== null) {
      subscriber.missed.add(topic)
      this.parts.dropped(subscriber.caller, 'credits')
      return
    }
    subscriber.sent++
    this.push(subscriber, { ...fields, v: VERSION, kind: 'event', seq: subscriber.sent, topic, ...(path !== undefined ? { path } : {}) })
  }

  // One events.dropped for these topics, or for a subscriber past its credits the one it gets once it catches up
  private resync(subscriber: Subscriber, topics: string[]): void {
    if (subscriber.missed === null) return this.signal(subscriber, 'events.dropped', topics)
    for (const topic of topics) subscriber.missed.add(topic)
  }

  // A signal takes no credit, so it reaches a subscriber whatever it still holds
  private signal(subscriber: Subscriber, topic: BusSignal, topics: string[]): void {
    this.push(subscriber, { v: VERSION, kind: 'event', topic, topics })
  }

  private push(subscriber: Subscriber, message: unknown): void {
    if (!subscriber.alive()) return
    try {
      subscriber.push(message)
    } catch {
      // This event is lost to this subscriber alone and the publish goes on to the rest
    }
  }

  private subscriberOf(holder: Holder): Subscriber {
    let subscriber = this.subscribers.get(holder.owner)
    if (subscriber === undefined) {
      subscriber = {
        caller: holder.caller, plugin: holder.plugin, push: holder.push, alive: holder.alive,
        topics: new Map(), sent: 0, acked: 0, missed: null,
      }
      this.subscribers.set(holder.owner, subscriber)
    }
    subscriber.push = holder.push
    return subscriber
  }

  private add(subscriber: Subscriber, topic: string, held: Subscription): void {
    subscriber.topics.set(topic, held)
    let holders = this.byTopic.get(topic)
    if (holders === undefined) {
      holders = new Set()
      this.byTopic.set(topic, holders)
    }
    holders.add(subscriber)
  }

  private remove(subscriber: Subscriber, topic: string): void {
    if (!subscriber.topics.delete(topic)) return
    subscriber.missed?.delete(topic)
    const holders = this.byTopic.get(topic)
    holders?.delete(subscriber)
    if (holders?.size === 0) this.byTopic.delete(topic)
  }
}
