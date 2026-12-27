import { afterEach, describe, expect, it, vi } from 'vitest'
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
    'editor.shortcuts': () => ({ ok: true, result: null }),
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
        focusOpened: (instance, node) => void focused.push([instance, node]),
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

  // The letters would go to the note with the view the plugin opened in its place on screen
  it('opens the one the plugin opened itself once it closed the first', async () => {
    const { drawer, focused, connect } = drawerWith({ quick: held }, [quick('quick')])
    const port = await connect('quick')
    await port.call('view.close', { instance: 'v1' })
    await port.call('view.open', { view: 'list' })
    expect(drawer.key(null, 'Mod-p')).toBe(true)
    expect(focused).toEqual([['v2', 'query']])
    expect(drawer.ui.views.all().map(each => each.instance)).toEqual(['v2'])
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

// Threat 109: main passes on from a plugin's frame only what the page tells it here
describe('the shortcuts main is told to take out of plugins\' frames', () => {
  const told = (core: ReturnType<typeof fakeCore>) => core.calls('editor.shortcuts').map(call => (call.args as { keys: string[] }).keys)

  it('are the ones views declare while each opens its view, told once a change', async () => {
    const verbs = { quick: held, other: held }
    const { core, drawer, connect } = drawerWith(verbs, [quick('quick'), quick('other', 'Mod-F2')])
    await connect('quick')
    drawer.tellShortcuts()
    await connect('other')
    expect(told(core)).toEqual([['Mod-p'], ['Mod-F2', 'Mod-p']])
    verbs.other = ['ui.view']
    drawer.forget()
    await settled()
    drawer.end('quick', 1)
    expect(told(core).slice(2)).toEqual([['Mod-p'], []])
  })

  it('are told one at a time, as they stand once main answered, however often a plugin binds a key', async () => {
    const { core, connect } = drawerWith({ quick: held, other: held }, [quick('quick')])
    await connect('quick')
    const gate = Promise.withResolvers<void>()
    core.answers['editor.shortcuts'] = async () => {
      await gate.promise
      return { ok: true, result: null }
    }
    const other = await connect('other')
    for (let n = 0; n < 21; n++) await other.call('editor.bind', { bindings: n % 2 === 0 ? [{ key: 'Mod-p', command: 'x' }] : [] })
    expect(told(core)).toEqual([['Mod-p'], []])
    await other.call('editor.bind', { bindings: [] })
    gate.resolve()
    await settled()
    expect(told(core)).toEqual([['Mod-p'], [], ['Mod-p']])
  })

  it('are never a key a plugin binds for notes', async () => {
    const { core, connect } = drawerWith({ quick: held, other: held }, [quick('quick')])
    await connect('quick')
    const other = await connect('other')
    expect(await other.call('editor.bind', { bindings: [{ key: 'Mod-Alt-@', command: 'x' }, { key: 'Mod-k', command: 'y' }] })).toMatchObject({ ok: true })
    expect(told(core)).toEqual([['Mod-p']])
  })

  it.each(['a second plugin that declares it', 'a plugin that binds it'])('leave out a key with %s, until the human picks the one whose view it opens', async how => {
    const { core, drawer, settings, connect } = drawerWith({ quick: held, other: held }, how.includes('declares') ? [quick('quick'), quick('other')] : [quick('quick')])
    await connect('quick')
    const other = await connect('other')
    if (how.includes('binds')) await other.call('editor.bind', { bindings: [{ key: 'Mod-p', command: 'x' }] })
    expect(told(core)).toEqual([['Mod-p'], []])
    settings.keyOwners = { 'Mod-p': 'quick' }
    drawer.tellShortcuts()
    expect(told(core).slice(2)).toEqual([['Mod-p']])
  })

  it('open the view when main took one, and a key that is only a binding by then fires no command', async () => {
    const { drawer, focused, connect } = drawerWith({ quick: held, other: held }, [quick('quick')])
    await connect('quick')
    const other = await connect('other')
    await other.call('editor.bind', { bindings: [{ key: 'Mod-k', command: 'y' }] })
    expect(drawer.shortcutKey('Mod-p')).toBe(true)
    expect(focused).toEqual([['v1', 'query']])
    expect(drawer.shortcutKey('Mod-k')).toBe(false)
    await settled()
    expect(other.sent.filter(message => message.topic === 'editor.command')).toEqual([])
  })
})

describe('a shortcut main took out of a frame', () => {
  it.each([true, false])('takes the frame\'s let-in and its focus before the view opens, whether one opens (%s) or not', opens => {
    vi.stubGlobal('document', { activeElement: null })
    const done: string[] = []
    const views = new ShortcutViews({
      ui: {} as never, layers: {} as never, mac: false, toNote: () => void done.push('note'),
      move: focus => {
        done.push('own move')
        focus()
      },
      drawer: { shortcutKey: key => done.push(`key ${key}`) > 0 && opens },
      frames: { shortcutTaken: moves => void done.push(`ended ${String(moves)}`) },
      rest: () => void done.push('title'),
    })
    views.taken('Mod-p', 3)
    vi.unstubAllGlobals()
    expect(done).toEqual(['ended 3', 'own move', 'title', 'key Mod-p'])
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

  it('leaves its own side as it was though another view was shown on the other since', () => {
    const { layout, shown } = started([view('v2', 'a'), view('v3', 'b'), view('v4', 'c'), finder])
    layout.event('t-v4', 'click')
    layout.drop('v1', 'left', 1, 0)
    layout.close('v1')
    layout.event('t-v4', 'click')
    layout.close('v3')
    layout.open('v1')
    layout.open('v3')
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
  const made: { localName: string, isConnected: boolean, tabIndex: number, value: string, selected: number, select(): void, contains(at: unknown): boolean, ring(): boolean, classList: object, removeAttribute(): void } = {
    localName: name, isConnected: true, tabIndex: 0, value: '', selected: 0, select: () => void made.selected++, contains: (at: unknown) => at === made, ring: () => classes.has(RING),
    classList: { add: (each: string) => void classes.add(each), remove: (each: string) => void classes.delete(each) },
    removeAttribute: () => void (made.tabIndex = 0),
  }
  return made
}
type Fake = ReturnType<typeof element>
const real = (fake: Fake) => fake as unknown as HTMLElement

function made() {
  const [note, root, input, body, title] = [element(), element(), element('input'), element('body'), element('span')]
  // onFocus is what the plugin's look for the focused input does, commits what an input method does as focus leaves
  const page = { active: note, root: root as Fake | null, input: null as Fake | null, visible: true, lifted: false, onFocus: () => {}, commits: () => {} }
  const deps: FocusDeps = {
    root: () => page.root as unknown as HTMLElement | null,
    input: () => page.input as unknown as HTMLElement | null,
    liftAndSee: () => page.lifted = page.visible,
    lower: () => void (page.lifted = false),
    active: () => real(page.active),
    focus: to => {
      if (page.active === input) page.commits()
      page.active = to as unknown as Fake
      if (page.active === input) page.onFocus()
    },
    rest: () => void (page.active = title),
  }
  return { page, note, root, input, body, title, deps, focus: new ShortcutFocus(deps) }
}

describe('hetu\'s focus in a view its shortcut opened', () => {
  // Threat 106: the letters typed before the box is drawn are lost and never in the note
  it('rests on the view until its input is drawn, then goes to it with hetu\'s ring', () => {
    const { page, root, input, focus } = made()
    focus.open('v1', 'query')
    expect([page.active === root, root.ring(), root.tabIndex]).toEqual([true, true, -1])
    page.input = input
    focus.settle()
    expect([page.active === input, input.ring(), root.ring()]).toEqual([true, true, false])
  })

  // Typing starts anew, the text of before gone at the first letter
  it('selects the text of an input already there at the shortcut, and at each press of it, but not of one drawn after', () => {
    const { page, input, focus } = made()
    page.input = input
    focus.open('v1', 'query')
    expect(input.selected).toBe(1)
    focus.settle()
    expect(input.selected).toBe(1)
    focus.open('v1', 'query')
    expect(input.selected).toBe(2)
    page.input = null
    focus.open('v1', 'query')
    page.input = input
    focus.settle()
    expect([page.active === input, input.selected]).toEqual([true, 2])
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

  // Threat 106: the key was taken, so what is typed next is never the note's
  it('rests on the title with the view not on screen, out of the note', () => {
    const { page, title, focus } = made()
    page.root = null
    focus.open('v1', 'query')
    expect(page.active).toBe(title)
  })

  // Threat 106, S1 of the review: nothing placed since, so only a look at the key finds it
  it('leaves an input that a look for its focus hides, at once', () => {
    const { page, root, input, focus } = made()
    page.input = input
    page.onFocus = () => void (page.visible = false)
    focus.open('v1', 'query')
    expect([page.active === root, input.ring(), page.lifted]).toEqual([true, false, false])
  })

  it('drops what is typed in an input no longer seen, with nothing placed since, and lets go of it', () => {
    const { page, root, input, focus } = made()
    page.input = input
    focus.open('v1', 'query')
    expect([focus.typed('keydown', real(input)), page.active === input, page.lifted]).toEqual([false, true, true])
    page.visible = false
    expect([focus.typed('keydown', real(input)), page.active === root, input.ring(), page.lifted]).toEqual([true, true, false, false])
    // Seen again, it has its focus and its letters back
    page.visible = true
    focus.settle()
    expect([page.active === input, focus.typed('keydown', real(input)), focus.typed('input', real(input))]).toEqual([true, false, false])
  })

  it('takes out again what an input method puts in an input no longer seen, as focus leaves or after with focus back in it', () => {
    const { page, root, input, focus } = made()
    page.input = input
    focus.open('v1', 'query')
    input.value = 'k'
    page.visible = false
    const dropped: boolean[] = []
    page.commits = () => {
      input.value = 'ka'
      dropped.push(focus.typed('input', real(input)))
    }
    dropped.push(focus.typed('beforeinput', real(input)))
    page.commits = () => {}
    expect([dropped, input.value, page.active === root]).toEqual([[true, true], 'k', true])
    Object.assign(input, { value: 'kab' })
    page.active = input
    focus.focusMoved()
    expect([focus.typed('input', real(input)), input.value, page.active === root]).toEqual([true, 'k', true])
  })

  it('drops nothing the human types in another input, or in this one once they put focus there', () => {
    const { page, input, focus } = made()
    page.input = input
    focus.open('v1', 'query')
    page.visible = false
    expect(focus.typed('keydown', real(element('input')))).toBe(false)
    focus.typed('keydown', real(input))
    page.active = input
    input.value = 'x'
    expect([focus.typed('keydown', real(input)), focus.typed('input', real(input)), input.value]).toEqual([false, false, 'x'])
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

// A frame the human pressed in within 5 s may take focus by itself (threat 93). The page takes it back, and what is typed
// next was meant for the box, never the note
describe('focus a frame took from a view its shortcut opened', () => {
  function taken() {
    const all = made()
    all.page.input = all.input
    all.focus.open('v1', 'query')
    all.page.active = element('iframe')
    return all
  }

  it('goes back to its input, though the page placed what it draws meanwhile, as often as it is taken', () => {
    const { page, input, focus } = taken()
    for (const placed of [false, true, true]) {
      page.active = element('iframe')
      if (placed) focus.settle()
      expect([focus.back(), page.active === input, input.ring(), page.lifted]).toEqual([true, true, true, true])
    }
    focus.settle()
    expect(page.active).toBe(input)
  })

  it.each<[string, (all: ReturnType<typeof made>) => void]>([
    ['is no longer seen', ({ page }) => void (page.visible = false)],
    ['is hidden by its look for focus', ({ page }) => void (page.onFocus = () => void (page.visible = false))],
    ['is no longer drawn', ({ page }) => void (page.input = null)],
    ['went with its view', ({ page }) => void (page.root = null)],
    ['went with its view, the page placed since', ({ page, focus }) => {
      page.root = null
      focus.settle()
    }],
    ['was left by a press elsewhere', ({ note, focus }) => focus.pressed(real(note))],
  ])('goes to the title once that input %s, and each time after, never the note', (_how, change) => {
    const all = taken()
    change(all)
    for (let time = 0; time < 2; time++) {
      expect([all.focus.back(), all.page.active === all.title, all.input.ring(), all.page.lifted]).toEqual([true, true, false, false])
      all.focus.focusMoved()
      all.page.active = element('iframe')
    }
  })

  // Main's answer can be late, and what is typed until then belongs to neither the input nor the note
  it('rests on the title while main has not said whose focus it is, though the page placed what it draws meanwhile, then goes back to its input', () => {
    const { page, title, input, focus } = taken()
    for (let time = 0; time < 2; time++) {
      page.active = element('iframe')
      expect([focus.toTitle(true), page.active === title, input.ring()]).toEqual([true, true, false])
      focus.focusMoved()
      focus.settle()
      expect(page.active).toBe(title)
    }
    expect([focus.back(), page.active === input, input.ring(), page.lifted]).toEqual([true, true, true, true])
    // Its own again, so an input no longer seen loses it
    page.visible = false
    focus.settle()
    expect(page.active).not.toBe(input)
  })

  it('stays on the title once that wait is over when the human pressed elsewhere meanwhile or the view went, never the note', () => {
    for (const change of [({ note, focus }: ReturnType<typeof taken>) => focus.pressed(real(note)), ({ page }: ReturnType<typeof taken>) => void (page.root = null)]) {
      const all = taken()
      all.focus.toTitle(true)
      change(all)
      expect([all.focus.back(), all.page.active === all.title, all.page.lifted]).toEqual([true, true, false])
    }
  })

  it('is over during that wait once the human moved focus, or pressed and the page placed what it draws', () => {
    for (const how of ['moved', 'pressed']) {
      const { page, note, focus } = taken()
      focus.toTitle(true)
      if (how === 'moved') page.active = note
      else focus.pressed(real(note))
      if (how === 'moved') focus.focusMoved()
      else focus.settle()
      expect([focus.back(), page.lifted], how).toEqual([false, false])
    }
  })

  it('is as before that wait once the human went back into its input themselves', () => {
    for (const told of [true, false]) {
      const { page, title, note, input, focus } = taken()
      focus.toTitle(true)
      page.active = input
      // The page may place what it draws before it hears of the move
      if (told) focus.focusMoved()
      else focus.settle()
      expect([page.active === input, input.ring(), page.lifted]).toEqual([true, true, true])
      // One its plugin hides loses focus again
      page.visible = false
      focus.settle()
      expect(page.active).not.toBe(input)
      // Focus on the title is the human's own from here
      page.active = title
      focus.focusMoved()
      page.active = note
      focus.focusMoved()
      expect(focus.back()).toBe(false)
    }
  })

  it.each(['drawn', 'shown again'])('takes up an input %s during that wait once the human went into it, and leaves it once hidden', how => {
    for (const told of [true, false]) {
      const { page, root, input, focus } = made()
      if (how === 'shown again') page.input = input
      focus.open('v1', 'query')
      if (how === 'shown again') {
        page.visible = false
        focus.typed('beforeinput', real(input))
      }
      expect(page.active).toBe(root)
      page.active = element('iframe')
      focus.toTitle(true)
      Object.assign(page, { input, visible: true, active: input })
      if (told) focus.focusMoved()
      else focus.settle()
      expect([page.active === input, input.ring(), page.lifted]).toEqual([true, true, true])
      page.visible = false
      focus.settle()
      expect(page.active).toBe(root)
    }
  })

  it.each(['was not drawn yet', 'was taken out during it', 'is hidden'])('waits on the view for its input, which %s, again once the human went back to the view during that wait', how => {
    const { page, root, input, focus } = made()
    if (how === 'was taken out during it') page.input = element('input')
    focus.open('v1', 'query')
    page.active = element('iframe')
    focus.toTitle(true)
    Object.assign(page, { input: how === 'is hidden' ? input : null, visible: false, active: root })
    focus.focusMoved()
    expect([page.active === root, root.ring()]).toEqual([true, true])
    Object.assign(page, { input, visible: true })
    focus.settle()
    expect([page.active === input, input.ring()]).toEqual([true, true])
  })

  // The press lands beside the input hetu had given focus, which is no longer the view's
  it('is not the note\'s once the human pressed in an input put in the place of its own during that wait, which the plugin then takes out', () => {
    for (const told of [true, false]) {
      const { page, root, body, focus } = taken()
      focus.toTitle(true)
      const other = element('input')
      page.input = other
      focus.pressed(real(other))
      page.active = other
      if (told) focus.focusMoved()
      else focus.settle()
      expect([page.active === other, other.ring()]).toEqual([true, true])
      other.isConnected = false
      Object.assign(page, { input: null, active: body })
      focus.settle()
      expect(page.active).toBe(root)
      page.active = element('iframe')
      expect([focus.back(), page.active === root]).toEqual([true, true])
    }
  })

  it('goes back to the view when the plugin takes the input out during that wait, and to the title when the human had pressed elsewhere before', () => {
    const { page, root, title, note, focus } = taken()
    focus.toTitle(true)
    page.input = null
    focus.settle()
    expect([focus.back(), page.active === root]).toEqual([true, true])
    focus.pressed(real(note))
    page.active = element('iframe')
    focus.toTitle(true)
    focus.settle()
    expect([focus.back(), page.active === title]).toEqual([true, true])
  })

  it('is not the note\'s once the view closed during that wait and the human then pressed on nothing', () => {
    const { page, title, body, focus } = taken()
    focus.toTitle(true)
    page.root = null
    focus.settle()
    expect(page.lifted).toBe(false)
    focus.pressed(real(body))
    page.active = body
    focus.settle()
    page.active = element('iframe')
    expect([focus.back(), page.active === title]).toEqual([true, true])
  })

  it('looks for no input of a view closed during that wait', () => {
    const { page, note, deps, focus } = taken()
    focus.toTitle(true)
    page.root = null
    const looked = vi.spyOn(deps, 'input')
    page.active = note
    focus.focusMoved()
    expect(looked).not.toHaveBeenCalled()
    expect(focus.back()).toBe(false)
  })

  it('goes to the title and not the note after a wait that ended with a press on nothing, though the human was back in an input nobody saw', () => {
    for (const hidden of [false, true]) {
      const { page, root, title, body, input, focus } = taken()
      root.contains = at => [root, input].includes(at as Fake)
      focus.toTitle(true)
      if (hidden) {
        Object.assign(page, { visible: false, active: input })
        focus.focusMoved()
        // Tab went there, which is the human's to do, as it is with no wait
        expect(page.active).toBe(input)
      }
      focus.pressed(real(body))
      page.active = body
      focus.settle()
      page.active = element('iframe')
      expect([focus.back(), page.active === title]).toEqual([true, true])
    }
  })

  it('stays where the human moved it during that wait, with no input drawn yet or drawn since', () => {
    const { page, note, input, focus } = made()
    focus.open('v1', 'query')
    page.active = element('iframe')
    focus.toTitle(true)
    page.active = note
    focus.focusMoved()
    expect(page.active).toBe(note)
    page.input = input
    focus.settle()
    expect([page.active === note, focus.back()]).toEqual([true, false])
  })

  it('goes to the title and not the note once the human went on to the view beside its input during that wait, as without it', () => {
    for (const drawn of ['before', 'meanwhile']) {
      const { page, root, title, input, body, focus } = made()
      if (drawn === 'before') page.input = input
      focus.open('v1', 'query')
      page.active = element('iframe')
      focus.toTitle(true)
      Object.assign(page, { input, active: root })
      focus.focusMoved()
      focus.pressed(real(body))
      page.active = body
      focus.settle()
      page.active = element('iframe')
      expect([focus.back(), page.active === title]).toEqual([true, true])
    }
  })

  it('ends with a view no longer on screen, though the human went back into its input during that wait', () => {
    const { page, input, focus } = taken()
    focus.toTitle(true)
    Object.assign(page, { active: input, root: null })
    focus.focusMoved()
    expect([page.active === input, input.ring(), page.lifted]).toEqual([true, false, false])
  })

  // An input method takes focus back with the text it puts in
  it('takes out what an input method puts in an input hidden before that wait', () => {
    const { page, root, input, focus } = made()
    page.input = input
    focus.open('v1', 'query')
    page.visible = false
    focus.typed('beforeinput', real(input))
    page.active = element('iframe')
    focus.toTitle(true)
    page.active = input
    focus.focusMoved()
    input.value = 'typed'
    expect([focus.typed('input', real(input)), input.value, page.active === root]).toEqual([true, '', true])
  })

  it('is the human\'s own on the title once they went back into its input and left it', () => {
    const { page, title, input, focus } = taken()
    focus.toTitle(true)
    for (const on of [input, title]) {
      page.active = on
      focus.focusMoved()
    }
    expect([page.lifted, focus.back()]).toEqual([false, false])
  })

  it('goes to the title for good from the frame the human pressed last, and is not this one\'s with no view opened here', () => {
    const { page, title, input, focus } = taken()
    expect([focus.toTitle(false), page.active === title, input.ring(), page.lifted]).toEqual([true, true, false, false])
    page.active = element('iframe')
    expect([focus.back(), page.active === title]).toEqual([true, true])
    page.active = element('iframe')
    expect([focus.toTitle(true), focus.back(), page.active === title]).toEqual([true, true, true])
    const other = made()
    expect([other.focus.toTitle(true), other.focus.toTitle(false), other.page.active === other.note]).toEqual([false, false, true])
  })

  it('goes back to the view while its input is not drawn yet, then to the input', () => {
    const { page, root, input, focus } = made()
    focus.open('v1', 'query')
    page.active = element('iframe')
    expect([focus.back(), page.active === root]).toEqual([true, true])
    page.input = input
    focus.settle()
    expect(page.active).toBe(input)
  })

  it('goes to the title when the shortcut led there', () => {
    const { page, title, focus } = made()
    page.root = null
    focus.open('v1', 'query')
    page.active = element('iframe')
    expect([focus.back(), page.active === title]).toEqual([true, true])
  })

  // A plugin closing its own view moves no focus to the note (threat 108), nor does its frame then
  it('goes to the title when the plugin closed the view before its frame took focus, or the frame let go of it once', () => {
    for (const root of [null, element()]) {
      const { page, body, title, input, focus } = made()
      page.input = input
      focus.open('v1', 'query')
      Object.assign(page, { active: body, root: root === null ? null : page.root })
      focus.settle()
      page.active = element('iframe')
      expect([focus.back(), page.active === title]).toEqual([true, true])
    }
  })

  // Tab goes from the input to a row, and an Enter meant for the row would be a new line in the note
  it('goes to the title from anywhere in the view the human moved on to, and is the note\'s again once they left it', () => {
    const { page, note, root, input, title, focus } = made()
    const [row, next] = [element('button'), element('button')]
    root.contains = at => [root, input, row, next].includes(at as Fake)
    page.input = input
    focus.open('v1', 'query')
    for (const on of [row, next]) {
      page.active = on
      focus.focusMoved()
      expect(input.ring()).toBe(false)
    }
    // Nothing brings it back to the input
    focus.settle()
    expect(page.active).toBe(next)
    page.active = element('iframe')
    expect([focus.back(), page.active === title]).toEqual([true, true])
    focus.open('v1', 'query')
    for (const on of [row, note]) {
      page.active = on
      focus.focusMoved()
    }
    page.active = element('iframe')
    expect(focus.back()).toBe(false)
  })

  it('is no longer this one\'s to give back once the human moved focus or a frame was let in', () => {
    for (const how of ['moved', 'let in']) {
      const { page, note, input, focus } = made()
      page.input = input
      focus.open('v1', 'query')
      if (how === 'moved') {
        page.active = note
        focus.focusMoved()
      } else {
        page.active = element('iframe')
        focus.end()
      }
      const frame = element('iframe')
      page.active = frame
      expect([focus.back(), page.active === frame, input.ring()], how).toEqual([false, true, false])
    }
    const { page, focus } = made()
    page.root = null
    focus.open('v1', 'query')
    page.active = element('iframe')
    focus.end()
    expect(focus.back()).toBe(false)
    expect(made().focus.back()).toBe(false)
  })
})

describe('a press while hetu\'s focus is in a view', () => {
  // S3 of the review: a press on an empty area leaves focus on nothing too
  it.each([['elsewhere', false], ['in the input', true]])('%s: a plugin drawing its input anew takes focus back: %s', (where, back) => {
    const { page, root, input, body, note, focus } = made()
    page.input = input
    focus.open('v1', 'query')
    focus.pressed(real(back ? input : note))
    Object.assign(page, { active: body, input: null })
    input.isConnected = false
    focus.settle()
    expect(page.active === root, where).toBe(back)
  })
})

describe('what the page tells of focus moving', () => {
  afterEach(() => void vi.restoreAllMocks())
  it('ends hetu\'s focus in a view as a frame is let in, and looks at it as focus moves in the page', () => {
    const listeners = new Map<string, () => void>()
    const views = new ShortcutViews({ ui: {}, layers: {}, mac: false, move() {}, toNote() {}, rest() {} } as never)
    const [moved, end] = [vi.spyOn(ShortcutFocus.prototype, 'focusMoved').mockReturnValue(), vi.spyOn(ShortcutFocus.prototype, 'end').mockReturnValue()]
    views.watch({ addEventListener: (type: string, listener: () => void) => listeners.set(type, listener) } as never)
    listeners.get('focusin')?.()
    expect([moved.mock.calls.length, end.mock.calls.length]).toEqual([1, 0])
    views.frameLetIn()
    expect([moved.mock.calls.length, end.mock.calls.length]).toEqual([1, 1])
  })
})

describe('the instance the shortcut leads to', () => {
  // S2 of the review: the layout shows one instance of a view, which may be another than the one asked for
  function opened(shown: string[]) {
    const focused: string[] = []
    const all = ['v2', 'v3'].map(instance => ({ instance, owner: 'quick', view: 'list', root: { ...element(), checkVisibility: () => shown.includes(instance), focus: () => focused.push(instance) } }))
    const find = (instance: string) => all.find(each => each.instance === instance)
    vi.stubGlobal('document', { get activeElement() { return find(focused.at(-1) ?? '')?.root ?? null } })
    new ShortcutViews({
      ui: { views: { get: find, all: () => all, owner: () => 'quick' } } as never,
      layers: { place() {}, treeOf: (_owner: string, instance: string) => ({ root: find(instance)?.root, node: () => null }) } as never,
      mac: false, move: focus => focus(), toNote: () => {}, rest: () => void focused.push('title'),
      drawer: { shortcutKey: () => false }, frames: { shortcutTaken: () => {} },
    }).opened('v3', 'query')
    return focused
  }
  afterEach(() => void vi.unstubAllGlobals())

  it('is the one on screen, the one asked for first, and the title takes focus with none there', () => {
    expect(opened(['v2'])).toEqual(['v2'])
    expect(opened(['v2', 'v3'])).toEqual(['v3'])
    expect(opened([])).toEqual(['title'])
  })
})

describe('what is typed in the page', () => {
  function watched(drops: boolean) {
    const listeners = new Map<string, (event: unknown) => void>()
    const views = new ShortcutViews({ ui: {}, layers: {}, mac: false, move() {}, toNote() {}, rest() {} } as never)
    vi.spyOn(ShortcutFocus.prototype, 'typed').mockReturnValue(drops)
    views.watch({ addEventListener: (type: string, listener: (event: unknown) => void, capture: boolean) => capture && listeners.set(type, listener) } as never)
    return (type: string, more: object = {}) => {
      const done: string[] = []
      listeners.get(type)?.({ type, isTrusted: true, target: null, preventDefault: () => done.push('prevented'), stopImmediatePropagation: () => done.push('stopped'), ...more })
      return done
    }
  }
  afterEach(() => void vi.restoreAllMocks())

  it.each(['keydown', 'compositionstart', 'beforeinput', 'input'])('is dropped at its %s before the input or any binding hears it, once the input is no longer seen', type => {
    expect(watched(true)(type)).toEqual(['prevented', 'stopped'])
    expect(watched(false)(type)).toEqual([])
  })

  it('goes on for Escape, which closes the view', () => {
    expect(watched(true)('keydown', { key: 'Escape' })).toEqual([])
  })
})

describe('Escape in a view with a shortcut', () => {
  function pressed(event: Partial<KeyboardEvent>, instance: string | null = 'v1', opens = true) {
    const done: string[] = []
    const views = new ShortcutViews({
      ui: { views: { get: () => ({ spec: opens ? { opens: {} } : {} }) }, closeView: (id: string) => void done.push(`close ${id}`) } as never,
      layers: { place: () => void done.push('place'), treeOf: () => { throw new Error('unused') } } as never,
      mac: false, move: focus => focus(), toNote: () => void done.push('note'), rest: () => void done.push('title'),
      drawer: { shortcutKey: () => false }, frames: { shortcutTaken: () => {} },
    })
    const active = { closest: () => (instance === null ? null : { dataset: { hetuView: instance } }) } as unknown as Element
    const full = { key: 'Escape', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, isTrusted: true, isComposing: false, repeat: false, preventDefault: () => void done.push('prevented'), ...event }
    return { took: views.takeEscape(full as unknown as KeyboardEvent, active), done }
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
