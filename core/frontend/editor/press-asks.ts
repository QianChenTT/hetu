import type { Later } from '../../api/ui-limits.ts'

// The page's ask of main which press it pushed last, made before a frame holding focus with no press seen counts as
// having taken it. Main tests a press and pushes it before the frame it lands in hears it, and answers on the way the
// presses take, so once the answer to an ask made after the move is here the page has heard the press behind the move,
// if there was one. No clock decides it, so a machine that stalls between the two changes nothing

// How often the page looks for an answer still to come, and how many looks after a frame took focus it takes for main to
// count as silent about it. Looks and not a time, since a page held itself runs none meanwhile and the answer waits in
// line behind it. At the first look with no answer the frame loses focus, whatever holds the answer back, and the wait
// goes on without it
export const ANSWER_LOOK_MS = 50
export const ANSWER_LOOKS = 10

export class PressAsks {
  // Asks main. At most one ask is on its way at a time, however often a frame moves focus
  private readonly ask: (ask: number) => void
  // Told the frames no press main pushed can still let in: every press main pushed before an ask made after they took
  // focus was heard, or main stayed silent. last says no other frame waits
  private readonly over: (due: string[], last: boolean) => void
  // Told once per wait, at the first look with no answer yet
  private readonly slow: () => void
  // The frame holding focus now that no press let in, null for none
  private readonly holder: () => string | null
  private readonly later: Later
  private asks = 0
  // The ask main hasn't answered yet
  private out: number | null = null
  // The number of the last press heard
  private heard = 0
  // The wait going on: each frame that took focus with the first ask made since, null while an older one is still on its
  // way, main's answer to it and the look it came at. Each is judged by its own, never by one made before it took focus,
  // so a frame that takes focus often gets no other frame judged before its press is heard. told are the frames recorded
  // while others still wait, kept here so none outlives the wait
  private wait: { frames: Map<string, { ask: number | null, pushed: number | null, from: number }>, told: Set<string>, looks: number, stop: () => void } | null = null

  constructor(ask: (ask: number) => void, over: (due: string[], last: boolean) => void, slow: () => void, holder: () => string | null, later: Later) {
    this.ask = ask
    this.over = over
    this.slow = slow
    this.holder = holder
    this.later = later
  }

  // This frame took focus with no press seen. One already waiting waits no longer for it and one told waits for nothing
  // more in this wait, so frames taking turns gain no time
  start(instance: string): void {
    const going = this.wait
    this.wait ??= { frames: new Map(), told: new Set(), looks: 0, stop: () => {} }
    if (this.wait.frames.has(instance) || this.wait.told.has(instance)) return
    this.wait.frames.set(instance, { ask: null, pushed: null, from: this.wait.looks })
    this.send()
    if (going === null) this.look()
  }

  // Whether the wait going on is past its first look, so no frame may hold focus for the rest of it
  late(): boolean {
    return this.wait !== null && this.wait.looks > 0
  }

  // Focus left every frame, or the frame holding it was let in or judged
  end(): void {
    this.wait?.stop()
    this.wait = null
  }

  // This frame was recorded as taking focus on its own
  told(instance: string): void {
    this.wait?.told.add(instance)
  }

  // This frame was let in, so the next time it takes focus counts afresh
  letIn(instance: string): void {
    this.wait?.told.delete(instance)
    if (this.wait?.frames.has(instance) === true) this.finish([instance], [])
  }

  // Main's answer. One to an ask made for an earlier wait says nothing of a press behind this one
  answered(pushed: unknown): void {
    const { ask, n } = (typeof pushed === 'object' && pushed !== null ? pushed : {}) as Record<string, unknown>
    if (typeof ask !== 'number' || ask !== this.out || typeof n !== 'number') return
    this.out = null
    for (const frame of this.wait?.frames.values() ?? []) if (frame.ask === ask) frame.pushed = n
    this.send()
    this.settle()
  }

  // The number of a press the page heard. An answer naming one not heard yet waits for it
  pressed(n: number): void {
    this.heard = n
    this.settle()
  }

  // Asks for every frame no ask was made for yet, once none is on its way
  private send(): void {
    const unasked = [...this.wait?.frames.values() ?? []].filter(frame => frame.ask === null)
    if (unasked.length === 0 || this.out !== null) return
    this.out = ++this.asks
    for (const frame of unasked) frame.ask = this.out
    this.ask(this.out)
  }

  private settle(): void {
    const due = [...this.wait?.frames ?? []].filter(([, frame]) => frame.pushed !== null && this.heard >= frame.pushed).map(([instance]) => instance)
    if (due.length > 0) this.finish(due, due)
  }

  // These frames wait no longer, of them due took focus on their own. Another frame may have taken focus from one of them
  // with the page hearing nothing. It joins this wait, told in it or not, so no wait ends while a frame no press let in
  // holds focus and the looks go on over frames that take turns
  private finish(done: string[], due: string[]): void {
    if (this.wait === null) return
    for (const instance of done) this.wait.frames.delete(instance)
    const holder = this.holder()
    if (holder !== null && !done.includes(holder)) {
      this.wait.told.delete(holder)
      this.start(holder)
    }
    const last = this.wait.frames.size === 0
    if (last) this.end()
    this.over(due, last)
  }

  private look(): void {
    const wait = this.wait
    if (wait === null) return
    wait.stop = this.later(() => {
      wait.looks++
      const silent = [...wait.frames].filter(([, frame]) => wait.looks - frame.from >= ANSWER_LOOKS)
      // The next ask is made afresh, and a late answer to this one counts for none. A frame with no ask yet was kept from
      // it by one of an earlier wait whose answer never came
      if (silent.some(([, frame]) => frame.ask === this.out || frame.ask === null)) this.out = null
      const due = silent.map(([instance]) => instance)
      if (due.length > 0) this.finish(due, due)
      if (this.wait !== wait) return
      this.look()
      this.send()
      if (wait.looks === 1) this.slow()
    }, ANSWER_LOOK_MS)
  }
}
