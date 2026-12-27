import { EDIT_MS_PER_SECOND, MARKS_PER_SECOND, READ_CHARS_PER_SECOND } from '../../api/editor.ts'
import { Refusal } from './refusal.ts'

// What one plugin had the drawer do in a second, throttled past a budget so no plugin keeps the editor page busy. A new
// second starts afresh, so what was refused is taken a second later

// The nodes one plugin's draws may have the drawer look at in a second, past which a draw answers throttled
export const NODES_PER_SECOND = 200_000

export class Spent {
  private readonly clock: () => number
  private start: number
  private marks = 0
  private chars = 0
  private nodes = 0
  private editMs = 0

  constructor(clock: () => number) {
    this.clock = clock
    this.start = clock()
  }

  // Charges for marks drawn and text read, throttled past either budget or once the nodes its draws looked at passed theirs
  take(marks: number, chars: number): void {
    this.renew()
    const over = this.marks + marks > MARKS_PER_SECOND || this.chars + chars > READ_CHARS_PER_SECOND
    if (over || this.nodes > NODES_PER_SECOND) throw new Refusal('throttled')
    this.marks += marks
    this.chars += chars
  }

  // A draw is refused before it applies once the second's nodes are spent or its operations could spend the rest: each may
  // walk the whole tree. It is charged for what it looked at after
  mayDraw(nodes: number): void {
    this.take(0, 0)
    if (this.nodes + nodes > NODES_PER_SECOND) throw new Refusal('throttled')
  }

  drew(nodes: number): void {
    this.nodes += nodes
  }

  // Runs an edit, charged after for the time it took, a refused one's too. Only the time of edits counts here, and one that
  // answers the human is never refused for it
  edit<T>(answers: boolean, run: () => T): T {
    this.renew()
    if (!answers && this.editMs >= EDIT_MS_PER_SECOND) throw new Refusal('throttled')
    const began = this.clock()
    try {
      return run()
    } finally {
      this.editMs += this.clock() - began
    }
  }

  private renew(): void {
    const now = this.clock()
    if (now - this.start >= 1000) [this.start, this.marks, this.chars, this.nodes, this.editMs] = [now, 0, 0, 0, 0]
  }
}

// The newest acts of the human's a plugin may still answer. A plugin on a slow machine runs one act behind a held key, and one
// that kept every act of a second could answer them all at once
const MAX_ACTS = 2

// What the human did that one plugin may answer with an edit: a key whose command it was sent and a change to the text. An
// edit answers when it is made for the version the act left, once for each act and within a time, so a plugin gets no more
// of them than the human acts
export class Answers {
  private readonly clock: () => number
  private readonly ms: number
  private acts: { instance: string, version: number, at: number }[] = []

  constructor(clock: () => number, ms: number) {
    this.clock = clock
    this.ms = ms
  }

  acted(instance: string, version: number): void {
    this.acts = this.acts.filter(act => this.clock() - act.at <= this.ms)
    this.acts.push({ instance, version, at: this.clock() })
    if (this.acts.length > MAX_ACTS) this.acts.shift()
  }

  // Whether an edit made for the version answers an act, which it uses up
  take(instance: string, version: number): boolean {
    const at = this.acts.findIndex(act => act.instance === instance && act.version === version && this.clock() - act.at <= this.ms)
    if (at !== -1) this.acts.splice(at, 1)
    return at !== -1
  }
}
