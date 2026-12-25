import type { Later } from '../../api/ui-limits.ts'

// The page's ask of main which press it pushed last, made before a frame holding focus with no press seen counts as
// having taken it. Main tests a press and pushes it before the frame it lands in hears it, and answers on the way the
// presses take, so once the answer to an ask made after the move is here the page has heard the press behind the move,
// if there was one. No clock decides it, so a machine that stalls between the two changes nothing

// How often the page looks for an answer still to come, and how many looks it takes for main to count as silent. Looks
// and not a time, since a page held itself runs none meanwhile and the answer waits in line behind it. At the first look
// with no answer the frame loses focus, whatever holds the answer back, and the wait goes on without it
export const ANSWER_LOOK_MS = 50
export const ANSWER_LOOKS = 10

export class PressAsks {
  // Asks main. At most one ask is on its way at a time, however often a frame moves focus
  private readonly ask: (ask: number) => void
  // Told once per wait that every press main pushed before the ask was heard, or that main stayed silent
  private readonly over: () => void
  // Told once per wait, at the first look with no answer yet
  private readonly slow: () => void
  // The frame holding focus now, null for none
  private readonly holder: () => string | null
  private readonly later: Later
  private asks = 0
  // The ask main hasn't answered yet
  private out: number | null = null
  // The number of the last press heard
  private heard = 0
  // The wait going on: the ask made for it, null while an older one is still on its way, the frame holding focus as it
  // was made and main's answer to it
  private wait: { ask: number | null, holder: string | null, pushed: number | null, looks: number, stop: () => void } | null = null

  constructor(ask: (ask: number) => void, over: () => void, slow: () => void, holder: () => string | null, later: Later) {
    this.ask = ask
    this.over = over
    this.slow = slow
    this.holder = holder
    this.later = later
  }

  // A frame holds focus with no press seen. A wait already going on is kept, so frames taking turns never start it again
  start(): void {
    if (this.wait !== null) return
    this.wait = { ask: null, holder: null, pushed: null, looks: 0, stop: () => {} }
    this.send()
    this.look()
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

  // Main's answer. One to an ask made for an earlier wait says nothing of a press behind this one, so main is asked again
  answered(pushed: unknown): void {
    const { ask, n } = (typeof pushed === 'object' && pushed !== null ? pushed : {}) as Record<string, unknown>
    if (typeof ask !== 'number' || ask !== this.out || typeof n !== 'number') return
    this.out = null
    if (this.wait === null) return
    if (this.wait.ask === ask) this.wait.pushed = n
    else this.send()
    this.settle()
  }

  // The number of a press the page heard. An answer naming one not heard yet waits for it
  pressed(n: number): void {
    this.heard = n
    this.settle()
  }

  private send(): void {
    if (this.wait === null || this.out !== null) return
    this.out = this.wait.ask = ++this.asks
    this.wait.holder = this.holder()
    this.wait.pushed = null
    this.ask(this.out)
  }

  private settle(): void {
    const pushed = this.wait?.pushed ?? null
    if (this.wait === null || pushed === null || this.heard < pushed) return
    // Another frame took focus since, whose press main may have pushed after it answered, so main is asked again. The
    // looks go on as they were, so frames taking turns gain no time by it
    const holder = this.holder()
    if (holder !== null && holder !== this.wait.holder) return this.send()
    this.end()
    this.over()
  }

  private look(): void {
    const wait = this.wait
    if (wait === null) return
    wait.stop = this.later(() => {
      if (++wait.looks < ANSWER_LOOKS) {
        this.look()
        if (wait.looks === 1) this.slow()
        return
      }
      // The next wait asks afresh, and a late answer to this ask counts for none
      this.out = null
      this.end()
      this.over()
    }, ANSWER_LOOK_MS)
  }
}
