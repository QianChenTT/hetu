import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Layer, OpenLayers, type Point } from '../frontend/ui/open-layers.ts'

// The rules every open menu, dialog, popover and list is held to, on elements that stand in for the page's. What each
// widget does with them in the built app is end to end

class El {
  readonly tagName: string
  readonly children: El[]
  isConnected = true
  focusable = true
  constructor(tagName = 'DIV', children: El[] = []) {
    this.tagName = tagName
    this.children = children
  }

  contains(other: unknown): boolean {
    return other === this || this.children.some(child => child.contains(other))
  }

  focus(): void {
    if (this.focusable) page.activeElement = this
  }
}

const html = (element: El) => element as unknown as HTMLElement
const body = new El('BODY')
const page = Object.assign(new EventTarget(), { activeElement: body as El | null, under: null as El | null, elementFromPoint: (): El | null => page.under })
const focusBack = vi.fn<() => void>()
let layers: OpenLayers

beforeEach(() => {
  page.activeElement = body
  page.under = null
  focusBack.mockReset()
  vi.stubGlobal('document', page)
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('location', { origin: 'hetu://editor' })
  layers = new OpenLayers(html(new El()), focusBack)
})
afterEach(() => vi.unstubAllGlobals())

// A layer that closes as its widget would, its elements its own
function made(parent: Layer | null = null) {
  const content = new El()
  const trigger = new El('BUTTON')
  const layer = new Layer()
  layer.setContent(html(content))
  layer.setTrigger(html(trigger))
  layer.parent = parent
  let stop: (() => void) | null = null
  const closed = vi.fn<() => void>(() => {
    stop?.()
    stop = null
  })
  layer.close = closed
  return { layer, content, trigger, closed, open: () => { stop = layers.opened(layer) } }
}

const escape = (over: Partial<KeyboardEvent> = {}) => {
  const claimed = vi.fn<() => void>()
  const event = { key: 'Escape', defaultPrevented: false, isTrusted: true, isComposing: false, repeat: false, preventDefault: claimed, ...over }
  layers.escape(event)
  return claimed.mock.calls.length
}
// The press as main reports it, and as the page itself feels it
const press = (point: Point, down = true) => layers.pushed({ down, ...point })
const feel = (point: Point, isTrusted = true) => layers.feel({ clientX: point.x, clientY: point.y, isTrusted, target: page.under as unknown as EventTarget | null })
const at = (x: number, y = 0): Point => ({ x, y })

describe('Escape', () => {
  it('closes the one opened last alone, one a press, and is claimed', () => {
    const [first, second] = [made(), made()]
    first.open()
    second.open()
    expect(escape()).toBe(1)
    expect([first.closed.mock.calls.length, second.closed.mock.calls.length]).toEqual([0, 1])
    expect(escape()).toBe(1)
    expect(first.closed).toHaveBeenCalledOnce()
    expect(escape()).toBe(0)
  })

  it('closes nothing when a handler claimed it, a script made it, an input method composes with it or it is another key', () => {
    const one = made()
    one.open()
    for (const over of [{ defaultPrevented: true }, { isTrusted: false }, { isComposing: true }, { key: 'Enter' }]) expect(escape(over), JSON.stringify(over)).toBe(0)
    expect(one.closed).not.toHaveBeenCalled()
  })

  it('held down is claimed and closes nothing more', () => {
    const one = made()
    one.open()
    expect(escape({ repeat: true })).toBe(1)
    expect(one.closed).not.toHaveBeenCalled()
  })
})

describe('a press main reports', () => {
  it('closes each layer it was outside of, and none it was inside of or on the button of', () => {
    const [one, two] = [made(), made()]
    one.open()
    two.open()
    page.under = two.content
    press(at(1))
    expect([one.closed.mock.calls.length, two.closed.mock.calls.length]).toEqual([1, 0])
    page.under = two.trigger
    press(at(2))
    expect(two.closed).not.toHaveBeenCalled()
    page.under = new El('IFRAME')
    press(at(3))
    expect(two.closed).toHaveBeenCalledOnce()
  })

  it('in a layer drawn inside another is inside both', () => {
    const outer = made()
    const inner = made(outer.layer)
    const other = made()
    outer.open()
    other.open()
    inner.open()
    page.under = inner.content
    press(at(1))
    expect([outer, inner, other].map(each => each.closed.mock.calls.length)).toEqual([0, 0, 1])
  })

  it('leaves one that keeps open on it', () => {
    const one = made()
    one.layer.keepsOnOutsidePress = true
    one.open()
    press(at(1))
    expect(one.closed).not.toHaveBeenCalled()
  })

  it.each([undefined, null, 'down', {}, { down: true }, { down: false, x: 1, y: 1 }, { key: true, url: 'hetu://kanban.views/' }, { down: true, x: '1', y: 1 }])(
    'is no press down at a point in %j', said => {
      const one = made()
      one.open()
      layers.pushed(said)
      expect(one.closed).not.toHaveBeenCalled()
    })

  it('that opened a layer and is reported only afterwards leaves it open, and the next one at the same point closes it', () => {
    const one = made()
    feel(at(10))
    one.open()
    press(at(11))
    expect(one.closed).not.toHaveBeenCalled()
    feel(at(10))
    press(at(10))
    expect(one.closed).toHaveBeenCalledOnce()
  })

  // A click on an option closes its list before main's word of it comes, with the page under it by then
  it('is judged by what was under it as it went down, whatever the page did since', () => {
    const outer = made()
    const inner = made(outer.layer)
    const other = made()
    other.open()
    outer.open()
    inner.open()
    page.under = inner.content
    feel(at(10))
    inner.closed()
    inner.closed.mockClear()
    page.under = new El()
    press(at(10))
    expect([outer, inner, other].map(each => each.closed.mock.calls.length)).toEqual([0, 0, 1])
  })

  it('reported before the page feels it spares nothing the same press opens from the next one', () => {
    const one = made()
    press(at(10))
    feel(at(10))
    one.open()
    press(at(10))
    expect(one.closed).toHaveBeenCalledOnce()
  })

  it('somewhere else, or a press a script made, spares nothing', () => {
    const [one, two] = [made(), made()]
    feel(at(10))
    one.open()
    press(at(13))
    expect(one.closed).toHaveBeenCalledOnce()
    feel(at(20), false)
    two.open()
    press(at(20))
    expect(two.closed).toHaveBeenCalledOnce()
  })
})

describe('focus once a layer closed', () => {
  const settled = () => new Promise(resolve => setTimeout(resolve, 0))

  it('goes from inside it, or from nowhere, to its button', async () => {
    for (const from of ['inside', 'nowhere']) {
      const one = made()
      one.open()
      page.activeElement = from === 'inside' ? one.content : body
      escape()
      await settled()
      expect(page.activeElement, from).toBe(one.trigger)
    }
    expect(focusBack).not.toHaveBeenCalled()
  })

  it('never goes to a frame that held it, with no button left or none at all', async () => {
    for (const trigger of ['gone', 'none']) {
      const one = made()
      one.trigger.isConnected = false
      if (trigger === 'none') one.layer.setTrigger(null)
      const frame = new El('IFRAME')
      const focus = vi.spyOn(frame, 'focus')
      page.activeElement = frame
      one.open()
      page.activeElement = one.content
      escape()
      await settled()
      expect(focus, trigger).not.toHaveBeenCalled()
      expect(focusBack, trigger).toHaveBeenCalledOnce()
      focusBack.mockClear()
    }
  })

  it('goes back to what opened the one it was opened from, a menu that closed as it opened', async () => {
    const menu = made()
    const focus = vi.spyOn(menu.trigger, 'focus')
    menu.open()
    page.activeElement = body
    const dialog = made()
    dialog.layer.setTrigger(null)
    menu.closed()
    dialog.open()
    await settled()
    expect(focus).not.toHaveBeenCalled()
    page.activeElement = dialog.content
    escape()
    await settled()
    expect(page.activeElement).toBe(menu.trigger)
  })

  it('goes past an opener in a layer still open, to that one\'s button, once the opener went', async () => {
    const outer = made()
    const item = new El('BUTTON')
    outer.content.children.push(item)
    outer.open()
    page.activeElement = item
    const dialog = made()
    dialog.layer.setTrigger(null)
    dialog.open()
    item.isConnected = false
    page.activeElement = dialog.content
    escape()
    await settled()
    expect(page.activeElement).toBe(outer.trigger)
  })

  it('goes to the page\'s own place when nothing that opened it takes focus', async () => {
    const one = made()
    one.trigger.focusable = false
    one.open()
    page.activeElement = one.content
    escape()
    await settled()
    expect(focusBack).toHaveBeenCalledOnce()
  })

  it('goes to the page\'s own place from anywhere for one that returns it there, but for another open layer and after a press', async () => {
    for (const from of ['inside', 'elsewhere', 'a frame']) {
      const one = made()
      one.layer.returnsToPage = true
      page.activeElement = new El('BUTTON')
      one.open()
      page.activeElement = from === 'inside' ? one.content : new El(from === 'a frame' ? 'IFRAME' : 'BUTTON')
      escape()
      await settled()
      expect(focusBack, from).toHaveBeenCalledOnce()
      focusBack.mockClear()
    }
    const [one, other] = [made(), made()]
    other.open()
    one.layer.returnsToPage = true
    one.open()
    page.activeElement = other.content
    escape()
    await settled()
    expect(focusBack).not.toHaveBeenCalled()
    const pressed = made()
    pressed.layer.returnsToPage = true
    pressed.open()
    page.activeElement = body
    press(at(1))
    await settled()
    expect(pressed.closed).toHaveBeenCalledOnce()
    expect(focusBack).not.toHaveBeenCalled()
  })

  // Both in one draw, as the page has one open in place of the other
  it('stays in the layer that opened in place of one that returns it to the page', async () => {
    const [one, next] = [made(), made()]
    one.layer.returnsToPage = true
    one.open()
    one.closed()
    page.activeElement = body
    next.open()
    page.activeElement = next.content
    await settled()
    expect(focusBack).not.toHaveBeenCalled()
  })

  it('stays where the human put it, elsewhere in the page or by the press that closed it', async () => {
    const one = made()
    one.open()
    const note = new El()
    page.activeElement = note
    escape()
    await settled()
    expect(page.activeElement).toBe(note)
    const two = made()
    two.open()
    page.activeElement = two.content
    press(at(1))
    await settled()
    expect(page.activeElement).toBe(two.content)
    expect(focusBack).not.toHaveBeenCalled()
  })
})

describe('an effect run twice', () => {
  it('leaves a layer open once, with focus kept in it', async () => {
    const one = made()
    layers.opened(one.layer)()
    const stop = layers.opened(one.layer)
    one.layer.close = vi.fn<() => void>(stop)
    page.activeElement = one.content
    await Promise.resolve()
    expect(page.activeElement).toBe(one.content)
    expect(escape()).toBe(1)
    expect(escape()).toBe(0)
  })

  it('listens once, and not at all after its end', () => {
    const one = made()
    one.open()
    const said = () => window.dispatchEvent(Object.assign(new Event('message'), { source: window, origin: 'hetu://editor', data: { hetu: 'press', press: { down: true, ...at(1) } } }))
    one.layer.close = vi.fn<() => void>()
    layers.start()()
    said()
    expect(one.layer.close).not.toHaveBeenCalled()
    layers.start()
    said()
    expect(one.layer.close).toHaveBeenCalledOnce()
  })
})

describe('where layers are drawn', () => {
  it('is an element of the page that is not the whole of it', () => {
    const out = new El()
    out.isConnected = false
    for (const element of [out, body]) expect(() => new OpenLayers(html(element), focusBack)).toThrow('an element of their own')
  })
})
