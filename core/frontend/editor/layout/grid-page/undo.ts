import type { Fitted, Key, Node } from '../grid/index.ts'
import { type Before, pickedIn } from './held.ts'

// The person's last act as one step that can be taken back, and the line that says it, both for a few seconds and longer while
// focus is on Undo. It is kept by the page alone, never stored

// How long the line stays, and the step with it
export const SAID_MS = 5000

// The presses of an arrow key on one divider, which are one step. divider is its dividerKey, began and root the windows and the
// tree they began at
export type Run = { divider: string, began: Fitted, root: Node }
// earlier is what stood as a run began, which a run back where it began gives back
// divider is the one the act moved, by a drag or by a run
type Step = { before: Before, divider: string | null, run: Run | null, earlier: { step: Step | null, said: string } | null }

export class Undo {
  said = ''
  private step: Step | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private readonly redraw: () => void
  // Whether focus is on Undo
  private readonly held: () => boolean

  constructor(redraw: () => void, held: () => boolean) {
    this.redraw = redraw
    this.held = held
  }

  get offered(): boolean {
    return this.step !== null
  }

  // An act taken, from what stood before it. A press that goes on with a run keeps the run's own start
  took(before: Before, said: string, run: Run | null = null, divider: string | null = run?.divider ?? null): void {
    if (run === null || this.step?.run !== run) {
      const { step } = this
      this.step = { before, divider, run, earlier: run === null ? null : { step: step === null ? null : { ...step, earlier: null }, said: this.said } }
    }
    this.say(said)
  }

  // The run a press on this divider goes on with, null when it begins one
  runOf(divider: string): Run | null {
    const run = this.step?.run ?? null
    return run?.divider === divider ? run : null
  }

  // Whether the step moved this divider, by presses or by a drag
  movedBy(divider: string): boolean {
    return this.step?.divider === divider
  }

  // A run back where it began is no step: what stood before it is answered and the step before it stands again
  unrun(): Before | null {
    if (this.step === null) return null
    const { before, earlier } = this.step
    this.step = earlier?.step ?? null
    this.say(earlier?.said ?? '')
    return before
  }

  // A tab picked since is picked in what stood before too, so taking the step back flips none
  picked(view: Key): void {
    if (this.step !== null) this.step = { ...this.step, before: pickedIn(this.step.before, view) }
  }

  // What stood before the last act, which is a step no more
  taken(): Before | null {
    const before = this.step?.before ?? null
    this.step = null
    return before
  }

  // Something was done that is no step, so nothing older can be taken back over it
  drop(): void {
    this.step = null
    if (this.said !== '') this.say('')
  }

  // The step goes and the line stands, as what it says still holds
  forget(): void {
    this.step = null
  }

  // A line about the divider the last act moved, whose step stays on offer
  also(said: string): void {
    this.say(said)
  }

  // A line about no act that can be taken back, or about another one, which offers none
  tell(said: string): void {
    this.step = null
    this.say(said)
  }

  // The line says one thing for a few seconds and then nothing
  private say(said: string): void {
    this.said = said
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
    if (said !== '') this.expire()
  }

  private expire(): void {
    this.timer = setTimeout(() => {
      if (this.step !== null && this.held()) return this.expire()
      this.timer = null
      this.said = ''
      this.step = null
      this.redraw()
    }, SAID_MS)
  }
}
