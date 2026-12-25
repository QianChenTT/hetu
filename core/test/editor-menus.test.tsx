import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { MenuBody, type MenuData } from '../frontend/editor/menu.tsx'
import { RealTextBody } from '../frontend/editor/real-text.tsx'
import { Dialog } from '../frontend/ui/dialog.tsx'

// What the Views menu and Real text draw, drawn to markup with no DOM. Where they are, their focus and what closes them
// are end to end

const HTML = '<b onload=x>&"'
const TEXT = '&lt;b onload=x&gt;&amp;&quot;'

type Drawn = ReactElement<Record<string, unknown>>
// Every element under one, the page's own components drawn too
function under(node: ReactNode): Drawn[] {
  if (Array.isArray(node)) return node.flatMap(under)
  if (!isValidElement<Record<string, unknown>>(node)) return []
  if (typeof node.type === 'function') return under((node.type as (props: object) => ReactNode)(node.props))
  return [node, ...under(node.props.children as ReactNode)]
}

const cards: MenuData['views'][number] = { key: 'board/cards', name: 'board', title: 'Cards', item: false, running: true, favorite: false, instance: 'v1', shown: true }
const radio = (text: string, on: boolean) => `<p><button type="button" role="radio" aria-checked="${on}" tabindex="${on ? 0 : -1}">${text}</button></p>`
const colors = (light: boolean) => `<div role="radiogroup" aria-label="Colors">${radio('Dark', !light)}${radio('Light', light)}</div>`
const data: MenuData = {
  look: 'dark',
  themes: [{ id: 'dusk', name: 'Dusk' }], theme: 'dusk', themeFallback: true,
  views: [
    cards, { ...cards, key: 'board/side', title: 'Side', favorite: true, instance: 'v2', shown: false },
    { ...cards, key: 'board/down', title: 'Down', running: false }, { ...cards, key: 'board/count', title: 'Count', item: true, instance: null },
  ],
  conflicts: [{ key: 'Mod-k', plugins: [{ id: 'a', name: 'A (a)' }, { id: 'b', name: 'B (b)' }], owner: 'b' }],
}

function acted() {
  const did: unknown[] = []
  const acts = {
    pickLook: (look: 'dark' | 'light') => void did.push(['look', look]), pickTheme: (id: string | null) => void did.push(['theme', id]), favorite: (key: string, on: boolean) => void did.push(['favorite', key, on]),
    show: (id: string) => void did.push(['show', id]), hide: (id: string) => void did.push(['hide', id]),
    ownKey: (key: string, id: string | null) => void did.push(['key', key, id]),
  }
  return { did, acts }
}

describe('the views menu', () => {
  it('draws dark or light, the theme, the views, the items and the keys, each control naming what it stands for', () => {
    const keep = (on: boolean, text: string) => `<button type="button" role="checkbox" class="menu-keep" aria-checked="${on}" aria-label="Keep ${text} on screen"></button>`
    const row = (key: string, text: string, rest = '', on = false, label = text) => `<li data-view="${key}" data-hetu-menu-view="${key}">${keep(on, label)}<span class="menu-name">${text}</span>${rest}</li>`
    const item = (key: string, text: string) => `<li data-view="${key}" data-hetu-menu-view="${key}" data-hetu-menu-item=""><span class="menu-keep"></span><span class="menu-name">${text}</span></li>`
    const head = (first: string) => `<p class="menu-head muted"><span>${first}</span><span>view</span></p>`
    expect(renderToStaticMarkup(<MenuBody data={data} acts={acted().acts} />)).toBe('<h2 class="group">Look</h2>' + colors(false)
      + `<div role="radiogroup" aria-label="Theme"><p class="menu-row muted">Theme</p>${radio('hetu', false)}${radio('Dusk', true)}</div>`
      + '<p class="menu-note pad">This theme&#x27;s editor colors are too close to read, so the editor keeps hetu&#x27;s</p><h2 class="group">Views</h2>' + head('keep') + '<ul class="menu-views">'
      + row('board/cards', 'board · Cards', '<button type="button">Hide</button>')
      + row('board/side', 'board · Side', '<button type="button">Show</button>', true)
      + row('board/down', 'board · Down (not running)', '', false, 'board · Down')
      + `</ul><h2 class="group">Status row</h2>${head('')}<ul class="menu-views">${item('board/count', 'board · Count')}</ul><h2 class="group">Keys two plugins want</h2>`
      + `<div role="radiogroup" aria-label="Mod-k"><p class="menu-row muted">Mod-k</p>${radio('Neither', false)}${radio('A (a)', false)}${radio('B (b)', true)}</div>`)
  })

  it('draws no more than it has to say, no theme to pick with none offered', () => {
    const none: MenuData = { look: 'light', themes: [], theme: null, themeFallback: false, views: [], conflicts: [] }
    expect(renderToStaticMarkup(<MenuBody data={none} acts={acted().acts} />)).toBe('<h2 class="group">Look</h2>' + colors(true)
      + '<h2 class="group">Views</h2><p class="menu-note pad">No plugin declares a view</p>')
  })

  it('tells each control what it stands for', () => {
    const { did, acts } = acted()
    const drawn = under(<MenuBody data={data} acts={acts} />)
    for (const button of drawn.filter(each => each.type === 'button')) (button.props.onClick as () => void)()
    expect(did).toEqual([
      ['look', 'dark'], ['look', 'light'], ['theme', null], ['theme', 'dusk'],
      ['favorite', 'board/cards', true], ['hide', 'v1'], ['favorite', 'board/side', false], ['show', 'v2'], ['favorite', 'board/down', true],
      ['key', 'Mod-k', null], ['key', 'Mod-k', 'a'], ['key', 'Mod-k', 'b'],
    ])
  })

  it('moves a radio group\'s pick with the arrow keys, round its ends, and leaves other keys alone', () => {
    const { did, acts } = acted()
    const radios = under(<MenuBody data={data} acts={acts} />).filter(each => each.props.role === 'radio')
    const press = (at: number, key: string) => {
      let stopped = false
      const currentTarget = { closest: () => null }
      ;(radios[at]!.props.onKeyDown as (event: object) => void)({ key, currentTarget, preventDefault: () => { stopped = true } })
      return stopped
    }
    // The last three are the key's own group, Neither first. A group of three tells up from down
    expect([press(4, 'ArrowDown'), press(4, 'ArrowUp'), press(6, 'ArrowRight'), press(5, 'ArrowLeft'), press(4, 'Enter')]).toEqual([true, true, true, true, false])
    expect(did).toEqual([['key', 'Mod-k', 'a'], ['key', 'Mod-k', 'b'], ['key', 'Mod-k', null], ['key', 'Mod-k', null]])
  })

  it('draws every string as text', () => {
    const drawn = renderToStaticMarkup(<MenuBody acts={acted().acts} data={{
      look: 'dark', themes: [{ id: HTML, name: HTML }], theme: HTML, themeFallback: false, views: [{ ...cards, key: HTML, name: HTML, title: HTML }],
      conflicts: [{ key: HTML, plugins: [{ id: 'a', name: HTML }], owner: null }],
    }} />)
    expect(drawn).not.toContain('<b ')
    // The theme's name, the view's key twice, its owner and title in its keep's name and again in its row, the key two
    // plugins want twice and its plugin
    expect(drawn.split(TEXT)).toHaveLength(1 + 1 + 2 + 2 + 2 + 2 + 1)
  })
})

describe('the real text', () => {
  const view = { box: { left: 1, top: 2, width: 3, height: 4 }, title: 'a.md', text: 'alpha\n  beta', recent: ['b.md', 'a.md'], pick: 'b.md' }

  it('draws the note\'s path and text and the ones written last, with the labels and ids it had', () => {
    expect(renderToStaticMarkup(<RealTextBody view={view} pick={() => {}} onClose={() => {}} />)).toBe('<header><span id="raw-label" class="badge">Real text</span><span id="raw-title">a.md</span>'
      + '<label>Written last <select id="raw-recent"><option value="">(the note in the editor)</option><option value="b.md" selected="">b.md</option><option value="a.md">a.md</option></select></label>'
      + '<button id="raw-close" type="button">Close</button></header><pre id="raw-text">alpha\n  beta</pre>')
  })

  it('tells what was picked, none for the note in the editor, and that it closes', () => {
    const did: unknown[] = []
    const drawn = under(<RealTextBody view={view} pick={path => void did.push(path)} onClose={() => void did.push('closed')} />)
    for (const value of ['a.md', '']) (drawn.find(each => each.type === 'select')!.props.onChange as (event: object) => void)({ target: { value } })
    ;(drawn.find(each => each.type === 'button')!.props.onClick as () => void)()
    expect(did).toEqual(['a.md', null, 'closed'])
  })

  it('draws every string as text', () => {
    const drawn = renderToStaticMarkup(<RealTextBody view={{ ...view, title: HTML, text: HTML, recent: [HTML] }} pick={() => {}} onClose={() => {}} />)
    expect(drawn).not.toContain('<b ')
    expect(drawn.split(TEXT)).toHaveLength(1 + 1 + 1 + 2)
  })
})

describe('a dialog', () => {
  const props = { name: 'x', label: 'X', open: false, onClose: () => {}, children: null }

  // The typecheck fails here when a pair is taken
  it('is refused by its type as modal and kept open on a press outside', () => {
    const modal = [
      // @ts-expect-error a modal one by default
      <Dialog {...props} keepsOnOutsidePress />,
      // @ts-expect-error a modal one by name
      <Dialog {...props} modal keepsOnOutsidePress />,
    ]
    expect([...modal, <Dialog {...props} modal={false} keepsOnOutsidePress />]).toHaveLength(3)
  })
})
