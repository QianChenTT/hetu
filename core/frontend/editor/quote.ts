import { isolateHistory } from '@codemirror/commands'
import { ensureSyntaxTree } from '@codemirror/language'
import { type EditorState, type Line, Text, type TransactionSpec } from '@codemirror/state'
import type { Tree } from '@lezer/common'
import { frontmatterEnd, PARSE_MS } from './markdown.ts'

// A line taken out of its quotes, read from hetu's own parse of the note and never from a plugin's marks

type Marker = { from: number, to: number }

// The parse as far as the line after the one given, which says whether a block goes on past it. Null when it takes too
// long
const treeOver = (state: EditorState, line: Line) => ensureSyntaxTree(state, state.doc.line(Math.min(line.number + 1, state.doc.lines)).to, PARSE_MS)

// A line's > with the one space after it
const markerAt = (line: Line, from: number): Marker => ({ from, to: line.text[from + 1 - line.from] === ' ' ? from + 2 : from + 1 })

// The quote markers of a line, the outermost first. Null when the parse is too late to say
export function quoteMarkers(state: EditorState, line: Line): Marker[] | null {
  const tree = treeOver(state, line)
  if (tree === null) return null
  const out: Marker[] = []
  tree.iterate({
    from: line.from,
    to: line.to,
    enter({ name, from }) {
      if (name === 'QuoteMark' && from >= line.from) out.push(markerAt(line, from))
    },
  })
  return out
}

// The >s of a line that may be quote markers by its text alone, for when the parse is late: those with nothing before
// them but spaces, list markers and other >s
const OPENING = /^(?:[ \t>]|(?:[-+*]|\d{1,9}[.)])(?=[ \t]))*/
export function likelyMarkers(line: Line): Marker[] {
  return [...OPENING.exec(line.text)![0].matchAll(/>/g)].map(({ index }) => markerAt(line, line.from + index))
}

// Whether a line is in a quote, one it belongs to with no marker of its own included
function inQuote(tree: Tree, line: Line): boolean {
  let found = false
  tree.iterate({ from: line.from, to: line.to, enter: ({ name }) => { found ||= name === 'Blockquote' } })
  return found
}

// Whether a line is one of several of a block that can't lose it and stay what it is, such as a code block or a table. A
// paragraph can
function inLargerBlock(tree: Tree, line: Line): boolean {
  let found = false
  tree.iterate({
    from: line.from,
    to: line.to,
    enter({ type, name, from, to }) {
      found ||= type.is('LeafBlock') && name !== 'Paragraph' && name !== 'Task' && (from < line.from || to > line.to)
    },
  })
  return found
}

// The line without its quote markers, out of every quote by the parse of the text after. A paragraph's line goes on in the
// quote above with no marker, so an empty line goes in between where that is so. Null where neither takes it out, where the
// line is or would be one of several of a larger block and where the parse is late. The lines below keep their text, but
// one of them may read as something else then, such as text that starts a list, and a line right under a list joins it
export function leaveQuote(state: EditorState, line: Line, markers: readonly Marker[]): TransactionSpec | null {
  const tree = treeOver(state, line)
  if (tree === null || line.from <= frontmatterEnd(state.doc) || inLargerBlock(tree, line)) return null
  for (const above of [[], [{ from: line.from, insert: Text.of(['', '']) }]]) {
    const changes = state.changes([...above, ...markers])
    const head = changes.mapPos(state.selection.main.head, 1)
    const spec: TransactionSpec = { changes, selection: { anchor: head }, annotations: isolateHistory.of('full'), scrollIntoView: true, userEvent: 'delete.backward' }
    const next = state.update(spec).state
    const left = next.doc.lineAt(head)
    const after = treeOver(next, left)
    if (after === null) return null
    if (!inQuote(after, left) && !inLargerBlock(after, left)) return spec
  }
  return null
}
