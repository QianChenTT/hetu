// What hetu draws of a note's own Markdown with no plugin running: headings by size, frontmatter and code in tone, a quote
// behind its line, a rule as a line, strong in weight, emphasis slanted, a link underlined and a list's or task's mark in
// tone. The parse is the one every editor makes, and the classes are the drawer's own that hidden marks' line marks ask
// for too, so the two never differ. A link has a class of its own that looks the same, since a click opens a plugin's
// link mark and never this. What hides is a plugin's, never this
import { syntaxTree } from '@codemirror/language'
import type { EditorState, Extension, Range } from '@codemirror/state'
import { Decoration, type DecorationSet, type EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import { frontmatterEnd } from './markdown.ts'

const line = (name: string) => Decoration.line({ class: `cm-hetu-line-${name}` })
const lineStyles = {
  h1: line('h1'), h2: line('h2'), h3: line('h3'), h4: line('h4'), h5: line('h5'), h6: line('h6'),
  quote: line('quote'), codeblock: line('codeblock'), rule: line('rule'), front: line('front'),
}
// Code in a line is a fill only, so it adds no space to the one a plugin's own code mark makes
const inlineCode = Decoration.mark({ class: 'cm-native-code' })
// The drawer's own classes, which hidden marks' marks of the same kind use, so the two never differ
const strong = Decoration.mark({ class: 'cm-hetu-strong' })
const emphasis = Decoration.mark({ class: 'cm-hetu-em' })
// Not the class a plugin's link mark is drawn with. Some that wear that one open nothing either, such as a link in a
// drawn table, so a class never says what a click opens
const link = Decoration.mark({ class: 'cm-native-link' })
const muted = Decoration.mark({ class: 'cm-hetu-muted' })
// A note's own link, which the standard parse doesn't know
const WIKILINK = /\[\[[^\]\n]+\]\]/g

const HEADING = /^(?:ATX|Setext)Heading([1-6])$/

export function nativeMarks(state: EditorState, visible: readonly { from: number, to: number }[]): DecorationSet {
  const { doc } = state
  const front = frontmatterEnd(doc)
  const ranges: Range<Decoration>[] = []
  const lined = (from: number, to: number, style: Decoration) => {
    for (let at = doc.lineAt(from).number; at <= doc.lineAt(Math.min(to, doc.length)).number; at++) ranges.push(style.range(doc.line(at).from))
  }
  for (const { from, to } of visible) {
    syntaxTree(state).iterate({
      from,
      to,
      enter(node) {
        // The parse reads frontmatter's lines as Markdown, a closing --- as the underline of a title
        if (front >= 0 && node.to <= front) return false
        const heading = HEADING.exec(node.name)
        // A heading underlined with === or --- is styled down to the line above its underline, so the underline takes no
        // room once a plugin hides it
        if (heading !== null) lined(node.from, node.name.startsWith('Setext') ? doc.lineAt(node.to).from - 1 : node.to, lineStyles[`h${heading[1]}` as 'h1'])
        else if (node.name === 'FencedCode' || node.name === 'CodeBlock') lined(node.from, node.to, lineStyles.codeblock)
        else if (node.name === 'Blockquote') lined(node.from, node.to, lineStyles.quote)
        else if (node.name === 'HorizontalRule') lined(node.from, node.to, lineStyles.rule)
        else if (node.name === 'InlineCode') ranges.push(inlineCode.range(node.from, node.to))
        else if (node.name === 'StrongEmphasis') ranges.push(strong.range(node.from, node.to))
        else if (node.name === 'Emphasis') ranges.push(emphasis.range(node.from, node.to))
        else if (node.name === 'Link' && node.node.getChild('URL') !== null) ranges.push(link.range(node.from, node.to))
        else if (node.name === 'ListMark' || node.name === 'TaskMarker') ranges.push(muted.range(node.from, node.to))
        return undefined
      },
    })
    for (let at = doc.lineAt(from).number; at <= doc.lineAt(Math.min(to, doc.length)).number; at++) {
      const text = doc.line(at)
      if (front >= 0 && text.to <= front) continue
      for (const found of text.text.matchAll(WIKILINK)) ranges.push(link.range(text.from + found.index, text.from + found.index + found[0].length))
    }
  }
  if (front >= 0) {
    const first = doc.lineAt(Math.max(0, visible[0]?.from ?? 0)).number
    const last = doc.lineAt(Math.min(front, visible.at(-1)?.to ?? 0)).number
    for (let at = first; at <= last; at++) ranges.push(lineStyles.front.range(doc.line(at).from))
  }
  return Decoration.set(ranges, true)
}

export function nativeStyle(): Extension {
  return ViewPlugin.fromClass(class {
    decorations: DecorationSet

    constructor(view: EditorView) {
      this.decorations = nativeMarks(view.state, view.visibleRanges)
    }

    update(update: ViewUpdate): void {
      if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) this.decorations = nativeMarks(update.view.state, update.view.visibleRanges)
    }
  }, { decorations: plugin => plugin.decorations })
}
