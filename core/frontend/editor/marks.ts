import type { Range, Text } from '@codemirror/state'
import { Decoration, type DecorationSet, WidgetType } from '@codemirror/view'
import type { Tree } from '@lezer/common'
import type { Mark } from '../../api/editor.ts'
import { drawsGap, drawsNothing, hiddenSet, hiddenStyle, insideOf, type Spot } from './hidden-text.ts'
import { taskAt } from './markdown.ts'
import { boxOf } from './task-box.ts'

// A mark with the plugin it is from
export type PluginMark = Mark & { owner?: string }

// Plain text in place of a range or at a point, drawn as text and never markup
class TextWidget extends WidgetType {
  readonly text: string

  constructor(text: string) {
    super()
    this.text = text
  }

  eq(other: TextWidget): boolean {
    return other.text === this.text
  }

  toDOM(): HTMLElement {
    const span = document.createElement('span')
    span.className = 'cm-hetu-widget'
    span.textContent = this.text
    return span
  }

  // An Alt+click on the bullet reaches the editor's handler, which shows the list item's marks. Every other event stays
  // the widget's own, as CodeMirror's default
  ignoreEvent(event: Event): boolean {
    return !(event.type === 'mousedown' && (event as MouseEvent).altKey)
  }
}

const replaced = Decoration.replace({})
const styled = new Map<string, Decoration>()
const lined = new Map<string, Decoration>()

function styleOf(style: string): Decoration {
  let made = styled.get(style)
  if (made === undefined) styled.set(style, made = Decoration.mark({ class: `cm-hetu-${style}` }))
  return made
}

// What a hidden range or a widget carries of the element and the plugin it is from
const sourceOf = ({ group, owner }: { group?: string | undefined, owner?: string }) => ({ ...group === undefined ? {} : { group }, ...owner === undefined ? {} : { owner } })

// Text within a line is hidden with a style, so it stays in the page and an IME composing beside it reads the text
// right. A range over a line break is replaced, since a style can't take the break away. The element, the plugin and the
// edge ride on the decoration, for the rules on hidden text to read
function hideOf(mark: Extract<PluginMark, { kind: 'hide' }>, doc: Text): Decoration {
  const across = doc.lineAt(mark.from).to < mark.to
  if (mark.group === undefined && mark.owner === undefined && mark.edge === undefined) return across ? replaced : hiddenStyle
  const spec = { ...sourceOf(mark), ...mark.edge === undefined ? {} : { edge: mark.edge } }
  return across ? Decoration.replace(spec) : Decoration.mark({ class: 'cm-hetu-hidden', ...spec })
}

function lineOf(style: string): Decoration {
  let made = lined.get(style)
  if (made === undefined) lined.set(style, made = Decoration.line({ class: `cm-hetu-line-${style}` }))
  return made
}

// A widget over a range replaces it. One at a point is drawn before a caret at its place, since typed text lands after
// it: the versions keep it before text typed there and the hidden rules rest the caret after a widget opening its line.
// CodeMirror refuses an empty range to a replacement. One whose text draws nothing says so, for the rules on hidden text
function widgetOf(mark: Extract<PluginMark, { kind: 'widget' }>): Decoration {
  const widget = new TextWidget(mark.text)
  const spec = { widget, ...sourceOf(mark), ...drawsNothing(mark.text) ? { blank: true, gap: drawsGap(mark.text) } : {} }
  return mark.from === mark.to ? Decoration.widget({ ...spec, side: -1 }) : Decoration.replace(spec)
}

// The decoration a mark draws as, its range and whether it goes with the hidden ranges, or null for a mark reaching past
// the end of doc, a task mark whose range is no task's in the tree, a table mark, drawn apart, or an image mark, not drawn yet. A line style's line start
// is never past doc, since its mark is held to doc first
function decorationOf(mark: PluginMark, doc: Text, tree: Tree): { decoration: Decoration, from: number, to: number, hidden: boolean } | null {
  if (mark.kind === 'line') {
    if (mark.from > doc.length) return null
    const at = doc.lineAt(mark.from).from
    return { decoration: lineOf(mark.style), from: at, to: at, hidden: false }
  }
  if (mark.to > doc.length || mark.kind === 'table' || mark.kind === 'image') return null
  const { from, to } = mark
  if (mark.kind === 'mark') return { decoration: styleOf(mark.style), from, to, hidden: false }
  if (mark.kind === 'link') return { decoration: styleOf('link'), from, to, hidden: false }
  if (mark.kind === 'hide') return { decoration: hideOf(mark, doc), from, to, hidden: true }
  if (mark.kind === 'task') {
    const task = taskAt(tree, doc, from)
    return task?.to === to ? { decoration: boxOf(task), from, to, hidden: true } : null
  }
  return { decoration: widgetOf(mark), from, to, hidden: true }
}

// A plugin's widgets at a point strictly inside its own hidden ranges, which hidden text takes off the screen and where
// no rule rests the caret. One at a hidden range's edge is drawn
export function buried(marks: readonly Mark[]): Set<Mark> {
  const inside = insideOf(marks.filter(mark => mark.kind === 'hide').sort((a, b) => a.from - b.from))
  return new Set(marks.filter(mark => mark.kind === 'widget' && mark.from === mark.to && inside(mark)))
}

// The span of each group of marks, from its first mark to its last, a line style taking its whole line
export function hullsOf(marks: readonly Mark[], doc: Text): Map<string, Spot> {
  const hulls = new Map<string, Spot>()
  for (const mark of marks) {
    if (mark.kind === 'task' || mark.kind === 'table' || mark.kind === 'image' || mark.group === undefined || mark.from > doc.length) continue
    const { from, to } = mark.kind === 'line' ? doc.lineAt(mark.from) : mark
    const hull = hulls.get(mark.group)
    hulls.set(mark.group, hull === undefined ? { from, to } : { from: Math.min(hull.from, from), to: Math.max(hull.to, to) })
  }
  return hulls
}

// The lines with a style that draws something on them with all their text hidden, by the plugin that sent them and in order.
// Only a rule's does, a line under the text. A heading's, a quote's and a code block's draw nothing on a line that takes no height
function rulesOf(marks: readonly PluginMark[], doc: Text): Map<string | undefined, Spot[]> {
  const rules = new Map<string | undefined, Spot[]>()
  for (const mark of marks) {
    if (mark.kind !== 'line' || mark.style !== 'rule' || mark.from > doc.length) continue
    const { from, to } = doc.lineAt(mark.from)
    const lines = rules.get(mark.owner)
    if (lines === undefined) rules.set(mark.owner, [{ from, to }])
    else lines.push({ from, to })
  }
  for (const lines of rules.values()) lines.sort((a, b) => a.from - b.from)
  return rules
}

// Styles where each covers a place once: the ranges of one style that overlap joined, and a line's style once. CodeMirror
// draws an element for each range over a place, one inside the other, so many of one style would take it minutes
function joinedStyles(ranges: readonly Range<Decoration>[]): Range<Decoration>[] {
  const out: { value: Decoration, from: number, to: number }[] = []
  const last = new Map<Decoration, { value: Decoration, from: number, to: number }>()
  for (const { value, from, to } of [...ranges].sort((a, b) => a.from - b.from)) {
    const before = last.get(value)
    if (before !== undefined && (from < before.to || from === before.from)) {
      before.to = Math.max(before.to, to)
      continue
    }
    const range = { value, from, to }
    last.set(value, range)
    out.push(range)
  }
  return out.map(({ value, from, to }) => value.range(from, to))
}

// Marks as CodeMirror decorations with the drawer's own classes: styles, links and line styles in marks, hidden ranges and
// widgets in hidden, which the drawer's rules for hidden text read. A mark reaching past the end of doc is left out,
// since the marks a plugin sends were checked for shape and not against the text. So is one whose range CodeMirror
// still refuses, alone, so the rest of every plugin's marks draw. A task's box is drawn once however many mark it
export function drawMarks(given: readonly PluginMark[], doc: Text, tree: Tree): { marks: DecorationSet, hidden: DecorationSet } {
  const marks: Range<Decoration>[] = []
  const hidden: Range<Decoration>[] = []
  const tasks = new Set<number>()
  for (const mark of given) {
    if (mark.kind === 'task' && tasks.has(mark.from)) continue
    const drawn = decorationOf(mark, doc, tree)
    if (drawn === null) continue
    if (mark.kind === 'task') tasks.add(mark.from)
    let range: Range<Decoration>
    try {
      range = drawn.decoration.range(drawn.from, drawn.to)
    } catch (error) {
      if (!(error instanceof RangeError)) throw error
      // CodeMirror's RangeError for a range its decoration can't take, such as an empty mark. Safe to swallow since it is
      // thrown before the range is made, so nothing of this mark reaches the set and the rest of every plugin's marks draw
      continue
    }
    (drawn.hidden ? hidden : marks).push(range)
  }
  return { marks: Decoration.set(joinedStyles(marks), true), hidden: hiddenSet(hidden, doc, { groups: hullsOf(given, doc), rules: rulesOf(given, doc) }) }
}
