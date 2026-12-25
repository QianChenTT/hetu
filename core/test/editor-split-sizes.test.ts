import { afterEach, expect, it, vi } from 'vitest'
import type { UiNode } from '../api/ui.ts'
import { dividerRange, columnMove, columnRange, stepSizes } from '../frontend/editor/drag.ts'
import { arrowSteps, dividerHold, dividerMoves, standingSizesOf } from '../frontend/editor/draw.ts'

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
  return standingSizesOf(children.map(child => ({ ...child, parentElement: parent })) as unknown as HTMLElement[], 'row', spec)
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

it('a side that narrows with the window is what it is drawn at, so a step or a drag starts where the divider is', () => {
  vi.stubGlobal('getComputedStyle', () => ({ paddingLeft: '0px', paddingRight: '0px', columnGap: 'normal' }))
  // The layout's columns at 733 px of page, the sides set to 240 and drawn narrower
  const box = (size: number, style: object, divider?: string) =>
    ({ style, dataset: { divider }, getBoundingClientRect: () => ({ width: size, height: 100 }) })
  const side = () => box(202.5, { flexGrow: '0', flexShrink: '1', flexBasis: '240px' })
  const children = [side(), box(320, { flexGrow: '1', flexShrink: '1', flexBasis: '0px' }), side()]
  const parent = { clientWidth: 733, children: [children[0], box(4, {}, '0'), children[1], box(4, {}, '1'), children[2]] }
  const spec = { kind: 'split', id: 'columns', direction: 'row', children: [], sizes: [240, 0, 240], min: [160, 320, 160] } as unknown as Split
  expect(standingSizesOf(children.map(child => ({ ...child, parentElement: parent })) as unknown as HTMLElement[], 'row', spec)).toEqual([202.5, 320, 202.5])
})

// The layout's columns in a row with this room for them, the sides set to these widths, drawn as flex draws them: main at
// its 320 or more, the sides shrinking in proportion to their set widths, none under its least
function columns(room: number, left: number, right: number) {
  const set = [left, null, right]
  const min = [160, 320, 160]
  const drawn = (sizes: readonly number[]) => {
    const sides = room - 320
    let [a, b] = [Math.max(160, sizes[0]!), Math.max(160, sizes[2]!)]
    if (a + b > sides) {
      const share = sizes[0]! / (sizes[0]! + sizes[2]!)
      a = Math.min(sides - 160, Math.max(160, sides * share))
      b = Math.max(160, sides - a)
    }
    return [a, room - a - b, b]
  }
  return { set, min, drawn, of: (index: number) => ({ set, min, from: drawn([left, 0, right]), room, index }) }
}

// Every delta across the reach of a divider: the dragged side is drawn under the pointer or at the end of its reach and no
// column goes under its least. A move that widens it past the room pushes the other side, and both are then set to what
// they draw at. Any other changes the dragged side's set width alone
function follows(room: number, left: number, right: number, index: 0 | 1) {
  const row = columns(room, left, right)
  const at = index === 0 ? 0 : 2
  const start = row.drawn([left, 0, right])
  const most = Math.max(160, room - 480)
  for (let delta = -600; delta <= 600; delta++) {
    const sizes = columnMove(row.of(index), delta) ?? [left, 0, right]
    const drawn = row.drawn(sizes)
    const want = Math.min(most, Math.max(160, start[at]! + (at === 0 ? delta : -delta)))
    const said = `room ${room}, sides ${left} and ${right}, divider ${index}, delta ${delta}`
    expect(Math.abs(drawn[at]! - want), said).toBeLessThanOrEqual(1)
    const other = at === 0 ? right : left
    const pushes = want > start[at]! + 0.5 && want + Math.max(160, other) > room - 320 + 1e-6
    if (pushes) {
      expect(sizes[2 - at], said).toBeLessThan(other)
      for (const side of [0, 2]) expect(sizes[side]!, said).toBeLessThanOrEqual(drawn[side]! + 1e-6)
    } else expect(sizes[2 - at], said).toBe(other)
    expect(Math.min(drawn[0]!, drawn[2]!, drawn[1]! - 160), said).toBeGreaterThanOrEqual(159.99)
  }
}

it('a drag in a narrowed window keeps the divider under the pointer and changes the dragged side alone unless it pushes the other', () => {
  // 733 px of page, two 4 px dividers: 405 for the sides, drawn 202.5 each
  const row = columns(725, 240, 240)
  expect([-1, -30, -42, 30].map(delta => columnMove(row.of(0), delta))).toEqual([
    [238, 320, 240], [178, 320, 240], [161, 320, 240], [232, 320, 172],
  ])
  for (const index of [0, 1] as const) follows(725, 240, 240, index)
})

it('a drag follows the pointer with a side at its least width, both of them and the sides exactly fitting', () => {
  for (const index of [0, 1] as const) {
    // The right side drawn at its least, then the left
    follows(725, 300, 170, index)
    follows(725, 170, 300, index)
    // Exactly the room the set widths need, and one side under its least
    follows(800, 240, 240, index)
    follows(725, 100, 300, index)
    // A window that fits them with room to spare
    follows(1092, 240, 240, index)
  }
  // Room for both leasts and no more, where no divider moves
  const least = columns(640, 240, 240)
  for (const delta of [-50, -1, 1, 50]) expect(columnMove(least.of(0), delta)).toBeNull()
})

it('a press that moves nothing changes no set width', () => {
  const row = columns(725, 240, 240)
  expect(columnMove(row.of(0), 0)).toBeNull()
  expect(columnMove(row.of(1), 0)).toBeNull()
  // A step past the end of the reach, where the side stands, keeps its set width and not the one that draws the same
  const end = columns(725, 1000, 200)
  expect(columnMove(end.of(0), 20)).toBeNull()
})

it('a divider of the narrowed columns announces what it can reach', () => {
  const row = columns(725, 240, 240)
  expect(columnRange(row.of(0))).toEqual({ now: 203, min: 160, max: 245 })
  // The right divider's size is main's, which grows only once the left side is back at its set width
  expect(columnRange(row.of(1))).toEqual({ now: 320, min: 320, max: 325 })
})

it('a drag that widens a side past the room stores what it draws, so a wider window makes no side larger', () => {
  // 1100 px of page, the left divider dragged as far as it goes
  const sizes = columnMove(columns(1092, 240, 240).of(0), 600)!
  expect(sizes).toEqual([612, 612, 160])
  expect(columns(1892, 612, 160).drawn([612, 0, 160])).toEqual([612, 1120, 160])
})

// The layout's columns as elements, whose flex is what a move writes, in a row of 725 px and two 4 px dividers
function elements() {
  vi.stubGlobal('getComputedStyle', () => ({ paddingLeft: '0px', paddingRight: '0px', columnGap: 'normal' }))
  const child = (flex: string, drawn: number) => {
    const style: Record<string, string> & { setProperty?: (name: string, value: string) => void } = {}
    style.setProperty = (_name, value) => {
      style.flex = value
      const [grow, shrink, basis] = value.split(' ')
      Object.assign(style, { flexGrow: grow, flexShrink: shrink, flexBasis: basis })
    }
    style.setProperty('flex', flex)
    return { style, dataset: {} as { divider?: string }, parentElement: null as unknown, getBoundingClientRect: () => ({ width: drawn, height: 100 }) }
  }
  const children = [child('0 1 240px', 202.5), child('1 1 0px', 320), child('0 1 240px', 202.5)]
  const divider = (at: string) => ({ dataset: { divider: at }, getBoundingClientRect: () => ({ width: 4, height: 100 }) })
  const parent = { clientWidth: 733, children: [children[0], divider('0'), children[1], divider('1'), children[2]] }
  for (const each of children) each.parentElement = parent
  const spec = { kind: 'split', id: 'columns', direction: 'row', children: [], sizes: [240, 0, 240], min: [160, 320, 160] } as unknown as Split
  return { children: children as unknown as HTMLElement[], spec }
}

it('a drag that pushes and comes back in one press gives the other side its set width again', () => {
  const { children, spec } = elements()
  const move = dividerMoves(children, spec, 0)
  expect(move(30)).toEqual({ sizes: [232, 320, 172], kept: true })
  expect(move(-30).sizes).toEqual([178, 320, 240])
  expect(move(0)).toEqual({ sizes: [240, 320, 240], kept: false })
})

it('an arrow step is undone by the opposite arrow, the pushed side\'s set width too', () => {
  const { children, spec } = elements()
  const arrows = arrowSteps(children, spec, 0)
  expect(arrows.step(20)).toEqual([222, 320, 182])
  expect(arrows.holds(children)).toBe(true)
  expect(arrows.step(-20)).toEqual([240, 320, 240])
  expect(arrows.step(-20)).toEqual([197, 320, 240])
  expect(arrows.step(20)).toEqual([240, 320, 240])
  // Past the stop nothing more is counted, so one press back undoes the last that moved
  expect(arrows.step(100)).toEqual([245, 320, 160])
  expect(arrows.step(20)).toBeNull()
  expect(arrows.step(-100)).toEqual([240, 320, 240])
})

it('a press that stays a click keeps and draws nothing in hetu\'s layout, and a drag is under the pointer', () => {
  const { children, spec } = elements()
  for (const wobble of [3, -3]) {
    const hold = dividerHold(children, spec, 0, true)
    hold.move(wobble, false)
    expect(children[0]!.style.flex).toBe('0 1 240px')
    expect(hold.end('click')).toBeNull()
  }
  const drag = dividerHold(children, spec, 0, true)
  drag.move(3, false)
  drag.move(30, true)
  expect(drag.end('drop')).toEqual([232, 320, 172])
  // A plugin's split hears every move, as it did
  const plugin = elements()
  const press = dividerHold(plugin.children, plugin.spec, 0, false)
  press.move(3, false)
  expect(press.end('click')).not.toBeNull()
})

it('a cancelled pointer puts the widths back as they were at the press and keeps nothing', () => {
  for (const own of [true, false]) {
    const { children, spec } = elements()
    const hold = dividerHold(children, spec, 0, own)
    hold.move(30, true)
    expect(hold.end('cancel')).toBeNull()
    expect(children.map(child => child.style.flex)).toEqual(['0 1 240px', '1 1 0px', '0 1 240px'])
  }
})
