// The frames the page took focus from while main's answer is still to come. The page can't tell yet whether a press put
// focus there, so focus rests on the note's title until it can: a press main names in one of them gives focus back to it
// and each of the rest took focus on its own once its wait is over. The verdict outlives the frame and wherever the
// human goes meanwhile, so neither closing the view nor another frame's grab spares a frame its record
export class Parked {
  // Each frame with the URL main served it from, null for one with none
  private readonly frames = new Map<string, string | null>()
  // Where focus goes from the title once the wait is over, null once the human moved it themselves
  private to: 'note' | 'title' | null = null

  // Focus was taken from this frame. toTitle says it is meant for the frame the human pressed last, so it stays on the
  // title. A frame that takes focus again meanwhile is parked again and still says so
  add(instance: string, url: string | null, toTitle: boolean): void {
    this.frames.set(instance, url)
    if (toTitle) this.to = 'title'
    else this.to ??= 'note'
  }

  any(): boolean {
    return this.frames.size > 0
  }

  // Whether the human left focus where the page put it
  resting(): boolean {
    return this.to !== null
  }

  // The human moved focus in the page or pressed in it, so focus stays where that left it
  humanMoved(): void {
    this.to = null
  }

  // Judged by itself, or let in. Whether it was parked
  drop(instance: string): boolean {
    const had = this.frames.delete(instance)
    if (!this.any()) this.to = null
    return had
  }

  // The wait of these frames is over: those that were parked, each with its URL, and where focus goes from the title,
  // null while another frame still waits for its press there. With the last, one that took focus again since it was
  // judged goes too, recorded already
  end(due: readonly string[], last: boolean): { taken: [string, string | null][], to: 'note' | 'title' | null } {
    const taken = [...this.frames].filter(([instance]) => due.includes(instance))
    for (const [instance] of taken) this.frames.delete(instance)
    if (!last) return { taken, to: null }
    const to = this.to
    this.frames.clear()
    this.to = null
    return { taken, to }
  }
}
