import { HEAD, type Key, type Leaf, tabsOf } from '../grid/index.ts'
import type { Head, HeadTab, Measure } from './shapes.ts'
import { ownerSaid } from './words.ts'

// A window's head from its width and the views in it, with no DOM: one row or two, and how wide each tab stands. Words are
// measured by the page in its own face

// A view as the head names it: owner is '' when the title says it, alike that another tab of the window has the same title,
// so both carry their owner in the tab
export type HeadView = { key: Key, title: string, owner: string, alike: boolean }

// The views of a window as its head names them
export function headViews(leaf: Leaf, title: (view: Key) => string, owner: (view: Key) => string): HeadView[] {
  const tabs = tabsOf(leaf)
  const names = tabs.map(title)
  return tabs.map((key, at) => {
    const alike = names.filter(name => name.toLowerCase() === names[at]!.toLowerCase()).length > 1
    return { key, title: names[at]!, owner: alike ? owner(key) : ownerSaid(names[at]!, owner(key)), alike }
  })
}

// The most cells a tab's title takes before it is cut
const TITLE_CELLS = 12

export const headHeight = (rows: 1 | 2): number => rows * HEAD

function tabWidth(view: HeadView, measure: Measure): number {
  const cell = measure('0')
  // Whole px, so a title that fits is never cut by a fraction
  return Math.ceil(Math.min(measure(view.title), TITLE_CELLS * cell) + (view.alike ? cell + measure(view.owner) : 0) + 2 * cell)
}

// One row when everything fits beside the widest owner among the views, whichever is shown, so a pick never changes the
// head's height. Else the owner of the shown view and `away` go to a row of their own, and the owner is never cut for the
// title or a tab
export function headOf(width: number, views: readonly HeadView[], shown: Key, measure: Measure): Head {
  const cell = measure('0')
  const away = measure('away') + 2 * cell
  if (views.length === 1) {
    const { key, title, owner } = views[0]!
    const said = owner === '' ? 0 : cell + measure(owner)
    const fits = cell + measure(title) + said + cell + away <= width
    return { rows: fits ? 1 : 2, tabs: [{ key, x: 0, width: Math.min(width, measure(title) + 2 * cell) }], more: null }
  }
  const widths = views.map(view => tabWidth(view, measure))
  const all = widths.reduce((a, b) => a + b, 0)
  const owners = Math.max(0, ...views.map(view => (view.owner === '' ? 0 : measure(view.owner))))
  const placed = (order: number[], room: number): HeadTab[] => {
    let x = 0
    return order.map(i => {
      const tab = { key: views[i]!.key, x, width: Math.min(widths[i]!, room - x) }
      x += tab.width
      return tab
    })
  }
  const rows = all + 2 * cell + owners + away <= width ? 1 : 2
  if (all <= width) return { rows, tabs: placed(views.map((_, i) => i), width), more: null }
  const behind = (count: number) => measure(`+${count}`) + 2 * cell
  // Tabs from the right go behind +n. The shown one, if behind, takes the last place on screen
  const at = Math.max(0, views.findIndex(view => view.key === shown))
  let order: number[] = []
  for (let count = views.length - 1; count >= 1; count--) {
    order = Array.from({ length: count }, (_, i) => i)
    if (!order.includes(at)) order[count - 1] = at
    if (order.reduce((a, i) => a + widths[i]!, 0) + behind(views.length - count) <= width) break
  }
  const hidden = views.length - order.length
  const tabs = placed(order, width - behind(hidden))
  const end = tabs.reduce((a, tab) => a + tab.width, 0)
  return { rows, tabs, more: { x: end, width: behind(hidden), keys: views.filter((_, i) => !order.includes(i)).map(view => view.key) } }
}
