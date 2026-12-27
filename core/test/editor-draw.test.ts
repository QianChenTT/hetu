import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Enter, UiNode } from '../api/ui.ts'
import { type DrawHooks, TreeView } from '../frontend/editor/draw.ts'
import { type FakeElement, FakePage } from './page-fakes.ts'

// What a draw does to focus and to a list's scroll. How it looks is end to end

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

describe('the row Enter in an input stands for', () => {
  // Rows of 20 pixels in a list 100 high, each a box with its name in it
  const rows = (count: number, enter?: Enter): UiNode => box('root', [
    { kind: 'input', id: 'field', value: '', ...(enter === undefined ? {} : { enter }) },
    { kind: 'list', id: 'list', rowHeight: 20, rows: Array.from({ length: count }, (_, at) => box(`r${at}`, [{ kind: 'text', id: `n${at}`, text: `${at}` }])) },
  ])
  function listed(from: number) {
    const { tree, at } = drawn()
    tree.render(rows(50, { node: 'r0', typed: '' }))
    at('field').focus()
    Object.assign(at('list'), { clientHeight: 100, scrollTop: from })
    const to = (node: string, typed = '', count = 50) => {
      tree.render(rows(count, { node, typed }))
      return at('list').scrollTop
    }
    return { tree, at, to }
  }

  it('is scrolled into sight as the plugin names another, no further than it takes, focus staying in the input', () => {
    const { at, to } = listed(0)
    expect(['r1', 'r4', 'r5', 'r6', 'r3', 'r1', 'r49', 'r0'].map(node => to(node))).toEqual([0, 0, 20, 40, 40, 20, 900, 0])
    expect(page.activeElement).toBe(at('field'))
  })

  it('counts as one write of the draw that scrolls it', () => {
    const { tree, at } = listed(0)
    const writes = (node: string) => tree.render(rows(50, { node, typed: '' }))
    // The list's size is known from the second draw on, which draws its rows for it
    writes('r1')
    const [still, scrolled] = [writes('r2'), writes('r6')]
    expect(at('list').scrollTop).toBe(40)
    expect(scrolled - still).toBe(1)
  })

  it('is found by a node inside its row too', () => {
    expect(listed(0).to('n9')).toBe(100)
  })

  it('is scrolled back to once other text is typed, though it is the same row', () => {
    expect(listed(500).to('r0', 'a')).toBe(0)
  })

  it('is not looked for while focus is outside its input', () => {
    const { to } = listed(500)
    page.activeElement = page.body
    expect(to('r3')).toBe(500)
  })

  it('leaves the list where the human scrolled it with the same row named, one the tree lacks, none, or a list not laid out', () => {
    const { tree, at, to } = listed(500)
    expect(to('r0')).toBe(500)
    tree.refresh()
    expect(at('list').scrollTop).toBe(500)
    expect(to('gone')).toBe(500)
    tree.render(rows(50))
    expect(at('list').scrollTop).toBe(500)
    at('list').clientHeight = 0
    expect(to('r3')).toBe(500)
  })
})
