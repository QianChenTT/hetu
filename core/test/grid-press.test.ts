import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Shown } from '../frontend/editor/layout/grid-page/drawing.ts'

// Presses with no DOM: one that can't hold its pointer, which no real input makes on demand, and one right after another

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('a press whose pointer can’t be held', () => {
  // The mark that keeps every frame from the pointer, after a press on a head where taking the pointer throws
  async function markedAfter(name: string) {
    vi.resetModules() // The presses held are the module's own
    const dataset: Record<string, string> = {}
    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal('document', Object.assign(new EventTarget(), { documentElement: { dataset } }))
    const { follow } = await import('../frontend/editor/layout/grid-page/press.ts')
    const on = { setPointerCapture: () => { throw new DOMException('', name) } } as unknown as Element
    follow({ grid: {} } as unknown as Shown, { pointerId: 1, pointerType: 'mouse' } as PointerEvent, { begins: () => {}, to: () => {}, end: () => {} }, { by: 4, on })
    return 'gridPress' in dataset
  }

  it('gives the frames the pointer back where it is gone already', async () => {
    expect(await markedAfter('NotFoundError')).toBe(false)
  })

  it('keeps it from them where what was pressed is gone and the button may still be down', async () => {
    expect(await markedAfter('InvalidStateError')).toBe(true)
  })
})

describe('a press right after what stood under the pointer went', () => {
  let page: EventTarget
  let heard: string[]
  let press: typeof import('../frontend/editor/layout/grid-page/press.ts')
  const dataset: Record<string, string> = {}
  beforeEach(async () => {
    vi.useFakeTimers()
    vi.resetModules() // The presses held are the module's own
    for (const mark of Object.keys(dataset)) delete dataset[mark]
    page = new EventTarget()
    heard = []
    vi.stubGlobal('document', Object.assign(new EventTarget(), { documentElement: { dataset } }))
    press = await import('../frontend/editor/layout/grid-page/press.ts')
    press.watchPresses(page as Window)
    for (const type of ['pointerdown', 'mousedown', 'mouseup', 'click', 'auxclick', 'contextmenu']) page.addEventListener(type, () => heard.push(type), true)
  })
  const tell = (type: string, detail = 1) => {
    const event = new Event(type, { cancelable: true })
    Object.defineProperties(event, { isTrusted: { value: true }, target: { value: { closest: () => null, localName: 'button' } } })
    page.dispatchEvent(Object.assign(event, { pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 0, detail }))
  }
  const click = () => {
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) tell(type)
    return heard.splice(0)
  }
  const ALL = ['pointerdown', 'mousedown', 'mouseup', 'click']

  it('does nothing and is kept from every frame, as is each one that soon after it, until a pause', () => {
    expect(click()).toEqual(ALL)
    press.movedUnder()
    expect('gridPress' in dataset).toBe(true)
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(300)
      expect(click()).toEqual([])
    }
    vi.advanceTimersByTime(399)
    expect([press.pressKept(), 'gridPress' in dataset]).toEqual([true, true])
    vi.advanceTimersByTime(1)
    expect([press.pressKept(), 'gridPress' in dataset, click()]).toEqual([false, false, ALL])
  })

  it('lets a key press a button meanwhile, whose click has no press behind it', () => {
    press.movedUnder()
    click()
    tell('click', 0)
    expect(heard).toEqual(['click'])
  })

  it('opens no menu and is no click of another button, while a menu asked for by a key opens', () => {
    press.movedUnder()
    // The browser counts no press in the menu’s own event
    const other = () => {
      for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'auxclick']) tell(type)
      tell('contextmenu', 0)
      return heard.splice(0)
    }
    expect(other()).toEqual([])
    tell('keydown')
    tell('contextmenu', 0)
    expect(heard.splice(0)).toEqual(['contextmenu'])
    expect(other()).toEqual([])
    vi.advanceTimersByTime(400)
    expect(other()).toEqual(['pointerdown', 'mousedown', 'mouseup', 'auxclick', 'contextmenu'])
  })

  it('counts from the release where what it was made under went with the button down', () => {
    dataset.gridQueueing = ''
    tell('pointerdown')
    delete dataset.gridQueueing
    vi.advanceTimersByTime(1000)
    tell('pointerup')
    heard.length = 0
    vi.advanceTimersByTime(200)
    expect(click()).toEqual([])
  })

  it('is a press of its own while what it is made under stands, however soon after the last', () => {
    dataset.gridMapped = ''
    expect([click(), click()]).toEqual([ALL, ALL])
  })
})
