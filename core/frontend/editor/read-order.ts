// The reads and saves of the open notes, numbered as they are sent, and the newest each note handled, so one answering
// late is not taken over the text a newer one set: outside reads, reloads and the window's own saves alike
export class ReadOrder {
  private sent = 0
  private readonly newest = new Map<string, number>()
  // The last one sent as each note's newest save landed
  private readonly landings = new Map<string, number>()

  // The number of a read or save about to be sent
  next(): number {
    return ++this.sent
  }

  // Whether the read or save numbered n is the newest the instance handled, marked so when it is
  handled(instance: string, n: number): boolean {
    if (n < (this.newest.get(instance) ?? 0)) return false
    this.newest.set(instance, n)
    return true
  }

  // A save of the window's own landed in the instance
  landed(instance: string): void {
    this.landings.set(instance, this.sent)
  }

  // Whether one landed since the read numbered n was sent, so the read may hold what that save replaced
  crossed(instance: string, n: number): boolean {
    return n <= (this.landings.get(instance) ?? 0)
  }
}
