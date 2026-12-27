import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CoreViewsPlugin } from '../api/actions.ts'
import type { UiNode } from '../api/ui.ts'
import { Drawer, type PortLike } from '../frontend/editor/bridge.ts'
import type { DrawHooks } from '../frontend/editor/draw.ts'
import { Layers } from '../frontend/editor/layers.ts'
import { CoreLink } from '../frontend/editor/link.ts'
import type { OpenLayers } from '../frontend/ui/open-layers.ts'
import { fakeCore, settle } from './editor-fakes.ts'
import { FakeElement, FakePage } from './page-fakes.ts'

// Tabs are laid by the measure of their text, which needs a real page and says nothing of a view's elements
vi.mock('../frontend/editor/tab-strips.ts', async original => ({
  ...await original<typeof import('../frontend/editor/tab-strips.ts')>(),
  TabStrips: class {
    close() {}
    forgetBut() {}
    hold() {}
    lay() {}
    measuring() {}
  },
}))

// What the page keeps of a view's elements once its plugin stops and runs again

// What the layers need of an element beyond what a draw does
class LayerElement extends FakeElement {
  hidden = false

  get childElementCount(): number {
    return this.children.length
  }

  replaceChildren(...added: FakeElement[]): void {
    for (const each of [...this.children]) each.remove()
    this.append(...added)
  }

  getBoundingClientRect() {
    return { left: 0, top: 0, width: 300, height: 200 }
  }

  querySelectorAll(): FakeElement[] {
    return []
  }

  setAttribute(): void {}
  toggleAttribute(): void {}
  matches(): boolean { return false }
}

let page: FakePage
beforeEach(() => {
  page = new FakePage()
  page.createElement = name => new LayerElement(page, name)
  // Focus is on the body, which is no tab
  Object.assign(page.body, { matches: () => false })
  vi.stubGlobal('document', page)
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
  })
  // No frame is painted unless a test says so, which these never need
  vi.stubGlobal('requestAnimationFrame', () => 0)
})
afterEach(() => void vi.unstubAllGlobals())

const quick: CoreViewsPlugin = {
  plugin: 'quick', name: 'Quick', running: true, worker: true, theme: null, views: { open: { title: 'Open', kind: 'view' } },
}
const tree: UiNode = { kind: 'box', id: 'root', children: [{ kind: 'input', id: 'field', value: '' }] }

// The drawer and the layers, the one told of the other as page.ts joins them
async function started() {
  const core = fakeCore({
    'events.subscribe': () => ({ ok: true, result: { standing: [] } }),
    'gate.reach': () => ({ ok: true, result: { read: false, edit: false, uiRead: false, list: false, verbs: ['ui.view'] } }),
  })
  const link = new CoreLink(core.bridge)
  link.start()
  let layers: Layers | null = null
  const drawer = new Drawer(link, () => [], () => {}, {
    ui: {
      settings: () => ({ theme: null, favorites: [], keyOwners: {} }),
      hooks: {
        drawn: (owner, surface) => layers?.drawn(owner, surface),
        changed: () => layers?.changed(),
        arranged: () => {},
        showNote: () => {},
        focusOpened: () => {},
        post: () => null,
        open: async () => {},
      },
    },
  })
  const [stage, base, lifted, empty] = [0, 1, 2, 3].map(() => page.createElement('div') as LayerElement) as [LayerElement, LayerElement, LayerElement, LayerElement]
  page.body.append(stage, base, lifted, empty)
  layers = new Layers(
    { stage, base, lifted, empty } as unknown as ConstructorParameters<typeof Layers>[0],
    {
      ui: drawer.ui,
      editors: { current: () => null, ids: () => [], place: () => {} },
      frames: null,
      titles: { view: () => ({ owner: 'Quick', name: 'Open', down: false }), note: () => null },
      hooks: {
        drawHooks: () => ({}) as DrawHooks, titlePressed: () => {}, titleClicked: () => {}, closeNote: () => {}, state: () => {}, viewsShownChanged: () => {},
        placesRefused: err => { throw err }, restFocus: () => {},
      },
      openLayers: {} as OpenLayers,
      mac: false,
    },
  )
  drawer.start()
  drawer.ui.views.declared([quick])

  // A run of the plugin: its port connects and it draws its view
  async function run(incarnation: number) {
    const port: PortLike = { onmessage: null, postMessage: () => {}, close: () => {} }
    drawer.connect('quick', incarnation, port)
    for (let i = 0; i < 4; i++) await settle()
    port.onmessage?.({ data: JSON.stringify({ v: 1, kind: 'call', id: 1, verb: 'view.draw', args: { instance: 'v1', ops: [{ op: 'tree', root: tree }] } }) })
    for (let i = 0; i < 4; i++) await settle()
  }
  // The inputs in the page, shown or not
  const inputs = (at: FakeElement = lifted): LayerElement[] => [...(at.localName === 'input' ? [at as LayerElement] : []), ...at.children.flatMap(child => inputs(child))]
  const shownText = () => lifted.children.filter(child => !(child as LayerElement).hidden).map(child => child.className)
  return { drawer, run, inputs, shownText }
}

describe('what was typed in a view\'s input, once its plugin runs again', () => {
  it('goes as the port ends, the view saying it is not running, and the next run draws a new input', async () => {
    const { drawer, run, inputs, shownText } = await started()
    await run(1)
    const [before] = inputs() as [LayerElement]
    before.value = 'meet'
    drawer.end('quick', 1)
    expect([inputs().length, shownText()]).toEqual([0, ['hetu-title', 'hetu-down']])
    await run(2)
    const [after] = inputs() as [LayerElement]
    expect([inputs().length, after === before, after.value, shownText()]).toEqual([1, false, '', ['hetu-title', 'hetu-surface']])
  })

  it('goes when the next run\'s port replaces the old one before the page paints', async () => {
    const { run, inputs } = await started()
    await run(1)
    const [before] = inputs() as [LayerElement]
    before.value = 'meet'
    await run(2)
    const [after] = inputs() as [LayerElement]
    expect([inputs().length, after === before, after.value]).toEqual([1, false, ''])
  })
})
