import { describe, expect, it } from 'vitest'
import { dragged, EDITOR, fit, fold, dragEnd, shelve, unfold } from './index.ts'
import type { Arrangement, Size } from './index.ts'
import { leaf, row, withRoot } from './fixture.ts'
import { shape } from './tree.ts'

const wide: Size = { width: { min: 100, preferred: 200, max: 600 } }
const sizeOf = (key: string): Size => key === EDITOR ? { width: { min: 480, preferred: 760 }, height: { min: 384 } } : wide
const room = { width: 1387, height: 800 }
// a | b | c | the note, each window 200 wide and the note 760
const base = (): Arrangement => withRoot(row(leaf('a'), leaf('b'), leaf('c'), leaf(EDITOR)))
const widths = (a: Arrangement) => {
  const f = fit(a, sizeOf, room)
  return Object.fromEntries([...f.windows, ...f.strips].map(([k, b]) => [k, b.width]))
}
const at = (a: Arrangement, index: number) => {
  const f = fit(a, sizeOf, room)
  return { f, divider: f.dividers.find(each => each.index === index)! }
}
const drag = (a: Arrangement, index: number, delta: number) => {
  const { f, divider } = at(a, index)
  return dragEnd(a, divider, delta, f, sizeOf)
}

describe('a divider drag in a split with the note', () => {
  it('changes the divider’s window, the ones between it and the note sliding whole', () => {
    expect(widths(drag(base(), 0, 50))).toEqual({ a: 250, b: 200, c: 200, [EDITOR]: 710 })
  })

  it('takes the note to its least, then the window nearest the divider to its least', () => {
    expect(widths(drag(base(), 0, 280))).toEqual({ a: 480, b: 200, c: 200, [EDITOR]: 480 })
    expect(widths(drag(base(), 0, 330))).toEqual({ a: 530, b: 150, c: 200, [EDITOR]: 480 })
    expect(widths(drag(base(), 0, 380))).toEqual({ a: 580, b: 100, c: 200, [EDITOR]: 480 })
  })

  // What is drawn while the pointer holds the divider delta px on
  const holding = (delta: number) => {
    const { f, divider } = at(base(), 0)
    const live = dragged(base(), divider, delta, f, sizeOf)
    const drawn = fit(live.arrangement, sizeOf, room, { pulled: live.pulled })
    return { pulled: [...live.pulled], widths: Object.fromEntries([...drawn.windows].map(([k, box]) => [k, box.width])) }
  }

  it('gives on under a least px for px down to the strip, and the next starts only once that one is a strip', () => {
    for (let delta = 280; delta <= 700; delta += 1) {
      const { widths: now } = holding(delta)
      // The dragged edge never leaves the pointer until nothing more can give
      expect(now.a, `${delta}`).toBe(200 + Math.min(delta, 624))
      expect(now[EDITOR], `${delta}`).toBe(480)
      if (now.c! < 200) expect(now.b, `${delta}`).toBe(28)
    }
    expect(holding(420).pulled).toEqual([['b', 60]])
    expect(holding(502).widths).toMatchObject({ b: 28, c: 150 })
  })

  it('let go before halfway it springs back to its least and the dragged window gives that back, past it it folds', () => {
    expect(widths(drag(base(), 0, 416))).toEqual({ a: 580, b: 100, c: 200, [EDITOR]: 480 })
    const one = drag(base(), 0, 417)
    expect(one.folded).toEqual(['b'])
    // The edge stays where the pointer left it and the note has what is left of the window
    expect(widths(one)).toEqual({ a: 617, b: 28, c: 200, [EDITOR]: 515 })
    expect(widths(drag(base(), 0, 588))).toMatchObject({ a: 752, b: 28, c: 100 })
    expect(drag(base(), 0, 589).folded).toEqual(['b', 'c'])
    // Nothing past the note, and the drag stops
    expect(widths(drag(base(), 0, 5000))).toEqual({ a: 824, b: 28, c: 28, [EDITOR]: 480 })
  })

  it('gives the room of a shrinking window to the note alone', () => {
    expect(widths(drag(base(), 1, -80))).toEqual({ a: 200, b: 120, c: 200, [EDITOR]: 840 })
  })

  it('follows the pointer under the least and settles when let go: at its least before halfway, folded past it', () => {
    const { f, divider } = at(base(), 1)
    const live = dragged(base(), divider, -150, f, sizeOf)
    expect([...live.pulled]).toEqual([['b', 50]])
    expect(fit(live.arrangement, sizeOf, room, { pulled: live.pulled }).windows.get('b')!.width).toBe(50)
    expect(widths(drag(base(), 1, -130))).toMatchObject({ b: 100, [EDITOR]: 860 })
    expect(drag(base(), 1, -150).folded).toEqual(['b'])
  })

  it('folds without storing a size, so the window opens at the px it had', () => {
    const folded = drag(base(), 1, -150)
    expect(folded.root).toEqual(base().root)
    expect(widths(unfold(folded, 'b'))).toEqual(widths(base()))
  })

  it('opens a strip from its own divider, past OPEN_DRAG, following the pointer', () => {
    const shut = drag(base(), 1, -150)
    const { f, divider } = at(shut, 1)
    expect(divider.owner).toBe('before')
    expect(dragged(shut, divider, 7, f, sizeOf).arrangement).toBe(shut)
    const live = dragged(shut, divider, 20, f, sizeOf)
    expect([...live.pulled]).toEqual([['b', 48]])
    expect(fit(live.arrangement, sizeOf, room, { pulled: live.pulled }).windows.get('b')!.width).toBe(48)
    // Let go before halfway it stays shut, past it it opens at its least or where it was let go
    expect(dragEnd(shut, divider, 20, f, sizeOf)).toBe(shut)
    expect(widths(dragEnd(shut, divider, 40, f, sizeOf))).toMatchObject({ b: 100 })
    expect(widths(dragEnd(shut, divider, 180, f, sizeOf))).toMatchObject({ b: 208 })
  })

  it('keeps what it sized through a narrower app window, a wider one giving it back', () => {
    const next = drag(base(), 0, 200)
    expect(fit(next, sizeOf, { width: 1000, height: 800 }).windows.get('a')!.width).toBeLessThan(400)
    expect(widths(next).a).toBe(400)
  })

  it('leaves the arrangement itself at a drag of nothing, and the note never folds', () => {
    const a = base()
    expect(drag(a, 0, 0)).toBe(a)
    expect(drag(a, 2, 5000).folded).not.toContain(EDITOR)
  })
})

describe('a divider drag in a split with no note', () => {
  // the note beside a column of three, 200 wide each way
  const stacked = (): Arrangement => withRoot(row(leaf(EDITOR), { kind: 'split', axis: 'column', children: [leaf('a'), leaf('b'), leaf('c')] }))
  const tall = (key: string): Size => key === EDITOR ? sizeOf(key) : { height: { min: 100, preferred: 200 } }
  const area = { width: 1280, height: 618 }
  const heights = (a: Arrangement) => {
    const f = fit(a, tall, area)
    return Object.fromEntries([...f.windows, ...f.strips].filter(([k]) => k !== EDITOR).map(([k, b]) => [k, b.height]))
  }
  const pull = (a: Arrangement, index: number, delta: number) => {
    const f = fit(a, tall, area)
    return dragEnd(a, f.dividers.find(each => each.path.length === 1 && each.index === index)!, delta, f, tall)
  }

  it('trades between its two sides, nearest first, and stores what it drew', () => {
    expect(heights(pull(stacked(), 0, 50))).toEqual({ a: 250, b: 150, c: 200 })
    expect(heights(pull(stacked(), 0, 150))).toEqual({ a: 350, b: 100, c: 150 })
    expect(heights(pull(stacked(), 1, -150))).toEqual({ a: 150, b: 100, c: 350 })
  })

  it('folds the nearest once nothing on that side can give, past halfway under its least', () => {
    expect(pull(stacked(), 0, 230).folded).toEqual([])
    const shut = pull(stacked(), 0, 240)
    expect(shut.folded).toEqual(['b'])
    // a takes what the others gave and what the strip freed
    expect(heights(shut)).toEqual({ a: 200 + 100 + 100 + 72, b: 28, c: 100 })
    // b comes back with the share it had
    expect(heights(unfold(shut, 'b')).b).toBeGreaterThan(100)
  })
})

// b folded, a strip between a and c
const folded = (): Arrangement => fold(base(), 'b')

describe('a folded strip’s own divider', () => {
  // b is a strip between a and c. Its own divider is the one toward the note, the other is a’s
  it('dragged toward the strip’s edge it pushes no window until the strip is squished', () => {
    const a = folded()
    expect(drag(a, 1, -30)).toBe(a)
    expect(widths(drag(a, 1, -41))).toEqual(widths(a))
  })

  it('dragged away from the strip it opens, at its least or where the pointer is, the far window unmoved', () => {
    const a = folded()
    const before = widths(a)
    expect(drag(a, 1, 30).folded).toEqual(['b'])
    const open = drag(a, 1, 72)
    expect(open.folded).toEqual([])
    expect(widths(open).b).toBe(100)
    expect(widths(open).a).toBe(before.a)
    expect(widths(drag(a, 1, 150)).b).toBe(28 + 150)
  })

  it('the divider on its other side is the neighbour’s, which grows, the strip sliding', () => {
    const a = folded()
    const next = drag(a, 0, 40)
    expect(next.folded).toEqual(['b'])
    expect(widths(next).a).toBe(widths(a).a! + 40)
  })
})

describe('squishing a folded strip further sends it to the queue', () => {
  it('past the strip by half the strip again the view waits on the shelf by hand, the note taking the room', () => {
    const a = folded()
    const next = drag(a, 1, -42)
    expect(shape(next.root)).toEqual(shape(shelve(a, 'b').root))
    expect(next.shelf).toMatchObject([{ key: 'b', by: 'hand' }])
    expect(next.folded).toEqual([])
    const before = widths(a)
    expect(widths(next)).toEqual({ a: before.a, c: before.c, [EDITOR]: before[EDITOR]! + 28 + 9 })
  })
})
