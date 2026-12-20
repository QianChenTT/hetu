// The reads and saves of the open notes, numbered as they are sent, and the newest each note handled, so one answering
// late is not taken over the text a newer one set: outside reads, reloads and the window's own saves alike
export class ReadOrder {
  private sent = 0
  private readonly newest = new Map<string, number>()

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
}
