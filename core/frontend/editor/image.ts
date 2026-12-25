import type { Text } from '@codemirror/state'
import type { SyntaxNode, Tree } from '@lezer/common'
import type { Mark } from '../../api/editor.ts'
import { pathProblem } from '../../api/paths.ts'
import { imageTypeOf } from '../../api/ui.ts'
import { frontmatterEnd, linkTarget } from './markdown.ts'
import { type Span, spanOver, unbroken } from './spans.ts'

// The pictures of the notes folder a note's text names, for the drawer and the SDK's fake alike. A plugin says only
// where one is and the file comes from the text, so a mark can't show a picture the note doesn't name. Working the file
// out opens nothing: main judges the plugin's read of it and the luoshu the file it opens

// path is the file's in the notes folder, spelled as an action takes it. alt is the words between the brackets as written,
// less Markdown's escapes
export type NoteImage = { from: number, to: number, path: string, alt: string }
// One the parse finds, its words by their place. They are cut out for a picture drawn alone: pictures nested in each
// other's words would each copy the same long text
type FoundImage = Omit<NoteImage, 'alt'> & { words: { from: number, to: number } }
// owners are the plugins whose marks name it, in the order of their ids. Any one's read of the file shows it and no
// other plugin's does
export type MarkedImage = NoteImage & Span & { owners: string[] }

const unescaped = (text: string) => text.replace(/\\([!-/:-@[-`{-~])/g, '$1')

// The path an address names from the note's folder, or from the top of the notes folder after a slash. Null for one
// that goes above the top, even to come back by the folder's name, which the page doesn't know, for one ending in . or
// .., which names a folder however it is called, and for one that is no picture's path. Its % is taken off once and first,
// so what is judged is what is asked for. Each name is judged before a .. takes it away, so no web address, drive, server
// or backslash passes as the names after it
function imagePathOf(address: string, notePath: string): string | null {
  let text: string
  try {
    text = decodeURIComponent(address)
  } catch {
    // A % that encodes nothing, so the address names no file for sure
    return null
  }
  const top = text.startsWith('/')
  const names = top ? [] : notePath.split('/').slice(0, -1)
  const steps = (top ? text.slice(1) : text).split('/')
  if (['.', '..'].includes(steps.at(-1) as string)) return null
  for (const name of steps) {
    if (name === '.') continue
    if (name === '..') {
      if (names.pop() === undefined) return null
    } else if (pathProblem(name) === null) names.push(name)
    else return null
  }
  const path = names.join('/')
  return imageTypeOf(path) === null ? null : path
}

// The address between an image's parentheses with its <> and Markdown's escapes taken off, its title left out. Null for
// an image with none, as a reference's
function addressOf(image: SyntaxNode, doc: Text): string | null {
  const target = linkTarget(image)
  const url = target === null ? undefined : image.getChildren('URL').find(each => each.from >= target)
  if (url === undefined) return null
  const text = doc.sliceString(url.from, url.to)
  return unescaped(text.startsWith('<') ? text.slice(1, -1) : text)
}

// The picture the range is exactly, on one line and neither in frontmatter nor in a table, whose cells are drawn as text
function imageAt(tree: Tree, doc: Text, from: number, to: number, notePath: string): FoundImage | null {
  if (to > doc.length || from <= frontmatterEnd(doc) || doc.lineAt(from).to < to) return null
  let node: SyntaxNode | null = tree.resolveInner(from, 1)
  while (node !== null && node.name !== 'Image') node = node.parent
  if (node === null || node.from !== from || node.to !== to) return null
  for (let over = node.parent; over !== null; over = over.parent) if (over.name === 'Table') return null
  const address = addressOf(node, doc)
  const path = address === null ? null : imagePathOf(address, notePath)
  if (path === null) return null
  const [open, close] = node.getChildren('LinkMark')
  return { from, to, path, words: { from: open.to, to: close.from } }
}

export const altOf = ({ words }: FoundImage, doc: Text): string => unescaped(doc.sliceString(words.from, words.to))

// The pictures one plugin's image marks name in the note at notePath, in the order of the text, once each however many mark
// one. Given the marks of several, whose picture each is would be lost
export function imagesOf(marks: readonly Mark[], doc: Text, tree: Tree, notePath: string): FoundImage[] {
  const at = new Map<string, FoundImage | null>()
  for (const mark of marks) {
    if (mark.kind !== 'image') continue
    const key = `${mark.from} ${mark.to}`
    if (!at.has(key)) at.set(key, imageAt(tree, doc, mark.from, mark.to, notePath))
  }
  return [...at.values()].filter(image => image !== null).sort((a, b) => a.from - b.from)
}

// The pictures the marks of each plugin draw over the note's text, in its order, once each with every plugin that marks it.
// One inside another's words is left out, as is one whose edge a mark hides text or puts a widget over
export function markedImages(owned: ReadonlyMap<string, readonly Mark[]>, doc: Text, tree: Tree, notePath: string): MarkedImage[] {
  const at = new Map<number, FoundImage & Span & { owners: string[] }>()
  for (const [owner, marks] of [...owned].sort(([a], [b]) => (a < b ? -1 : 1))) {
    for (const image of imagesOf(marks, doc, tree, notePath)) {
      // An image of the parse is the only one starting at its place
      const found = at.get(image.from)
      if (found === undefined) at.set(image.from, { ...image, drawFrom: image.from, owners: [owner] })
      else found.owners.push(owner)
    }
  }
  if (at.size === 0) return []
  let end = -1
  const outer = [...at.values()].sort((a, b) => a.from - b.from).filter(({ from, to }) => {
    if (from < end) return false
    end = to
    return true
  })
  return unbroken(outer, [...owned.values()].flat()).map(({ words, ...image }) => ({ ...image, alt: altOf({ ...image, words }, doc) }))
}

// Whether a picture is over text the mark hides or over its widget, which is not drawn then, nor while the caret shows the
// picture's Markdown. Back with the caret there, a hide over the whole picture would send the caret on, which draws the
// picture again, and so on without end. A widget at a point at the picture's edge is drawn
export function underImage(images: readonly MarkedImage[], mark: Mark): boolean {
  if (images.length === 0 || (mark.kind !== 'hide' && mark.kind !== 'widget')) return false
  const over = spanOver(images, mark.from)
  return over !== undefined && mark.to <= over.to && (mark.to > mark.from || (mark.from > over.from && mark.to < over.to))
}
