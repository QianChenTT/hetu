import { EditorSelection, EditorState, type Line, type SelectionRange } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { near } from './hidden-text.ts'
import type { Sets } from './resting.ts'

// A step to the right or the left as a line is drawn, where it holds text written from right to left. There the next character
// on the right may come before the caret in the text. CodeMirror knows the way from the line's text, but text a plugin hid
// turns it too, as a link's address between two Hebrew words does, and the page is laid out without that. So CodeMirror is
// asked about the line as it is seen

// A sign with no direction of its own. CodeMirror takes those past U+200C, U+FFFC too, for left to right
const SIGN = '\u2000'

// The line's text as it is seen, a widget as one character that goes the way its own text does, and where in the note each of
// its characters ends
type Seen = { text: string, ends: readonly number[] }

function seenOf(sets: Sets, line: Line): Seen {
  let text = ''
  let at = line.from
  const ends: number[] = []
  const show = (to: number) => {
    for (; at < to; at++) {
      text += line.text[at - line.from]
      ends.push(at + 1)
    }
  }
  for (const { from, to, widget, letter } of near(sets, line.from, line.to).filter(piece => piece.from < piece.to).sort((a, b) => a.from - b.from)) {
    show(Math.min(from, line.to))
    if (to <= at) continue
    at = Math.min(to, line.to)
    if (!widget) continue
    text += letter?.length === 1 ? letter : SIGN
    ends.push(at)
  }
  show(line.to)
  return { text, ends }
}

// Whether the line at a place holds text that goes the other way than the page, as CodeMirror sees it. It takes every line of
// more than 4,096 characters for one that doesn't
export const turnsAt = (view: EditorView, pos: number): boolean => view.bidiSpans(view.state.doc.lineAt(pos)).some(({ level }) => level > 0)

// Where a step from a place comes to on its line, with the side and the direction CodeMirror's next step goes by. rest says
// where the caret or the selection's end rests for a place, and one it can't rest at is passed. Null at the line's edge
export function drawnStep(view: EditorView, sets: Sets, range: SelectionRange, right: boolean, rest: (pos: number) => number): SelectionRange | null {
  const line = view.state.doc.lineAt(range.head)
  const { text, ends } = seenOf(sets, line)
  const countTo = (pos: number) => ends.filter(end => end <= pos).length
  // Off the page and on its own, as CodeMirror has a line's order only for a view's own text
  const seen = new EditorView({ state: EditorState.create({ doc: text }) })
  try {
    let from = EditorSelection.cursor(countTo(range.head), range.assoc, range.bidiLevel ?? undefined)
    for (;;) {
      const next = seen.moveByChar(from, right)
      if (next.head === from.head && next.assoc === from.assoc && next.bidiLevel === from.bidiLevel) return null
      const head = rest(next.head === 0 ? line.from : ends[next.head - 1])
      if (head >= line.from && head <= line.to && countTo(head) === next.head) return EditorSelection.cursor(head, next.assoc, next.bidiLevel ?? undefined)
      from = next
    }
  } finally {
    seen.destroy()
  }
}
