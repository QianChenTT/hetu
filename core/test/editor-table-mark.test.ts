import { ensureSyntaxTree } from '@codemirror/language'
import { EditorSelection, EditorState, Text } from '@codemirror/state'
import { keymap } from '@codemirror/view'
import { describe, expect, it } from 'vitest'
import { type Mark, mark, MARKS_PER_SECOND, MAX_MARKS } from '../api/editor.ts'
import { parseDrawerCall } from '../api/ui.ts'
import { Drawer, type Instance, type PortLike } from '../frontend/editor/bridge.ts'
import { hiddenBy, pluginMarks, revealClick, setMarks } from '../frontend/editor/editor.ts'
import { move, remove, removeTo } from '../frontend/editor/hidden-rules.ts'
import { CoreLink } from '../frontend/editor/link.ts'
import { markdownSupport, noteParser } from '../frontend/editor/markdown.ts'
import { MAX_TABLE_CELLS, MAX_TABLE_CHARS, rowsOf, type Table, tablesOf } from '../frontend/editor/table.ts'
import { tableRules } from '../frontend/editor/table-widget.ts'
import { Versions } from '../frontend/editor/versions.ts'
import { fakeCore, settle as turns } from './editor-fakes.ts'

// The table mark: a range alone, drawn as a table only where the drawer's own parse finds a GFM table at exactly that
// range, its cells read from the text

const table = (from: number, to: number): Mark => ({ kind: 'table', from, to })
const GRID = '| a | b |\n|---|---|\n| c | d |'

// Every range of a text as a table mark
function everyRange(text: string): Mark[] {
  const marks: Mark[] = []
  for (let from = 0; from < text.length; from++) for (let to = from + 1; to <= text.length; to++) marks.push(table(from, to))
  return marks
}

// A table mark for each table the parse finds
function marksOf(text: string): Mark[] {
  const marks: Mark[] = []
  noteParser.parse(text).iterate({ enter: node => void (node.name === 'Table' && marks.push(table(node.from, node.to))) })
  return marks
}

const found = (text: string, marks = marksOf(text)): Table[] => tablesOf(marks, Text.of(text.split('\n')), noteParser.parse(text))
const drawnText = (text: string) => found(text).map(each => rowsOf(each).map(row => row.map(cell => cell.runs.map(run => run.text).join(''))))
const only = (text: string) => rowsOf(found(text)[0]!)
// A cell's runs, each with its styles after it
const styled = (cell: string) => only(`| h |\n|---|\n| ${cell} |`)[1]![0]!.runs.map(run => [run.text, ...run.styles].join('/'))

function note(text: string, marks: Mark[], anchor = text.length, head = anchor): EditorState {
  const state = EditorState.create({ doc: text, extensions: [markdownSupport(), pluginMarks] })
  return state.update({ effects: setMarks.of({ owner: 'marks', set: 's', marks }), selection: { anchor, head } }).state
}

function rangesIn(state: EditorState, kind: 'tables' | 'hidden'): { from: number, to: number }[] {
  const out: { from: number, to: number }[] = []
  state.field(pluginMarks).drawn[kind].between(0, state.doc.length, (from, to) => void out.push({ from, to }))
  return out
}
const tables = (state: EditorState) => rangesIn(state, 'tables')
const hidden = (state: EditorState) => rangesIn(state, 'hidden')

describe("a table mark's shape", () => {
  it('takes a range and nothing else', () => {
    expect(mark.safeParse({ kind: 'table', from: 2, to: 8 }).success).toBe(true)
    for (const more of [{ group: 'g' }, { id: 'a' }, { text: 'x' }, { rows: [['a']] }, { style: 'strong' }, { html: '<b>' }, { align: 'left' }]) {
      expect(mark.safeParse({ kind: 'table', from: 2, to: 8, ...more }).success, JSON.stringify(more)).toBe(false)
    }
    for (const [from, to] of [[3, 3], [4, 3], [-1, 3]]) expect(mark.safeParse({ kind: 'table', from, to }).success).toBe(false)
  })

  it('comes in a decorate call the drawer reads', () => {
    const text = JSON.stringify({ v: 1, kind: 'call', id: 1, verb: 'editor.decorate', args: { instance: 'n1', version: 0, set: 's', marks: [table(0, 6)] } })
    expect(parseDrawerCall(text)).toMatchObject({ args: { marks: [{ kind: 'table', from: 0, to: 6 }] } })
  })
})

describe('where a table mark draws', () => {
  it('is a GFM table at exactly the range, no wider, shorter or moved one and not two tables', () => {
    const text = `words\n\n${GRID}\n\nmid\n\n${GRID}\n\nend`
    expect(found(text, everyRange(text)).map(each => text.slice(each.from, each.to))).toEqual([GRID, GRID])
    expect(found(text, [table(7, 999), table(400, 406), table(0, text.length)])).toEqual([])
  })

  it('is one with no outer pipes, indented, in a quote, a list and a list item\'s first line, its line taken whole but for a list marker', () => {
    const texts = ['a | b\n-|-\nc | d', '  a | b\n  -|-\n  c | d', '> | a | b |\n> |---|---|\n> | c | d |', '- x\n\n  | a | b |\n  |---|---|\n  | c | d |', '- | a | b |\n  |---|---|\n  | c | d |']
    for (const text of texts) expect(drawnText(text), text).toEqual([[['a', 'b'], ['c', 'd']]])
    expect(texts.map(text => found(text).map(each => each.drawFrom - text.lastIndexOf('\n', each.from) - 1))).toEqual([[0], [0], [0], [0], [2]])
    expect(texts.map(text => found(text)[0]!.quoted)).toEqual([false, false, true, false, false])
  })

  it('is nothing that only looks like one', () => {
    const texts = [
      '| a | b |', '| a | b |\n| c | d |', '| a | b |\n|---|', '| a |\n|---|---|', '```\n| a |\n|---|\n```', '    | a |\n    |---|', '<div>\n| a |\n|---|\n</div>', '---\n| a |\n|---|\n\nx: 1\n---\n',
      '<!--\n| a |\n|---|\n-->', 'a\n-', '\\| a\n|---|', '# | a |\n|---|',
    ]
    for (const text of texts) expect(found(text, everyRange(text)), JSON.stringify(text)).toEqual([])
  })

  it('is drawn once for marks of two plugins or two sets on one table', () => {
    const made = EditorState.create({ doc: `${GRID}\n\nx`, extensions: [markdownSupport(), pluginMarks] })
    const owners = [['a', 's'], ['a', 't'], ['b', 's']] as const
    const state = made.update({
      effects: owners.map(([owner, set]) => setMarks.of({ owner, set, marks: [table(0, GRID.length), table(0, GRID.length)] })),
      selection: { anchor: GRID.length + 3 },
    }).state
    expect(tables(state)).toEqual([{ from: 0, to: GRID.length }])
  })

  it('is none past the caps and drawn at them', () => {
    const grid = (rows: number, columns: number) => [`|${' h |'.repeat(columns)}`, `|${'---|'.repeat(columns)}`, ...Array.from({ length: rows }, () => `|${' x |'.repeat(columns)}`)].join('\n')
    expect([MAX_TABLE_CELLS, MAX_TABLE_CHARS]).toEqual([5000, 128 * 1024])
    expect(found(grid(499, 10))).toHaveLength(1)
    expect(found(grid(500, 10))).toEqual([])
    expect(found(grid(0, MAX_TABLE_CELLS + 1))).toEqual([])
    const head = '| h |\n|---|\n| '
    expect(found(`${head}${'x'.repeat(MAX_TABLE_CHARS - head.length)}`)).toHaveLength(1)
    expect(found(`${head}${'x'.repeat(MAX_TABLE_CHARS - head.length + 1)}`)).toEqual([])
    // Styled runs, whatever of the four, one marker's nesting making more of them, over more cells than one, whose marks
    // the parse holds to a limit of its own
    const rows = (run: string, runs: number) => `| h |\n|---|\n${`| ${run.repeat(runs / 10)}|\n`.repeat(10)}`
    for (const [run, each] of [['**a** ', 1], ['*a* ', 1], ['`a` ', 1], ['[a](b) ', 1], ['**a *b* c** ', 3]] as const) {
      expect(found(rows(run, 6000 / each)), run).toHaveLength(1)
      expect(found(`${rows(run, 6000 / each)}| *x* |`), run).toEqual([])
    }
    expect(found(`${head}${'~~a~~ [b] '.repeat(7000)}`)).toHaveLength(1)
  })
})

describe("a drawn table's cells", () => {
  it('are the header\'s columns, a short row filled, a long one cut, empty cells empty and a row with no pipe one cell', () => {
    expect(drawnText('| a | b | c |\n|---|---|---|\n| 1 |\n| 1 | 2 | 3 | 4 |\n|  | 2 | |\nbar\n||x|')).toEqual([
      [['a', 'b', 'c'], ['1', '', ''], ['1', '2', '3'], ['', '2', ''], ['bar', '', ''], ['', 'x', '']],
    ])
    expect(drawnText('a | | c\n---|---|---\n | x | y')).toEqual([[['a', '', 'c'], ['x', 'y', '']]])
  })

  it('take their alignment from the delimiter row', () => {
    expect(found('> | a | b | c | d |\n> |---|:--|:-:|--:|').map(each => each.aligns)).toEqual([['', 'left', 'center', 'right']])
    expect(found('a|b\n:-|-:').map(each => each.aligns)).toEqual([['left', 'right']])
  })

  it('show bold, italic, code and links with their markers hidden and nothing else of the Markdown', () => {
    expect(styled('a **b** *c* _d_ `e` [f](g.md "t") h')).toEqual(['a ', 'b/strong', ' ', 'c/em', ' ', 'd/em', ' ', 'e/code', ' ', 'f/link', ' h'])
    expect(styled('***x*** **a *b* [c `d`](u)**')).toEqual(['x/strong/em', ' ', 'a /strong', 'b/strong/em', ' /strong', 'c /strong/link', 'd/strong/code/link'])
    expect(styled('<http://x.y> www.a.com')).toEqual(['http://x.y/link', ' ', 'www.a.com/link'])
    for (const raw of ['~~s~~', '==h==', '[[wiki]]', '[ref]', 'x[^1]', '![alt *e*](i.png)', '<b>x</b>', '<script>alert(1)</script>', '&amp;', '<!-- c -->', '# a', '- [ ] a', 'a  b', 'H~2~O']) {
      expect(styled(raw).join(''), raw).toBe(raw)
    }
  })

  it('show an escaped pipe as a pipe, in code too, and an escaped marker as itself', () => {
    expect(styled('a \\| b')).toEqual(['a | b'])
    expect(styled('`x \\| y`')).toEqual(['x | y/code'])
    expect(styled('**p \\| q** <a b="\\|">').join('')).toBe('p | q/strong <a b="|">')
    expect(styled('\\*a\\* \\\\').join('')).toBe('*a* \\')
  })

  it('know where their text starts in the table, an empty or a filled one where its text would', () => {
    const text = '> | aa |  | c |\n> |---|---|---|\n> | **d** |'
    const [each] = found(text)
    expect(rowsOf(each!).map(row => row.map(cell => each!.from + cell.from))).toEqual([
      [text.indexOf('aa'), text.indexOf('aa') + 5, text.indexOf('c |')], [text.indexOf('**d'), text.length, text.length],
    ])
  })

  it('are read from thousands of nested markers with no error', () => {
    const deep = `${'*_'.repeat(3000)}x${'_*'.repeat(3000)}`
    const [head, row] = only(`| h |\n|---|\n| ${deep} |`)
    expect(head!.map(cell => cell.runs)).toEqual([[{ text: 'h', styles: [] }]])
    expect(Math.max(...row![0]!.runs.map(run => run.styles.length))).toBeLessThanOrEqual(4)
  })
})

describe('a drawn table and the caret', () => {
  const text = `top\n\n${GRID}\n\nend`
  const [from, to] = [5, 5 + GRID.length]
  const at = (anchor: number, head = anchor) => tables(note(text, marksOf(text), anchor, head)).length === 1

  it('is its text while the caret is in it or at its edges and is drawn again once the caret leaves', () => {
    expect([0, 3, 4, from, from + 1, to - 1, to, to + 1, text.length].map(pos => at(pos))).toEqual([true, true, true, false, false, false, false, true, true])
    let state = note(text, marksOf(text))
    expect(tables(state)).toEqual([{ from, to }])
    state = state.update({ selection: { anchor: from + 2 } }).state
    expect(tables(state)).toEqual([])
    state = state.update({ selection: { anchor: 1 } }).state
    expect(tables(state)).toEqual([{ from, to }])
  })

  it('stays drawn in a selection from edge to edge or past it and is its text with an end of one strictly inside', () => {
    for (const [anchor, head] of [[0, text.length], [0, from], [from, to], [to, 0]] as const) expect(at(anchor, head), `${anchor} ${head}`).toBe(true)
    for (const [anchor, head] of [[0, from + 1], [from + 1, 0], [from + 2, text.length], [from, from + 4]] as const) expect(at(anchor, head), `${anchor} ${head}`).toBe(false)
  })

  it('is its text for marks that come while the caret is in it and goes back once the caret leaves, whoever sends what', () => {
    let state = note(text, [], from + 2)
    for (const owner of ['a', 'b']) state = state.update({ effects: setMarks.of({ owner, set: 's', marks: marksOf(text) }) }).state
    expect(tables(state)).toEqual([])
    expect(tables(state.update({ selection: { anchor: 0 } }).state)).toEqual([{ from, to }])
  })

  it('keeps the field as it was on a caret move that changes no table', () => {
    const state = note(text, marksOf(text), 0)
    expect(state.update({ selection: { anchor: 2 } }).state.field(pluginMarks)).toBe(state.field(pluginMarks))
  })

  it('is entered by the arrows one character at a time and loses no more than one to a Backspace or Delete beside it', () => {
    const sets = (state: EditorState) => [state.field(pluginMarks).drawn.hidden]
    const step = (pos: number, forward: boolean) => {
      const state = note(text, marksOf(text), pos)
      return state.update(move(state, sets(state), forward, false)).state
    }
    expect([step(from - 1, true), step(to + 1, false)].map(state => [state.selection.main.head, tables(state).length])).toEqual([[from, 0], [to, 0]])
    const took = (pos: number, forward: boolean) => {
      const state = note(text, marksOf(text), pos)
      return state.update(remove(state, sets(state), forward)!).state.doc.toString()
    }
    expect(took(from - 1, true)).toBe(text.slice(0, from - 1) + text.slice(from))
    expect(took(to + 1, false)).toBe(text.slice(0, to) + text.slice(to + 1))
    expect(took(from, true)).toBe(text.slice(0, from) + text.slice(from + 1))
    expect(took(to, false)).toBe(text.slice(0, to - 1) + text.slice(to))
    for (const reach of ['word', 'line'] as const) {
      const state = note(text, marksOf(text), to + 1)
      expect(state.update(removeTo(state, sets(state), false, reach)!).state.doc.toString(), reach).toBe(text.slice(0, to) + text.slice(to + 1))
    }
    const whole = note(text, marksOf(text), from, to)
    expect(whole.update(remove(whole, sets(whole), false)!).state.doc.toString()).toBe('top\n\n\n\nend')
  })

  it('is its text with one of several cursors in it', () => {
    const made = EditorState.create({ doc: text, extensions: [markdownSupport(), pluginMarks, EditorState.allowMultipleSelections.of(true)] })
    const selection = EditorSelection.create([EditorSelection.cursor(0), EditorSelection.cursor(from + 3)])
    expect(tables(made.update({ effects: setMarks.of({ owner: 'a', set: 's', marks: marksOf(text) }), selection }).state)).toEqual([])
  })
})

describe('the arrows up and down into a drawn table', () => {
  const text = `heading\n${GRID}\n\nend`
  // A press of the key, on the Mac or the PC, with CodeMirror's own step landing at to. What it did and how often it measured
  function press(given: readonly Table[], key: string, at: { head: number, anchor?: number, composing?: boolean, to: number }) {
    const state = EditorState.create({ doc: text, extensions: [tableRules(() => given)], selection: { anchor: at.anchor ?? at.head, head: at.head } })
    const binding = state.facet(keymap).flat().find(each => each.key === key || each.mac === key)
    const done: unknown[] = []
    let measured = 0
    const view = {
      state, composing: at.composing === true, dispatch: (spec: { selection: { anchor: number } }) => void done.push(spec.selection.anchor),
      moveVertically: () => {
        measured++
        return { head: at.to }
      },
    }
    return { taken: binding?.run?.(view as never), done, measured }
  }
  const given = found(text)
  const [first, last] = [8, 8 + GRID.length]

  it('are Ctrl-n and Ctrl-p on the Mac too', () => {
    for (const key of ['ArrowDown', 'Ctrl-n']) expect(press(given, key, { head: 3, to: last + 1 }), key).toEqual({ taken: true, done: [first + 3], measured: 1 })
    for (const key of ['ArrowUp', 'Ctrl-p']) expect(press(given, key, { head: last + 1, to: 3 }), key).toEqual({ taken: true, done: [last - '| c | d |'.length], measured: 1 })
    const bindings = EditorState.create({ extensions: [tableRules(() => given)] }).facet(keymap).flat()
    expect(bindings.map(each => [each.key, each.mac])).toEqual([['ArrowUp', undefined], ['ArrowDown', undefined], [undefined, 'Ctrl-p'], [undefined, 'Ctrl-n']])
  })

  it('never put the caret before a table drawn after a list marker', () => {
    const item = 'x\n\n- | a |\n  |---|\n\nend'
    const [listed] = found(item)
    const state = EditorState.create({ doc: item, extensions: [tableRules(() => [listed!])], selection: { anchor: 3 } })
    const done: unknown[] = []
    const view = { state, composing: false, moveVertically: () => ({ head: item.length }), dispatch: (spec: { selection: { anchor: number } }) => void done.push(spec.selection.anchor) }
    state.facet(keymap).flat().find(each => each.key === 'ArrowDown')!.run!(view as never)
    expect(done).toEqual([5])
  })

  it('measure nothing in a note with no drawn table', () => {
    for (const key of ['ArrowDown', 'ArrowUp', 'Ctrl-n', 'Ctrl-p']) expect(press([], key, { head: 3, to: last + 1 }), key).toEqual({ taken: false, done: [], measured: 0 })
  })

  it('leave a step over no table, a selection and a composition to CodeMirror', () => {
    expect(press(given, 'ArrowDown', { head: 3, to: first - 1 })).toEqual({ taken: false, done: [], measured: 1 })
    expect(press(given, 'ArrowDown', { head: 3, anchor: 0, to: last + 1 })).toEqual({ taken: false, done: [], measured: 0 })
    expect(press(given, 'ArrowUp', { head: last + 1, composing: true, to: 3 })).toEqual({ taken: false, done: [], measured: 0 })
  })
})

describe('a table mark as the text changes', () => {
  const text = `top\n\n${GRID}\n\nend`
  const marked = () => note(text, marksOf(text), 0)
  const widgets = (state: EditorState) => {
    const out: { eq(other: unknown): boolean }[] = []
    state.field(pluginMarks).drawn.tables.between(0, state.doc.length, (_from, _to, value) => void out.push(value.spec.widget as never))
    return out
  }

  it('moves with its table, draws the text as it is and nothing once it is none', () => {
    let state = marked()
    state = state.update({ changes: { from: 0, insert: 'ab ' }, selection: { anchor: 0 } }).state
    expect(tables(state)).toEqual([{ from: 8, to: 8 + GRID.length }])
    const cell = state.doc.toString().indexOf('d |')
    state = state.update({ changes: { from: cell, to: cell + 1, insert: 'new' } }).state
    expect(tables(state)).toEqual([{ from: 8, to: 10 + GRID.length }])
    expect(tables(state.update({ changes: { from: 7, insert: '```\n' } }).state)).toEqual([])
    const delimiter = state.doc.toString().indexOf('|---')
    expect(tables(state.update({ changes: { from: delimiter, to: delimiter + 5 } }).state)).toEqual([])
  })

  it('is drawn once the parse gets to it, with no change', () => {
    const long = `${'a line of words\n\n'.repeat(60_000)}${GRID}\n`
    const state = note(long, [table(long.length - 1 - GRID.length, long.length - 1)], 0)
    expect(tables(state)).toEqual([])
    ensureSyntaxTree(state, long.length, 10_000)
    expect(tables(state.update({ selection: { anchor: 1 } }).state)).toHaveLength(1)
  })

  it('is mapped from the version it was made for and left out past the text', () => {
    expect(new Versions(7).mapMarks([table(0, 6), table(2, 90)], 0)).toEqual([table(0, 6)])
  })

  it('is given the height of its rows before it is drawn, each by its longest cell\'s lines of 64 characters', () => {
    const height = (row: string) => {
      const text = `x\n\n| h | h |\n|---|---|\n${row}\n\nend`
      return (widgets(note(text, marksOf(text), 0))[0] as unknown as { estimatedHeight: number }).estimatedHeight - 29
    }
    expect([1, 64, 65, 238].map(n => height(`| a | ${'x'.repeat(n)} |`))).toEqual([29, 29, 53, 101])
    expect(height(`| ${'x'.repeat(65)} | ${'x'.repeat(30)} |\n| a | b |\n| |`)).toBe(53 + 29 + 29)
  })

  it('names no plugin for a change to its text, which hetu drew', () => {
    const state = marked()
    expect(hiddenBy(state.field(pluginMarks).owned, state.update({ changes: { from: 5, to: 9 } }).changes)).toEqual([])
  })

  it('keeps the widget of a table no change touched, so it is not drawn again', () => {
    const two = `${text}\n\n${GRID}\n\nx`
    const state = note(two, marksOf(two), 0)
    const [a, b] = widgets(state)
    const cell = two.indexOf('d |')
    const [c, d] = widgets(state.update({ changes: { from: cell, insert: 'z' } }).state)
    expect([a!.eq(c), b!.eq(d)]).toEqual([false, true])
    const [e, f] = widgets(state.update({ changes: { from: 0, insert: 'z' } }).state)
    expect([a!.eq(e), b!.eq(f)]).toEqual([true, true])
    // The same text, its list marker gone and the quote's drawn over instead
    const item = 'x\n\n> - | a |\n>   |---|'
    const inList = note(item, marksOf(item), 0)
    const [g] = widgets(inList)
    const [h] = widgets(inList.update({ changes: { from: 5, to: 7 } }).state)
    expect(g!.eq(h)).toBe(false)
  })
})

describe("a drawn table and other marks, its plugin's and another's", () => {
  const text = 'top **x**\n\n| **a** | b |\n|---|---|\n| c | d |\n\nend'
  const from = text.indexOf('| **a')
  const to = text.indexOf('| d |') + 5
  const start = (marks: Mark[]) => note(text, marksOf(text)).update({ effects: setMarks.of({ owner: 'other', set: 's', marks }) }).state

  it('takes those inside it off and gives them back with its text', () => {
    const inside: Mark[] = [
      { kind: 'hide', from: from + 2, to: from + 4 }, { kind: 'hide', from, to }, { kind: 'widget', from: from + 8, to: from + 9, text: 'w' }, { kind: 'widget', from, to: from, text: 'p' },
      { kind: 'hide', from: 4, to: 6 },
    ]
    const state = start(inside)
    expect(tables(state)).toEqual([{ from, to }])
    expect(hidden(state)).toEqual([{ from: 4, to: 6 }])
    expect(hidden(state.update({ selection: { anchor: from + 1 } }).state)).toHaveLength(5)
    // Hidden text starting at its end is after it
    expect(hidden(start([{ kind: 'hide', from: to, to: to + 1 }]))).toEqual([{ from: to, to: to + 1 }])
    const lines = start([{ kind: 'line', from: from + 3, style: 'h1' }, { kind: 'line', from: 0, style: 'h2' }, { kind: 'line', from: to, style: 'quote' }])
    const drawn: number[] = []
    lines.field(pluginMarks).drawn.marks.between(0, text.length, at => void drawn.push(at))
    expect(drawn).toEqual([0])
  })

  it('is its text under hidden text or a widget over one of its edges or more than all of it', () => {
    for (const [a, b] of [[from - 1, from + 1], [0, from + 1], [to - 1, to + 1], [from, to + 1], [from - 1, to], [0, text.length]] as const) {
      for (const mark of [{ kind: 'hide', from: a, to: b }, { kind: 'widget', from: a, to: b, text: 'w' }] as Mark[]) {
        const state = start([mark])
        expect(tables(state), JSON.stringify(mark)).toEqual([])
        expect(hidden(state), JSON.stringify(mark)).toEqual([{ from: a, to: b }])
      }
    }
    for (const [a, b] of [[0, from], [to, text.length], [to, to + 1], [from, to]] as const) expect(tables(start([{ kind: 'hide', from: a, to: b }])), `${a} ${b}`).toHaveLength(1)
  })

  it('is drawn under a style or a link over all of it', () => {
    expect(tables(start([{ kind: 'mark', from: 0, to: text.length, style: 'error' }, { kind: 'link', from, to, id: 'l' }]))).toHaveLength(1)
  })
})

describe('many tables', () => {
  const many = (n: number) => `x\n\n${Array.from({ length: n }, (_, i) => `| a${i} | b |\n|---|---|\n| c | **d** |`).join('\n\n')}`
  // What a key costs: the thread's CPU time over 11 keys, each key's mean of it. The CPU time is what the work takes, which
  // a runner busy with other work leaves alone, where the clock's time of a key grows by every turn the thread waits for a
  // processor (a median of the clock read 165 ms of 26 ms under load). The clock's reading and the worst key are logged beside it
  const KEYS = 11
  // The worst key is logged beside the mean, by CPU time and by the clock, as the median and worst were before. A key's own
  // CPU reading is as coarse as the system's tick, 15.6 ms on Windows, so the worst of it is a reading and not a bound
  const spent = (state: EditorState, key: (state: EditorState) => EditorState) => {
    const wallFrom = performance.now()
    const cpuFrom = process.threadCpuUsage()
    let worstCpu = 0
    let worstWall = 0
    for (let i = 0; i < KEYS; i++) {
      const keyWall = performance.now()
      const keyCpu = process.threadCpuUsage()
      state = key(state)
      const used = process.threadCpuUsage(keyCpu)
      worstCpu = Math.max(worstCpu, (used.user + used.system) / 1000)
      worstWall = Math.max(worstWall, performance.now() - keyWall)
    }
    const cpu = process.threadCpuUsage(cpuFrom)
    return { state, cpu: (cpu.user + cpu.system) / 1000 / KEYS, wall: (performance.now() - wallFrom) / KEYS, worstCpu, worstWall }
  }
  // The tables are counted outside the timed keys, on a state whose syntax tree is complete. The parse after a key runs on a
  // clock budget, so on a busy runner the tree after the last key can stop short of a table and the count comes up one short
  const parsed = (state: EditorState) => {
    ensureSyntaxTree(state, state.doc.length, 10_000)
    return state.update({ selection: { anchor: 1 } }).state
  }
  const cost = (name: string, text: string, marks: Mark[]) => {
    const state = note(text, marks, 0)
    ensureSyntaxTree(state, state.doc.length, 10_000)
    const warm = state.update({ changes: { from: 0, insert: 'z' } }).state
    const { state: last, cpu, wall, worstCpu, worstWall } = spent(warm, each => each.update({ changes: { from: 0, insert: 'z' } }).state)
    console.log(`a key, ${name}: ${cpu.toFixed(2)} ms of CPU, ${wall.toFixed(2)} ms by the clock, worst ${worstCpu.toFixed(2)} ms of CPU and ${worstWall.toFixed(2)} ms by the clock`)
    return { cpu, state: parsed(last) }
  }

  it('draws 10, 500 and 5000, a key taking under 100 ms', () => {
    for (const n of [10, 500, MAX_MARKS]) {
      const { cpu, state } = cost(`${n} tables`, many(n), marksOf(many(n)))
      expect(cpu).toBeLessThan(100)
      expect(tables(state)).toHaveLength(n)
    }
  })

  it('takes a key in a table at every cap in under 100 ms', () => {
    const cell = `${'word '.repeat(4)}`
    const at = `x\n\n|${'h|'.repeat(10)}\n|${'-|'.repeat(10)}\n${Array.from({ length: 499 }, (_, row) => `|${Array.from({ length: 10 }, (_, i) => `${row * 10 + i < 4900 ? '*a*' : ''} ${cell}|`).join('')}`).join('\n')}`
    const start = note(at, marksOf(at), 0)
    ensureSyntaxTree(start, start.doc.length, 10_000)
    const { state, cpu, wall, worstCpu, worstWall } = spent(start, each => each.update({ changes: { from: at.length - 4, insert: 'z' } }).state)
    console.log(`a key in a table of ${at.length} characters: ${cpu.toFixed(1)} ms of CPU, ${wall.toFixed(1)} ms by the clock, worst ${worstCpu.toFixed(1)} ms of CPU and ${worstWall.toFixed(1)} ms by the clock`)
    expect(cpu).toBeLessThan(100)
    expect(tables(parsed(state))).toHaveLength(1)
  })

  it('takes 5000 marks of which none draws, over ordinary text, in one big table and on one past the cap, a key taking under 100 ms', () => {
    const big = `x\n\n|${' h |'.repeat(30)}\n|${'---|'.repeat(30)}\n${`|${' x |'.repeat(30)}\n`.repeat(400)}`
    const wide = `x\n\n|${'h|'.repeat(16_000)}\n|${'-|'.repeat(16_000)}`
    const each = (of: (i: number) => Mark) => Array.from({ length: MAX_MARKS }, (_, i) => of(i))
    for (const [name, text, marks] of [
      ['5000 marks on ordinary text', 'word '.repeat(20_000), each(i => table(3 + i, 4 + i * 2))],
      ['5000 marks in one table', big, each(i => table(3 + i, big.length))],
      ['5000 marks on a table past the cap', wide, each(() => table(3, wide.length))],
    ] as const) {
      const { cpu, state } = cost(name, text, marks)
      expect(cpu, name).toBeLessThan(100)
      expect(tables(state), name).toEqual([])
    }
  })
})

describe('a decorate call with table marks', () => {
  // A drawer with one note and a plugin with this reach on it
  function plugin(reach: { read: boolean, verbs: string[] }) {
    const set: Mark[][] = []
    const instance: Instance = {
      id: 'n1', path: 'a.md', versions: new Versions(GRID.length), text: () => GRID, selection: () => [{ anchor: 0, head: 0 }], composing: () => false, apply() {},
      setMarks: (_owner, _set, marks) => void set.push(marks), clearMarks() {},
    }
    const core = fakeCore({
      'events.subscribe': () => ({ ok: true, result: { standing: [] } }),
      'gate.reach': () => ({ ok: true, result: { edit: false, uiRead: false, list: false, ...reach } }),
    })
    const coreLink = new CoreLink(core.bridge)
    coreLink.start()
    const drawer = new Drawer(coreLink, () => [instance], () => {}, { clock: () => 0 })
    const sent: { kind: string, id: number, ok: boolean, refusal?: { code: string } }[] = []
    const port: PortLike = { onmessage: null, postMessage: message => void sent.push(JSON.parse(message as string)), close() {} }
    drawer.connect('alpha', 1, port)
    let id = 0
    const decorate = async (marks: Mark[]) => {
      port.onmessage?.({ data: JSON.stringify({ v: 1, kind: 'call', id: ++id, verb: 'editor.decorate', args: { instance: 'n1', version: 0, set: 's', marks } }) })
      for (let i = 0; i < 3; i++) await turns()
      const answer = sent.find(message => message.kind === 'reply' && message.id === id)
      return answer?.ok === true ? null : answer?.refusal?.code
    }
    return { set, decorate }
  }
  const many = (n: number) => Array.from({ length: n }, () => table(0, GRID.length))

  it('needs ui.decoration and a read of the note and answers the same for a table, for none and past the text', async () => {
    for (const reach of [{ read: true, verbs: [] }, { read: false, verbs: ['ui.decoration'] }]) {
      const { set, decorate } = plugin(reach)
      expect(await decorate([table(0, GRID.length)])).toBe('not-granted')
      expect(set).toEqual([])
    }
    const { decorate } = plugin({ read: true, verbs: ['ui.decoration'] })
    for (const marks of [[table(0, GRID.length)], [table(0, 5)], [table(7, 12)], [table(0, 900)]]) expect(await decorate(marks)).toBe(null)
  })

  it('counts toward the marks a note holds and a second draws', async () => {
    const { decorate } = plugin({ read: true, verbs: ['ui.decoration'] })
    expect(await decorate(many(MAX_MARKS + 1))).toBe('invalid')
    for (let spent = 0; spent < MARKS_PER_SECOND; spent += MAX_MARKS) expect(await decorate(many(MAX_MARKS))).toBe(null)
    expect(await decorate(many(1))).toBe('throttled')
  })
})

describe("a quote's Alt+click beside a drawn table", () => {
  it("leaves the table drawn over its rows' markers", () => {
    const text = '> quote\n> | a |\n> |---|\n> | c |'
    const marks: Mark[] = [0, 8, 16, 24].flatMap(from => [
      { kind: 'hide', from, to: from + 2, group: 'q', edge: 'open' } as Mark,
      { kind: 'line', from, style: 'quote', group: 'q' } as Mark,
    ])
    let state = note(text, [...marks, table(10, text.length)], 4)
    expect(hidden(state)).toEqual([{ from: 0, to: 2 }])
    expect(tables(state)).toEqual([{ from: 8, to: 31 }])
    const spec = revealClick(state, 4)
    expect(spec).not.toBe(null)
    state = state.update(spec!).state
    expect(hidden(state)).toEqual([])
    expect(tables(state)).toEqual([{ from: 8, to: 31 }])
  })
})
