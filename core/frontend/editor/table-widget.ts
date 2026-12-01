import { type EditorState, type Extension, Prec } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView, keymap, WidgetType } from '@codemirror/view'
import type { Tree } from '@lezer/common'
import { plainClicks } from './plain-clicks.ts'
import { type Cell, rowsOf, type Table } from './table.ts'

// hetu's own table over a table's Markdown. A plugin says only where, and what it draws is the note's text, as text

// How tall a table is likely drawn, kept while its tree is. A guess far off throws the view when a scroll reaches the table
const heights = new WeakMap<Tree, number>()
function heightOf({ tree, text }: Table): number {
  const known = heights.get(tree)
  if (known !== undefined) return known
  // A row is as tall as its longest cell, wrapped at about 64 characters, but for the delimiter row
  const rows = text.toJSON().filter((_line, i) => i !== 1).map(line => Math.max(1, ...line.split('|').map(cell => Math.ceil(cell.trim().length / 64))))
  const height = rows.reduce((sum, lines) => sum + lines * 24 + 5, 0)
  heights.set(tree, height)
  return height
}

class TableWidget extends WidgetType {
  readonly table: Table

  constructor(table: Table) {
    super()
    this.table = table
  }

  // The parse keeps the tree of a table no change touched
  eq({ table }: TableWidget): boolean {
    return table.quoted === this.table.quoted && (table.tree === this.table.tree || table.text.eq(this.table.text))
  }

  get estimatedHeight(): number {
    return heightOf(this.table)
  }

  toDOM(): HTMLElement {
    const [head, ...body] = rowsOf(this.table)
    const box = document.createElement('div')
    box.className = this.table.quoted ? 'cm-hetu-table cm-hetu-table-quoted' : 'cm-hetu-table'
    // Out of the Tab order, which a box that scrolls joins by itself. A press on its scrollbar takes no focus and CodeMirror
    // leaves one prevented alone
    box.tabIndex = -1
    box.addEventListener('mousedown', event => {
      if (event.target === box) event.preventDefault()
    })
    const table = box.appendChild(document.createElement('table'))
    const rowOf = (cells: Cell[], name: 'th' | 'td') => {
      const row = document.createElement('tr')
      cells.forEach((cell, column) => row.append(cellOf(cell, name, this.table.aligns[column])))
      return row
    }
    table.createTHead().append(rowOf(head, 'th'))
    table.createTBody().append(...body.map(cells => rowOf(cells, 'td')))
    return box
  }

  // Its clicks reach the editor
  ignoreEvent(): boolean {
    return false
  }
}

function cellOf(cell: Cell, name: 'th' | 'td', align: string): HTMLElement {
  const element = document.createElement(name)
  if (name === 'th') element.setAttribute('scope', 'col')
  if (align !== '') element.style.textAlign = align
  element.dataset.at = String(cell.from)
  for (const run of cell.runs) {
    if (run.styles.length === 0) {
      element.append(run.text)
      continue
    }
    const span = element.appendChild(document.createElement('span'))
    span.className = run.styles.map(style => `cm-hetu-${style}`).join(' ')
    span.textContent = run.text
  }
  return element
}

export const drawTables = (tables: readonly Table[]): DecorationSet =>
  Decoration.set(tables.map(table => Decoration.replace({ widget: new TableWidget(table), block: true }).range(table.drawFrom, table.to)))

type DrawnTables = (state: EditorState) => readonly Table[]

// The drawn table the event's target is in, with where the text of the cell there starts, the table's own off any cell
export function tableUnder(view: EditorView, target: EventTarget | null, drawn: DrawnTables): { from: number, to: number, at: number } | null {
  const box = target instanceof Element ? target.closest('.cm-hetu-table') : null
  const start = box === null ? null : view.posAtDOM(box)
  const table = drawn(view.state).find(each => each.drawFrom === start)
  if (table === undefined) return null
  const cell = (target as Element).closest<HTMLElement>('th, td')
  return { from: table.from, to: table.to, at: Number(cell?.dataset.at ?? 0) }
}

// ArrowUp or ArrowDown into a drawn table, which CodeMirror steps over: to its last or first line, at the caret's column
const into = (drawn: DrawnTables, down: boolean) => (view: EditorView): boolean => {
  const { doc, selection: { main } } = view.state
  if (view.composing || !main.empty) return false
  const tables = drawn(view.state)
  if (tables.length === 0) return false
  const { head } = view.moveVertically(main, down)
  const table = down ? tables.find(each => each.drawFrom > main.head && each.drawFrom <= head) : tables.findLast(each => each.to < main.head && each.to >= head)
  if (table === undefined) return false
  const line = doc.lineAt(down ? table.drawFrom : table.to)
  const at = Math.min(line.from + main.head - doc.lineAt(main.head).from, line.to)
  view.dispatch({ selection: { anchor: Math.max(at, table.drawFrom) }, scrollIntoView: true, userEvent: 'select' })
  return true
}

// A plain click on a drawn table shows its Markdown, the caret at the text of the cell pressed, and the arrows into it do
export function tableRules(drawn: DrawnTables): Extension {
  const [up, down] = [into(drawn, false), into(drawn, true)]
  return [
    // Read-only, a press goes on to CodeMirror, which puts the caret at an edge
    plainClicks((view, target) => (view.state.readOnly ? null : tableUnder(view, target, drawn)), (view, now, pressed) => {
      view.dispatch({ selection: { anchor: now.from + pressed.at }, scrollIntoView: true, userEvent: 'select.pointer' })
      view.focus()
    }),
    Prec.high(keymap.of([{ key: 'ArrowUp', run: up }, { key: 'ArrowDown', run: down }, { mac: 'Ctrl-p', run: up }, { mac: 'Ctrl-n', run: down }])),
  ]
}
