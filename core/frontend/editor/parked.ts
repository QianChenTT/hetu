// The frames the page took focus from while main's answer is still to come. The page can't tell yet whether a press put
// focus there, so focus rests on the note's title until it can: a press main names in one of them gives focus back to it
// and each of the rest took focus on its own once its wait is over. The verdict outlives the frame and wherever the human goes
// meanwhile, so neither closing the view nor another frame's grab spares a frame its record
export class Parked {
  // Each frame with the URL main served it from, null for one with none
  private readonly frames = new Map<string, string | null>()
  // The frames told as taking focus on their own while others still wait, each once until the last of them is judged
  private readonly told = new Set<string>()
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

  // Whether it was told already with others still waiting, so it waits for nothing if it takes focus again
  wasTold(instance: string): boolean {
    return this.told.has(instance)
  }

  // Judged by itself, or let in. Whether it was parked
  drop(instance: string): boolean {
    const had = this.frames.delete(instance)
    this.told.delete(instance)
    if (!this.any()) this.clear()
    return had
  }

  // The wait of these frames is over: the URLs of those that took focus on their own, and where focus goes from the
  // title, null while another frame still waits for its press there
  end(due: readonly string[], last: boolean): { urls: string[], to: 'note' | 'title' | null } {
    const urls = due.flatMap(instance => this.told.has(instance) ? [] : this.frames.get(instance) ?? [])
    for (const instance of due) {
      if (this.frames.delete(instance)) this.told.add(instance)
    }
    const to = last ? this.to : null
    if (last) this.clear()
    return { urls, to }
  }

  private clear(): void {
    this.frames.clear()
    this.told.clear()
    this.to = null
  }
}
