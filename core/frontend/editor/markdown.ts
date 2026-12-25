import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { Language, LanguageSupport } from '@codemirror/language'
import type { ChangeDesc, Extension, Text } from '@codemirror/state'
import type { SyntaxNode, Tree } from '@lezer/common'
import type { MarkdownConfig, MarkdownParser } from '@lezer/markdown'
import { limited } from './parse-limits.ts'

// The markdown every editor instance parses notes with. What hides and how text is styled is the hidden marks plugin's,
// behind the bridge

// ==highlight== as a parser extension, built as GFM's strikethrough is. A single = never opens or closes, so a = b stays
// text
const HighlightDelim = { resolve: 'Highlight', mark: 'HighlightMark' }
const Highlight: MarkdownConfig = {
  defineNodes: [{ name: 'Highlight' }, { name: 'HighlightMark' }],
  parseInline: [
    {
      name: 'Highlight',
      parse(cx, next, pos) {
        if (next !== 61 || cx.char(pos + 1) !== 61 || cx.char(pos + 2) === 61) return -1
        const spaceBefore = /\s|^$/.test(cx.slice(pos - 1, pos))
        const spaceAfter = /\s|^$/.test(cx.slice(pos + 2, pos + 3))
        return cx.addDelimiter(HighlightDelim, pos, pos + 2, !spaceAfter, !spaceBefore)
      },
      after: 'Emphasis',
    },
  ],
}

// The language every editor instance parses notes with: GFM and ==highlight==, held to the limits on what a note may cost
const unlimited = markdown({ base: markdownLanguage, extensions: [Highlight] })
export const noteParser = limited(unlimited.language.parser as MarkdownParser)
const support = new LanguageSupport(new Language(unlimited.language.data, noteParser, [], 'markdown'), unlimited.support)
export function markdownSupport(): Extension {
  return support
}

// How long a click or a key may wait for the parse to reach its line
export const PARSE_MS = 100

// Where a Markdown link's target starts, after the parenthesis before it. Null for a link with none: the parse also calls
// brackets alone a link, as a wikilink's, a footnote's and a reference's are
export function linkTarget(link: SyntaxNode): number | null {
  const open = link.getChildren('LinkMark')[2]
  // An address in the text is no target
  return open !== undefined && link.getChildren('URL').some(url => url.from >= open.to) ? open.to : null
}

// The range of the Markdown link holding the character at pos: text in brackets with a target in parentheses after it
export function markdownLinkAt(tree: Tree, pos: number): { from: number, to: number } | null {
  let node: SyntaxNode | null = tree.resolveInner(pos, 1)
  while (node !== null && node.name !== 'Link') node = node.parent
  return node !== null && linkTarget(node) !== null ? { from: node.from, to: node.to } : null
}

// A note's frontmatter, from a first line of --- to the next such line: where that line ends, -1 for a note with none. The
// parse has no node for it and reads its lines as markdown
const FENCE = /^---[ \t]*$/
const frontmatterEnds = new WeakMap<Text, number>()
export function frontmatterEnd(doc: Text): number {
  const known = frontmatterEnds.get(doc)
  if (known !== undefined) return known
  let end = -1
  if (doc.lines > 1 && FENCE.test(doc.line(1).text)) {
    let at = doc.line(1).to
    for (const line of doc.iterLines(2)) {
      at += 1 + line.length
      if (!FENCE.test(line)) continue
      end = at
      break
    }
  }
  frontmatterEnds.set(doc, end)
  return end
}

// Frontmatter's end carried from a text to the one changes make of it, so a note isn't read again on each key. Left to be
// found again when the first line or the one that ends it is touched, or was never found
export function carryFrontmatter(before: Text, after: Text, changes: ChangeDesc): void {
  const known = frontmatterEnds.get(before)
  if (known === undefined) return
  const last = known < 0 ? Infinity : before.lineAt(known).from
  let touched = false
  let end = known < 0 ? Infinity : changes.mapPos(known)
  changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    touched ||= fromA <= before.line(1).to || (fromA <= known && toA >= last)
    // A line the change made that ends it sooner
    for (let line = after.lineAt(fromB); !touched && line.to < end; line = after.line(line.number + 1)) {
      if (line.number > 1 && FENCE.test(line.text)) end = line.to
      if (line.to >= toB || line.number === after.lines) break
    }
  })
  if (touched) return
  frontmatterEnds.set(after, FENCE.test(after.line(1).text) && end < Infinity ? end : -1)
}

// A GFM task's marker: the list marker, the box and the space after it, with the place of the box's one character
export type Task = { from: number, to: number, at: number, checked: boolean }

// The task whose list marker starts at from, its box beside the marker on its line. Null when the parse finds none there
// or it lies in frontmatter
export function taskAt(tree: Tree, doc: Text, from: number): Task | null {
  if (from >= tree.length || from <= frontmatterEnd(doc)) return null
  const marker = tree.resolveInner(from, 1)
  const item = marker.nextSibling
  if (marker.name !== 'ListMark' || marker.from !== from || item?.name !== 'Task') return null
  // GFM's task has its box first. The parse also calls one a task whose box starts the item's next line or a later
  // paragraph, with a line break before it
  if (!/^[ \t]+$/.test(doc.sliceString(marker.to, item.from))) return null
  const at = item.from + 1
  return { from, to: item.from + 4, at, checked: doc.sliceString(at, at + 1) !== ' ' }
}
