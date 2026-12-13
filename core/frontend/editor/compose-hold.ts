import type { Later } from '../../api/ui-limits.ts'

// Plugins' edits to a note held while the human composes in it with an input method, so no plugin's change lands inside
// a word the IME is still building. Each waits until the note's view stops composing, in the order it came, and is
// refused at once past MAX_HELD_EDITS of its plugin's held or once held HELD_MS

// How many edits one plugin may have held at once, past which the next is refused
export const MAX_HELD_EDITS = 64
// How long an edit may be held before it is refused
export const HELD_MS = 2000

export type HoldOutcome = 'go' | 'throttled'

type Held = { readonly plugin: string, readonly instance: string, readonly since: number, readonly done: (outcome: HoldOutcome) => void, cancel: () => void }

export class ComposeHold {
  private readonly clock: () => number
  private readonly later: Later
  private readonly held: Held[] = []

  constructor(clock: () => number, later: Later) {
    this.clock = clock
    this.later = later
  }

  // Whether an edit to the instance is held now, so one that comes after it waits behind it even once the composition
  // ended
  holds(instance: string): boolean {
    return this.held.some(one => one.instance === instance)
  }

  // Answers go once the instance's composition ended, throttled at once past the plugin's cap or once held HELD_MS from
  // since, when the edit was first held
  wait(plugin: string, instance: string, since = this.clock()): Promise<HoldOutcome> {
    const left = since + HELD_MS - this.clock()
    if (left <= 0 || this.held.filter(one => one.plugin === plugin).length >= MAX_HELD_EDITS) return Promise.resolve('throttled')
    return new Promise(resolve => {
      const one: Held = { plugin, instance, since, done: resolve, cancel: () => {} }
      this.held.push(one)
      one.cancel = this.later(() => this.settle(one, 'throttled'), left)
    })
  }

  // The instance stopped composing or closed: every edit held for it goes on, in the order it came. One held HELD_MS by
  // the clock is refused, its timer late on a busy page
  release(instance: string): void {
    for (const one of this.held.filter(each => each.instance === instance)) {
      this.settle(one, this.clock() - one.since >= HELD_MS ? 'throttled' : 'go')
    }
  }

  private settle(one: Held, outcome: HoldOutcome): void {
    const at = this.held.indexOf(one)
    if (at === -1) return
    this.held.splice(at, 1)
    one.cancel()
    one.done(outcome)
  }
}

// Outside saves held from replacing a clean note while the human composes in it, as the notes ask. Timing: each held
// HELD_MS, the edits' own hold, is told and dropped, so the human's button on the notice decides and the composition's
// end, the click on that button's included, replaces nothing
export class HeldReplaces {
  private readonly later: Later
  private readonly held = new Map<string, () => void>()
  // Tabs told their replace was dropped with nothing of them unsaved, whose text is no longer the note's on disk
  private readonly keptClean = new Set<string>()

  constructor(later: Later) {
    this.later = later
  }

  toldClean(instance: string): void {
    this.keptClean.add(instance)
  }

  // Whether the instance was told so with nothing answering it since, the human's Keep mine, Reload, typing or an outside
  // save, which each end it
  answered(instance: string): boolean {
    return this.keptClean.delete(instance)
  }

  // The instance's replace held, dropped once it was held HELD_MS and waited called then. One held already keeps its own
  // wait
  hold(instance: string, waited: () => void): void {
    if (this.held.has(instance)) return
    this.held.set(instance, this.later(() => {
      this.held.delete(instance)
      waited()
    }, HELD_MS))
  }

  holds(instance: string): boolean {
    return this.held.has(instance)
  }

  // Let go, its wait with it
  release(instance: string): void {
    this.held.get(instance)?.()
    this.held.delete(instance)
  }
}
