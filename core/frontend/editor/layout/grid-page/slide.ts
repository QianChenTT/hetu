import type { Divider, Fitted, Key } from '../grid/index.ts'
import { alike, between, type Drawer, drawersOf, eased, FOLD_MS, OPEN_MS, opens, same } from './motion.ts'

// The timed motion's state: a layout moving from what was drawn when an act began to what the act gives, on the page's clock.
// It runs only while no pointer drives the windows, and a new act or a grab takes it from where it stands

// step draws one frame and lays everything over it at once, so no frame of a plugin's trails its window
export type Clock = { now(): number, frame(run: () => void): void, step(draw: () => void): void, reduced(): boolean }

// What draws a frame after another for as long as something moves
export class Ticker {
  private ticking = false
  private readonly clock: Clock
  private readonly redraw: () => void
  private readonly running: () => boolean

  constructor(clock: Clock, redraw: () => void, running: () => boolean) {
    this.clock = clock
    this.redraw = redraw
    this.running = running
  }

  start(): void {
    if (this.ticking) return
    this.ticking = true
    this.clock.frame(this.tick)
  }

  private readonly tick = (): void => {
    if (this.running()) this.clock.step(this.redraw)
    this.ticking = this.running()
    if (this.ticking) this.clock.frame(this.tick)
  }
}

export type Frame = { fitted: Fitted, drawers: ReadonlyMap<Key, Drawer> }

// The layout a pointer holds under some window's least: where its drag began and those windows
export type Pulling = { from: Fitted, pulled: ReadonlySet<Key> } | null

export class Slide {
  private motion: { from: Fitted, began: number, ms: number, centred: boolean } | null = null

  private readonly clock: Clock | undefined
  private readonly ticker: Ticker | null

  constructor(clock: Clock | undefined, redraw: () => void) {
    this.clock = clock
    this.ticker = clock === undefined ? null : new Ticker(clock, redraw, () => this.running)
  }

  get running(): boolean {
    return this.motion !== null
  }

  // Whether the note's column is centred through this motion, as it is through the drag it ends
  get centred(): boolean {
    return this.motion?.centred === true
  }

  // The layout moves from what is drawn now to whatever comes next, unless the person wants no motion
  start(shown: Fitted, centred = false): void {
    const clock = this.clock
    if (clock === undefined || clock.reduced()) return
    this.motion = { from: shown, began: clock.now(), ms: 0, centred }
    this.ticker?.start()
  }

  stop(): void {
    this.motion = null
  }

  // What is drawn now: the fit, or part way to it while a motion runs, and the drawers of the windows closing or opening. A
  // layout with other windows than the motion began with, as once a plugin closed a view, is drawn at once
  draw(target: Fitted, held: Pulling, last: ReadonlyMap<Key, Drawer>): Frame {
    const motion = this.motion
    if (motion !== null) {
      if (motion.ms === 0) motion.ms = opens(motion.from, target) ? OPEN_MS : FOLD_MS
      const t = (this.clock!.now() - motion.began) / motion.ms
      if (t >= 1 || !alike(motion.from, target) || same(motion.from, target)) this.motion = null
      else {
        const fitted = between(motion.from, target, eased(t))
        return { fitted, drawers: drawersOf({ shown: fitted, from: motion.from, to: target, pulled: new Set(), last }) }
      }
    }
    if (held === null) return { fitted: target, drawers: new Map() }
    return { fitted: target, drawers: drawersOf({ shown: target, from: held.from, to: null, pulled: held.pulled, last }) }
  }
}

// How far a divider stands from where it is in another layout, along its own way
export function offsetOf(divider: Divider, shown: Fitted, other: Fitted): number {
  const at = (fitted: Fitted) => fitted.dividers.find(each => each.index === divider.index && each.path.join() === divider.path.join())?.box
  const [a, b] = [at(shown), at(other)]
  return a === undefined || b === undefined ? 0 : divider.axis === 'row' ? a.x - b.x : a.y - b.y
}
