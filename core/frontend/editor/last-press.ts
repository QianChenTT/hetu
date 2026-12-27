// The human's last press while it is the last thing they did and it landed in a frame, by main's word of it. What they
// type next is meant for that frame, so focus another frame takes by itself goes to the note's title, where no key
// changes a note, and never to the note or into a frame. The page hears nothing as one frame takes focus from another,
// so with focus not seen in the frame pressed it can't tell what held it, and the title is where focus goes then too
export class LastPress {
  // How many times the human acted so far
  private readonly acts: () => number
  // The keys main dropped on their way to a frame. Each came after focus did and was meant for the frame pressed, so it
  // is nothing done since the press
  private keysDropped = 0
  // done is what the human had done by the press, null once focus is on the title for it, where keys typed for the frame
  // are lost and count for nothing. reached says the page saw focus in the frame, let in, and in no other frame since
  private press: { instance: string, done: number | null, reached: boolean } | null = null

  constructor(acts: () => number) {
    this.acts = acts
  }

  // Main's word of a press in this frame, or anywhere else with null. onTitle says focus is on the title already
  pressed(instance: string | null, onTitle: boolean): void {
    this.press = instance === null ? null : { instance, done: onTitle ? null : this.done(), reached: false }
  }

  keyDropped(): void {
    this.keysDropped++
  }

  // This frame holds focus, let in. Any but the one pressed was let in by the core's own move since
  letIn(instance: string): void {
    if (this.press?.instance !== instance) {
      this.press = null
      return
    }
    this.press.reached = true
    this.press.done ??= this.done()
  }

  // This frame holds focus with no press seen: whether focus goes to the title. The frame pressed counts only while its
  // press brought it no focus or another frame took that, since one that let go of focus takes it back on its own
  takenBy(instance: string): boolean {
    const { press } = this
    if (press === null || (press.done !== null && press.done !== this.done())) return false
    if (press.instance !== instance) press.reached = false
    return !press.reached
  }

  // The frame went off the screen with nothing done by the human and can hold no focus. What the page rests focus on then does
  // not end the press, and focus the frame takes is no more its own than another's
  waits(instance: string): void {
    if (this.press?.instance === instance) this.press.reached = false
  }

  // Focus went to the title for the press
  onTitle(): void {
    if (this.press !== null) this.press.done = null
  }

  // Focus is on an element of the page's own. Moved there by the page before it saw focus in the frame pressed, focus may
  // have reached that frame since, so the press still counts
  inPage(by: 'rest' | 'back' | 'human' | null): void {
    if (this.press === null) return
    if (by === 'human' || this.press.reached || (by === 'rest' && this.press.done === null)) this.press = null
  }

  // The human pressed in the page itself, which main's push says only later
  end(): void {
    this.press = null
  }

  private done(): number {
    return this.acts() - this.keysDropped
  }
}
