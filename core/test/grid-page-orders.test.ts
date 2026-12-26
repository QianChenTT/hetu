import { describe, expect, it } from 'vitest'
import { type Arrangement, leavesOf, type Node } from '../frontend/editor/layout/grid/index.ts'
import { dividerId } from '../frontend/editor/layout/grid-page/divide.ts'
import { readArrangement } from '../frontend/editor/layout/grid-page/arranged.ts'
import type { ViewInfo } from '../frontend/editor/layout/grid-page/shapes.ts'
import { column, FILES, FOOT, HISTORY, leaf, LINKS, NOTE, pageOf, row, SEARCH, stored, view } from './grid-page-fixture.ts'
import { LONG_TEST_BODY } from './waits.ts'

// Whatever is done to the grid's page in whatever order, each view stands once and what it writes reads back whole

const views = [view(FILES), view(SEARCH), view(LINKS), view(FOOT), view(HISTORY), view('quick-open/open', { opens: true }), view('p/wide', { size: { width: { min: 400 } } })]
const WIDTHS = [560, 700, 820, 960, 1280, 1700]
const HEIGHTS = [420, 560, 776, 1000]

// The same numbers for the same seed
const numbers = (seed: number) => () => {
  seed = (seed * 48271) % 2147483647
  return seed / 2147483647
}

function standsOnce({ root, shelf }: Arrangement, when: string): void {
  const all = [...leavesOf(root), ...shelf.map(each => each.key)]
  expect(all, when).toEqual([...new Set(all)])
}

// A view its shortcut brings may be nowhere until it is asked for
function holdsAll({ root, shelf }: Arrangement, running: readonly ViewInfo[], when: string): void {
  const all = new Set([...leavesOf(root), ...shelf.map(each => each.key)])
  expect(running.filter(({ key, opens }) => !opens && !all.has(key)).map(({ key }) => key), when).toEqual([])
}

function readsBack(arrangement: Arrangement, when: string): void {
  const read = readArrangement(JSON.parse(JSON.stringify(arrangement)))
  expect(read, when).not.toBeNull()
  expect(leavesOf(read!.root), when).toEqual(leavesOf(arrangement.root))
  expect(read!.shelf.map(each => each.key), when).toEqual(arrangement.shelf.map(each => each.key))
}

// Nothing stored, or a window each for some views, some beside the note and some under it
function start(next: () => number): Arrangement | null {
  if (next() < 0.3) return null
  const beside: Node[] = [NOTE]
  const under: Node[] = [NOTE]
  for (const { key, opens } of views) {
    if (opens || next() < 0.3) continue
    if (next() < 0.4) under.push(leaf(key))
    else if (next() < 0.5) beside.unshift(leaf(key))
    else beside.push(leaf(key))
  }
  if (under.length > 1) beside[beside.indexOf(NOTE)] = column(...under)
  return stored(beside.length > 1 ? row(...beside) : beside[0]!)
}

function walk(seed: number, steps: number): void {
  const next = numbers(seed)
  const one = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)]!
  let running: ViewInfo[] = views.filter(() => next() < 0.6)
  const page = pageOf(start(next), running, { width: one(WIDTHS), height: one(HEIGHTS) })
  const done: string[] = []
  for (let step = 0; step < steps; step++) {
    const { key } = one(views)
    const act = one(['show', 'show', 'putAway', 'pick', 'keep', 'keep', 'arrive', 'close', 'resize', 'resize', 'fold', 'fold', 'drag', 'drag', 'step', 'step', 'undo', 'undo'])
    const { fitted } = page.grid.snapshot()
    const sized = fitted.dividers.filter(each => !each.still)
    const divider = sized.length === 0 ? null : one(sized)
    const by = Math.round((next() - 0.5) * 900)
    done.push(['resize', 'undo'].includes(act) ? act : ['fold', 'drag', 'step'].includes(act) ? `${act} ${divider === null ? 'none' : dividerId(divider)} ${by}` : `${act} ${key}`)
    if (act === 'undo') page.grid.undo()
    else if (act === 'fold') {
      // A press on a strip or Enter on a divider
      const strips = [...fitted.strips.keys()]
      if (strips.length > 0 && next() < 0.5) page.grid.open(one(strips))
      else if (divider !== null) page.grid.fold(divider)
    } else if (act === 'step') {
      if (divider !== null) page.grid.divideStep(divider, by < 0 ? -20 : 20)
    } else if (act === 'drag') {
      if (divider !== null) {
        page.grid.divideFrom(divider)
        page.grid.divideTo(by)
        // Sometimes left in the hand, for whatever comes next to end
        const ends = next()
        if (ends < 0.6) page.grid.divideEnd()
        else if (ends < 0.8) page.grid.callOff()
      }
    } else if (act === 'show') page.grid.show(key)
    else if (act === 'putAway') page.grid.putAway(key)
    else if (act === 'pick') page.grid.pick(key)
    else if (act === 'resize') page.resize(one(WIDTHS), one(HEIGHTS))
    else {
      if (act === 'keep') page.kept.splice(0, page.kept.length, ...page.kept.includes(key) ? [] : [...page.kept.slice(-3), key])
      else if (act === 'close') running = running.filter(each => each.key !== key)
      else if (!running.some(each => each.key === key)) running = [...running, views.find(each => each.key === key)!]
      page.run([...running])
    }
    const when = `seed ${seed}: ${done.join(', ')}`
    standsOnce(page.grid.snapshot().arrangement, when)
    holdsAll(page.grid.snapshot().arrangement, running, when)
    const written = page.writes.at(-1) ?? null
    if (written !== null) {
      standsOnce(written, when)
      readsBack(written, when)
    }
  }
}

describe('any order of acts, arrivals, closes and resizes', () => {
  it('leaves each view standing once, none that runs lost, and writes what reads back whole', () => {
    for (let seed = 1; seed <= 2000; seed++) walk(seed, 40)
  }, LONG_TEST_BODY)
})
