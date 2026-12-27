import type { UiNode } from '../../../api/ui.ts'
import type { TreeView } from '../draw.ts'

// The one way the page's layers learn from whatever lays out the windows where everything goes. The layers put root in
// the base layer, then lay each view, frame, title and editor over the element named for it. They keep focus, tell main
// where the frames sit and draw the plain layout themselves, so what stands behind this only draws boxes

// A place in what is drawn: the slot, editor or title it is for and the element whose box that takes
export type Placeholder = { node: UiNode, element: HTMLElement }

export type WindowSource = {
  readonly root: HTMLElement
  // Every place inside root in the order drawn, read anew each time the layers place
  placeholders(): Placeholder[]
}

// The columns, by the skeleton their layout drew
export const columnsSource = (skeleton: Pick<TreeView, 'root' | 'placeholders'>): WindowSource => ({
  root: skeleton.root,
  placeholders: () => [...skeleton.placeholders.values()],
})

// A slot, editor or title that says what goes there
function named(node: UiNode): boolean {
  if (typeof node.id !== 'string') return false
  if (node.kind === 'slot') return node.items === true || typeof node.instance === 'string'
  if (node.kind === 'editor') return typeof node.instance === 'string'
  return node.kind === 'title' && typeof node.of === 'string'
}

// The places the source names. Throws when the source does or its answer can't be laid over: no list, a node that names
// nothing or an element root doesn't hold, which would have no box. An answer with no places is one
export function placeholdersOf(source: WindowSource): Placeholder[] {
  const { root } = source
  const placeholders = source.placeholders()
  if (!root.contains(root) || !Array.isArray(placeholders)) throw new Error('the layout answered no places')
  for (const { node, element } of placeholders) {
    if (!named(node) || !root.contains(element)) throw new Error(`the layout answered a place nothing can be laid over: ${node.kind} ${node.id}`)
  }
  return placeholders
}
