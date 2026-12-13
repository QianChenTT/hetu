// Plugins' edits to a note held while the human composes in it with an input method, so no plugin's change lands inside
// a word the IME is still building. Each waits until the note's view stops composing, in the order it came, and is
// refused at once past MAX_HELD_EDITS of its plugin's held or once held HELD_MS

// How many edits one plugin may have held at once, past which the next is refused
export const MAX_HELD_EDITS = 64
// How long an edit may be held before it is refused
export const HELD_MS = 2000

export type HoldOutcome = 'go' | 'throttled'

type Held = { readonly plugin: string, readonly instance: string, readonly done: (outcome: HoldOutcome) => void, timer?: ReturnType<typeof setTimeout> }

export class ComposeHold {
  private readonly held: Held[] = []

  // Whether an edit to the instance is held now, so one that comes after it waits behind it even once the composition
  // ended
  holds(instance: string): boolean {
    return this.held.some(one => one.instance === instance)
  }

  // Answers go once the instance's composition ended, throttled at once past the plugin's cap or once held HELD_MS
  wait(plugin: string, instance: string): Promise<HoldOutcome> {
    if (this.held.filter(one => one.plugin === plugin).length >= MAX_HELD_EDITS) return Promise.resolve('throttled')
    return new Promise(resolve => {
      const one: Held = { plugin, instance, done: resolve }
      one.timer = setTimeout(() => this.settle(one, 'throttled'), HELD_MS)
      this.held.push(one)
    })
  }

  // The instance stopped composing or closed: every edit held for it goes on, in the order it came
  release(instance: string): void {
    for (const one of this.held.filter(each => each.instance === instance)) this.settle(one, 'go')
  }

  private settle(one: Held, outcome: HoldOutcome): void {
    const at = this.held.indexOf(one)
    if (at === -1) return
    this.held.splice(at, 1)
    clearTimeout(one.timer)
    one.done(outcome)
  }
}
