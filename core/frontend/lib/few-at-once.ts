// Work run a few at once, the rest waiting in the order it came for one under way to end
export class FewAtOnce {
  private readonly most: number
  private running = 0
  private readonly waiting: (() => void)[] = []

  constructor(most: number) {
    this.most = most
  }

  async run(work: () => Promise<void>): Promise<void> {
    if (this.running === this.most) await new Promise<void>(resolve => this.waiting.push(resolve))
    else this.running++
    await work().finally(() => {
      const next = this.waiting.shift()
      if (next === undefined) this.running--
      else next()
    })
  }
}
