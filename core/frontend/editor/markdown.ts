import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import type { Extension, Text } from '@codemirror/state'
import type { SyntaxNode, Tree } from '@lezer/common'
import type { MarkdownConfig } from '@lezer/markdown'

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

// The language every editor instance parses notes with: GFM and ==highlight==
const support = markdown({ base: markdownLanguage, extensions: [Highlight] })
export const noteParser = support.language.parser
export function markdownSupport(): Extension {
  return support
}

// The range of the Markdown link holding the character at pos: text in brackets with a target in parentheses after it.
// The parse also calls brackets alone a link, as a wikilink's, a footnote's and a reference's are, which are none here
export function markdownLinkAt(tree: Tree, pos: number): { from: number, to: number } | null {
  let node: SyntaxNode | null = tree.resolveInner(pos, 1)
  while (node !== null && node.name !== 'Link') node = node.parent
  if (node === null) return null
  const open = node.getChildren('LinkMark')[2]
  // An address in the text is no target
  return open !== undefined && node.getChildren('URL').some(url => url.from >= open.to) ? { from: node.from, to: node.to } : null
}

// A note's frontmatter, from a first line of --- to the next such line: where that line ends, -1 for a note with none. The
// parse has no node for it and reads its lines as markdown
const FENCE = /^---[ \t]*$/
const frontmatterEnds = new WeakMap<Text, number>()
function frontmatterEnd(doc: Text): number {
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
