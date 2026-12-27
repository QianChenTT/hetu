import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { headOf, headViews } from '../frontend/editor/layout/grid-page/head.ts'
import { GridBody } from '../frontend/editor/layout/grid-page/grid.tsx'
import type { HeadView } from '../frontend/editor/layout/grid-page/head.ts'
import { FILES, leaf, LINKS, NOTE, pageOf, row, SEARCH, stored, tabbed, view } from './grid-page-fixture.ts'

// What a window's head says and how much of it stands on one row

const measure = (words: string) => words.length * 7.2
const four: HeadView[] = [
  { key: FILES, title: 'Files', owner: 'file-explorer', needsOwner: false },
  { key: SEARCH, title: 'Search', owner: '', needsOwner: false },
  { key: LINKS, title: 'Hidden marks', owner: 'hidden-marks', needsOwner: false },
  { key: 'a/b', title: 'A title of twenty char', owner: '', needsOwner: false },
]

describe('a head’s rows and tabs', () => {
  it('leave room for the owner in each of two tabs of one title, also where the title is that owner’s id', () => {
    const names = (titles: Record<string, string>) => headViews({ kind: 'leaf', key: FILES, tabs: [FILES, SEARCH] }, key => titles[key]!, key => key.split('/')[0]!).map(each => [each.owner, each.needsOwner])
    expect(names({ [FILES]: 'Search', [SEARCH]: 'Search' })).toEqual([['file-explorer', true], ['search', true]])
    expect(names({ [FILES]: 'Files', [SEARCH]: 'Search' })).toEqual([['file-explorer', false], ['', false]])
  })

  it.each([['a zero width space', 'Search\u200b'], ['a soft hyphen', 'Sea\u00adrch'], ['a filler', 'Search\u3164'], ['a space at its end', 'Search ']])('take titles that differ by %s for one title', (_what, other) => {
    const titles: Record<string, string> = { [FILES]: other, [SEARCH]: 'Search' }
    expect(headViews({ kind: 'leaf', key: FILES, tabs: [FILES, SEARCH] }, key => titles[key]!, key => key.split('/')[0]!).map(each => [each.owner, each.needsOwner])).toEqual([['file-explorer', true], ['search', true]])
  })

  it('take two spaces for one and a letter with its mark for the one letter, as both are drawn', () => {
    for (const [one, other] of [['My  notes', 'My notes'], ['Caf\u00e9', 'Cafe\u0301'], ['Caf\u00e9', 'Cafe\u034f\u0301']]) {
      expect(headViews({ kind: 'leaf', key: FILES, tabs: [FILES, SEARCH] }, key => (key === FILES ? one! : other!), () => 'x').map(each => each.needsOwner)).toEqual([true, true])
    }
  })

  it.each(['+2', '+ 2', '＋2', '[+]', '+٢', '+2\u200b', 'Away', 'undo', 'Put away', 'the  note', 'Editor.', '➕2', '⊕ 2', '十2', '†', '\u200b', 'search · Search'])('say the owner of a tab titled %s, which reads as hetu’s own', title => {
    const [first, second] = headViews({ kind: 'leaf', key: FILES, tabs: [FILES, SEARCH] }, key => (key === FILES ? title : 'Search'), key => key.split('/')[0]!)
    expect([first!.owner, first!.needsOwner, second!.needsOwner]).toEqual(['file-explorer', true, false])
  })

  it.each(['C++ notes', 'Google+', '2', 'Away days', '十月', 'Editor 2', '笔记'])('leave a tab titled %s as it is', title => {
    expect(headViews({ kind: 'leaf', key: FILES, tabs: [FILES, SEARCH] }, key => (key === FILES ? title : 'Search'), () => 'x')[0]!.needsOwner).toBe(false)
  })

  it('take one row or two by the width and the views alone, never by the one shown', () => {
    for (const width of [160, 260, 320, 480, 640]) expect(new Set(four.map(each => headOf(width, four, each.key, measure).rows)).size, `${width}`).toBe(1)
    expect(headOf(640, four, FILES, measure).rows).toBe(1)
    expect(headOf(300, four, FILES, measure).rows).toBe(2)
  })

  it('give one view a second row before its owner would be cut', () => {
    const marks = [four[2]!]
    expect(headOf(164, marks, LINKS, measure).rows).toBe(2)
    expect(headOf(260, marks, LINKS, measure).rows).toBe(1)
  })

  it('cut a title at 12 cells and count the tabs that don’t fit, the shown one in the last place', () => {
    expect(headOf(900, four, FILES, measure).tabs.at(-1)!.width).toBe(Math.ceil(14 * 7.2))
    const narrow = headOf(200, four, FILES, measure)
    expect(narrow.tabs.map(tab => tab.key)).toEqual([FILES, SEARCH])
    expect(narrow.more!.keys).toEqual([LINKS, 'a/b'])
    const behind = headOf(200, four, 'a/b', measure)
    expect(behind.tabs.map(tab => tab.key)).toEqual([FILES, 'a/b'])
    expect(behind.more!.x + behind.more!.width).toBeLessThanOrEqual(200)
  })
})

// The page drawn as markup, cut down to one window's head
const drawnHead = (saved: unknown, views: Parameters<typeof pageOf>[1], key: string) => {
  const { grid } = pageOf(saved, views)
  const html = renderToStaticMarkup(<GridBody grid={grid} state={grid.snapshot()} place={() => {}} schedule={() => {}} />)
  const from = html.indexOf(`data-grid-window="${key}"`)
  return html.slice(html.lastIndexOf('<section', from), html.indexOf('</section>', from))
}
const words = (html: string) => html.replace(/<[^>]*>/g, '|').split('|').filter(each => each !== '')
const sole = (key: string, title: string) => drawnHead(stored(row(leaf(key), NOTE)), [view(key, { title, name: title, size: { width: { preferred: 600 } } })], key)

describe('what a head says', () => {
  it('is the title, the owner’s id and hetu’s own word, the id left out only where the title is it', () => {
    expect(words(sole(FILES, 'Files'))).toEqual(['Files', 'file-explorer', 'away'])
    expect(words(sole(SEARCH, 'Search'))).toEqual(['Search', 'away'])
  })

  it('draws a title by the rule of a note’s name, a mark that turns text or a control as U+FFFD, in a run of its own', () => {
    const html = sole(FILES, 'Fi\u202eles\u0007 <b>x</b>')
    expect(html).toContain('<bdi class="grid-name" title="Fi\ufffdles\ufffd &lt;b&gt;x&lt;/b&gt;">')
    expect(html).not.toMatch(/[\u202e\u0007]|<b>/)
  })

  it.each(['away', 'Put away', 'keep', 'Editor', 'hetu', 'file-explorer', 'Files  file-explorer'])('says whose a view titled %s is', title => {
    const html = sole('evil/pane', title)
    expect(words(html)).toEqual([title, 'evil', 'away'])
    // hetu's word is the one button, and what a reader hears of it starts with the owner
    expect([...html.matchAll(/<button[^>]*>/g)]).toHaveLength(1)
    expect(html).toContain(`aria-label="Put evil · ${title} away"`)
    expect(html).toContain(`aria-label="evil · ${title}"`)
  })

  it('says it too of a plugin whose very id is a word of hetu’s', () => {
    expect(words(sole('away/away', 'Away'))).toEqual(['Away', 'away', 'away'])
  })

  it('names tabs by the manifest, a title set while running only in a window of one', () => {
    const running = [view(FILES, { title: 'Alpha', name: 'Files' }), view(SEARCH, { title: 'Now', name: 'Search' })]
    expect(words(drawnHead(stored(row(tabbed(FILES, FILES, SEARCH), NOTE)), running, FILES))).toEqual(['Files', 'Search', 'file-explorer', 'away'])
    expect(words(drawnHead(stored(row(leaf(FILES), NOTE)), running.slice(0, 1), FILES))).toEqual(['Alpha', 'file-explorer', 'away'])
  })

  it('puts the owner in each of two tabs of one title', () => {
    const two = [view(FILES, { name: 'Same' }), view(SEARCH, { name: 'same' })]
    expect(words(drawnHead(stored(row(tabbed(FILES, FILES, SEARCH), NOTE)), two, FILES))).toEqual(['Same', 'file-explorer', 'same', 'search', 'file-explorer', 'away'])
  })

  it('puts the owner in each of two tabs that differ only by what nobody sees', () => {
    const two = [view(FILES, { name: 'Same\u200b' }), view(SEARCH, { name: 'Same' })]
    expect(words(drawnHead(stored(row(tabbed(FILES, FILES, SEARCH), NOTE)), two, FILES))).toEqual(['Same\u200b', 'file-explorer', 'Same', 'search', 'file-explorer', 'away'])
  })
})
