// The frames the page took focus from while main's answer is still to come. The page can't tell yet whether a press put
// focus there, so focus rests on the note's title until it can: a press main names in one of them gives focus back to it
// and the rest took focus on their own once the wait is over. The verdict outlives the frame and wherever the human goes
// meanwhile, so neither closing the view nor another frame's grab spares a frame its record
export class Parked {
  // Each frame with the URL main served it from, null for one with none
  private readonly frames = new Map<string, string | null>()
  // Where focus goes from the title once the wait is over, null once the human moved it themselves
  private to: 'note' | 'title' | null = null

  // Focus was taken from this frame. late says it came late on the last press in it, so it stays on the title. A frame
  // that takes focus again meanwhile is parked again and still says so
  add(instance: string, url: string | null, late: boolean): void {
    this.frames.set(instance, url)
    if (late) this.to = 'title'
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

  // The wait is over: the URLs of the frames that took focus on their own and where focus goes from the title
  end(): { urls: string[], to: 'note' | 'title' | null } {
    const over = { urls: [...this.frames.values()].filter(url => url !== null), to: this.to }
    this.frames.clear()
    this.to = null
    return over
  }
}
