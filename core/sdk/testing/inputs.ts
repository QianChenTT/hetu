import type { shortcutOf } from '../../api/keys.ts'
import { nodeIn, noteOn, type UiNode } from '../../api/ui.ts'
import { type EnterInput, type EnterKey, RowEnter } from '../../frontend/editor/row-enter.ts'

// The text in the inputs of a plugin's trees as the fake drawer's human types it, and which note Enter in one opens, by
// the code hetu's drawer decides it with. A draw changes an input's text only when it changes the value it draws, as in
// hetu's drawer

const plain: EnterKey = { key: 'Enter', isTrusted: true, repeat: false, isComposing: false, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }

export class FakeInputs {
  // By instance and node: the value last drawn and the text the input holds
  private readonly texts = new Map<string, { drawn: string, text: string }>()
  private readonly enters = new Map<string, RowEnter>()
  private acts = 0

  // The human did anything else, which ends an Enter waiting for its rows
  acted(): void {
    this.acts++
  }

  clear(): void {
    this.texts.clear()
    this.enters.clear()
  }

  // False when the tree draws no such input that takes text
  typed(instance: string, node: string, text: string): boolean {
    const held = this.texts.get(`${instance} ${node}`)
    if (held === undefined) return false
    this.acted()
    held.text = text
    return true
  }

  // Enter went down in the input: its text, and the note to open now, null for none or not yet. Null for no such input
  entered(instance: string, node: string, tree: UiNode | null, key: Partial<EnterKey>): { text: string, note: string | null } | null {
    const pressed = { ...plain, ...key }
    if (!pressed.repeat) this.acted()
    const at = this.now(instance, node, tree)
    if (at === null) return null
    const enter = this.enters.get(instance) ?? new RowEnter(() => Date.now())
    this.enters.set(instance, enter)
    return { text: at.text, note: enter.pressed(node, pressed, at) }
  }

  // The instance's tree was drawn: the note an Enter waiting for it opens now, null for none
  drawn(instance: string, tree: UiNode | null): string | null {
    const inputs = new Map(inputsIn(tree).map(input => [`${instance} ${input.id}`, input.value]))
    for (const key of this.texts.keys()) if (key.startsWith(`${instance} `) && !inputs.has(key)) this.texts.delete(key)
    for (const [key, value] of inputs) if (this.texts.get(key)?.drawn !== value) this.texts.set(key, { drawn: value, text: value })
    return this.enters.get(instance)?.drawn(node => this.now(instance, node, tree))?.note ?? null
  }

  private now(instance: string, node: string, tree: UiNode | null): EnterInput | null {
    const text = this.texts.get(`${instance} ${node}`)?.text
    const input = nodeIn(tree, node)
    return text === undefined || input?.kind !== 'input' ? null : { text, enter: input.enter, note: row => noteOn(tree, row), acts: this.acts }
  }
}

// Where a view's shortcut puts focus: in the input it declares, or on the view while the tree draws none that takes text
export function focusIn(tree: UiNode | null, opens: ReturnType<typeof shortcutOf>): 'input' | 'view' | null {
  if (opens === null) return null
  const node = nodeIn(tree, opens.focus)
  return node?.kind === 'input' && node.disabled !== true ? 'input' : 'view'
}

// The inputs of a tree the human can type in
function inputsIn(tree: UiNode | null): Extract<UiNode, { kind: 'input' }>[] {
  if (tree === null) return []
  if (tree.kind === 'input') return tree.disabled === true ? [] : [tree]
  const kids = 'children' in tree ? tree.children ?? [] : tree.kind === 'list' ? tree.rows : []
  return kids.flatMap(inputsIn)
}
