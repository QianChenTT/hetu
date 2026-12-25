// Search's right divider dragged right beside Files: Search grows and Files keeps its 260 and slides until the note is at its
// least, then Files gives down to its least, then it folds
import { describe, expect, it } from 'vitest'
import { EDITOR, fit, dragEnd } from './index.ts'
import type { Arrangement, Key } from './index.ts'
import { column, leaf, row, sizeOf, withRoot } from './fixture.ts'

const room = { width: 1280, height: 776 }
const start = (): Arrangement => withRoot(row(leaf('search'), leaf('files'), column(leaf(EDITOR), leaf('images'), leaf('footnotes'))))
const widths = (a: Arrangement) => {
  const f = fit(a, sizeOf, room)
  return Object.fromEntries([...f.windows, ...f.strips].map(([key, box]) => [key, box.width])) as Record<Key, number>
}
const drag = (delta: number) => {
  const a = start()
  const f = fit(a, sizeOf, room)
  return dragEnd(a, f.dividers.find(each => each.path.length === 0 && each.index === 0)!, delta, f, sizeOf)
}

describe("Search's right divider dragged right", () => {
  it('starts with the note taking what Search and Files leave', () => {
    expect(widths(start())).toMatchObject({ search: 280, files: 260, [EDITOR]: 722 })
  })

  it('grows Search past its declared most while Files keeps its width and slides', () => {
    expect(widths(drag(150))).toMatchObject({ search: 430, files: 260, [EDITOR]: 572 })
    expect(widths(drag(242))).toMatchObject({ search: 522, files: 260, [EDITOR]: 480 })
  })

  it('takes Files down to its least once the note is at its least', () => {
    expect(widths(drag(300))).toMatchObject({ search: 580, files: 202, [EDITOR]: 480 })
    expect(widths(drag(342))).toMatchObject({ search: 622, files: 160, [EDITOR]: 480 })
  })

  it('lets go of Files short of half way under its least: it springs back and Search gives that room back', () => {
    expect(widths(drag(400))).toMatchObject({ search: 622, files: 160 })
  })

  it('folds Files let go past half way, Search staying where the pointer left it', () => {
    const after = drag(422)
    expect(after.folded).toEqual(['files'])
    expect(widths(after)).toMatchObject({ search: 702, files: 28, [EDITOR]: 1262 - 702 - 28 })
  })
})
