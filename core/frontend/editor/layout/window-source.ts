import type { UiNode } from '../../../api/ui.ts'
import type { Rect } from '../drag.ts'
import type { TreeView } from '../draw.ts'

// The one way the page's layers learn from whatever lays out the windows where everything goes. The layers put root in
// the base layer, then lay each view, frame, title and editor over the element named for it. They keep focus, tell main
// where the frames sit and draw the plain layout themselves, so what stands behind this only draws boxes

// A place in what is drawn: the slot, editor or title it is for and the element whose box that takes
// closing is there while its window closes or opens: the box it is seen through and how far it is faded, 1 for not at all
export type Placeholder = { node: UiNode, element: HTMLElement, closing?: { through: HTMLElement, fade: number } }

export type WindowSource = {
  readonly root: HTMLElement
  // Every place inside root in the order drawn, read anew each time the layers place
  placeholders(): Placeholder[]
  // Every view it names runs and the note always has a place, or its answer is a failed one. The columns can name a view that
  // closed a moment ago, and show a view in the note's place
  readonly namesAll?: true
  // The box of a strip of tabs by the id the columns' skeleton gives it, absent for the columns
  strip?(id: string): HTMLElement | null
  // Whether the windows move, by a pointer or by themselves. Plugins hear of the sizes it ends at alone
  moving?(): boolean
  // Everything was laid over its places, or the plain layout drew in its stead
  placed?(): void
  // The views that wait and are seen all the same, absent for none
  waitingSeen?(): Stood
}

// Views that stand scaled over the page in no slot, each in a box of the stage and faded in by show, 0 to 1, and how far the page
// behind them is blurred and darkened by veil. Their plugins are told they aren't shown
export type Stood = { views: { instance: string, box: Rect, show: number }[], veil: number }

// What the page knows that an answer is held to: the layer root goes in, whether a value is an element of the page and whether
// a view instance is there
export type Page = { base: HTMLElement, isElement(value: unknown): boolean, holds(instance: string): boolean }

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

// Whether root can go in the base layer: an element that isn't the page's own already, which would be taken out of its place
const placeable = (root: HTMLElement, { base, isElement }: Page) => isElement(root) && !root.contains(base) && (root.parentElement === null || root.parentElement === base)

// The places the source names. Throws when the source does or its answer can't be laid over: a root the page can't take, no
// list, a node that names nothing, two of one id or an element root doesn't hold, which would have no box. An answer with no
// places is one, but not of one that names all
export function placeholdersOf(source: WindowSource, page?: Page): Placeholder[] {
  const { root } = source
  const placeholders = source.placeholders()
  if (!root.contains(root) || !Array.isArray(placeholders)) throw new Error('the layout answered no places')
  if (page !== undefined && !placeable(root, page)) throw new Error('the layout drew in no element of its own')
  const ids = new Set<string>()
  for (const { node, element } of placeholders) {
    if (!named(node) || !root.contains(element)) throw new Error(`the layout answered a place nothing can be laid over: ${node.kind} ${node.id}`)
    if (page?.isElement(element) === false) throw new Error(`the layout answered a place that is no element: ${node.kind} ${node.id}`)
    if (ids.has(node.id)) throw new Error(`the layout answered two places of one id: ${node.id}`)
    ids.add(node.id)
    if (source.namesAll === true && node.kind === 'slot' && page?.holds(node.instance ?? '') === false) throw new Error(`the layout answered a place for a view that isn't there: ${node.id}`)
  }
  if (source.namesAll === true && !placeholders.some(({ node }) => node.kind === 'editor')) throw new Error('the layout answered no place for the note')
  return placeholders
}
