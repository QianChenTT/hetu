import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ArrangeMap } from '../frontend/editor/layout/grid-page/map.tsx'
import { Sentence } from '../frontend/editor/layout/grid-page/said.tsx'
import type { ViewInfo } from '../frontend/editor/layout/grid-page/shapes.ts'
import { needsOwner, piecesOf } from '../frontend/editor/layout/grid-page/words.ts'
import { FILES, FOOT, leaf, LINKS, NOTE, pageOf, row, stored, tabbed, view } from './grid-page-fixture.ts'

// The titles of plugins in what hetu says of its windows: each seen as a title, and with its owner where it would read as hetu's
// own words or as another view's

const THREE = stored(row(leaf(FILES), NOTE, leaf(LINKS)))
const titled = (key: string, title: string, more: Partial<ViewInfo> = {}) => view(key, { title, name: title, ...more })
const pieces = (sentence: string) => piecesOf(sentence).map(({ text, title }) => (title ? `<${text}>` : text)).join('')
const ROOM = { width: 1700, height: 1000 }

// Files carried over the middle of Links, by these titles
function carried(files: string, links: string) {
  const page = pageOf(THREE, [titled(FILES, files), titled(LINKS, links)], ROOM)
  const { x, y, width, height } = page.box(LINKS)!
  page.grid.carryFrom(FILES, false, { x: 40, y: 10 })
  page.grid.carryTo({ x: x + width / 2, y: y + height / 2 })
  return { ...page, over: page.grid.snapshot().carried!.over!, said: () => pieces(page.grid.snapshot().said) }
}

describe('a title in a sentence', () => {
  it('is told from hetu’s words in the bar, in the drop’s words and in what was done', () => {
    const { grid, over, said } = carried('Files', 'Links')
    expect([said(), pieces(over.words)]).toEqual(['<Files> joins <Links>, the note moves', 'joins <Links>, the note moves'])
    grid.carryEnd()
    expect(said()).toBe('<Files> joined <Links>')
  })

  it.each(['Editor', 'the note', '➕2', 'to the queue', 'file-explorer · Files', ' '])('has its owner before it where it reads as hetu’s own: %s', title => {
    const { grid, over, said } = carried('Files', title)
    expect([said(), pieces(over.words)]).toEqual([`<Files> joins links · <${title}>, the note moves`, `joins links · <${title}>, the note moves`])
    grid.carryEnd()
    expect(said()).toBe(`<Files> joined links · <${title}>`)
  })

  // Each sign Unicode's confusables list reads as the middle dot, and the raised dot
  it.each([
    0xb7, 0x2d1, 0x830, 0xa76, 0x1427, 0x16eb, 0x2022, 0x2027, 0x2219, 0x22c5, 0x2e31, 0x2e33, 0x30fb, 0xa78f, 0xff65, 0x10101, 0x1091f, 0x11174, 0x111c7, 0x115c4, 0x116b9, 0x12562,
  ])('has its owner before it where a dot in it reads as the one after an owner: %i', dot => {
    expect(needsOwner(`search ${String.fromCodePoint(dot)} Files`)).toBe(true)
  })

  it('has its owner where another view reads the same, whichever is named', () => {
    expect(carried('Same', 'same\u200b').said()).toBe('file-explorer · <Same> joins links · <same\u200b>, the note moves')
  })

  it('can’t end where it stands: a mark that would is drawn as any other that turns text', () => {
    expect(carried('Files', 'Links\u2069 to the queue. \u2068').said()).toBe('<Files> joins <Links\ufffd to the queue. \ufffd>, the note moves')
  })

  it('is one by each way a window moves, folds, opens, waits or comes back', () => {
    const views = [titled(FILES, 'undo'), titled(LINKS, 'Links')]
    const page = pageOf(THREE, views, ROOM)
    const { grid } = page
    const says = (does: () => void) => {
      does()
      return pieces(grid.snapshot().said)
    }
    expect([
      says(() => grid.divideStep(page.divider(0), 20)), says(() => grid.fold(page.divider(0))), says(() => grid.open(FILES)), says(() => grid.putAway(FILES)), says(() => grid.show(FILES)),
      says(() => grid.carryFrom(FILES, true, null)), says(() => grid.callOff()),
    ]).toEqual([
      'file-explorer · <undo> resized', 'file-explorer · <undo> folded, a press opens it', 'file-explorer · <undo> opened', 'file-explorer · <undo>: to the queue', 'file-explorer · <undo> is back',
      'file-explorer · <undo> picked up', 'file-explorer · <undo> put down where it was',
    ])
  })

  it('names no owner twice beside the pointer, and each title of several by itself', () => {
    const label = ({ grid }: ReturnType<typeof pageOf>) => [pieces(grid.snapshot().carried!.name), grid.snapshot().carried!.owner]
    expect(label(carried('undo', 'Links'))).toEqual(['<undo>', 'file-explorer'])
    const page = pageOf(stored(row(tabbed(FILES, FILES, FOOT), NOTE)), [titled(FILES, 'Files and more'), titled(FOOT, 'away')], ROOM)
    page.grid.carryFrom(FILES, true, { x: 5, y: 5 })
    expect(label(page)).toEqual(['<Files and more> and footnotes · <away>', ''])
  })

  it('is drawn in a run of its own, as text', () => {
    expect(renderToStaticMarkup(<Sentence of={'\u2068<b>שלום 2</b>\u2069 joined the note'} />)).toBe('<bdi class="grid-title">&lt;b&gt;שלום 2&lt;/b&gt;</bdi> joined the note')
  })
})

describe('the map', () => {
  it('says the owner of a title that is its owner’s id where another view reads the same', () => {
    const drawn = (files: string) => {
      const { grid } = pageOf(THREE, [titled(FILES, files), titled(LINKS, 'Links')], ROOM)
      return renderToStaticMarkup(<ArrangeMap grid={grid} state={grid.snapshot()} place={() => {}} schedule={() => {}} />).match(/<span class="grid-owner">[^<]*/g) ?? []
    }
    expect([drawn('Files'), drawn('links')].map(all => all.map(each => each.split('>')[1]))).toEqual([['file-explorer'], ['file-explorer', 'links']])
  })
})
