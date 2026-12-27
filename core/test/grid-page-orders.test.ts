import { describe, expect, it } from 'vitest'
import { type Arrangement, EDITOR, type Key, leavesOf, type Node } from '../frontend/editor/layout/grid/index.ts'
import { dividerId } from '../frontend/editor/layout/grid-page/divide.ts'
import { readArrangement } from '../frontend/editor/layout/grid-page/arranged.ts'
import type { ViewInfo } from '../frontend/editor/layout/grid-page/shapes.ts'
import { clockOf, column, FILES, FOOT, HISTORY, leaf, LINKS, NOTE, pageOf, row, SEARCH, stored, view } from './grid-page-fixture.ts'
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

type Page = ReturnType<typeof pageOf>

// A window or a tab picked up and let go: onto a side or the middle of a window, among its tabs, at the room's border, by the
// arrows or called off. Answers what it did, in words
function carry(page: Page, next: () => number, one: <T>(from: readonly T[]) => T): string {
  const { grid } = page
  const { arrangement, fitted, heads, room } = grid.snapshot()
  const shown = [...fitted.windows.keys(), ...fitted.strips.keys()]
  const view = one(leavesOf(arrangement.root).filter(key => !fitted.queued.includes(key)))
  const [whole, target] = [next() < 0.4, one(shown)]
  const box = page.size(target)!
  const across = one([0.02, 0.1, 0.5, 0.9, 0.98])
  const way = one(['window', 'window', 'tabs', 'border', 'keys'] as const)
  if (next() < 0.2) grid.arrange(true)
  if (way === 'keys') {
    grid.carryFrom(view, whole, null)
    for (let i = 0; i < 6; i++) grid.steer(one(['left', 'right', 'up', 'down'] as const), next() < 0.3)
  } else {
    const from = page.size(grid.tabsWith(view).find(key => shown.includes(key)) ?? EDITOR)!
    grid.carryFrom(view, whole, { x: from.x + 10, y: from.y + 10 })
    const tab = heads.get(target)?.tabs.at(-1)
    grid.carryTo(way === 'border' ? { x: room.width / 2, y: room.height - 2 }
      : way === 'tabs' ? { x: box.x + (tab === undefined ? 5 : tab.x + tab.width * across), y: box.y + 8 }
        : { x: box.x + box.width * across, y: box.y + box.height * one([0.1, 0.5, 0.95]) })
  }
  const ends = next()
  // Sometimes left in the hand, for whatever comes next to end
  if (ends < 0.8) grid.carryEnd()
  else if (ends < 0.9) grid.callOff()
  return `carry ${view}${whole ? ' whole' : ''} ${way} ${target} ${ends < 0.8 ? 'dropped' : ends < 0.9 ? 'called off' : 'held'}`
}

// Every view that stood or waited before a drop does after it
const everyView = ({ root, shelf }: Arrangement): Key[] => [...leavesOf(root), ...shelf.map(each => each.key)].sort()

// The queue holds each view that waits once and nothing that stands, and stands open over the page only with something in it
function queueHolds(page: Page, when: string): void {
  const { queue, waiting, arranging } = page.grid.snapshot()
  const items = queue.items.filter(each => !each.leaving)
  expect(items.flatMap(each => each.keys).sort(), when).toEqual(waiting.map(each => each.key).sort())
  expect(queue.count, when).toBe(items.length)
  expect(items.every(each => each.keys.includes(each.shown)), when).toBe(true)
  if (queue.open) expect([queue.count > 0, arranging], when).toEqual([true, false])
  if (!queue.moving) expect([queue.veil, queue.items.length], when).toEqual([queue.open ? 1 : 0, queue.count])
}

// A waiting window brought back stands where its outline did and sends nothing else to wait, or nothing changes at all
function bringBack(page: Page, one: <T>(from: readonly T[]) => T, when: string): string {
  const { grid } = page
  // A window held by the pointer ends first, so the outline is of what stands
  grid.callOff()
  const before = grid.snapshot()
  const waited = new Set(before.waiting.map(each => each.key))
  const items = before.queue.items.filter(each => !each.leaving)
  if (items.length === 0) return 'bringBack none'
  const { id, keys, shown } = one(items)
  when += `, bringBack ${id}`
  if (before.queue.open) grid.pointAt(id)
  const outline = grid.snapshot().queue.preview
  grid.bringBack(id)
  const after = grid.snapshot()
  const waits = after.waiting.map(each => each.key)
  if (after.said.includes('in the queue')) {
    expect(new Set(waits), when).toEqual(waited)
    return `bringBack ${id} refused`
  }
  expect(waits.filter(key => !waited.has(key) || keys.includes(key)), when).toEqual([])
  const box = after.fitted.windows.get(shown)
  expect(box, when).toBeDefined()
  if (outline !== null && !after.moving) expect(box, when).toEqual(outline)
  return `bringBack ${id}`
}

// A waiting window dragged out of the queue or off the map, by the pointer or by keys. Dropped, it stands with every tab it waited
// with where the preview stood, else it waits as it did
function carryQueued(page: Page, next: () => number, one: <T>(from: readonly T[]) => T, when: string): string {
  const { grid } = page
  grid.callOff()
  if (next() < 0.3) grid.arrange(true)
  else grid.openQueue(true)
  const before = grid.snapshot()
  const items = before.queue.items.filter(each => !each.leaving)
  if (items.length === 0) return 'carryQueued none'
  const { id, keys, shown } = one(items)
  const { fitted, room } = before
  const target = one([...fitted.windows.keys(), ...fitted.strips.keys()])
  const box = page.size(target)!
  const byKeys = next() < 0.3
  when += `, carryQueued ${id} ${byKeys ? 'keys' : target}`
  grid.carryQueued(id, byKeys ? null : { x: room.width / 2, y: room.height / 2 })
  expect([grid.snapshot().queue.open, grid.snapshot().carried?.view], when).toEqual([false, shown])
  if (byKeys) for (let i = 0; i < 5; i++) grid.steer(one(['left', 'right', 'right', 'up', 'down'] as const), next() < 0.3)
  else grid.carryTo(next() < 0.1 ? { x: 2, y: 2 } : { x: box.x + box.width * one([0.1, 0.5, 0.9]), y: box.y + box.height * one([0.1, 0.5, 0.95]) })
  const { over } = grid.snapshot().carried!
  const ends = next()
  if (ends < 0.7) grid.carryEnd()
  else if (ends < 0.85) grid.callOff()
  else return `carryQueued ${id} held`
  const after = grid.snapshot()
  if (ends >= 0.7 || over?.act == null) {
    expect([after.arrangement, after.waiting], when).toEqual([before.arrangement, before.waiting])
    return `carryQueued ${id} stays`
  }
  expect(keys.every(key => grid.tabsWith(shown).includes(key)), when).toBe(true)
  expect(after.waiting.some(({ key }) => keys.includes(key)), when).toBe(false)
  if (over.box !== null && !after.moving) expect(page.size(shown), when).toMatchObject(over.box)
  return `carryQueued ${id} dropped`
}

function walk(seed: number, steps: number): void {
  const next = numbers(seed)
  const one = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)]!
  let running: ViewInfo[] = views.filter(() => next() < 0.6)
  // Half of them with windows that move by themselves
  const { clock, after } = clockOf()
  const page = pageOf(start(next), running, { width: one(WIDTHS), height: one(HEIGHTS) }, seed % 2 === 0 ? clock : undefined)
  const done: string[] = []
  for (let step = 0; step < steps; step++) {
    const { key } = one(views)
    const act = one(['show', 'show', 'putAway', 'pick', 'keep', 'keep', 'arrive', 'close', 'resize', 'resize', 'fold', 'fold', 'drag', 'drag', 'step', 'step', 'undo', 'undo', 'carry', 'carry', 'carry', 'carry', 'queue', 'queue', 'bringBack', 'bringBack', 'bringBack', 'carryQueued', 'carryQueued', 'carryQueued'])
    const { fitted } = page.grid.snapshot()
    const sized = fitted.dividers.filter(each => !each.still)
    const divider = sized.length === 0 ? null : one(sized)
    const by = Math.round((next() - 0.5) * 900)
    if (!['carry', 'bringBack', 'carryQueued'].includes(act)) done.push(['resize', 'undo', 'queue'].includes(act) ? act : ['fold', 'drag', 'step'].includes(act) ? `${act} ${divider === null ? 'none' : dividerId(divider)} ${by}` : `${act} ${key}`)
    if (act === 'undo') page.grid.undo()
    else if (act === 'queue') page.grid.openQueue(!page.grid.snapshot().queue.open)
    else if (act === 'bringBack') done.push(bringBack(page, one, `seed ${seed}: ${done.join(', ')}`))
    else if (act === 'carryQueued') {
      const before = everyView(page.grid.snapshot().arrangement)
      done.push(carryQueued(page, next, one, `seed ${seed}: ${done.join(', ')}`))
      expect(everyView(page.grid.snapshot().arrangement), `seed ${seed}: ${done.join(', ')}`).toEqual(before)
    }
    else if (act === 'carry') {
      const before = everyView(page.grid.snapshot().arrangement)
      done.push(carry(page, next, one))
      expect(everyView(page.grid.snapshot().arrangement), `seed ${seed}: ${done.join(', ')}`).toEqual(before)
    }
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
    if (next() < 0.5) after(one([20, 90, 300]))
    const when = `seed ${seed}: ${done.join(', ')}`
    queueHolds(page, when)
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
