import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import type { Extension } from '@codemirror/state'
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
