import { stripTypeScriptTypes } from 'node:module'
import { parseAst } from 'vitest/node'

// The plain JavaScript a check parses: a .ts file's with its types blanked and a .tsx file's with its JSX rewritten too.
// Node strips types but takes no JSX and acorn takes neither. Every character stays where it was, so an offset or a
// line of the result is the file's own

type JsxName = { type: string, name: string, start: number, end: number }
type Node = { type: string, start: number, end: number, [key: string]: unknown }

const isNode = (value: unknown): value is Node => typeof value === 'object' && value !== null && typeof (value as Node).type === 'string'

// Each JSX element as an array literal of what it holds that runs: the component's name, its attributes' values and its
// children's expressions, a tag's own name, attribute names and text blanked. Strings as attributes stay
export function withoutJsx(source: string): string {
  const out = [...Array(source.length).keys()].map(at => source[at])
  const blank = (start: number, end: number) => {
    for (let at = start; at < end; at++) if (out[at] !== '\n' && out[at] !== '\r') out[at] = ' '
  }
  const keep = (start: number, end: number) => {
    for (let at = start; at < end; at++) out[at] = source[at]
  }
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(walk)
    if (!isNode(value)) return
    if (value.type === 'JSXElement' || value.type === 'JSXFragment') return element(value, false)
    for (const [key, child] of Object.entries(value)) if (key !== 'parent') walk(child)
  }
  // What sits between a container's or a spread's braces, its comments and parentheses with it
  const braced = (node: Node) => {
    keep(node.start + 1, node.end - 1)
    walk(node.expression ?? node.argument)
  }
  const value = (node: Node) => {
    if (node.type === 'JSXExpressionContainer') braced(node)
    else if (node.type === 'JSXElement' || node.type === 'JSXFragment') element(node, false)
    // A JSX string takes a line break and a lone backslash as they are, which a JavaScript string can't
    else if (!/[\\\r\n]/.test(source.slice(node.start, node.end))) keep(node.start, node.end)
  }
  function element(node: Node, inChildren: boolean): void {
    const opening = (node.openingElement ?? node.openingFragment) as Node
    const closing = (node.closingElement ?? node.closingFragment ?? null) as Node | null
    blank(node.start, node.end)
    out[node.start] = '['
    const name = opening.name as JsxName | undefined
    if (name?.type === 'JSXMemberExpression' || (name?.type === 'JSXIdentifier' && /^[A-Z_$]/.test(name.name))) keep(name.start, name.end)
    for (const attribute of (opening.attributes ?? []) as Node[]) {
      if (attribute.type === 'JSXSpreadAttribute') braced(attribute)
      else if (attribute.value) value(attribute.value as Node)
      out[attribute.start] = ','
    }
    if (closing === null) out[source.lastIndexOf('/', node.end - 1)] = ']'
    else {
      out[opening.end - 1] = ','
      for (const child of node.children as Node[]) {
        if (child.type === 'JSXElement' || child.type === 'JSXFragment') element(child, true)
        else if (child.type !== 'JSXText') {
          braced(child)
          out[child.end - 1] = ','
        }
      }
      out[closing.start] = ']'
    }
    if (inChildren) out[node.end - 1] = ','
  }
  walk(parseAst(source, { lang: 'tsx' }))
  return out.join('')
}

export function plainCode(file: string, source: string): string {
  if (file.endsWith('.js')) return source
  return stripTypeScriptTypes(file.endsWith('.tsx') ? withoutJsx(source) : source, { mode: 'strip' })
}
