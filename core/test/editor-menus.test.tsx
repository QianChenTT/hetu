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

const cards: MenuData['views'][number] = { key: 'board/cards', name: 'Boards (board)', title: 'Cards', item: false, running: true, favorite: false, instance: 'v1', shown: true }
const data: MenuData = {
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
    pickTheme: (id: string | null) => void did.push(['theme', id]), favorite: (key: string, on: boolean) => void did.push(['favorite', key, on]),
    show: (id: string) => void did.push(['show', id]), hide: (id: string) => void did.push(['hide', id]),
    ownKey: (key: string, id: string | null) => void did.push(['key', key, id]),
  }
  return { did, acts }
}

describe('the views menu', () => {
  it('draws the theme, the views, the items and the keys with the labels, classes and marks it had', () => {
    const star = (favorite: boolean) => `<button type="button" class="menu-star" title="${favorite ? 'A favorite, which gets room first' : 'Make it a favorite, which gets room first'}">${favorite ? '★' : '☆'}</button>`
    const row = (key: string, text: string, rest = '', favorite = false) => `<li data-view="${key}" data-hetu-menu-view="${key}">${star(favorite)}<span class="menu-name">${text}</span>${rest}</li>`
    expect(renderToStaticMarkup(<MenuBody data={data} acts={acted().acts} />)).toBe('<h2>Look</h2>'
      + '<label class="menu-row"><span>Theme</span><select><option value="">hetu</option><option value="dusk" selected="">Dusk</option></select></label>'
      + '<p class="menu-note">This theme&#x27;s editor colors are too close to read, so the editor keeps hetu&#x27;s</p><h2>Views</h2><ul class="menu-views">'
      + row('board/cards', 'Boards (board) · Cards', '<button type="button">Hide</button>')
      + row('board/side', 'Boards (board) · Side', '<button type="button">Show</button>', true)
      + row('board/down', 'Boards (board) · Down (not running)')
      + `</ul><h2>Status row</h2><ul class="menu-views">${row('board/count', 'Boards (board) · Count')}</ul><h2>Keys two plugins want</h2>`
      + '<label class="menu-row"><span>Mod-k</span><select><option value="">Neither</option><option value="a">A (a)</option><option value="b" selected="">B (b)</option></select></label>')
  })

  it('draws no more than it has to say', () => {
    const none: MenuData = { themes: [], theme: null, themeFallback: false, views: [], conflicts: [] }
    expect(renderToStaticMarkup(<MenuBody data={none} acts={acted().acts} />)).toBe('<h2>Look</h2><label class="menu-row"><span>Theme</span><select><option value="" selected="">hetu</option></select></label>'
      + '<h2>Views</h2><p class="menu-note">No plugin declares a view</p><ul class="menu-views"></ul>')
  })

  it('tells each control what it stands for', () => {
    const { did, acts } = acted()
    const drawn = under(<MenuBody data={data} acts={acts} />)
    for (const button of drawn.filter(each => each.type === 'button')) (button.props.onClick as () => void)()
    for (const select of drawn.filter(each => each.type === 'select')) for (const value of ['', 'a']) (select.props.onChange as (event: object) => void)({ target: { value } })
    expect(did).toEqual([
      ['favorite', 'board/cards', true], ['hide', 'v1'], ['favorite', 'board/side', false], ['show', 'v2'], ['favorite', 'board/down', true], ['favorite', 'board/count', true],
      ['theme', null], ['theme', 'a'], ['key', 'Mod-k', null], ['key', 'Mod-k', 'a'],
    ])
  })

  it('draws every string as text', () => {
    const drawn = renderToStaticMarkup(<MenuBody acts={acted().acts} data={{
      themes: [{ id: HTML, name: HTML }], theme: HTML, themeFallback: false, views: [{ ...cards, key: HTML, name: HTML, title: HTML }],
      conflicts: [{ key: HTML, plugins: [{ id: 'a', name: HTML }], owner: null }],
    }} />)
    expect(drawn).not.toContain('<b ')
    expect(drawn.split(TEXT)).toHaveLength(1 + 2 + 2 + 2 + 2)
  })
})

describe('the real text', () => {
  const view = { box: { left: 1, top: 2, width: 3, height: 4 }, title: 'a.md', text: 'alpha\n  beta', recent: ['b.md', 'a.md'], pick: 'b.md' }

  it('draws the note\'s path and text and the ones written last, with the labels and ids it had', () => {
    expect(renderToStaticMarkup(<RealTextBody view={view} pick={() => {}} onClose={() => {}} />)).toBe('<header><span id="raw-label">Real text</span><span id="raw-title">a.md</span>'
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
