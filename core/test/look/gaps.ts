import type { Page } from 'playwright'
import { above, type Item, px, read, type Rect, result, type Result, rowOf, seen } from './layout.ts'

// Where the picked tab's content stands and every element that is shared by all the tabs, in px as the window drew them
export async function placesOf(page: Page): Promise<Record<string, Rect>> {
  return page.evaluate(() => {
    // What each tab holds sets the height of its content, so only where that stands is read, the shared elements whole
    const rect = (element: Element | null, whole = true): Rect => {
      const { x, y, width, height } = element!.getBoundingClientRect()
      return whole ? { x, y, w: width, h: height } : { x, y, w: 0, h: 0 }
    }
    const named: Record<string, Element | null> = {
      header: document.querySelector('header'), side: document.querySelector('.side'), content: document.querySelector('.content'),
      panel: document.querySelector('#panel'), first: document.querySelector('#panel')!.firstElementChild, actions: document.querySelector('.app-actions'),
    }
    for (const [at, tab] of [...document.querySelectorAll('[role=tab]')].entries()) named[`tab ${at}`] = tab
    for (const [at, button] of [...document.querySelectorAll('.app-actions button')].entries()) named[`app button ${at}`] = button
    return Object.fromEntries(Object.entries(named).map(([name, element]) => [name, rect(element, !['content', 'panel', 'first'].includes(name))]))
  })
}

// Whether an item has something drawn at its edge or behind it
const BORDERS = ['top', 'right', 'bottom', 'left'] as const
const clear = 'rgba(0, 0, 0, 0)'

// What an item draws as rects of their own: its lines of text, each as tall as a row where it is shorter, its borders and
// a fill that isn't the ground's
function inkOf(item: Item, row: number, ground: string): Rect[] {
  const lines = seen(item).map(({ rect }) => ({ ...rect, y: rect.y - Math.max(0, (row - rect.h) / 2), h: Math.max(rect.h, row) }))
  const { x, y, w, h } = item.rect
  const edges = BORDERS.filter(side => item.style[`border-${side}-style`] !== 'none' && px(item, `border-${side}-width`) > 0).map((side): Rect => {
    const width = px(item, `border-${side}-width`)
    return side === 'top' ? { x, y, w, h: width } : side === 'bottom' ? { x, y: y + h - width, w, h: width } : side === 'left' ? { x, y, w: width, h } : { x: x + w - width, y, w: width, h }
  })
  const filled = (item.style['background-color'] !== clear && item.style['background-color'] !== ground) || (item.style['background-image'] ?? 'none') !== 'none'
  return [...lines, ...edges, ...(filled ? [item.rect] : [])]
}

// Stretches of the content, from its top to its bottom, across its whole width, where nothing is drawn and that are taller
// than one row. A space of a row is the gap a group keeps from the next. Reserved lines, named by their selector, count as drawn
export async function blanks(page: Page, { scope = '.content', reserved = '#guide-held, .why-grey' } = {}): Promise<Result> {
  // From the top, where what sticks under the strip stands in its own slot and leaves none empty
  await page.evaluate(() => scrollTo(0, 0))
  const items = await read(page)
  // A line that keeps its room empty on purpose, so it can show without moving anything, is named and counts as drawn
  const kept = await page.evaluate(selector => [...document.querySelectorAll(selector)].map(each => { const { x, y, width, height } = each.getBoundingClientRect(); return { x: x + scrollX, y: y + scrollY, w: width, h: height } }), reserved)
  const area = items.find(item => item.tag === 'div' && item.attributes.class?.split(' ').includes(scope.slice(1)))
  if (area === undefined) return result(0, [`${scope} isn't drawn`])
  const row = rowOf(items)
  const ground = items.find(item => item.tag === 'body')!.style['background-color']!
  const { y: top, h: height } = area.rect
  const inside = items.filter(item => item !== area && above(item).includes(area))
  const ink = [...inside.flatMap(item => inkOf(item, row, ground!)), ...kept].filter(rect => rect.h > 0 && rect.w > 0).map(({ y, h }): [number, number] => [Math.max(y, top), Math.min(y + h, top + height)])
    .filter(([from, to]) => to > from).sort((a, b) => a[0] - b[0])
  const failures: string[] = []
  let reached = top
  for (const [from, to] of [...ink, [top + height, top + height] as [number, number]]) {
    if (from - reached > row + 0.5) failures.push(`${scope} is blank from ${Math.round(reached - top)} to ${Math.round(from - top)} px, ${Math.round(from - reached)} px with a row at ${row}`)
    reached = Math.max(reached, to)
  }
  return result(inside.length, failures)
}
