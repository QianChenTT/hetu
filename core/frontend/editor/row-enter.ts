import type { Enter } from '../../api/ui.ts'

// Enter in an input whose plugin named the row it stands for (D-930): which note it opens, with no DOM, so the SDK's
// fake drawer decides by the same code. Only a plain Enter of the human's own, not a held key's repeat and not one an
// input method takes, opens a row. The note is taken as the key goes down, so a row drawn anew after it changes
// nothing. With rows older than the text it is taken from the draw that catches up within ENTER_WAIT_MS, unless the
// human did anything since

export const ENTER_WAIT_MS = 500

export type EnterKey = Pick<KeyboardEvent, 'key' | 'isTrusted' | 'repeat' | 'isComposing' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>
// An input as it is now: its text, what its plugin named for Enter, the note a node of its tree carries and how many
// times the human has acted, that Enter counted
export type EnterInput = { text: string, enter: Enter | undefined, note(node: string): string | null, acts: number }

export class RowEnter {
  // The Enter waiting for its rows
  private waiting: { input: string, text: string, acts: number, until: number } | null = null
  private readonly clock: () => number

  constructor(clock: () => number) {
    this.clock = clock
  }

  // A key went down in the input of that id: the note to open now, null for none or not yet
  pressed(input: string, key: EnterKey, at: EnterInput): string | null {
    if (key.key !== 'Enter' || !key.isTrusted || key.repeat || key.isComposing) return null
    if (key.ctrlKey || key.metaKey || key.altKey || key.shiftKey) return null
    this.waiting = null
    if (at.enter === undefined) return null
    if (at.enter.typed === at.text) return at.note(at.enter.node)
    this.waiting = { input, text: at.text, acts: at.acts, until: this.clock() + ENTER_WAIT_MS }
    return null
  }

  // The tree was drawn: the note the waiting Enter opens now, with how many times the human had acted at that Enter.
  // now answers an input as it is after the draw, null once the tree draws none of that id
  drawn(now: (input: string) => EnterInput | null): { note: string, acts: number } | null {
    const { waiting } = this
    if (waiting === null) return null
    const at = now(waiting.input)
    if (at === null || at.text !== waiting.text || at.acts !== waiting.acts || this.clock() > waiting.until) {
      this.waiting = null
      return null
    }
    if (at.enter?.typed !== waiting.text) return null
    this.waiting = null
    const note = at.note(at.enter.node)
    return note === null ? null : { note, acts: waiting.acts }
  }
}
