// The worker host page's logic, kept apart from the DOM so it runs in tests. The page hands it real workers and ports
import type { LimitName } from '../../api/limits.ts'
import {
  type Budget, countMessage, messageCap, newBudget, newRate, type Rate, type RelayLimits, relayLimitsOf, spend, weigh,
} from '../../api/rate.ts'

export type WorkerLike = {
  postMessage(message: unknown, transfer: unknown[]): void
  terminate(): void
  addEventListener(type: 'error', listener: (event: { preventDefault(): void }) => void): void
}

export type PortLike = {
  postMessage(message: unknown): void
  close(): void
  onmessage: ((event: { data: unknown, ports: readonly unknown[] }) => void) | null
  onmessageerror: (() => void) | null
  onclose: (() => void) | null
}

// The plugin's limits as the router applies them, sent with its start
export type Limits = RelayLimits

export type Report = { kind: 'cutoff', id: string, incarnation: number, reason: 'malformed' | 'flood' | 'start-failed' }

// How long a worker that raised an error before its first message gets to send one. A script that did load can throw
// from a timer or a microtask of its own before the page's port message reaches it
const FIRST_MESSAGE_WAIT_MS = 250

export type HostOptions = {
  // Runs first in every worker, in the same script as the plugin's bytes
  prelude: string
  spawn(url: string, name: string): WorkerLike
  // To main, through the preload
  report(report: Report): void
  // A new channel, one end for the worker and one the page keeps
  channel(): { port1: PortLike, port2: PortLike }
  now?: () => number
}

// What one way of a worker's messages is counted with
type Counters = { rate: Rate, budget: Budget }

// The worker's way to the editor page's drawer: the page's own end of the worker's channel and the drawer's port, with
// its own counters, so the editor stream never starves the worker's calls
type Drawer = Counters & { own: PortLike, outer: PortLike }

type Running = Counters & {
  id: string
  incarnation: number
  worker: WorkerLike
  own: PortLike
  main: PortLike
  limits: Limits
  cap: number
  drawer: Drawer | null
  // It sent a message, so its script loaded and ran
  up: boolean
  // Running since its first error before that message
  errorWait: ReturnType<typeof setTimeout> | null
}

const key = (id: string, incarnation: number) => `${id}\u0000${incarnation}`

function base64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

function startOf(value: unknown): { id: string, incarnation: number, code: Uint8Array, mark: string, limits: Limits } | null {
  if (typeof value !== 'object' || value === null) return null
  const { id, incarnation, code, mark, limits } = value as Record<string, unknown>
  const checked = relayLimitsOf(limits)
  if (typeof id !== 'string' || !Number.isSafeInteger(incarnation) || (incarnation as number) <= 0) return null
  if (!(code instanceof Uint8Array) || checked === null) return null
  if (typeof mark !== 'string' || !/^[0-9a-f]{32}$/.test(mark)) return null
  return { id, incarnation: incarnation as number, code, mark, limits: checked }
}

// Starts each worker from the bytes main sent, relays its messages to main and ends it when main says. Every message
// from a worker is checked before main has to read it, since main reads a message whole before any check of its own:
// only text within the cap passes, at the router's rate and within the text budget. A worker that sends anything
// else, or floods, is cut off: ended at once, then main is told why. Main's port stays open for the router to close,
// so the reason can't be lost to a close that arrives first
export class WorkerHost {
  private readonly running = new Map<string, Running>()
  private readonly prelude: Uint8Array
  private readonly options: HostOptions
  private readonly now: () => number

  constructor(options: HostOptions) {
    this.options = options
    this.now = options.now ?? (() => performance.now())
    this.prelude = new TextEncoder().encode(`${options.prelude}\n`)
  }

  start(given: unknown, main: PortLike | undefined): void {
    if (main === undefined) return
    const start = startOf(given)
    if (start === null || this.running.has(key(start.id, start.incarnation))) {
      main.close()
      return
    }
    // The start's mark first, by which main's request filter knows this start's script (runtime/worker-scripts.ts)
    const mark = new TextEncoder().encode(`//${start.mark}\n`)
    const script = new Uint8Array(mark.length + this.prelude.length + start.code.length)
    script.set(mark)
    script.set(this.prelude, mark.length)
    script.set(start.code, mark.length + this.prelude.length)
    const { port1: own, port2: theirs } = this.options.channel()
    const worker = this.options.spawn(`data:text/javascript;base64,${base64(script)}`, start.id)
    const limit = (name: LimitName) => start.limits[name as keyof Limits]
    const run: Running = {
      id: start.id, incarnation: start.incarnation, worker, own, main, limits: start.limits, cap: messageCap(limit),
      rate: newRate(), budget: newBudget(), drawer: null, up: false, errorWait: null,
    }
    // A worker that raised an error and then sends nothing is a script that was refused, didn't load or parse or threw at
    // its top level, so its start is over. One that sends a message runs on, and its errors end nothing. The event may
    // hold the plugin's own words, which are never read here
    worker.addEventListener('error', event => {
      event.preventDefault()
      if (run.up || run.errorWait !== null || this.running.get(key(run.id, run.incarnation)) !== run) return
      run.errorWait = setTimeout(() => {
        if (!run.up) this.cut(run, 'start-failed')
      }, FIRST_MESSAGE_WAIT_MS)
    })
    own.onmessage = event => this.fromWorker(run, event.data, event.ports.length)
    own.onmessageerror = () => this.cut(run, 'malformed')
    // The worker's end closes when the worker closed itself or died. Main's port closes in turn, which the router reads
    // as the plugin crashed, as it did before the relay
    own.onclose = () => {
      if (this.running.get(key(run.id, run.incarnation)) !== run) return
      this.end(run)
      run.main.close()
    }
    main.onmessage = event => {
      if (this.running.get(key(run.id, run.incarnation)) === run) own.postMessage(event.data)
    }
    this.running.set(key(start.id, start.incarnation), run)
    worker.postMessage({ v: 1, kind: 'port', limits: start.limits }, [theirs])
  }

  // A port to the editor page's drawer for a running worker, from main, one per editor page load. The worker gets its end
  // of a new channel and its text is held to the same rules as its calls, counted on their own. A new port replaces the
  // last, whose page is gone. One for a worker not running is closed
  drawer(id: unknown, incarnation: unknown, outer: PortLike | undefined): void {
    if (outer === undefined) return
    const run = typeof id === 'string' && typeof incarnation === 'number' ? this.running.get(key(id, incarnation)) : undefined
    if (run === undefined) return outer.close()
    this.endDrawer(run)
    const { port1: own, port2: theirs } = this.options.channel()
    const drawer: Drawer = { own, outer, rate: newRate(), budget: newBudget() }
    run.drawer = drawer
    own.onmessage = event => this.toDrawer(run, drawer, event.data, event.ports.length)
    own.onmessageerror = () => this.cut(run, 'malformed')
    outer.onmessage = event => {
      if (run.drawer === drawer && this.running.get(key(run.id, run.incarnation)) === run) own.postMessage(event.data)
    }
    // The editor page went away: its port is done, the worker runs on
    outer.onclose = () => {
      if (run.drawer === drawer) this.endDrawer(run)
    }
    run.worker.postMessage({ v: 1, kind: 'drawer' }, [theirs])
  }

  // The human set one of the plugin's limits, which the relay applies from the next message on
  relimit(id: unknown, incarnation: unknown, given: unknown): void {
    if (typeof id !== 'string' || typeof incarnation !== 'number') return
    const run = this.running.get(key(id, incarnation))
    const limits = relayLimitsOf(given)
    if (run === undefined || limits === null) return
    run.limits = limits
    run.cap = messageCap(name => limits[name as keyof Limits])
    // The worker's SDK paces and caps the same way, so a lowering never gets a correct plugin cut off. The page's own
    // message is the only one on that port that isn't text
    run.own.postMessage({ v: 1, kind: 'limits', limits })
  }

  terminate(id: unknown, incarnation: unknown): void {
    if (typeof id !== 'string' || typeof incarnation !== 'number') return
    const run = this.running.get(key(id, incarnation))
    if (run === undefined) return
    this.end(run)
  }

  private fromWorker(run: Running, data: unknown, ports: number): void {
    if (this.running.get(key(run.id, run.incarnation)) !== run) return
    if (this.admit(run, run, data, ports)) run.main.postMessage(data)
  }

  // The same checks as a message to main, on the drawer's own counters
  private toDrawer(run: Running, drawer: Drawer, data: unknown, ports: number): void {
    if (this.running.get(key(run.id, run.incarnation)) !== run || run.drawer !== drawer) return
    if (this.admit(run, drawer, data, ports)) drawer.outer.postMessage(data)
  }

  // Whether a worker's message goes on, counted on the way it came by. One that isn't text within the cap, or that
  // floods, cuts the worker off here. One over the rate or past the byte budget is only dropped
  private admit(run: Running, way: Counters, data: unknown, ports: number): boolean {
    run.up = true
    if (typeof data !== 'string' || ports > 0) return this.cut(run, 'malformed')
    const weighed = weigh(data, run.cap)
    if (!weighed.ok) return this.cut(run, 'malformed')
    const now = this.now()
    const verdict = countMessage(way.rate, now, name => run.limits[name as keyof Limits])
    if (verdict === 'flood') return this.cut(run, 'flood')
    return verdict === 'pass' && spend(way.budget, now, weighed.weight, run.limits.bytesPerSecond, run.cap)
  }

  private endDrawer(run: Running): void {
    const drawer = run.drawer
    if (drawer === null) return
    run.drawer = null
    drawer.own.onmessage = null
    drawer.own.onmessageerror = null
    drawer.outer.onmessage = null
    drawer.outer.onclose = null
    drawer.own.close()
    drawer.outer.close()
  }

  // Ends the worker, then tells main why. False, since a message it ends the worker for never goes on
  private cut(run: Running, reason: Report['reason']): false {
    if (this.running.get(key(run.id, run.incarnation)) !== run) return false
    this.end(run)
    this.options.report({ kind: 'cutoff', id: run.id, incarnation: run.incarnation, reason })
    return false
  }

  private end(run: Running): void {
    this.running.delete(key(run.id, run.incarnation))
    if (run.errorWait !== null) clearTimeout(run.errorWait)
    this.endDrawer(run)
    run.worker.terminate()
    run.own.onmessage = null
    run.own.onmessageerror = null
    run.own.onclose = null
    run.own.close()
  }
}
