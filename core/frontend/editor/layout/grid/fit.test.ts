import { describe, expect, it } from 'vitest'
import { EDITOR, fit, shelve, editorWith, markUsed } from './index.ts'
import type { Arrangement, Key } from './index.ts'
import { boxes, column, leaf, row, sizeOf, withRoot } from './fixture.ts'

const ROOMS = [{ width: 900, height: 700 }, { width: 1280, height: 800 }, { width: 1920, height: 1080 }]
const base = (): Arrangement => withRoot(row(leaf('files'), leaf(EDITOR), leaf('links')))

describe('fit', () => {
  it('lays the editor alone over the whole room', () => {
    const f = fit(editorWith(), sizeOf, ROOMS[1])
    expect(f.windows.get(EDITOR)).toEqual({ x: 0, y: 0, width: 1280, height: 800 })
    expect(f.queued).toEqual([])
  })

  it('1920: views grow to their preferred together, the editor takes all the rest and no view grows toward its max', () => {
    const f = fit(base(), sizeOf, ROOMS[2])
    expect(boxes(f.windows)).toEqual({ files: [0, 0, 260, 1080], editor: [269, 0, 1362, 1080], links: [1640, 0, 280, 1080] })
    expect(f.dividers.map(d => d.box)).toEqual([{ x: 260, y: 0, width: 9, height: 1080 }, { x: 1631, y: 0, width: 9, height: 1080 }])
  })

  it('tiles the room with no gap at every room size and keeps the editor at its minimum or more', () => {
    for (const room of ROOMS) {
      const f = fit(base(), sizeOf, room)
      const widths = [...f.windows.values()].reduce((a, b) => a + b.width, 0) + 18
      expect(widths).toBe(room.width)
      const editor = f.windows.get(EDITOR)!
      expect(editor.width).toBeGreaterThanOrEqual(480)
      expect(editor.height).toBeGreaterThanOrEqual(384)
      expect(f.queued).toEqual([])
    }
  })

  it('Search under the editor, the editor above it takes the height the minimum leaves', () => {
    const a = withRoot(row(leaf('files'), column(leaf(EDITOR), leaf('search')), leaf('links')))
    const f900 = fit(a, sizeOf, ROOMS[0])
    expect(f900.windows.get(EDITOR)!.height).toBe(571)
    expect(f900.windows.get('search')!.height).toBe(120)
    expect(f900.windows.get(EDITOR)!.width).toBeGreaterThanOrEqual(480)
    const f1920 = fit(a, sizeOf, ROOMS[2])
    expect(f1920.windows.get(EDITOR)).toMatchObject({ width: 1362, height: 951 })
    expect(f1920.queued).toEqual([])
  })

  it('History dropped right of Files queues Files at 900, the view used longest ago', () => {
    const a = withRoot(row(leaf('files'), leaf('history'), leaf(EDITOR), leaf('links')), { byHand: ['history'], recent: { history: 1, links: 2 } })
    expect(fit(a, sizeOf, ROOMS[2]).queued).toEqual([])
    const f = fit(a, sizeOf, ROOMS[0])
    expect(f.queued).toEqual(['files'])
    expect(f.windows.get('history')!.width).toBeGreaterThanOrEqual(200)
    expect(f.windows.get(EDITOR)!.width).toBeGreaterThanOrEqual(480)
    expect(f.windows.has('files')).toBe(false)
  })

  it('1920 to 900 to 1920 gives the same boxes and the queued window returns to its place', () => {
    const a = withRoot(
      row(leaf('files'), leaf('history'), column(leaf(EDITOR), leaf('search')), leaf('links')),
      { byHand: ['history', 'search'], recent: { history: 1, search: 2, links: 3 } },
    )
    const start1920 = boxes(fit(a, sizeOf, ROOMS[2]).windows)
    for (const room of [ROOMS[1], ROOMS[0], ROOMS[1], ROOMS[2]]) fit(a, sizeOf, room)
    const at900 = fit(a, sizeOf, ROOMS[0])
    expect(at900.queued).toEqual(['files'])
    expect(boxes(fit(a, sizeOf, ROOMS[2]).windows)).toEqual(start1920)
    expect(fit(a, sizeOf, ROOMS[1]).queued).toEqual([])
  })

  it('with all seven views: nothing waits that need not, rank decides among the rest', () => {
    const a = withRoot(
      row(
        column(leaf('files'), leaf('search')),
        leaf('history'),
        column(leaf(EDITOR), leaf('footnotes')),
        column(leaf('links'), leaf('images')),
      ),
      { byHand: ['history'], recent: { history: 1 } },
    )
    const f = fit(a, sizeOf, ROOMS[0])
    // 900 holds the editor column, History and one more column: 200 + 480 + 160 + 27 = 867
    expect(f.queued.length).toBeGreaterThan(0)
    expect(f.queued).not.toContain('history')
    expect(f.queued).not.toContain(EDITOR)
    const again = fit(a, sizeOf, ROOMS[2])
    expect(again.queued).toEqual([])
    expect(boxes(again.windows)).toEqual(boxes(fit(a, sizeOf, ROOMS[2]).windows))
  })

  it('the editor is never queued and never under 480 x 384 when anything is shown', () => {
    const a = withRoot(
      row(
        column(leaf('files'), leaf('search')),
        leaf('history'),
        column(leaf(EDITOR), leaf('footnotes')),
        column(leaf('links'), leaf('images')),
      ),
    )
    for (const room of [{ width: 800, height: 600 }, { width: 700, height: 500 }, ...ROOMS]) {
      const f = fit(a, sizeOf, room)
      const editor = f.windows.get(EDITOR)!
      expect(editor.width).toBeGreaterThanOrEqual(480)
      expect(editor.height).toBeGreaterThanOrEqual(384)
      expect(f.queued).not.toContain(EDITOR)
    }
  })

  it('queue pick frees the squeezed axis: a short room queues the view under the editor, not the oldest one', () => {
    const a = withRoot(row(leaf('files'), column(leaf(EDITOR), leaf('footnotes')), leaf('links')))
    const f = fit(a, sizeOf, { width: 1280, height: 500 })
    expect(f.queued).toEqual(['footnotes'])
    expect(f.windows.has('files')).toBe(true)
  })

  it('queued lists the lowest ranked first', () => {
    const a = withRoot(
      row(leaf('files'), leaf('search'), leaf('links'), leaf(EDITOR)),
      { byHand: ['search'], recent: { files: 5, links: 2, search: 9 } },
    )
    const f = fit(a, sizeOf, { width: 600, height: 700 })
    expect(f.queued).toEqual(['links', 'files', 'search'])
  })

  it('a stored size is what the window gets, past its most, and a null one its preferred', () => {
    const a = withRoot({ kind: 'split', axis: 'row', children: [leaf('files'), leaf(EDITOR), leaf('links')], sizes: [600, null, null] })
    const f = fit(a, sizeOf, ROOMS[2])
    expect(f.windows.get('files')!.width).toBe(600)
    expect(f.windows.get('links')!.width).toBe(280)
    expect(f.windows.get(EDITOR)!.width).toBe(1902 - 880)
  })

  it('with the note under its least the others give in proportion to what each can, what is stored staying', () => {
    const a = withRoot({ kind: 'split', axis: 'row', children: [leaf('files'), leaf(EDITOR), leaf('links')], sizes: [600, null, 360] })
    const f = fit(a, sizeOf, ROOMS[0])
    expect(f.windows.get(EDITOR)!.width).toBe(480)
    // 900 - 18 - 480 leaves 402 for windows that want 960 and can give 440 and 160
    expect(f.windows.get('files')!.width + f.windows.get('links')!.width).toBe(402)
    expect(600 - f.windows.get('files')!.width).toBeGreaterThan(360 - f.windows.get('links')!.width)
    expect(fit(a, sizeOf, ROOMS[2]).windows.get('files')!.width).toBe(600)
  })

  it('a split with no note shares its room in the ratio of what its children want', () => {
    const a = withRoot(row(leaf(EDITOR), { kind: 'split', axis: 'column', children: [leaf('files'), leaf('links')], sizes: [300, 150] }))
    const f = fit(a, sizeOf, { width: 1280, height: 809 })
    expect([f.windows.get('files')!.height, f.windows.get('links')!.height]).toEqual([533, 267])
  })

  it('a declared minimum counts at most 40 percent of the room on its axis', () => {
    const big = (key: string) => key === 'huge' ? { width: { min: 900 } } : sizeOf(key)
    const f = fit(withRoot(row(leaf('huge'), leaf(EDITOR))), big, { width: 1280, height: 800 })
    expect(f.windows.get('huge')!.width).toBeGreaterThanOrEqual(512)
    expect(f.windows.get('huge')!.width).toBeLessThan(900)
  })

  it('a folded window is a strip on its split axis at the side it sits nearest and fills the other axis', () => {
    const a = withRoot(row(leaf('files'), leaf(EDITOR), leaf('links')), { folded: ['files', 'links'] })
    const f = fit(a, sizeOf, ROOMS[1])
    expect(f.strips.get('files')).toEqual({ x: 0, y: 0, width: 28, height: 800, edge: 'left' })
    expect(f.strips.get('links')).toMatchObject({ width: 28, height: 800, edge: 'right' })
    expect(f.windows.has('files')).toBe(false)
    expect(f.windows.get(EDITOR)!.width).toBe(1280 - 18 - 56)
    const c = withRoot(column(leaf(EDITOR), leaf('footnotes')), { folded: ['footnotes'] })
    expect(fit(c, sizeOf, ROOMS[1]).strips.get('footnotes')).toMatchObject({ edge: 'bottom', height: 28, width: 1280 })
  })

  it('names the divider by the stored split and its distance either way', () => {
    const a = withRoot(row(leaf('files'), leaf(EDITOR), leaf('links')))
    const f = fit(a, sizeOf, ROOMS[2])
    expect(f.dividers[0]).toMatchObject({ path: [], index: 0, axis: 'row' })
    // Files is the divider's window: it can give down to its least, and grow until the note is at its least
    expect(f.dividers[0]).toMatchObject({ owner: 'before', less: 260 - 160, more: f.windows.get(EDITOR)!.width - 480 })
    expect(f.dividers[1]).toMatchObject({ owner: 'after', less: f.windows.get(EDITOR)!.width - 480, more: 280 - 200 })
  })
})

describe('what goes to the queue first', () => {
  const room = { width: 900, height: 700 }
  const base = () => withRoot(row(leaf('files'), leaf('search'), leaf(EDITOR), leaf('links')))

  it('the view used longest ago, whatever its place in the tree', () => {
    const a = { ...base(), recent: { files: 9, search: 1, links: 5 } }
    expect(fit(a, sizeOf, room).queued).toEqual(['search'])
  })

  it('a favorite before one that is not, a view placed by hand last, then the larger declared minimum', () => {
    const none = fit(base(), sizeOf, room, {}).queued
    expect(none).toEqual(['links'])
    const files = withRoot(row(leaf('files'), leaf('search'), leaf(EDITOR), leaf('footnotes')))
    expect(fit(files, sizeOf, room).queued).toEqual(['files'])
    expect(fit(files, sizeOf, room, { kept: ['files'] }).queued).toEqual(['search'])
    expect(fit({ ...files, byHand: ['files', 'search'] }, sizeOf, room, { kept: ['files'] }).queued).toEqual(['footnotes'])
  })

  it('a declared minimum above the default is queued first among equals and a plugin’s own claims win nothing', () => {
    const wide = (key: Key) => key === 'greedy' ? { width: { min: 300 } } : sizeOf(key)
    const a = withRoot(row(leaf('files'), leaf('search'), leaf(EDITOR), leaf('greedy')))
    expect(fit(a, wide, room).queued).toEqual(['greedy'])
  })

  it('markUsed stamps the view newest and leaves a view that is not placed alone', () => {
    const a = markUsed(markUsed(base(), 'files'), 'search')
    expect(a.recent.search).toBeGreaterThan(a.recent.files)
    const alone = base()
    expect(markUsed(alone, 'nowhere')).toBe(alone)
    expect(markUsed(a, 'search')).toBe(a)
  })
})

const WIDE = { width: 1600, height: 776 }

describe('room a person frees goes to the note', () => {
  it('putting Links away leaves Files at its size and gives every pixel to the editor', () => {
    const a = withRoot(row(leaf('files'), leaf(EDITOR), leaf('links')), { recent: { files: 2, links: 1 } })
    const before = fit(a, sizeOf, WIDE)
    const after = fit(shelve(a, 'links'), sizeOf, WIDE)
    expect(after.windows.get('files')!.width).toBe(before.windows.get('files')!.width)
    expect(after.windows.get('files')!.width).toBe(260)
    expect(after.windows.get('files')!.x).toBe(0)
    const [was, now] = [before.windows.get(EDITOR)!, after.windows.get(EDITOR)!]
    expect(now.x).toBe(was.x)
    expect(now.width).toBe(was.width + before.windows.get('links')!.width + 9)
  })

  it('a view with a max keeps its preferred size in a room wider than any view needs', () => {
    const a = withRoot(row(leaf('files'), leaf(EDITOR)))
    const f = fit(a, sizeOf, { width: 1900, height: 900 })
    expect(f.windows.get('files')!.width).toBe(260)
    expect(f.windows.get(EDITOR)!.width).toBe(1900 - 9 - 260)
  })
})

describe('keep on screen', () => {
  it('a kept view waits last, though it was never used and the others were', () => {
    const a = withRoot(
      row(leaf('files'), leaf('search'), leaf(EDITOR), leaf('links'), leaf('history')),
      { recent: { files: 4, search: 3, history: 2, links: 1 } },
    )
    const room = { width: 1000, height: 700 }
    expect(fit(a, sizeOf, room).queued[0]).toBe('links')
    const kept = fit(a, sizeOf, room, { kept: ['links'] }).queued
    expect(kept).not.toContain('links')
  })
})
