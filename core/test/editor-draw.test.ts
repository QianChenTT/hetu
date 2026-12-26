import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UiNode } from '../api/ui.ts'
import { type DrawHooks, TreeView } from '../frontend/editor/draw.ts'
import { type FakeElement, FakePage } from './page-fakes.ts'

// What a draw does to focus. How it looks is end to end

let page: FakePage
beforeEach(() => {
  page = new FakePage()
  vi.stubGlobal('document', page)
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
  })
})
afterEach(() => void vi.unstubAllGlobals())

function drawn() {
  const tree = new TreeView('p', 'v1', {} as DrawHooks)
  page.body.append(tree.root as unknown as FakeElement)
  return { tree, at: (id: string) => tree.element(id) as unknown as FakeElement }
}
const box = (id: string, children: UiNode[]): UiNode => ({ kind: 'box', id, children })
const input: UiNode = { kind: 'input', id: 'field', value: '' }

describe('focus as its node is drawn again', () => {
  it('stays on an element the draw moved into another box', () => {
    const { tree, at } = drawn()
    tree.render(box('root', [box('one', [input]), box('two', [])]))
    at('field').focus()
    const was = at('field')
    tree.render(box('root', [box('one', []), box('two', [input])]))
    expect([at('field') === was, page.activeElement === was]).toEqual([true, true])
  })

  // Threats 106 and 107: a button in the input's place would hear what is typed as bindings, and Space would open its note
  it.each<UiNode>([
    { kind: 'button', id: 'field', text: '' },
    { kind: 'button', id: 'field', text: '', drag: { type: 'note', value: 'b.md' } },
    { kind: 'select', id: 'field', value: '', options: [] },
    { kind: 'checkbox', id: 'field', checked: false },
  ])('never goes to an element of another kind drawn under its id: $kind', other => {
    const { tree, at } = drawn()
    vi.spyOn(page, 'createElement').mockImplementation(name => {
      const made = FakePage.prototype.createElement.call(page, name)
      // A checkbox is read by what it holds
      return Object.assign(made, { querySelector: (kind: string) => made.children.find(each => each.localName === kind), replaceChildren() {} })
    })
    tree.render(box('root', [input]))
    at('field').focus()
    tree.render(box('root', [other]))
    expect(at('field').isConnected).toBe(true)
    expect(page.activeElement).toBe(page.body)
    // Nor does the input get it back, drawn anew
    tree.render(box('root', [input]))
    expect(page.activeElement).toBe(page.body)
  })
})
