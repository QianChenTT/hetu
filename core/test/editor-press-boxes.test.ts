import { describe, expect, it } from 'vitest'
import { placesOf, type Styled } from '../frontend/editor/press-boxes.ts'

// A page drawn as the editor's is, with no DOM: each element its box, its style and its children
type Fake = { box: [number, number, number, number], styled: Partial<Styled>, children: Fake[], parentElement: Fake | null, ownerDocument: unknown, url?: string }
const drawn: Styled = { display: 'block', position: 'static', pointerEvents: 'auto', visibility: 'visible', overflowX: 'visible', overflowY: 'visible', contain: 'none', zIndex: 'auto' }
const el = (box: Fake['box'], styled: Partial<Styled> = {}, children: Fake[] = [], url?: string): Fake => {
  const made: Fake = { box, styled, children, parentElement: null, ownerDocument: null, url }
  for (const child of children) child.parentElement = made
  return made
}
const pageOf = (body: Fake) => {
  const doc = { body, defaultView: { innerWidth: 1000, innerHeight: 600 } }
  const own = (element: Fake) => {
    element.ownerDocument = doc
    for (const child of element.children) own(child)
  }
  own(body)
  const rect = (element: Fake) => ({ left: element.box[0], top: element.box[1], width: element.box[2], height: element.box[3] })
  const real = (element: Fake): Fake & Element => Object.assign(element, { getBoundingClientRect: () => rect(element) }) as Fake & Element
  const all = (element: Fake) => {
    real(element)
    element.children.forEach(all)
  }
  all(body)
}
const places = (lifted: Fake) => placesOf(lifted as unknown as Element, element => (element as unknown as Fake).url ?? null, element => ({ ...drawn, ...(element as unknown as Fake).styled }))

const kanban = 'hetu://kanban.views/0123456789abcdef0123456789abcdef/board.html'
const board = 'hetu://board.views/fedcba9876543210fedcba9876543210/index.html'
const placed = { position: 'absolute', zIndex: '1' } as const

// The stage under a bar 40 high: the base, the lifted layer with what it holds and the overlay, then whatever the page
// draws outside the stage
function page(lifted: Fake[], overlay: Fake[] = [], outside: Fake[] = []) {
  const layer = el([0, 40, 1000, 560], { position: 'absolute', zIndex: '1', pointerEvents: 'none' }, lifted)
  const stage = el([0, 40, 1000, 560], { position: 'relative', overflowX: 'hidden', overflowY: 'hidden', contain: 'strict' }, [
    el([0, 40, 1000, 560], { position: 'absolute', zIndex: '0' }, [el([0, 40, 300, 560])]),
    layer,
    el([0, 40, 1000, 560], { position: 'absolute', zIndex: '2', pointerEvents: 'none' }, overlay),
  ])
  pageOf(el([0, 0, 1000, 600], {}, [el([0, 0, 0, 0], { display: 'contents' }, [el([0, 0, 1000, 40])]), stage, ...outside]))
  return layer
}

describe('what a press on the page could land on from the frames up, as main is told it (D-909)', () => {
  it('names each frame on screen by its URL in the order drawn, and nothing of the base layer under them', () => {
    const boxes = places(page([el([0, 40, 300, 560], placed, [], kanban), el([300, 40, 300, 560], placed, [], board)]))
    expect(boxes.filter(box => box.url !== null)).toEqual([{ url: kanban, left: 0, top: 40, width: 300, height: 560 }, { url: board, left: 300, top: 40, width: 300, height: 560 }])
    expect(boxes.filter(box => box.url === null)).toEqual([{ url: null, left: 0, top: 0, width: 1000, height: 40 }])
  })

  it('puts two frames in one place in the order drawn, the later on top, and a title or editor of a higher z-index above both', () => {
    const boxes = places(page([el([0, 40, 300, 20], { ...placed, zIndex: '2' }), el([0, 40, 300, 560], placed, [], board), el([0, 40, 300, 560], placed, [], kanban)]))
    expect(boxes.map(box => box.url)).toEqual([board, kanban, null, null])
    expect(boxes[2]).toEqual({ url: null, left: 0, top: 40, width: 300, height: 20 })
  })

  it('leaves out a frame hidden, as a tab not shown in a shared place is', () => {
    const boxes = places(page([el([0, 40, 300, 560], { ...placed, display: 'none' }, [], board), el([0, 40, 300, 560], placed, [], kanban)]))
    expect(boxes.filter(box => box.url !== null).map(box => box.url)).toEqual([kanban])
  })

  it('takes a popover in the overlay and a menu or dialog outside the stage as over every frame', () => {
    const popover = el([100, 100, 200, 100], { position: 'absolute', contain: 'paint' }, [el([100, 100, 200, 18])])
    const menu = el([0, 0, 0, 0], {}, [el([600, 30, 300, 400], { position: 'fixed', zIndex: '2147483645' }, [el([600, 30, 300, 20])])])
    const boxes = places(page([el([0, 40, 300, 560], placed, [], kanban)], [popover], [menu]))
    expect(boxes[0]!.url).toBe(kanban)
    expect(boxes.slice(1)).toEqual([
      { url: null, left: 100, top: 100, width: 200, height: 100 },
      { url: null, left: 0, top: 0, width: 1000, height: 40 },
      { url: null, left: 600, top: 30, width: 300, height: 400 },
    ])
  })

  it('takes a box only where it is drawn: within the stage for the overlay, within what clips it, but one placed fixed wherever it is', () => {
    const list = el([600, 100, 300, 200], { overflowX: 'auto', overflowY: 'auto' }, [el([600, 100, 300, 900]), el([0, 500, 50, 50], { position: 'fixed' })])
    const boxes = places(page([], [el([900, 500, 300, 300], { position: 'absolute' })], [list]))
    expect(boxes).toContainEqual({ url: null, left: 900, top: 500, width: 100, height: 100 })
    expect(boxes).toContainEqual({ url: null, left: 600, top: 100, width: 300, height: 200 })
    expect(boxes).toContainEqual({ url: null, left: 0, top: 500, width: 50, height: 50 })
    expect(boxes.some(box => box.top + box.height > 300 && box.left === 600)).toBe(false)
  })

  it('leaves out what takes no press or isn\'t drawn: no pointer events, hidden, nothing shown, and what lies within a box taken', () => {
    const boxes = places(page([el([0, 40, 300, 560], placed, [], kanban)], [], [
      el([0, 100, 300, 100], { position: 'fixed', pointerEvents: 'none' }),
      el([0, 100, 300, 100], { position: 'fixed', visibility: 'hidden' }),
      el([0, 100, 300, 100], { position: 'fixed', display: 'none' }, [el([0, 100, 300, 100], { position: 'fixed' })]),
      el([0, 100, 0, 0], { position: 'fixed' }),
    ]))
    expect(boxes.filter(box => box.url === null)).toEqual([{ url: null, left: 0, top: 0, width: 1000, height: 40 }])
  })

  it('takes what a box with no pointer events holds that does take them, as a drag\'s marks or the overlay\'s popovers', () => {
    const boxes = places(page([], [], [el([0, 0, 1000, 600], { position: 'fixed', pointerEvents: 'none' }, [el([10, 300, 100, 100], { position: 'fixed' })])]))
    expect(boxes).toContainEqual({ url: null, left: 10, top: 300, width: 100, height: 100 })
  })
})
