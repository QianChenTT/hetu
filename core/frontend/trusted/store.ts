// What the page draws from: the same object until something changed, with who is told of each change
export class Store<T> {
  private held: T
  private readonly listeners = new Set<() => void>()

  constructor(first: T) {
    this.held = first
  }

  // Answers how to leave
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  snapshot = (): T => this.held

  protected change(next: T): void {
    this.held = next
    for (const listener of this.listeners) listener()
  }
}

// Raised once and never lowered
export class Flag extends Store<boolean> {
  constructor() {
    super(false)
  }

  raise(): void {
    if (!this.snapshot()) this.change(true)
  }
}
