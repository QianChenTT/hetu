import { describe, expect, it } from 'vitest'
import type { UiNode } from '../api/ui.ts'
import { columnsSource, type Page, placeholdersOf, type WindowSource } from '../frontend/editor/layout/window-source.ts'

// An element that knows only what it holds
type Box = { held: Box[], contains(other: unknown): boolean }
const box = (...held: Box[]): Box => ({
  held,
  contains(other) {
    return other === this || this.held.some(each => each.contains(other))
  },
})
const sourceOf = (root: unknown, placeholders: () => unknown) => ({ root, placeholders }) as WindowSource
const slot = { kind: 'slot', id: 's', instance: 'v1' }

describe('what the layers take from whatever lays out the windows', () => {
  it('takes the columns\' skeleton and each place in it in the order drawn, read anew each time', () => {
    const [first, second, third] = [box(), box(), box()]
    const root = box(first, box(second), third)
    const held = new Map<string, { node: UiNode, element: HTMLElement }>()
    const source = columnsSource({ root: root as unknown as HTMLElement, placeholders: held })
    expect(source.root).toBe(root)
    expect(placeholdersOf(source)).toEqual([])
    const add = (node: object, element: Box) => held.set((node as { id: string }).id, { node: node as UiNode, element: element as unknown as HTMLElement })
    add({ kind: 'title', id: 't-v1', of: 'v1' }, second)
    add(slot, first)
    add({ kind: 'editor', id: 'e', instance: 'current' }, third)
    expect(placeholdersOf(source)).toEqual([...held.values()])
  })

  it('reads a skeleton drawn again, whose places are a new list', () => {
    const inside = box()
    const skeleton = { root: box(inside) as unknown as HTMLElement, placeholders: new Map<string, { node: UiNode, element: HTMLElement }>() }
    const source = columnsSource(skeleton)
    skeleton.placeholders = new Map([['s', { node: slot as UiNode, element: inside as unknown as HTMLElement }]])
    expect(placeholdersOf(source)).toHaveLength(1)
  })

  it('takes a slot for the items and an answer with no places, as a map over the windows gives', () => {
    const inside = box()
    expect(placeholdersOf(sourceOf(box(inside), () => [{ node: { kind: 'slot', id: 'i', items: true }, element: inside }]))).toHaveLength(1)
    expect(placeholdersOf(sourceOf(box(), () => []))).toEqual([])
  })

  it('throws what the layout threw', () => {
    expect(() => placeholdersOf(sourceOf(box(), () => { throw new Error('made to fail') }))).toThrow('made to fail')
  })

  it.each<[string, unknown]>([
    ['nothing', undefined], ['no list', { 0: 'x', length: 1 }], ['text', 'slot'], ['a place of nothing', [null]], ['a place with no node', [{ element: 'inside' }]],
    ['a place with no element', [{ node: slot }]], ['an element held nowhere', [{ node: slot, element: 'outside' }]],
    ['a node of another kind', [{ node: { kind: 'text', id: 's', text: 'x' }, element: 'inside' }]], ['a node with no id', [{ node: { kind: 'slot', instance: 'v1' }, element: 'inside' }]],
    ['a slot for no view', [{ node: { kind: 'slot', id: 's' }, element: 'inside' }]], ['a title of nothing', [{ node: { kind: 'title', id: 't' }, element: 'inside' }]],
    ['an editor of nothing', [{ node: { kind: 'editor', id: 'e', instance: null }, element: 'inside' }]],
    ['one bad place after a good one', [{ node: slot, element: 'inside' }, { node: slot, element: 'outside' }]],
  ])('refuses %s', (_what, answer) => {
    const elements: Record<string, Box> = { inside: box(), outside: box() }
    const root = box(elements.inside!)
    const made = Array.isArray(answer)
      ? (answer as ({ node?: unknown, element?: string } | null)[]).map(each => (each === null ? null : { ...each, element: elements[each.element ?? ''] }))
      : answer
    expect(() => placeholdersOf(sourceOf(root, () => made))).toThrow()
  })

  it('refuses places it could read only once', () => {
    const inside = box()
    expect(() => placeholdersOf(sourceOf(box(inside), () => [{ node: slot, element: inside }].values()))).toThrow('no places')
  })

  it.each([undefined, null, {}])('refuses a root that is no element: %s', root => {
    expect(() => placeholdersOf(sourceOf(root, () => []))).toThrow()
  })
})

describe('what the page holds an answer to', () => {
  const base = box()
  const text = { contains: (other: unknown) => other === text, parentElement: null }
  const page = { base, isElement: (value: unknown) => value !== text, holds: (instance: string) => instance === 'v1' } as unknown as Page
  const [body, head, more] = [box(), box(), box()]
  const root = Object.assign(box(body, head, more, text as unknown as Box), { parentElement: null as unknown })
  const note = { node: { kind: 'editor', id: 'e', instance: 'current' }, element: body }
  const view = { node: slot, element: head }
  const answered = (places: unknown[], namesAll = true, at: unknown = root) => placeholdersOf({ ...sourceOf(at, () => places), ...(namesAll ? { namesAll: true as const } : {}) }, page)

  it('takes a view that is there and the note, before the root is in the page and after', () => {
    expect(answered([note, view])).toHaveLength(2)
    root.parentElement = base
    expect(answered([note, view])).toHaveLength(2)
    root.parentElement = null
  })

  it.each<[string, unknown[]]>([
    ['a text node for a place', [note, { node: slot, element: text }]], ['two places of one id', [note, view, { node: slot, element: more }]],
  ])('refuses %s, whoever lays out the windows', (_what, places) => {
    expect(() => answered(places, true)).toThrow()
    expect(() => answered(places, false)).toThrow()
  })

  it.each<[string, unknown]>([
    ['the page around the base layer', Object.assign(box(base, body, head), { parentElement: null })],
    ['an element the page has elsewhere', Object.assign(box(body, head), { parentElement: box() })],
  ])('refuses %s as what goes in the base layer', (_what, at) => {
    expect(() => answered([note, view], true, at)).toThrow('no element of its own')
    expect(() => answered([note, view], false, at)).toThrow('no element of its own')
  })

  it('refuses a text node as what goes in the base layer', () => {
    expect(() => answered([], false, text)).toThrow('no element of its own')
  })

  it.each<[string, unknown[]]>([
    ['a place for a view that isn\'t there', [note, view, { node: { kind: 'slot', id: 'g', instance: 'v9' }, element: more }]],
    ['a list with no place for the note', [view]], ['nothing', []],
  ])('refuses %s from the grid alone, as the columns answer that with nothing wrong', (_what, places) => {
    expect(() => answered(places, true)).toThrow()
    expect(answered(places, false)).toHaveLength(places.length)
  })
})
