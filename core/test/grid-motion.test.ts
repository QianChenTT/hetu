import { describe, expect, it } from 'vitest'
import { EDITOR, type Fitted, STRIP } from '../frontend/editor/layout/grid/index.ts'
import { between, capFade, contentFade, drawersOf, FOLD_MS, lightAt, OPEN_MS } from '../frontend/editor/layout/grid-page/motion.ts'
import { clockOf, FILES, leaf, LINKS, NOTE, pageOf, row, stored, view, WIDE } from './grid-page-fixture.ts'

// A window closing and opening with no DOM: the layout part way, one number from the drawn size and the page's clock faked

const fitted = (files: number, strip = false): Fitted => ({
  windows: new Map([...(strip ? [] : [[FILES, { x: 0, y: 0, width: files, height: 600 }] as const]), [EDITOR, { x: files + 1, y: 0, width: 999 - files, height: 600 }]]),
  strips: new Map(strip ? [[FILES, { x: 0, y: 0, width: files, height: 600, edge: 'left' as const }]] : []),
  dividers: [{ path: [], index: 0, axis: 'row', box: { x: files, y: 0, width: 1, height: 600 }, less: 0, more: 0 }],
  queued: [],
  folds: new Map([[FILES, { edge: 'left', least: 160 }]]),
})

describe('the layout part way', () => {
  it('keeps what touches touching on whole px, a window folding drawn as a window until it arrives', () => {
    const [from, to] = [fitted(261), fitted(STRIP, true)]
    for (let t = 0; t < 1; t += 0.07) {
      const part = between(from, to, t)
      const files = part.windows.get(FILES)!
      expect(Number.isInteger(files.width)).toBe(true)
      expect(part.dividers[0]!.box.x).toBe(files.x + files.width)
      expect(part.windows.get(EDITOR)!.x).toBe(files.width + 1)
      expect(part.strips.size).toBe(0)
    }
    expect(between(from, to, 1)).toBe(to)
  })
})

describe('the drawer of a closing window', () => {
  const drawn = (width: number) => drawersOf({ shown: fitted(width), from: fitted(260), to: null, pulled: new Set([FILES]), last: new Map() }).get(FILES)!

  it('is one number from the drawn size, 0 at the least and 1 at the strip, the content never under the least', () => {
    expect(drawn(160)).toMatchObject({ p: 0, content: 160, side: 'right', fold: 'left' })
    expect(drawn((160 + STRIP) / 2)).toMatchObject({ p: 0.5, content: 160 })
    expect(drawn(STRIP)).toMatchObject({ p: 1, content: 160 })
  })

  it('has the content gone before the strip’s words come in, and the light only on the way', () => {
    for (let p = 0; p <= 1; p += 0.01) expect(Math.min(contentFade(p), capFade(p))).toBe(0)
    expect([contentFade(0), capFade(1)]).toEqual([1, 1])
    expect([lightAt(0), lightAt(0.5)]).toEqual([0, 1])
    expect(lightAt(1)).toBeCloseTo(0)
  })
})

describe('the grid moving on the page', () => {
  const [files, links] = [view(FILES), view(LINKS)]
  const made = (reduced = false) => {
    const { clock, after } = clockOf(reduced)
    const page = pageOf(stored(row(leaf(FILES), NOTE, leaf(LINKS))), [files, links], WIDE, clock)
    return { page, grid: page.grid, after, width: () => page.size(FILES)!.width }
  }

  it('folds over its time and opens over a longer one, what the window holds keeping the size it had', () => {
    const { page, grid, after, width } = made()
    const wide = width()
    grid.fold(page.divider())
    expect(width()).toBe(wide)
    for (let ms = 0; ms < FOLD_MS - 20; ms += 20) {
      after(20)
      expect(grid.snapshot().moving).toBe(true)
      expect(grid.snapshot().drawers.get(FILES)?.content ?? wide).toBe(wide)
    }
    expect(width()).toBeLessThan(wide)
    after(20)
    expect([grid.snapshot().moving, width(), grid.snapshot().drawers.size]).toEqual([false, STRIP, 0])
    grid.open(FILES)
    for (let ms = 0; ms < OPEN_MS - 20; ms += 20) {
      after(20)
      expect(grid.snapshot().drawers.get(FILES)?.content ?? wide).toBe(wide)
    }
    expect(grid.snapshot().moving).toBe(true)
    after(20)
    expect([grid.snapshot().moving, width()]).toEqual([false, wide])
  })

  it('keeps what a window at about its least holds at its size through a drag that folds it, and as it opens again', () => {
    const { page, grid, after, width } = made()
    grid.divideFrom(page.divider())
    grid.divideTo(164 - 260)
    grid.divideEnd()
    after(FOLD_MS)
    expect(width()).toBe(164)
    // What is laid over the window's body, by its drawer or its box
    const held = () => grid.snapshot().drawers.get(FILES)?.content ?? page.box(FILES)?.width
    const sizes = new Set([held()])
    grid.divideFrom(page.divider())
    for (let delta = 0; delta >= -100; delta -= 4) {
      grid.divideTo(delta)
      sizes.add(held())
    }
    expect(grid.snapshot().drawers.get(FILES)!.p).toBeGreaterThan(0.5)
    grid.divideEnd()
    for (let ms = 0; ms < FOLD_MS - 20; ms += 20) {
      after(20)
      sizes.add(held())
    }
    after(20)
    grid.open(FILES)
    for (let ms = 0; ms < OPEN_MS; ms += 20) {
      sizes.add(held())
      after(20)
    }
    expect([...sizes, width()]).toEqual([164, 164])
  })

  it('turns back from where it stands, and a press on the divider takes it there', () => {
    const { page, grid, after, width } = made()
    grid.fold(page.divider())
    after(40)
    const part = width()
    grid.fold(page.divider())
    expect(width()).toBe(part)
    after(OPEN_MS)
    grid.fold(page.divider())
    after(40)
    const held = width()
    grid.divideFrom(page.divider())
    expect(width()).toBe(held)
    grid.divideTo(10)
    expect(width()).toBe(held + 10)
    grid.callOff()
    after(OPEN_MS)
    expect(width()).toBe(STRIP)
  })

  it('jumps to the end for a person who asked for no motion', () => {
    const { page, grid, width } = made(true)
    grid.fold(page.divider())
    expect([grid.snapshot().moving, width()]).toEqual([false, STRIP])
  })

  it('is over at once when a plugin closes a view meanwhile', () => {
    const { page, grid, after } = made()
    grid.fold(page.divider())
    after(40)
    page.run([files])
    expect([grid.snapshot().moving, page.size(FILES)!.width]).toEqual([false, STRIP])
  })
})
