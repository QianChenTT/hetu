// The page's word to main on its drawing, with the number of the drawing last said, which a Confirm names, and who hears
// that main counts it anew or refused a press
import type { DelaysLeft, DrawnWord } from '../../api/actions.ts'

type Answer = { ok?: unknown, result?: unknown }

export class WordLink {
  private readonly tell: (word: DrawnWord, then: (reply: Answer) => void) => void
  private readonly anewHeard: (() => void)[] = []
  private said = 0

  // tell sends a word to main as app.drawn and hands on the reply
  constructor(tell: (word: DrawnWord, then: (reply: Answer) => void) => void) {
    this.tell = tell
  }

  // The number of the drawing last said, 0 before the first
  get draw(): number {
    return this.said
  }

  // answered gets what is left, null for a word main refused
  say(word: DrawnWord, answered: (left: DelaysLeft | null) => void): void {
    this.said = word.draw
    this.tell(word, reply => answered(reply.ok === true ? reply.result as DelaysLeft : null))
  }

  onAnew(heard: () => void): void {
    this.anewHeard.push(heard)
  }

  anew(): void {
    for (const heard of this.anewHeard) heard()
  }
}
