// A part whose windows are all folded folds itself: it gives its room back along the split it stands in and is one strip
// deep there, its windows' strips side by side
import { describe, expect, it } from 'vitest'
import { EDITOR, fit, fold, dragEnd, shelve, STRIP, unfold } from './index.ts'
import type { Arrangement, Fitted, Key } from './index.ts'
import { column, leaf, row, sizeOf, withRoot } from './fixture.ts'

const ROOM = { width: 1280, height: 776 }
const laid = (a: Arrangement) => fit(a, sizeOf, ROOM)
const folded = (a: Arrangement, ...keys: Key[]) => keys.reduce(fold, a)
const strip = (f: Fitted, key: Key) => f.strips.get(key)!
const bare = (f: Fitted) => ROOM.width * ROOM.height - [...f.windows.values(), ...f.strips.values(), ...f.dividers.map(d => d.box)].reduce((sum, box) => sum + box.width * box.height, 0)

const under = () => withRoot(row(leaf('files'), column(leaf(EDITOR), row(leaf('footnotes'), leaf('images'))), leaf('links')))
const beside = () => withRoot(row(column(leaf('files'), leaf('search')), leaf(EDITOR)))

describe('a part with every window folded', () => {
  it('under the note is one strip high, its strips side by side, and the note has the rest', () => {
    const f = laid(folded(under(), 'footnotes', 'images'))
    const [a, b] = [strip(f, 'footnotes'), strip(f, 'images')]
    expect([a.height, b.height, a.edge, b.edge]).toEqual([STRIP, STRIP, 'bottom', 'bottom'])
    expect(b.x).toBe(a.x + a.width + 9)
    expect(a.y + a.height).toBe(ROOM.height)
    expect(f.windows.get(EDITOR)!.height).toBe(ROOM.height - STRIP - 9)
    expect(bare(f)).toBe(0)
  })

  it('beside the note is one strip wide, its strips stacked', () => {
    const f = laid(folded(beside(), 'files', 'search'))
    expect([strip(f, 'files').width, strip(f, 'search').width, strip(f, 'files').edge]).toEqual([STRIP, STRIP, 'left'])
    expect(f.windows.get(EDITOR)!.width).toBe(ROOM.width - STRIP - 9)
    expect(bare(f)).toBe(0)
  })

  it('nested, is still one strip wide', () => {
    const a = withRoot(row(leaf(EDITOR), column(row(leaf('files'), leaf('search')), leaf('links'))))
    const f = laid(folded(a, 'files', 'search', 'links'))
    expect(['files', 'search', 'links'].map(key => [strip(f, key).width, strip(f, key).edge])).toEqual(Array(3).fill([STRIP, 'right']))
    expect(bare(f)).toBe(0)
  })

  it('folds itself when a view leaves and only folded ones stay, and with one folded window left', () => {
    const three = withRoot(row(leaf(EDITOR), column(leaf('files'), leaf('search'), leaf('links'))))
    const two = shelve(folded(three, 'files', 'search'), 'links')
    expect(strip(laid(two), 'files').width).toBe(STRIP)
    expect(bare(laid(two))).toBe(0)
    const one = shelve(two, 'search')
    expect(strip(laid(one), 'files').width).toBe(STRIP)
    expect(bare(laid(one))).toBe(0)
  })

  it('gives the part its px back as one is opened', () => {
    const sized = { ...under() }
    const before = laid(sized)
    const open = unfold(folded(sized, 'footnotes', 'images'), 'images')
    expect(laid(open).windows.get('images')!.height).toBe(before.windows.get('images')!.height)
    expect(bare(laid(open))).toBe(0)
  })

  it('a drag of its outer divider away from the edge opens it, one toward the edge does nothing', () => {
    const a = folded(under(), 'footnotes', 'images')
    const f = laid(a)
    const outer = f.dividers.find(each => each.axis === 'column')!
    expect(dragEnd(a, outer, 40, f, sizeOf)).toEqual(a)
    const opened = dragEnd(a, outer, -200, f, sizeOf)
    expect(opened.folded).toEqual([])
    expect(laid(opened).windows.get('images')!.height).toBe(228)
    expect(bare(laid(opened))).toBe(0)
  })

  it('a line between its strips moves nothing', () => {
    const a = folded(under(), 'footnotes', 'images')
    const f = laid(a)
    const inner = f.dividers.find(each => each.still === true)!
    for (const delta of [-600, -40, 40, 600]) expect(dragEnd(a, inner, delta, f, sizeOf)).toBe(a)
  })
})
