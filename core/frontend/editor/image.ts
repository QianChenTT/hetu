import type { Text } from '@codemirror/state'
import type { SyntaxNode, Tree } from '@lezer/common'
import type { Mark } from '../../api/editor.ts'
import { pathProblem } from '../../api/paths.ts'
import { imageTypeOf } from '../../api/ui.ts'
import { frontmatterEnd, linkTarget } from './markdown.ts'

// The pictures of the notes folder a note's text names, for the drawer and the SDK's fake alike. A plugin says only
// where one is and the file comes from the text, so a mark can't show a picture the note doesn't name. Working the file
// out opens nothing: main judges the plugin's read of it and the luoshu the file it opens

// path is the file's in the notes folder, spelled as an action takes it
export type Image = { from: number, to: number, path: string }

// The path an address names from the note's folder, or from the top of the notes folder after a slash. Null for one
// that goes above the top, even to come back by the folder's name, which the page doesn't know, and for one that is no
// picture's path. Its % is taken off once and first, so what is judged is what is asked for. Each name is judged before
// a .. takes it away, so no web address, drive, server or backslash passes as the names after it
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
  for (const name of (top ? text.slice(1) : text).split('/')) {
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
  return (text.startsWith('<') ? text.slice(1, -1) : text).replace(/\\([!-/:-@[-`{-~])/g, '$1')
}

// The picture the range is exactly, on one line and neither in frontmatter nor in a table, whose cells are drawn as text
function imageAt(tree: Tree, doc: Text, from: number, to: number, notePath: string): Image | null {
  if (to > doc.length || from <= frontmatterEnd(doc) || doc.lineAt(from).to < to) return null
  let node: SyntaxNode | null = tree.resolveInner(from, 1)
  while (node !== null && node.name !== 'Image') node = node.parent
  if (node === null || node.from !== from || node.to !== to) return null
  for (let over = node.parent; over !== null; over = over.parent) if (over.name === 'Table') return null
  const address = addressOf(node, doc)
  const path = address === null ? null : imagePathOf(address, notePath)
  return path === null ? null : { from, to, path }
}

// The pictures image marks name in the note at notePath, in the order of the text, once each however many mark one
export function imagesOf(marks: readonly Mark[], doc: Text, tree: Tree, notePath: string): Image[] {
  const at = new Map<string, Image | null>()
  for (const mark of marks) {
    if (mark.kind !== 'image') continue
    const key = `${mark.from} ${mark.to}`
    if (!at.has(key)) at.set(key, imageAt(tree, doc, mark.from, mark.to, notePath))
  }
  return [...at.values()].filter(image => image !== null).sort((a, b) => a.from - b.from)
}
