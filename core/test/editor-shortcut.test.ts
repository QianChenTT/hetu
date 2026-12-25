import { describe, expect, it } from 'vitest'
import type { CoreViewsPlugin } from '../api/actions.ts'
import type { LayoutState, LayoutView, UiNode } from '../api/ui.ts'
import { Drawer, type PortLike } from '../frontend/editor/bridge.ts'
import { emptyArrangement, keyOf, place } from '../frontend/editor/layout/arrange.ts'
import type { Arrangement } from '../frontend/editor/layout/arrange.ts'
import { startLayout } from '../frontend/editor/layout/layout.ts'
import { CoreLink } from '../frontend/editor/link.ts'
import type { SettingsValue } from '../frontend/editor/settings.ts'
import { type FocusDeps, RING, ShortcutFocus, ShortcutViews } from '../frontend/editor/shortcut-focus.ts'
import { fakeCore, settle } from './editor-fakes.ts'

// A view's declared shortcut (D-930): the drawer opening it, the layout's place for it and hetu's focus in it. The checks
// of what is really visible need a page and are end to end

const settled = async () => {
  for (let i = 0; i < 6; i++) await settle()
}

const quick = (plugin: string, key = 'Mod-p'): CoreViewsPlugin => ({
  plugin, name: plugin, running: true, worker: true, theme: null, views: { list: { title: 'List', kind: 'view', opens: { key, focus: 'query' } } },
})

function drawerWith(verbs: Record<string, string[]>, declared: CoreViewsPlugin[]) {
  const core = fakeCore({
    'events.subscribe': () => ({ ok: true, result: { standing: [] } }),
    'gate.reach': args => ({ ok: true, result: { read: false, edit: false, uiRead: false, list: false, verbs: verbs[(args as { plugin: string }).plugin] ?? [] } }),
  })
  const link = new CoreLink(core.bridge)
  link.start()
  const settings: SettingsValue = { theme: null, favorites: [], keyOwners: {} }
  const focused: [string, string][] = []
  const drawer = new Drawer(link, () => [], () => {}, {
    ui: {
      settings: () => settings,
      hooks: {
        drawn() {}, changed() {}, arranged() {}, showNote() {}, post: () => null, open: async () => {},
        focusInput: (instance, node) => void focused.push([instance, node]),
      },
    },
  })
  drawer.start()
  drawer.ui.views.declared(declared)
  const connect = async (plugin: string) => {
    const sent: Record<string, unknown>[] = []
    const port: PortLike = { onmessage: null, close() {}, postMessage: message => void sent.push(JSON.parse(message as string) as Record<string, unknown>) }
    drawer.connect(plugin, 1, port)
    await settled()
    let id = 0
    const call = async (verb: string, args: unknown) => {
      port.onmessage?.({ data: JSON.stringify({ v: 1, kind: 'call', id: ++id, verb, args }) })
      await settled()
      return sent.find(message => message.kind === 'reply' && message.id === id)
    }
    return { sent, call }
  }
  return { core, drawer, settings, focused, connect }
}
const held = ['ui.view', 'ui.command']

describe('a key a view declares as its shortcut', () => {
  it('has hetu move focus at the key itself, with no word from the plugin and no command to it', async () => {
    const { drawer, focused, connect } = drawerWith({ quick: held }, [quick('quick')])
    const port = await connect('quick')
    expect(drawer.key(null, 'Mod-p')).toBe(true)
    // At once: nothing awaited since the key
    expect(focused).toEqual([['v1', 'query']])
    await settled()
    expect(port.sent.filter(message => message.topic === 'editor.command')).toEqual([])
  })

  it.each([['ui.view'], ['ui.command']])('does nothing for a plugin holding %s alone', async verb => {
    const { drawer, focused, connect } = drawerWith({ quick: [verb] }, [quick('quick')])
    await connect('quick')
    expect(drawer.key(null, 'Mod-p')).toBe(false)
    expect(focused).toEqual([])
  })

  it('stops once the plugin loses ui.command or its port ends', async () => {
    const verbs = { quick: held }
    const { drawer, focused, connect } = drawerWith(verbs, [quick('quick')])
    await connect('quick')
    verbs.quick = ['ui.view']
    drawer.forget()
    await settled()
    expect(drawer.key(null, 'Mod-p')).toBe(false)
    verbs.quick = held
    drawer.forget()
    await settled()
    drawer.end('quick', 1)
    expect(drawer.key(null, 'Mod-p')).toBe(false)
    expect(focused).toEqual([])
  })

  it.each(['a second plugin that declares it', 'a plugin that binds it'])('goes to neither with %s, until the human picks', async how => {
    const { drawer, settings, focused, connect } = drawerWith({ quick: held, other: held }, how.includes('declares') ? [quick('quick'), quick('other')] : [quick('quick')])
    await connect('quick')
    const other = await connect('other')
    if (how.includes('binds')) expect(await other.call('editor.bind', { bindings: [{ key: 'Mod-p', command: 'x' }] })).toMatchObject({ ok: true })
    expect(drawer.conflicts()).toEqual([{ key: 'Mod-p', plugins: ['other', 'quick'] }])
    expect(drawer.key(null, 'Mod-p')).toBe(false)
    expect(focused).toEqual([])
    settings.keyOwners = { 'Mod-p': 'quick' }
    expect(drawer.key(null, 'Mod-p')).toBe(true)
    expect(focused).toEqual([['v1', 'query']])
  })

  it('counts a plugin that declares and binds the key once, its view opened', async () => {
    const { drawer, focused, connect } = drawerWith({ quick: held }, [quick('quick')])
    const port = await connect('quick')
    await port.call('editor.bind', { bindings: [{ key: 'Mod-p', command: 'x' }] })
    expect(drawer.conflicts()).toEqual([])
    expect(drawer.key(null, 'Mod-p')).toBe(true)
    expect(focused).toHaveLength(1)
  })

  it('opens the view anew when the plugin had closed it', async () => {
    const { drawer, focused, connect } = drawerWith({ quick: held }, [quick('quick')])
    const port = await connect('quick')
    await port.call('view.close', { instance: 'v1' })
    expect(drawer.key(null, 'Mod-p')).toBe(true)
    expect(focused).toEqual([['v2', 'query']])
    expect(port.sent.filter(message => message.topic === 'view.opened').map(message => message.instance)).toEqual(['v1', 'v2'])
  })

  // Threat 106: a plugin can show a view of its own and never move focus there
  it('is the only way there: a plugin opening its view moves no focus', async () => {
    const { focused, connect } = drawerWith({ quick: held }, [quick('quick')])
    const port = await connect('quick')
    expect(await port.call('view.open', { view: 'list' })).toMatchObject({ ok: true })
    expect(await port.call('view.focus', { instance: 'v1', node: 'query' })).toMatchObject({ ok: false, refusal: { code: 'invalid' } })
    expect(focused).toEqual([])
  })
})

const view = (instance: string, name: string, extra: Partial<LayoutView> = {}): LayoutView => ({
  instance, owner: 'p', view: name, kind: 'view', title: name, size: {}, priority: null, favorite: null, down: false, opens: false, ...extra,
})
const state = (views: LayoutView[], over: Partial<LayoutState> = {}): LayoutState => ({ width: 1400, height: 900, editors: ['n1'], current: 'n1', slots: {}, views, ...over })
const slots = (tree: UiNode | null): string[] => {
  if (tree === null) return []
  const kids = (tree as { children?: UiNode[] }).children ?? []
  return [...(tree.kind === 'slot' ? [(tree as { instance: string }).instance] : []), ...kids.flatMap(slots)]
}

describe('the place of a view with a shortcut', () => {
  const finder = view('v1', 'finder', { opens: true })

  it('is none at first, and no other view is placed for it', () => {
    const others = [view('v2', 'files'), view('v3', 'search')]
    const alone = place(emptyArrangement(), others)
    // Told first, last or a start earlier
    const early = place(place(emptyArrangement(), [finder]), [finder, ...others])
    for (const arranged of [place(emptyArrangement(), [finder, ...others]), place(emptyArrangement(), [...others, finder]), early]) {
      expect(arranged.hidden).toEqual([keyOf(finder)])
      for (const other of others) expect(arranged.places[keyOf(other)]).toEqual(alone.places[keyOf(other)])
    }
  })

  it('stays where a kept arrangement shows it', () => {
    const kept: Arrangement = { ...emptyArrangement(), places: { [keyOf(finder)]: { column: 'left', order: 0, byHand: true } } }
    expect(place(kept, [finder]).hidden).toEqual([])
  })

  function started(views: LayoutView[], over: Partial<LayoutState> = {}) {
    const drawn = { tree: null as UiNode | null }
    const layout = startLayout({ draw: tree => void (drawn.tree = tree), save: () => {}, showNote: () => {} })
    layout.loaded(null)
    layout.state(state(views, over))
    return { layout, shown: () => slots(drawn.tree) }
  }

  it('shows once opened and leaves the window as it was once closed, the tab picked before in front again', () => {
    const { layout, shown } = started([view('v2', 'a'), view('v3', 'b'), view('v4', 'c'), finder])
    layout.event('t-v4', 'click')
    expect(shown()).toEqual(['v4', 'v3'])
    layout.drop('v1', 'left', 1, 0)
    layout.close('v1')
    layout.event('t-v4', 'click')
    layout.open('v1')
    expect(shown()).toEqual(['v1', 'v3'])
    layout.close('v1')
    expect(shown()).toEqual(['v4', 'v3'])
  })

  it('opens its side in a window too narrow for both, though the side held nothing before', () => {
    const { layout, shown } = started([view('v2', 'a'), finder], { width: 540 })
    expect(shown()).toEqual(['v2'])
    layout.open('v1')
    expect(shown()).toEqual(['v1'])
  })
})

// An element as ShortcutFocus reads one
function element(name = 'div') {
  const classes = new Set<string>()
  const made = {
    localName: name, isConnected: true, tabIndex: 0, ring: () => classes.has(RING),
    classList: { add: (each: string) => void classes.add(each), remove: (each: string) => void classes.delete(each) },
    removeAttribute: () => void (made.tabIndex = 0),
  }
  return made
}
type Fake = ReturnType<typeof element>
const real = (fake: Fake) => fake as unknown as HTMLElement

describe('hetu\'s focus in a view its shortcut opened', () => {
  function made() {
    const [note, root, input, body] = [element(), element(), element('input'), element('body')]
    const page = { active: note, root: root as Fake | null, input: null as Fake | null, visible: true }
    const deps: FocusDeps = {
      root: () => page.root as unknown as HTMLElement | null,
      input: () => page.input as unknown as HTMLElement | null,
      visible: () => page.visible,
      active: () => real(page.active),
      focus: to => void (page.active = to as unknown as Fake),
    }
    return { page, note, root, input, body, focus: new ShortcutFocus(deps) }
  }

  // Threat 106: the letters typed before the box is drawn are lost and never in the note
  it('rests on the view until its input is drawn, then goes to it with hetu\'s ring', () => {
    const { page, root, input, focus } = made()
    focus.open('v1', 'query')
    expect([page.active === root, root.ring(), root.tabIndex]).toEqual([true, true, -1])
    page.input = input
    focus.settle()
    expect([page.active === input, input.ring(), root.ring()]).toEqual([true, true, false])
  })

  it('stays on the view with no such input or one that isn\'t visible, and leaves one no longer visible', () => {
    const { page, root, input, focus } = made()
    focus.open('v1', 'query')
    page.input = input
    page.visible = false
    focus.settle()
    expect([page.active === root, input.ring()]).toEqual([true, false])
    page.visible = true
    focus.settle()
    expect(page.active).toBe(input)
    page.visible = false
    focus.settle()
    expect([page.active === root, input.ring()]).toEqual([true, false])
  })

  it('leaves focus where it was with the view not on screen', () => {
    const { page, note, focus } = made()
    page.root = null
    focus.open('v1', 'query')
    expect(page.active).toBe(note)
  })

  it('ends once the human moved focus, never taking it back for an input drawn later', () => {
    const { page, note, root, input, focus } = made()
    focus.open('v1', 'query')
    page.active = note
    page.input = input
    focus.settle()
    expect([page.active === note, root.ring(), root.tabIndex]).toEqual([true, false, 0])
    page.active = root
    focus.settle()
    expect(page.active).toBe(root)
  })

  it('goes back to the view when the plugin takes the focused input out, and nowhere when the view went', () => {
    const { page, root, input, body, focus } = made()
    page.input = input
    focus.open('v1', 'query')
    Object.assign(page, { active: body, input: null })
    input.isConnected = false
    focus.settle()
    expect(page.active).toBe(root)
    Object.assign(page, { active: body, root: null })
    focus.settle()
    expect(page.active).toBe(body)
  })
})

describe('Escape in a view with a shortcut', () => {
  function pressed(event: Partial<KeyboardEvent>, instance: string | null = 'v1', opens = true) {
    const done: string[] = []
    const views = new ShortcutViews({
      ui: { views: { get: () => ({ spec: opens ? { opens: {} } : {} }) }, closeView: (id: string) => void done.push(`close ${id}`) } as never,
      layers: { place: () => void done.push('place'), treeOf: () => { throw new Error('unused') } } as never,
      mac: false, move: focus => focus(), toNote: () => void done.push('note'),
    })
    const active = { closest: () => (instance === null ? null : { dataset: { hetuView: instance } }) } as unknown as Element
    const full = { key: 'Escape', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, isTrusted: true, isComposing: false, repeat: false, preventDefault: () => void done.push('prevented'), ...event }
    return { took: views.escaped(full as unknown as KeyboardEvent, active), done }
  }

  it('closes it, places the note again and then gives the note its focus', () => {
    expect(pressed({})).toEqual({ took: true, done: ['prevented', 'close v1', 'place', 'note'] })
  })

  // Threat 108: only a trusted Escape that cancels no composition moves focus to the note
  it.each([{ isComposing: true }, { isTrusted: false }, { repeat: true }])('closes nothing with %o, and no binding of the plugin\'s hears it', event => {
    expect(pressed(event)).toEqual({ took: true, done: [] })
  })

  it('is any other view\'s own, as any other key or Escape with a modifier is', () => {
    expect(pressed({}, 'v1', false)).toEqual({ took: false, done: [] })
    expect(pressed({}, null)).toEqual({ took: false, done: [] })
    expect(pressed({ key: 'e' })).toEqual({ took: false, done: [] })
    expect(pressed({ shiftKey: true })).toEqual({ took: false, done: [] })
  })
})
