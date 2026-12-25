import { createRef, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Banner, Bar, CoreLayerBody, failedParts, HideControl, NoteBar, Notices, PageLayers, Part } from '../frontend/editor/core-layer.tsx'
import { Layers } from '../frontend/ui/layer.tsx'
import { OpenLayers } from '../frontend/ui/open-layers.ts'
import { WindowButtons, WindowControls, WindowState } from '../frontend/lib/window-bar.tsx'
import type { NoteNotice } from '../frontend/editor/note-types.ts'
import { EditorStore } from '../frontend/editor/store.ts'
import { encodeName } from '../frontend/editor/tab-name.ts'

// What the editor window's core layer draws from the store, drawn to markup with no DOM. Focus, a press under a redraw
// and a draw that throws are end to end

const HTML = '<b onload=x>&"'
const TEXT = '&lt;b onload=x&gt;&amp;&quot;'

function made(nameOf: (instance: string) => string | null = id => `${id}.md`) {
  const store = new EditorStore(id => {
    const path = nameOf(id)
    return path === null ? null : encodeName({ path, unsaved: false, gone: false })
  })
  const did: unknown[] = []
  const title = createRef<HTMLElement>()
  const views = createRef<HTMLButtonElement>()
  const shell = { open: (id?: string) => void did.push(['open', id]), hideUnsigned: (count: number) => void did.push(['hide', count]) }
  const act = (instance: string, action: string) => void did.push([action, instance])
  const toNote = () => void did.push('to-note')
  const menu = { pickLook: () => {}, pickTheme: () => {}, favorite: () => {}, show: () => {}, hide: () => {}, ownKey: () => {} }
  const layers = { openLayers: new OpenLayers(() => {}), menu, pickRaw: () => {} }
  // The window's own buttons, each press told as its action
  const windowState = new WindowState({ call: action => void (action.startsWith('app.') && did.push(action)), on: () => {} }, true)
  const draw = () => renderToStaticMarkup(<CoreLayerBody state={store.snapshot()} store={store} shell={shell} title={title} views={views} act={act} toNote={toNote} layers={layers} windowState={windowState} />)
  return { store, shell, title, views, act, toNote, layers, windowState, did, draw }
}

type Drawn = ReactElement<Record<string, unknown>>
// Every element under one, the components' own drawn by type left as they are
function under(node: ReactNode): Drawn[] {
  if (Array.isArray(node)) return node.flatMap(under)
  if (!isValidElement<Record<string, unknown>>(node)) return []
  return [node, ...under(node.props.children as ReactNode)]
}
const buttonsIn = (node: ReactNode) => under(node).filter(each => each.type === 'button')
const press = (button: Drawn, isTrusted = true) => (button.props.onClick as (event: object) => void)({ nativeEvent: { isTrusted } })
const SECURITY = '<button type="button" id="security"><span>Plugins and security…</span></button>'
const WINDOW_CONTROLS = '<span class="window-controls" role="group" aria-label="Window"><button type="button" data-hetu="window-minimize">Minimize</button>'
  + '<button type="button" data-hetu="window-maximize" class="window-size">Maximize</button><button type="button" data-hetu="window-close">Close</button></span>'

describe('the core layer', () => {
  it('draws the elements, ids, classes and marks the page had, in the order it had them', () => {
    // The bar first, the window's top row in the system's title bar's place (D-904)
    expect(made().draw()).toBe('<header id="bar"><span id="app-controls"><button type="button" id="raw-open" aria-pressed="false"><span>Real text</span></button>'
      + '<button type="button" id="views" aria-haspopup="dialog" aria-expanded="false" aria-controls="menu"><span>Views and look</span></button>' + SECURITY + '</span>'
      + '<span id="title" data-hetu="note-title" tabindex="-1">No note open</span>' + WINDOW_CONTROLS + '</header>'
      + '<ul id="banner" tabindex="-1" hidden=""></ul><div id="notices" class="line" hidden=""></div>'
      + '<div id="note-bar" class="line" data-hetu="note-bar" hidden=""><span id="note-text"></span><span id="note-actions" class="actions"></span></div><div id="page-layers"></div>')
  })

  it('draws the title, the lines, the notices and the note bar from the store', () => {
    const { store, draw } = made()
    store.setCurrent('n1')
    store.setBanner([{ text: 'gate: off', hide: null }, { text: '2 plugin builds', hide: { name: 'Hide: 2 plugin builds', count: 2 } }], [{ id: 'r1', text: 'A security change is waiting' }])
    store.setNotice({ kind: 'outside', instance: 'n1', path: 'n1.md' })
    const drawn = draw()
    expect(drawn).toContain('<ul id="banner" tabindex="-1"><li class="line read">gate: off</li><li class="line read">2 plugin builds<button type="button" aria-label="Hide: 2 plugin builds">Hide</button></li></ul>')
    expect(drawn).toContain('<div id="notices" class="line"><button type="button">A security change is waiting</button></div>')
    expect(drawn).toContain('tabindex="-1">n1.md</span>')
    expect(drawn).toContain('<div id="note-bar" class="line" data-hetu="note-bar"><span id="note-text">This note changed outside hetu while it has unsaved text. Reload keeps your text as a draft</span>'
      + '<span id="note-actions" class="actions"><button type="button">Reload</button><button type="button">Keep mine</button></span></div>')
    // Another note's notice isn't this one's
    store.setCurrent('n2')
    expect(draw()).toContain('data-hetu="note-bar" hidden=""><span id="note-text"></span><span id="note-actions" class="actions"></span>')
    // Back on its own note the bar is drawn again
    store.setCurrent('n1')
    expect(draw()).toContain('<div id="note-bar" class="line" data-hetu="note-bar"><span id="note-text">This note changed outside hetu while it has unsaved text. Reload keeps your text as a draft</span>')
    store.setCurrent('n2')
    store.setFailed('x.md', '"x.md" couldn\'t be opened, no note is there')
    expect(draw()).toContain('couldn&#x27;t be opened, no note is there</span>')
  })

  it('says which tab closed before the notice of the note in front, its name as text, over no note too, with Reopen at a trusted press', () => {
    const { store, draw, act, toNote } = made()
    store.setCurrent('n1')
    store.setNotice({ kind: 'outside', instance: 'n1', path: 'n1.md' })
    store.setClosed({ path: 'x.md', name: HTML })
    const row = '<div id="note-bar" class="line" data-hetu="note-bar"><span id="note-actions" class="actions"><button type="button">Reopen</button></span>'
      + `<span id="note-text"><bdi>${TEXT}</bdi> closed, its text is a draft</span></div>`
    expect(draw()).toContain(row)
    store.setCurrent(null)
    expect(draw()).toContain(row)
    store.setCurrent('n1')
    store.setClosed(null)
    expect(draw()).toContain('This note changed outside hetu')
    let reopened = 0
    const [button] = buttonsIn(new NoteBar({ notice: null, closed: { path: 'x.md', name: 'x' }, reopen: () => reopened++, act, toNote }).render())
    press(button!, false)
    expect(reopened).toBe(0)
    press(button!)
    expect(reopened).toBe(1)
  })

  it('keeps the app\'s buttons at the bar\'s left end, apart from the window\'s own at its right by the title', () => {
    const drawn = made().draw()
    const at = (piece: string) => drawn.indexOf(piece)
    const order = ['id="app-controls"', 'id="raw-open"', 'id="views"', 'id="security"', 'id="title"', 'class="window-controls"'].map(at)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(order[0]).toBeGreaterThan(0)
  })

  it('draws every string as text', () => {
    const { store, draw } = made(() => HTML)
    store.setCurrent('n1')
    store.setBanner([{ text: HTML, hide: { name: HTML, count: 1 } }], [{ id: 'r', text: HTML }])
    store.setNotice({ kind: 'refused', instance: 'n1', path: 'n1.md', code: HTML } as NoteNotice)
    const drawn = draw()
    expect(drawn).not.toContain('<b ')
    expect(drawn).toContain(`tabindex="-1">${TEXT}</span>`)
    expect(drawn).toContain(`<li class="line read">${TEXT}<button type="button" aria-label="${TEXT}">`)
    expect(drawn).toContain(`<button type="button">${TEXT}</button></div>`)
    expect(drawn).toContain(`hetu refused: ${TEXT}</span>`)
  })
})

describe('a line\'s hide control', () => {
  it('hides the count it was drawn with, at a trusted press alone', () => {
    const { shell, did } = made()
    const [hide] = buttonsIn(HideControl({ shell, hide: { name: 'Hide: 2', count: 2 } }))
    press(hide!, false)
    expect(did).toEqual([])
    press(hide!)
    expect(did).toEqual([['hide', 2]])
  })

  it('is on the line that has one alone', () => {
    const { shell, title } = made()
    const banner = new Banner({ shell, title, lines: [{ text: 'a', hide: null }, { text: 'b', hide: { name: 'Hide: b', count: 1 } }, { text: 'c', hide: null }] })
    const items = under(banner.render()).filter(each => each.type === 'li')
    expect(items.map(item => under(item).some(each => each.type === HideControl))).toEqual([false, true, false])
  })
})

// A key is what keeps a control's node through a redraw, so a press under way on it lands. A changed one lands on nothing
describe('what a redraw keeps', () => {
  const keys = (node: ReactNode, type: unknown) => under(node).filter(each => each.type === type).map(each => each.key)

  it('is a line while its words and so its count stay, whatever comes before it', () => {
    const { shell, title } = made()
    const line = (count: number) => ({ text: `${count} plugin builds trusted with no signature`, hide: { name: 'Hide', count } })
    const drawn = (...lines: Banner['props']['lines']) => keys(new Banner({ shell, title, lines }).render(), 'li')
    const [alone] = drawn(line(2))
    expect(drawn({ text: 'down: quiet', hide: null }, line(2))[1]).toBe(alone)
    expect(drawn(line(3))[0]).not.toBe(alone)
  })

  it('is a notice while its request waits', () => {
    const { shell } = made()
    const drawn = (...ids: string[]) => keys(Notices({ shell, notices: ids.map(id => ({ id, text: 'same words' })) }), 'button')
    expect(drawn('r2')[0]).toBe(drawn('r1', 'r2')[1])
    expect(drawn('r1')[0]).not.toBe(drawn('r2')[0])
  })

  it('is a note bar\'s button while its note and what the bar says of it stay', () => {
    const drawn = (notice: NoteNotice) => keys(new NoteBar({ notice, act: () => {}, toNote: () => {} }).render(), 'button').at(-1)
    const refused: NoteNotice = { kind: 'refused', instance: 'n1', path: 'n1.md', code: 'failed' }
    expect(drawn({ ...refused })).toBe(drawn(refused))
    expect(drawn({ ...refused, instance: 'n2' })).not.toBe(drawn(refused))
    expect(drawn({ ...refused, code: 'unavailable' })).not.toBe(drawn(refused))
    expect(drawn({ kind: 'gone', instance: 'n1', path: 'n1.md', kept: true })).not.toBe(drawn(refused))
  })
})

describe('the core layer\'s buttons', () => {
  it('open the request a notice names and the plugin list, and toggle each layer', () => {
    const { store, shell, title, views, windowState, did } = made()
    press(buttonsIn(Notices({ shell, notices: [{ id: 'r1', text: 'a' }] }))[0]!)
    expect(did).toEqual([['open', 'r1']])
    did.length = 0
    const body = Bar({ state: store.snapshot(), store, shell, title, views, windowState })
    expect(buttonsIn(body).find(each => each.props.id === 'views')!.props.ref).toBe(views)
    const button = (id: string) => buttonsIn(body).find(each => each.props.id === id)!
    press(button('security'))
    expect(did).toEqual([['open', undefined]])
    for (const [id, layer] of [['views', 'menu'], ['raw-open', 'raw']] as const) {
      press(button(id))
      expect(store.snapshot().layer).toBe(layer)
      press(button(id))
      expect(store.snapshot().layer).toBe(null)
    }
  })

  it('tell the note bar\'s note and what was pressed', () => {
    const { act, toNote, did } = made()
    const notice: NoteNotice = { kind: 'locked', instance: 'n1', path: 'n1.md' }
    for (const button of buttonsIn(new NoteBar({ notice, act, toNote }).render())) press(button)
    expect(did).toEqual([['take-over', 'n1'], ['dismiss', 'n1']])
  })
})

const AFTER = 'Your notes still work below. Save them, then quit and start hetu again'
describe('a part of the core layer whose draw throws', () => {
  it.each([
    ['banner', `<div id="banner"><span id="banner-failed" class="pad" role="alert" tabindex="-1">hetu couldn’t draw its warnings here. ${AFTER}</span></div>`],
    ['notices', '<div id="notices"><span id="notices-failed" class="pad" role="alert" tabindex="-1">hetu couldn’t draw the requests that wait here. Plugins and security shows them</span></div>'],
    ['bar', `<header id="bar"><span id="core-failed" class="pad" role="alert" tabindex="-1">hetu couldn’t draw this bar, so its title and buttons are missing. ${AFTER}</span>${SECURITY}${WINDOW_CONTROLS}</header>`],
    ['noteBar', `<div id="note-bar" data-hetu="note-bar"><span id="note-bar-failed" class="pad" role="alert" tabindex="-1">hetu couldn’t draw what it says of this note, so its buttons are missing. ${AFTER}</span></div>`],
    ['menu', `<span id="menu-failed" class="pad" role="alert" tabindex="-1">hetu couldn’t draw the Views menu. ${AFTER}</span>`],
    ['realText', `<span id="real-text-failed" class="pad" role="alert" tabindex="-1">hetu couldn’t draw Real text. ${AFTER}</span>`],
    ['pageLayers', `<span id="page-layers-failed" class="pad" role="alert" tabindex="-1">hetu couldn’t draw the Views menu and Real text. ${AFTER}</span>`],
  ] as const)('leaves the words of the %s in its place', (name, words) => {
    const { shell, windowState } = made()
    expect(Part.getDerivedStateFromError()).toEqual({ failed: true })
    const part = new Part({ name, shell, windowState, draw: () => 'drawn' })
    expect(renderToStaticMarkup(part.render())).toBe('drawn')
    part.state = { failed: true }
    expect(renderToStaticMarkup(part.render())).toBe(words)
  })

  it('keeps the way to the trusted window and the window\'s own buttons in the bar, Close among them', () => {
    const { shell, title, windowState, did } = made()
    const failed = failedParts.bar({ words: title, shell, windowState })
    press(buttonsIn(failed)[0]!)
    expect(under(failed).find(each => each.type === WindowControls)!.props.state).toBe(windowState)
    for (const button of buttonsIn(WindowButtons({ state: windowState, maximized: false }))) press(button)
    expect(did).toEqual([['open', undefined], 'app.minimize', 'app.maximize', 'app.close'])
    expect(renderToStaticMarkup(failed)).toContain('<button type="button" data-hetu="window-close">Close</button>')
  })

  it('is one of the five, each drawn in its own', () => {
    const { store, shell, title, views, act, toNote, layers, windowState } = made()
    const body = CoreLayerBody({ state: store.snapshot(), store, shell, title, views, act, toNote, layers, windowState })
    const all = body as Drawn
    // The window's one layers around every part, its element holding the page's own
    expect([all.type, all.props.layers, all.props.id]).toEqual([Layers, layers.openLayers, 'page-layers'])
    const parts = [...under(all).slice(1), all.props.within as Drawn]
    expect(parts.map(each => [each.type, each.props.name])).toEqual([[Part, 'bar'], [Part, 'banner'], [Part, 'notices'], [Part, 'noteBar'], [Part, 'pageLayers']])
    // The bar's words take the title's ref, so focus meant for the title has somewhere to go
    expect(parts.map(each => each.props.words)).toEqual([title, undefined, undefined, undefined, undefined])
    // The bar's fallback keeps the window's own buttons, so the window can still be closed
    expect(parts.map(each => each.props.windowState)).toEqual([windowState, undefined, undefined, undefined, undefined])
    expect((parts.at(-1)!.props.draw as () => Drawn)().type).toBe(PageLayers)
  })
})
