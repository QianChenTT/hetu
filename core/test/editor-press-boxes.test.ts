import { describe, expect, it, vi } from 'vitest'
import { placesOf, watchOver, type Styled } from '../frontend/editor/press-boxes.ts'

// A page drawn as the editor's is, with no DOM: each element its box, its style and its children
type Fake = { box: [number, number, number, number], styled: Partial<Styled>, children: Fake[], parentElement: Fake | null, ownerDocument: unknown, url?: string, inert?: boolean }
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
const places = (lifted: Fake, topLayer: (element: Element) => boolean = () => false) => placesOf(lifted as unknown as Element, element => (element as unknown as Fake).url ?? null, element => ({ ...drawn, ...(element as unknown as Fake).styled }), topLayer)

const kanban = 'hetu://kanban.views/0123456789abcdef0123456789abcdef/board.html'
const board = 'hetu://board.views/fedcba9876543210fedcba9876543210/index.html'
const placed = { position: 'absolute', zIndex: '1' } as const

// The stage under a bar 40 high: the base, the lifted layer with what it holds and anything the stage draws over that,
// then whatever the page draws outside the stage
function page(lifted: Fake[], over: Fake[] = [], outside: Fake[] = []) {
  const layer = el([0, 40, 1000, 560], { position: 'absolute', zIndex: '1', pointerEvents: 'none' }, lifted)
  const stage = el([0, 40, 1000, 560], { position: 'relative', overflowX: 'hidden', overflowY: 'hidden', contain: 'strict' }, [
    el([0, 40, 1000, 560], { position: 'absolute', zIndex: '0' }, [el([0, 40, 300, 560])]),
    layer,
    ...over,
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

  it('takes a box over the layer in the stage and a menu or dialog outside it as over every frame', () => {
    const over = el([100, 100, 200, 100], { position: 'absolute', zIndex: '2', contain: 'paint' }, [el([100, 100, 200, 18])])
    const menu = el([0, 0, 0, 0], {}, [el([600, 30, 300, 400], { position: 'fixed', zIndex: '2147483645' }, [el([600, 30, 300, 20])])])
    const boxes = places(page([el([0, 40, 300, 560], placed, [], kanban)], [over], [menu]))
    expect(boxes[0]!.url).toBe(kanban)
    expect(boxes.slice(1)).toEqual([
      { url: null, left: 100, top: 100, width: 200, height: 100 },
      { url: null, left: 0, top: 0, width: 1000, height: 40 },
      { url: null, left: 600, top: 30, width: 300, height: 400 },
    ])
  })

  it('takes a box only where it is drawn: within the stage for what it draws over the layer, within what clips it, but one placed fixed wherever it is', () => {
    const list = el([600, 100, 300, 200], { overflowX: 'auto', overflowY: 'auto' }, [el([600, 100, 300, 900]), el([0, 500, 50, 50], { position: 'fixed' })])
    const boxes = places(page([], [el([900, 500, 300, 300], { position: 'absolute', zIndex: '2' })], [list]))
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

  it('takes what a box with no pointer events holds that does take them, as a drag\'s marks', () => {
    const boxes = places(page([], [], [el([0, 0, 1000, 600], { position: 'fixed', pointerEvents: 'none' }, [el([10, 300, 100, 100], { position: 'fixed' })])]))
    expect(boxes).toContainEqual({ url: null, left: 10, top: 300, width: 100, height: 100 })
  })

  it('takes an element in the top layer within the page and not within what clips its ancestors', () => {
    const dialog = el([100, 10, 200, 100], { position: 'absolute' })
    const clipped = (topLayer: boolean) => {
      const layer = page([], [el([0, 40, 1000, 560], { position: 'absolute', zIndex: '2', overflowX: 'hidden', overflowY: 'hidden' }, [dialog])])
      return places(layer, element => topLayer && element === (dialog as unknown as Element))
    }
    expect(clipped(false).filter(box => box.top === 10)).toEqual([])
    expect(clipped(true)).toContainEqual({ url: null, left: 100, top: 10, width: 200, height: 100 })
  })
})

describe('a frame seen only in part, whose box main is told is no wider than what is seen (D-909)', () => {
  const frame = (styled: Partial<Styled>, url = kanban, box: Fake['box'] = [100, 40, 300, 400]) => el(box, { ...placed, ...styled }, [], url)
  const framesIn = (boxes: ReturnType<typeof places>) => boxes.filter(box => box.url !== null)

  it.each([
    ['inset(10px 20px 30px 40px)', { left: 140, top: 50, width: 240, height: 360 }],
    ['inset(0px 140px 0px 0px)', { left: 100, top: 40, width: 160, height: 400 }],
    ['inset(10px 20px 30px)', { left: 120, top: 50, width: 260, height: 360 }],
    ['inset(10px 20px)', { left: 120, top: 50, width: 260, height: 380 }],
    ['inset(10.5px)', { left: 110.5, top: 50.5, width: 279, height: 379 }],
    ['none', { left: 100, top: 40, width: 300, height: 400 }],
  ])('cuts the box to clip-path %s', (clipPath, seen) => {
    expect(framesIn(places(page([frame({ clipPath })])))).toEqual([{ url: kanban, ...seen }])
  })

  it('never makes the box wider than the frame for a cut that reaches out of it', () => {
    expect(framesIn(places(page([frame({ clipPath: 'inset(-50px)' })])))).toEqual([{ url: kanban, left: 100, top: 40, width: 300, height: 400 }])
  })

  it('leaves out a frame cut away whole, and what stands under the part cut away has it to itself', () => {
    expect(framesIn(places(page([frame({ clipPath: 'inset(0px 0px 0px 300px)' })])))).toEqual([])
    const boxes = places(page([frame({}, board), frame({ clipPath: 'inset(0px 0px 0px 100px)' })]))
    expect(boxes.slice(0, 2)).toEqual([{ url: board, left: 100, top: 40, width: 300, height: 400 }, { url: kanban, left: 200, top: 40, width: 200, height: 400 }])
  })

  // The frame has no box, so any press ends its let-in, and its whole box still stands over a frame under it
  it.each<Partial<Styled>>([
    { clipPath: 'inset(50%)' }, { clipPath: 'inset(10px 20px round 4px)' }, { clipPath: 'inset(calc(50% - 10px) 0px)' }, { clipPath: 'inset(1px 1px 1px 1px 1px)' },
    { clipPath: 'circle(50px at 10px 10px)' }, { clipPath: 'polygon(0px 0px, 10px 0px, 10px 10px)' }, { clipPath: 'url("#cut")' }, { clipPath: 'content-box' }, { clipPath: '' },
    { clip: 'rect(0px, 10px, 10px, 0px)' }, { borderRadius: '8px' }, { transform: 'matrix(0.5, 0, 0, 0.5, 0, 0)' }, { rotate: '45deg' }, { scale: '0.5' }, { zoom: '2' },
  ])('gives a frame no box where what is seen of it can\'t be read: %o', styled => {
    const boxes = places(page([frame({}, board), frame(styled)]))
    expect(boxes.slice(0, 2)).toEqual([{ url: board, left: 100, top: 40, width: 300, height: 400 }, { url: null, left: 100, top: 40, width: 300, height: 400 }])
    expect(framesIn(boxes)).toHaveLength(1)
  })

  // Chromium gives a press there to what is under it, or to a frame nobody sees once it is faded to nothing
  it.each<[string, Partial<Styled>, boolean?]>([
    ['no pointer events', { pointerEvents: 'none' }], ['hidden', { visibility: 'hidden' }], ['collapsed', { visibility: 'collapse' }], ['inert', {}, true], ['faded to nothing', { opacity: '0' }],
  ])('gives a frame that takes no press no box, its place counting as drawn over what is under it: %s', (_, styled, inert = false) => {
    const boxes = places(page([frame({}, board), Object.assign(frame(styled), { inert })]))
    expect(boxes.slice(0, 2)).toEqual([{ url: board, left: 100, top: 40, width: 300, height: 400 }, { url: null, left: 100, top: 40, width: 300, height: 400 }])
    expect(framesIn(boxes)).toHaveLength(1)
  })

  it('keeps the box of a frame part faded, which is seen and takes the press, and of one on a layer that takes none itself', () => {
    expect(framesIn(places(page([frame({ opacity: '0.05' })])))).toHaveLength(1)
  })

  it('gives no frame a box while what holds them is inert or faded to nothing', () => {
    const held = (change: (holders: Fake[]) => void) => {
      const layer = page([frame({})])
      const stage = layer.parentElement!
      change([layer, stage, stage.parentElement!])
      return framesIn(places(layer))
    }
    for (const at of [0, 1, 2]) {
      expect(held(holders => { holders[at]!.inert = true })).toEqual([])
      expect(held(holders => { holders[at]!.styled.opacity = '0' })).toEqual([])
    }
  })

  it('cuts it by what holds it too: a clip on the layer, the stage or the page, and gives it no box where one can\'t be read', () => {
    const held = (holder: 'layer' | 'stage' | 'body', styled: Partial<Styled>) => {
      const layer = page([frame({})])
      const stage = layer.parentElement!
      Object.assign({ layer, stage, body: stage.parentElement! }[holder].styled, styled)
      return framesIn(places(layer))
    }
    for (const holder of ['layer', 'stage'] as const) expect(held(holder, { clipPath: 'inset(20px 700px 0px 150px)' })).toEqual([{ url: kanban, left: 150, top: 60, width: 150, height: 380 }])
    expect(held('body', { clipPath: 'inset(0px 0px 300px)' })).toEqual([{ url: kanban, left: 100, top: 40, width: 300, height: 260 }])
    for (const holder of ['layer', 'stage', 'body'] as const) {
      expect(held(holder, { clipPath: 'circle(50px)' })).toEqual([])
      expect(held(holder, { transform: 'matrix(0.5, 0, 0, 0.5, 0, 0)' })).toEqual([])
    }
  })

  it('cuts a frame reaching out of the stage by both the stage and its own cut', () => {
    expect(framesIn(places(page([frame({ clipPath: 'inset(10px 0px 0px 20px)' }, kanban, [800, 400, 300, 400])])))).toEqual([{ url: kanban, left: 820, top: 410, width: 180, height: 190 }])
  })

  it('cuts it to the layer once that clips what it holds', () => {
    const layer = page([frame({})])
    layer.box = [0, 40, 250, 300]
    expect(framesIn(places(layer))[0]).toMatchObject({ width: 300, height: 400 })
    layer.styled.overflowX = layer.styled.overflowY = 'hidden'
    expect(framesIn(places(layer))).toEqual([{ url: kanban, left: 100, top: 40, width: 150, height: 300 }])
  })

  it('takes the whole box of anything else drawn over a frame, however it is cut', () => {
    const boxes = places(page([frame({}), el([100, 40, 300, 100], { ...placed, zIndex: '2', clipPath: 'inset(0px 0px 0px 200px)' })]))
    expect(boxes[1]).toEqual({ url: null, left: 100, top: 40, width: 300, height: 100 })
  })
})

describe('how main hears of a box drawn without a press', () => {
  it('calls changed from the observer\'s own callback, with no wait for a frame', () => {
    let deliver: (records: { target: unknown }[]) => void = () => undefined
    vi.stubGlobal('MutationObserver', class { constructor(callback: typeof deliver) { deliver = callback } observe() {} })
    const raf = vi.fn()
    vi.stubGlobal('requestAnimationFrame', raf)
    const layer = { contains: (target: unknown) => target === 'inside' }
    const changed = vi.fn()
    watchOver({} as HTMLElement, [layer as unknown as Element], changed)
    deliver([{ target: 'inside' }])
    expect(changed).not.toHaveBeenCalled()
    deliver([{ target: 'inside' }, { target: 'menu' }])
    expect(changed).toHaveBeenCalledTimes(1)
    expect(raf).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('calls changed for a mark on the page\'s root or on a layer itself, which can change what frames take, and not for what a layer holds', () => {
    let deliver: (records: { type: string, target: unknown }[]) => void = () => undefined
    const watched: unknown[] = []
    vi.stubGlobal('MutationObserver', class { constructor(callback: typeof deliver) { deliver = callback } observe(target: unknown, options: { attributes?: boolean }) { if (options.attributes) watched.push(target) } })
    const layer: { contains(target: unknown): boolean } = { contains: target => target === layer || target === 'inside' }
    const changed = vi.fn()
    const root = 'html'
    const body = { parentElement: root } as unknown as HTMLElement
    watchOver(body, [layer as unknown as Element], changed)
    expect(watched).toEqual([body, root])
    deliver([{ type: 'attributes', target: root }])
    expect(changed).toHaveBeenCalledTimes(1)
    deliver([{ type: 'attributes', target: layer }])
    expect(changed).toHaveBeenCalledTimes(2)
    deliver([{ type: 'childList', target: layer }, { type: 'attributes', target: 'inside' }])
    expect(changed).toHaveBeenCalledTimes(2)
    vi.unstubAllGlobals()
  })
})
