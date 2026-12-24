import { afterEach, expect, it, vi } from 'vitest'
import type { UiNode } from '../api/ui.ts'
import { dividerRange, stepSizes } from '../frontend/editor/drag.ts'
import { setSizesOf } from '../frontend/editor/draw.ts'

type Split = Extract<UiNode, { kind: 'split' }>
afterEach(() => vi.unstubAllGlobals())

// A row this wide with two 4 px dividers, its middle child the filler and the sides set to these widths
function row(width: number, left: number, right: number, min: number[]) {
  vi.stubGlobal('getComputedStyle', () => ({ paddingLeft: '0px', paddingRight: '0px', columnGap: 'normal' }))
  const box = (size: number, style: object, divider?: string) =>
    ({ style, dataset: { divider }, getBoundingClientRect: () => ({ width: size, height: 100 }) })
  const side = (size: number) => box(size, { flexGrow: '0', flexBasis: `${size}px` })
  const children = [side(left), box(0, { flexGrow: '1', flexBasis: '0' }), side(right)]
  const parent = { clientWidth: width, children: [children[0], box(4, {}, '0'), children[1], box(4, {}, '1'), children[2]] }
  const spec = { kind: 'split', id: 'columns', direction: 'row', children: [], sizes: [left, 0, right], min } as unknown as Split
  return setSizesOf(children.map(child => ({ ...child, parentElement: parent })) as unknown as HTMLElement[], 'row', spec)
}

it('a filler with less room than its minimum is its minimum, as it is drawn, so a divider beside it moves by the travel', () => {
  // An 1100 px window at zoom 1.5
  const min = [160, 320, 160]
  const sizes = row(733, 240, 240, min)
  expect(sizes).toEqual([240, 320, 240])
  expect(stepSizes(sizes, min, 0, -30)).toEqual([210, 350, 240])
  expect(stepSizes(sizes, min, 0, 30)).toEqual([240, 320, 240])
  expect(stepSizes(sizes, min, 1, 30)).toEqual([240, 350, 210])
  expect(dividerRange(sizes, min, 0)).toEqual({ now: 240, min: 160, max: 240 })
})

it('a side set under its minimum is its minimum, and one with room is what was set', () => {
  expect(row(1100, 240, 240, [280, 320, 160])).toEqual([280, 572, 240])
  expect(row(1100, 240, 240, [160, 320, 160])).toEqual([240, 612, 240])
})
