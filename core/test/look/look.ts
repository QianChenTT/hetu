import type { Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DRIVEN_TEST } from '../waits.ts'
import { blanks } from './gaps.ts'
import { above, named, type Rect, read, type Result, result } from './layout.ts'

// The rules that hold for any design, run on a window's bench: nothing moves with no input, nothing outside the part that
// changes moves when a tab is picked, no blank stretch of the changing part is taller than a row and no text is cut. A window
// gives three inputs and nothing else, and the helper reads what was drawn from layout.ts. The design profile's own checks
// (checks.ts) are a run of their own

export type LookState = {
  name: string
  // The page, brought to the state. Null when the window has no such state in this run, which skips it
  open: () => Promise<Page | null>
}
// A rule broken on purpose: the rule's title, a part of the failure that names it and why
export type Exception = { rule: string, match: string, why: string }
export type Inputs = {
  // The bench's states, read from its own list
  states: () => Promise<LookState[]>
  // The selector of the part that changes with a tab or a state, which is also where blank stretches are looked for
  changing: string
  exceptions: Exception[]
}
export type Size = { width: number, height: number }

const moved = (before: Rect, after: Rect) => (['x', 'y', 'w', 'h'] as const).some(key => Math.abs(before[key] - after[key]) > 0.5)
const at = ({ x, y, w, h }: Rect) => `${Math.round(x)},${Math.round(y)} ${Math.round(w)}x${Math.round(h)}`

type Placed = { name: string, rect: Rect }

// Every element that takes room, as the page drew it, read with nothing set on the page so the reading moves nothing. What
// is inside the changing part is left out, and what holds it
const drawn = (page: Page, changing: string | null) => page.evaluate((selector): Placed[] => {
  const parts = selector === null ? [] : [...document.querySelectorAll(selector)]
  const seen = new Map<string, number>()
  return [...document.body.querySelectorAll('*')].flatMap(element => {
    const { x, y, width, height } = element.getBoundingClientRect()
    if (width === 0 || height === 0 || getComputedStyle(element).visibility === 'hidden') return []
    // What a screen reader alone gets takes no room, and what holds the changing part moves with the page's scroll
    if (width <= 1 && height <= 1) return []
    if (parts.some(part => part === element || part.contains(element) || element.contains(part))) return []
    const classes = typeof element.className === 'string' ? element.className.split(' ').filter(each => each !== '').map(each => `.${each}`).join('') : ''
    const text = [...element.childNodes].filter(node => node.nodeType === 3).map(node => node.textContent?.trim()).join(' ').trim().slice(0, 24)
    const name = `${element.tagName.toLowerCase()}${element.id === '' ? '' : `#${element.id}`}${classes}${text === '' ? '' : ` "${text}"`}`
    const count = (seen.get(name) ?? 0) + 1
    seen.set(name, count)
    return [{ name: `${name} #${count}`, rect: { x, y, w: width, h: height } }]
  })
}, changing)

async function layoutShifts(page: Page): Promise<void> {
  await page.evaluate(() => {
    const shifts: string[] = []
    Object.assign(window, { shifts })
    new PerformanceObserver(list => {
      for (const entry of list.getEntries() as unknown as { value: number, sources: { node: Element | null }[] }[]) {
        if (entry.value > 0) shifts.push(entry.sources.map(({ node }) => (node as HTMLElement | null)?.id || node?.className || node?.nodeName).join(','))
      }
    }).observe({ type: 'layout-shift' })
  })
}
// The record layoutShifts set on the page, gone with the page if it reloaded or went elsewhere since. Readings taken across
// that are not readings of one page, so the rule fails naming the reload and never reads or passes on what is left
export const RELOADED_MESSAGE = 'the page reloaded while the rule was reading it, so its readings from before the reload are gone and the rule did not run to its end'
async function shiftsSince(page: Page): Promise<string[]> {
  const shifts = await page.evaluate(() => (window as unknown as { shifts?: string[] }).shifts)
  if (shifts === undefined) throw new Error(RELOADED_MESSAGE)
  return shifts
}

// A rule run on a page that must be the same page at its end. A mark is set on the page first, and a mark gone at the end is a
// reload (or a navigation) that happened during the rule: it fails naming the reload, whatever else the rule threw or found
// after it, since what it read across the reload says nothing of either page. What the rule threw, and the failures it had
// found, stay with the error (its cause and its message). A page that cannot be asked at the end (closed, crashed, or mid
// reload) fails saying so, with the error of the asking
export async function failOnReload<T extends { failures: string[] }>(page: Page, run: () => Promise<T>): Promise<T> {
  const errors: unknown[] = []
  let value: T | undefined
  try {
    await page.evaluate(() => Object.assign(window, { lookRule: true }))
    value = await run()
  } catch (error) {
    errors.push(error)
  }
  let marked: boolean | undefined
  try {
    marked = await page.evaluate(() => (window as unknown as { lookRule?: boolean }).lookRule === true)
  } catch (error) {
    errors.push(error)
  }
  if (marked === true) {
    if (errors.length > 0) throw errors[0]
    return value as T
  }
  const found = value === undefined || value.failures.length === 0 ? '' : `. The rule had found, before: ${value.failures.join(' | ')}`
  const why = marked === undefined
    ? 'the page could not be asked at the end of the rule (it closed, crashed or reloaded), so the rule did not run on one page to its end'
    : RELOADED_MESSAGE
  throw new Error(`${why}${found}`, { cause: errors.length === 1 ? errors[0] : errors.length === 0 ? undefined : new AggregateError(errors) })
}

function differences(first: Placed[], later: Placed[], when: string): string[] {
  const now = new Map(later.map(each => [each.name, each.rect]))
  const before = new Set(first.map(each => each.name))
  return [
    ...first.flatMap(({ name, rect }) => {
      const after = now.get(name)
      if (after === undefined) return [`${name}: gone ${when}`]
      return moved(rect, after) ? [`${name}: moved from ${at(rect)} to ${at(after)} ${when}`] : []
    }),
    ...later.filter(each => !before.has(each.name)).map(each => `${each.name}: new ${when}`),
  ]
}

// How long the drawn layout must read equal for the page to be at rest. It is over the few frames a layout takes to follow a
// state's last step. The still rule reads for 1.5 s starting once the page has rested, and nothing after that is watched
export const REST_SPAN = 500
// The longest the wait goes on for a page that does not rest. Past it the rules read the page as it is, and it is told. A
// state of the bench rests far inside it, so a page that moves on after it is a finding to look at and not a wait to lengthen
export const REST_BOUND = 10_000

// Waits until the page's drawn layout, every element's box to half a pixel, has read equal on every frame for `span` ms, polling
// on the page's own frames (Playwright's waitForFunction with polling 'raf'). True when it rested, false at `bound`
export async function atRest(page: Page, { span = REST_SPAN, bound = REST_BOUND }: { span?: number, bound?: number } = {}): Promise<boolean> {
  await page.evaluate(() => { delete (window as unknown as { lookRest?: unknown }).lookRest })
  try {
    await page.waitForFunction(span => {
      const seen = window as unknown as { lookRest?: { layout: string, since: number } }
      const layout = [...document.body.querySelectorAll('*')].map(element => {
        const { x, y, width, height } = element.getBoundingClientRect()
        return `${Math.round(x * 2)},${Math.round(y * 2)},${Math.round(width * 2)},${Math.round(height * 2)}`
      }).join(';')
      const now = performance.now()
      if (seen.lookRest === undefined || seen.lookRest.layout !== layout) seen.lookRest = { layout, since: now }
      return now - seen.lookRest.since >= span
    }, span, { polling: 'raf', timeout: bound })
    return true
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') return false
    throw error
  }
}

// Nothing moves with no input
export async function still(page: Page): Promise<Result> {
  await layoutShifts(page)
  const first = await drawn(page, null)
  // The span the rule watches, long enough for a late draw of a page already at rest
  await new Promise(resolve => setTimeout(resolve, 1500))
  const later = await drawn(page, null)
  return result(first.length, [...differences(first, later, 'with no input'), ...(await shiftsSince(page)).map(shift => `a layout shift of ${shift} with no input`)])
}

// Nothing outside the changing part moves when each tab is picked in turn, then in reverse, then twice more, fast, over the
// time after each press, since a line or a measure that comes late moves what is under it then
// A menu covers the tabs under it, so a press that reaches the tabs closes it first
async function closeMenus(page: Page): Promise<void> {
  if (await page.locator('#menu').count() === 0) return
  await page.keyboard.press('Escape')
  // The closed menu is gone within a frame or two, and nothing tells when
  await new Promise(resolve => setTimeout(resolve, 200))
}

export async function tabSwitch(page: Page, changing: string): Promise<Result> {
  await closeMenus(page)
  const tabs = page.locator('[role=tab]').filter({ visible: true })
  // By id where a tab has one, else by its words, since which tabs show can change as one is picked
  const found = await tabs.evaluateAll(each => each.map(one => ({ id: one.id, text: one.textContent?.trim().slice(0, 20) ?? '' })))
  if (found.length < 2) return result(0, [])
  const ids = found.map(one => (one.id === '' ? one.text : one.id))
  const pick = (id: string) => (found.some(one => one.id === id) ? page.locator(`[role=tab][id="${id}"]`) : page.locator('[role=tab]', { hasText: id }).first())
  const order = [...ids, ...[...ids].reverse(), ...ids, ...ids]
  const picked = await page.locator('[role=tab][aria-selected=true]').filter({ visible: true }).evaluateAll(each => each.map(one => ({ id: one.id, text: one.textContent?.trim().slice(0, 20) ?? '' })))
  const was = picked[0] ?? null
  // A press on each tab already picked first: what a press anywhere closes, an open menu or a view over the note, closes as
  // asked, and the reading begins after it. A tab already picked shows nothing new, so nothing else changes
  for (const one of [...picked].reverse()) await pick(one.id === '' ? one.text : one.id).click()
  // Past any late line or measure of the presses just made, which the reading must not take for a move
  await new Promise(resolve => setTimeout(resolve, 800))
  await layoutShifts(page)
  const first = await drawn(page, changing)
  const failures: string[] = []
  for (const [step, id] of order.entries()) {
    await pick(id).click()
    for (const wait of [0, 50, 150, 800]) {
      await new Promise(resolve => setTimeout(resolve, wait))
      failures.push(...differences(first, await drawn(page, changing), `after picking ${id} (${step + 1}), ${wait} ms`))
    }
  }
  // Back on the tab it began on, so the next rule reads the state it was given
  if (was !== null) await pick(was.id === '' ? was.text : was.id).click()
  return result(first.length * order.length, [...failures, ...(await shiftsSince(page)).map(shift => `a layout shift of ${shift} while tabs were picked`)])
}

// No blank stretch of the changing part taller than a row. The first part of it that shows is named as the area for a moment
export async function blank(page: Page, changing: string): Promise<Result> {
  const marked = await page.evaluate(selector => {
    const part = [...document.querySelectorAll<HTMLElement>(selector)].find(each => each.getBoundingClientRect().height > 0)
    part?.classList.add('look-area')
    return part !== undefined
  }, changing)
  if (!marked) return result(0, [])
  return blanks(page, { scope: '.look-area' }).finally(() => page.evaluate(() => document.querySelector('.look-area')?.classList.remove('look-area')))
}

// A line cut by an ancestor that hides what overflows it. What a scrolling ancestor cuts is scrolled to, so the first one of
// those ends the walk on its axis
export async function clippedText(page: Page): Promise<Result> {
  const items = await read(page)
  let examined = 0
  const failures = items.flatMap(item => item.lines.flatMap(({ text, rect }) => {
    examined++
    const why: string[] = []
    for (const axis of ['x', 'y'] as const) {
      const [from, size] = axis === 'x' ? ['x', 'w'] as const : ['y', 'h'] as const
      let low = rect[from]
      let high = rect[from] + rect[size]
      for (const each of above(item)) {
        if (each.tag === 'body') break
        const overflow = each.style[`overflow-${axis}`] ?? 'visible'
        if (overflow === 'visible') continue
        if (overflow === 'auto' || overflow === 'scroll') break
        const cutLow = Math.max(low, each.rect[from])
        const cutHigh = Math.min(high, each.rect[from] + each.rect[size])
        if (cutLow - low > 1 || high - cutHigh > 1) why.push(`cut on the ${axis === 'x' ? 'sides' : 'top or bottom'} by ${named(each)}`)
        low = cutLow
        high = cutHigh
      }
    }
    return why.map(reason => `${named(item)}: "${text.trim().slice(0, 40)}" ${reason}`)
  }))
  return result(examined, failures)
}

// Picking tabs comes last, since a press closes what a press anywhere closes, so the rules before it read the state as given
const RULES: [string, (page: Page, changing: string) => Promise<Result>][] = [
  ['nothing moves with no input', page => still(page)],
  ['no blank stretch is taller than a row', blank],
  ['no text is clipped', page => clippedText(page)],
  ['nothing outside the changed part moves when a tab is picked', tabSwitch],
]

// Each rule as lookWindow runs it: on a page that must be the same page at its end
export const RULES_RUN: typeof RULES = RULES.map(([name, run]) => [name, (page, changing) => failOnReload(page, () => run(page, changing))])

// Registers the rules for a window: each state of its bench, at each size or at the page's own when none is given
export async function lookWindow(title: string, inputs: Inputs, { sizes = null, after = async () => {} }: { sizes?: Size[] | null, after?: () => Promise<void> } = {}): Promise<void> {
  const states = await inputs.states()
  afterAll(after)
  describe.each(states)(`${title}, state $name`, state => {
    let page: Page | null = null
    beforeAll(async () => { page = await state.open() }, DRIVEN_TEST)

    // A size of 0 is the page's own
    describe.each((sizes ?? [{ width: 0, height: 0 }]).map(each => [each.width === 0 ? 'at its own size' : `at ${each.width} x ${each.height}`, each] as const))('%s', (_, size) => {
      beforeAll(async () => {
        if (page === null || size.width === 0) return
        await page.setViewportSize(size)
        expect(await page.evaluate(() => [innerWidth, innerHeight])).toEqual([size.width, size.height])
        // The state opened again at this size, as a person would find it there, so what the last size's presses closed is there
        // to read
        page = await state.open()
      }, DRIVEN_TEST)

      it.for(RULES_RUN)('%s', { timeout: DRIVEN_TEST }, async ([rule, run], { skip }) => {
        if (page === null) return skip('the window has no such state in this run')
        const found = await run(page, inputs.changing)
        const excused = inputs.exceptions.filter(each => each.rule === rule)
        const failures = found.failures.filter(failure => !excused.some(each => failure.includes(each.match)))
        expect(failures).toEqual([])
        if (found.examined === 0) skip('not applicable, the state has nothing for it')
      })
    })
  })
}
