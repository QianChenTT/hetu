import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CoreViewsPlugin } from '../api/actions.ts'
import type { Layout } from '../frontend/editor/layout/layout.ts'
import { LAYOUT_OWNER, SKELETON, UiPort } from '../frontend/editor/ui-port.ts'

// The layout's calls that throw while named here, each before the layout's own code runs
const failing = vi.hoisted(() => new Set<string>())
vi.mock('../frontend/editor/layout/layout.ts', async real => {
  const actual = await real<typeof import('../frontend/editor/layout/layout.ts')>()
  return {
    ...actual,
    startLayout: (options: Parameters<typeof actual.startLayout>[0]): Layout => {
      const layout = actual.startLayout(options)
      return Object.fromEntries(Object.entries(layout).map(([name, call]) => [name, (...args: unknown[]) => {
        if (failing.has(name)) throw new Error(`${name} failed`)
        return (call as (...args: unknown[]) => void)(...args)
      }])) as Layout
    },
  }
})

afterEach(() => {
  failing.clear()
  vi.restoreAllMocks()
})

const board: CoreViewsPlugin = {
  plugin: 'kanban', name: 'Kanban', running: true, worker: true, theme: null, views: { board: { title: 'Board', kind: 'view' } },
}

function drawn() {
  const told = { changed: 0 }
  const ui = new UiPort({
    send: () => {},
    reach: async () => ({ read: false, list: false, verbs: [] }),
    turn: async () => true,
    hooks: { drawn() {}, changed: () => void told.changed++, arranged() {}, showNote() {}, focusOpened() {}, post: () => null, open: async () => {} },
    normal: key => key,
    reserved: () => false,
  })
  ui.views.declared([board])
  ui.held('kanban', ['ui.view'])
  const state = (width: number) => ({ width, height: 900, views: ui.views.list([]), editors: ['n1'], current: 'n1', slots: {} })
  ui.arrangementLoaded(null)
  ui.state(state(1400))
  return { ui, told, state }
}

describe("the drawer's layout failing", () => {
  it('says no view is in front in main while the plain layout draws (EP-95.2)', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { ui, state } = drawn()
    ui.viewDropped('v1', 'main', 0, 0)
    expect(ui.viewInMain()).toBe('kanban/board')
    failing.add('state')
    ui.state(state(1300))
    expect(ui.viewInMain()).toBeNull()
  })

  const calls: [string, (ui: UiPort) => void][] = [
    ['state', ui => ui.state({ width: 1300, height: 900, views: ui.views.list([]), editors: ['n1'], current: 'n1', slots: {} })],
    ['drop', ui => ui.viewDropped('v1', 'right', 1, 0)],
    ['event', ui => ui.nodeEvent(LAYOUT_OWNER, SKELETON, 'bottom-toggle', 'click')],
    ['resized', ui => ui.resized(LAYOUT_OWNER, SKELETON, 'columns', [300, 1100])],
  ]
  for (const [name, call] of calls) {
    it(`draws the plain layout once ${name} throws, logs it, and its own again at the next good draw`, () => {
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
      const { ui, told, state } = drawn()
      expect(ui.drawing()).toBe('hetu')
      const before = told.changed
      failing.add(name)
      call(ui)
      expect(ui.drawing()).toBe(null)
      expect(told.changed).toBe(before + 1)
      expect(logged).toHaveBeenCalledTimes(1)
      expect(String(logged.mock.calls[0]?.join(' '))).toContain(`${name} failed`)
      failing.clear()
      ui.state(state(1200))
      expect(ui.drawing()).toBe('hetu')
    })
  }

  it('draws the plain layout once the layers refuse the layout\'s places, logs it, and its own again only once the window, its views or its notes change', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { ui, told, state } = drawn()
    const before = told.changed
    ui.placesRefused(new Error('a box it holds nowhere'))
    expect(ui.drawing()).toBe(null)
    expect(ui.viewInMain()).toBeNull()
    expect(told.changed).toBe(before + 1)
    expect(String(logged.mock.calls[0]?.join(' '))).toContain('a box it holds nowhere')
    // The plain layout's own sizes ask for nothing new, or the two would draw in turn for good
    ui.state({ ...state(1400), slots: { plain: { width: 900, height: 900 } } })
    expect(ui.drawing()).toBe(null)
    ui.state(state(1200))
    expect(ui.drawing()).toBe('hetu')
  })

  it('hears new sizes again once its places were laid, though nothing else changed since they were refused', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { ui, state } = drawn()
    ui.placesRefused(new Error('a box it holds nowhere'))
    ui.state(state(1400))
    // The human's own act draws it again, and its places are laid
    ui.viewDropped('v1', 'right', 1, 0)
    expect(ui.drawing()).toBe('hetu')
    failing.add('state')
    ui.state({ ...state(1400), slots: { s: { width: 300, height: 900 } } })
    expect(ui.drawing()).toBe(null)
  })
})

describe('a layout given in the columns\' place', () => {
  it('is told who asked for a view: the human by a menu, or the plugin itself', async () => {
    const asked: unknown[][] = []
    const quiet = () => {}
    const ui = new UiPort({
      send: quiet, reach: async () => ({ read: false, list: false, verbs: [] }), turn: async () => true, normal: key => key, reserved: () => false,
      hooks: { drawn: quiet, changed: quiet, arranged: quiet, showNote: quiet, focusOpened: quiet, post: () => null, open: async () => {} },
      layout: () => ({ loaded: quiet, state: quiet, drop: quiet, noteOpened: quiet, viewInMain: () => null, open: (...args) => void asked.push(args), close: quiet, resized: quiet, event: quiet }),
    })
    ui.views.declared([board])
    ui.held('kanban', ['ui.view'])
    ui.openView('v1')
    await ui.answer('kanban', { v: 1, kind: 'call', id: 1, verb: 'view.open', args: { view: 'board' } }, quiet)
    expect(asked).toEqual([['v1', undefined], ['v2', 'plugin']])
  })
})
