import type { EditorSelection, Text } from '@codemirror/state'
import { IterMode, type SyntaxNodeRef, type Tree } from '@lezer/common'
import type { Mark } from '../../api/editor.ts'
import { frontmatterEnd, linkTarget } from './markdown.ts'

// A GFM table as the parse of the note finds it, for the drawer and the SDK's fake alike. A plugin says only where, and
// every cell drawn is the note's text

// Past any a table is shown as its Markdown: cells, the header's with them, characters and styled runs, which cost the
// most to draw
export const MAX_TABLE_CELLS = 5000
export const MAX_TABLE_CHARS = 128 * 1024
const MAX_TABLE_RUNS = 6000

// drawFrom is where it is drawn from: its first line's start, or its own after a list marker. quoted says a quote's marker
// is drawn over with it. tree and text are the table's own, their places counted from its from
export type Table = { from: number, to: number, drawFrom: number, quoted: boolean, aligns: ('' | 'left' | 'center' | 'right')[], tree: Tree, text: Text }

const styles = ['strong', 'em', 'code', 'link'] as const
export type Run = { text: string, styles: readonly (typeof styles)[number][] }
// from is where its text starts in the table, or would in an empty one
export type Cell = { from: number, runs: Run[] }

// The table the range is exactly, as the parse finds it. Null for any other range, one in frontmatter and one past a cap
function tableAt(tree: Tree, doc: Text, from: number, to: number): Table | null {
  if (from <= frontmatterEnd(doc)) return null
  let node: ReturnType<Tree['resolveInner']> | null = tree.resolveInner(from, 1)
  while (node !== null && node.name !== 'Table') node = node.parent
  if (node === null || node.tree === null || node.from !== from || node.to !== to || to - from > MAX_TABLE_CHARS) return null
  const line = doc.lineAt(from)
  const aligns = (doc.line(line.number + 1).text.match(/:?-+:?/g) ?? []).map(dashes => {
    if (dashes.endsWith(':')) return dashes.startsWith(':') ? 'center' : 'right'
    return dashes.startsWith(':') ? 'left' : ''
  })
  if (aligns.length * (doc.lineAt(to).number - line.number) > MAX_TABLE_CELLS) return null
  const before = line.text.slice(0, from - line.from)
  const whole = /^[\s>]*$/.test(before)
  const table: Table = { from, to, drawFrom: whole ? line.from : from, quoted: whole && before.includes('>'), aligns, tree: node.tree, text: doc.slice(from, to) }
  return styledRuns(table) > MAX_TABLE_RUNS ? null : table
}

// How many styled runs a table draws, kept while its tree is
const counts = new WeakMap<Tree, number>()
function styledRuns(table: Table): number {
  const count = counts.get(table.tree) ?? rowsOf(table).flat().reduce((sum, cell) => sum + cell.runs.filter(run => run.styles.length > 0).length, 0)
  counts.set(table.tree, count)
  return count
}

// The tables marks draw in the order of the text, once each however many mark one. One whose edge another mark hides text
// or puts a widget over, or that such a mark holds with more, is left out
export function tablesOf(marks: readonly Mark[], doc: Text, tree: Tree): Table[] {
  const at = new Map<string, Table | null>()
  for (const mark of marks) {
    if (mark.kind !== 'table') continue
    const key = `${mark.from} ${mark.to}`
    if (!at.has(key)) at.set(key, tableAt(tree, doc, mark.from, mark.to))
  }
  const tables = [...at.values()].filter(table => table !== null).sort((a, b) => a.from - b.from)
  if (tables.length === 0) return tables
  const over = marks.filter(mark => mark.kind === 'hide' || mark.kind === 'widget').sort((a, b) => a.from - b.from)
  let next = 0
  let reach = -1
  // The furthest end of those starting before pos, asked for places in order
  const reachBefore = (pos: number) => {
    for (; next < over.length && over[next].from < pos; next++) reach = Math.max(reach, over[next].to)
    return reach
  }
  return tables.filter(({ drawFrom, to }) => reachBefore(drawFrom) <= drawFrom && reachBefore(to) <= to)
}

// Whether the caret shows the table's Markdown: a cursor in it or at its edges, or a selection with an end strictly inside.
// Any does in a note that is the table alone, where no line would hold the selection
export function showsMarkdown({ drawFrom, to }: Table, selection: EditorSelection, length: number): boolean {
  if (drawFrom === 0 && to === length) return true
  return selection.ranges.some(({ anchor, head, empty }) => (empty ? head >= drawFrom && head <= to : [anchor, head].some(end => end > drawFrom && end < to)))
}

// The table over the place, its edges included. tables are in the order of the text
export function tableOver(tables: readonly Table[], pos: number): Table | undefined {
  let low = 0
  let high = tables.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (tables[middle].drawFrom <= pos) low = middle + 1
    else high = middle
  }
  return low > 0 && pos <= tables[low - 1].to ? tables[low - 1] : undefined
}

// Whether a drawn table covers the mark whole, which is not drawn then. A style of text draws nothing in one anyway
export function covered(tables: readonly Table[], mark: Mark): boolean {
  if (tables.length === 0 || (mark.kind !== 'hide' && mark.kind !== 'widget' && mark.kind !== 'line')) return false
  const over = tableOver(tables, mark.from)
  return over !== undefined && (mark.kind === 'line' || mark.to <= over.to)
}

// The rows drawn, the header first, each of the header's columns: a short one filled, a long one cut
export function rowsOf({ tree, text, aligns }: Table): Cell[][] {
  const rows: Cell[][] = []
  const reader = runReader(text)
  let row: Cell[] = []
  // The cell since the row's last pipe, null before its first pipe or text
  let cell: Cell | null = null
  const close = (open: Cell | null) => {
    if (open !== null && row.length < aligns.length) row.push(open)
  }
  tree.iterate({
    mode: IterMode.IgnoreMounts | IterMode.IgnoreOverlays,
    enter: node => {
      if (node.name === 'TableHeader' || node.name === 'TableRow') {
        rows.push(row = [])
        cell = null
      } else if (node.name === 'TableCell') {
        cell = { from: node.from, runs: [] }
        reader.start(cell)
        return row.length < aligns.length
      } else if (node.name === 'TableDelimiter') {
        close(cell)
        cell = { from: node.to + Number(text.sliceString(node.to, node.to + 1) === ' '), runs: [] }
      } else return reader.enter(node)
    },
    leave: node => {
      if (node.name === 'TableCell') reader.end(node.to)
      else if (node.name === 'TableHeader' || node.name === 'TableRow') {
        if (cell !== null && cell.runs.length > 0) close(cell)
        while (row.length < aligns.length) close({ from: node.to, runs: [] })
      } else reader.leave(node)
    },
  })
  return rows
}

const sets = Array.from({ length: 1 << styles.length }, (_, set) => styles.filter((_style, bit) => (set >> bit & 1) === 1))
const styled = new Map([['StrongEmphasis', 0], ['Emphasis', 1], ['InlineCode', 2], ['Autolink', 3], ['URL', 3]])
const styleOf = (node: SyntaxNodeRef) => (node.name === 'Link' && linkTarget(node.node) !== null ? 3 : styled.get(node.name))

// Reads a cell's text into runs as its nodes go by, flat however deep its markers nest. The markers of bold, italic, code
// and links are left out, a link's target with them, and the backslash of an escape. Everything else is the text as it is
function runReader(text: Text) {
  let runs: Run[] = []
  let at = 0
  const depth = styles.map(() => 0)
  const put = (end: number) => {
    if (end <= at) return
    const set = sets[depth.reduce((bits, open, bit) => bits | Number(open > 0) << bit, 0)]
    // A pipe is escaped where the parse has no node for it too, in code and HTML
    const words = text.sliceString(at, end).replaceAll('\\|', '|')
    const last = runs.at(-1)
    if (last?.styles === set) last.text += words
    else runs.push({ text: words, styles: set })
    at = end
  }
  const skip = (from: number, to: number) => {
    put(from)
    at = Math.max(at, to)
  }
  return {
    start(cell: Cell) {
      runs = cell.runs
      at = cell.from
    },
    end: put,
    // False for a node whose text is drawn as it is
    enter(node: SyntaxNodeRef): boolean {
      if (node.name === 'Image') return false
      if (node.name === 'Escape') skip(node.from, node.from + 1)
      if (node.name === 'EmphasisMark' || node.name === 'CodeMark') skip(node.from, node.to)
      const parent = node.name === 'LinkMark' ? node.node.parent : null
      const target = parent?.name === 'Link' ? linkTarget(parent) : null
      if (parent !== null && (target !== null || parent.name === 'Autolink')) skip(node.from, target === node.to ? parent.to : node.to)
      const style = styleOf(node)
      if (style !== undefined) {
        put(node.from)
        depth[style]++
      }
      return true
    },
    leave(node: SyntaxNodeRef) {
      const style = styleOf(node)
      if (style === undefined) return
      put(node.to)
      depth[style]--
    },
  }
}
