import type { Page } from 'playwright'
import { above, type Check, clipped, close, is, type Item, type Line, marks, named, near, type Options, overlap, read, type Result, result, seen } from './layout.ts'

// The checks of where things stand: brackets in V7, a narrow pane in V10 and columns in V13

// One character where it was drawn, since a line of one monospaced face divides evenly
type Glyph = { char: string, x: number, end: number, y: number }
const glyphs = ({ text, rect }: Line): Glyph[] => [...text].map((char, at, all) => ({ char, x: rect.x + at * rect.w / all.length, end: rect.x + (at + 1) * rect.w / all.length, y: rect.y })).filter(glyph => glyph.char.trim() !== '')
// Round ones are brackets only as a choice's mark
const BRACKET = /[[\]]|\([o ]\)/
const MARK = /^(\[[x+\- ]\]|\([o ]\))$/

export const V7: Check = async (page, options) => {
  const items = await read(page, options)
  const presses = new Map<Item, Glyph[]>()
  const placed = items.flatMap(item => {
    const press = near(item, 'press')
    const lines = seen(item)
    if (press !== undefined) presses.set(press, [...presses.get(press) ?? [], ...lines.flatMap(glyphs)])
    if (near(item, 'notes') !== undefined || near(item, 'code') !== undefined || item.attributes['data-look-text'] !== undefined) return []
    return lines.filter(line => BRACKET.test(line.text)).flatMap(({ text }) => {
      if (press === undefined) return [`${named(item)}: a bracket on what can't be pressed or typed in`]
      if (near(item, 'off') !== undefined) return [`${named(item)}: a bracket on what is disabled`]
      if (near(item, 'word') !== undefined || near(item, 'badge') !== undefined || is(press, 'tab')) return [`${named(item)}: a bracket on a status, a label or a tab`]
      return is(press, 'row') && !MARK.test(text.trim()) ? [`${named(item)}: a bracket in a row that is no mark`] : []
    })
  })
  const spaced = [...presses].flatMap(([press, all]) => {
    const typed = items.some(item => item.attributes['data-look-text'] !== undefined && above(item).includes(press))
    all.sort((a, b) => (close(a.y, b.y, 6) ? a.x - b.x : a.y - b.y))
    return all.flatMap((open, at) => {
      const shut = open.char === '[' ? ']' : open.char === '(' ? ')' : null
      const to = shut === null ? -1 : all.findIndex((glyph, i) => i > at && glyph.char === shut)
      const last = all[to]
      // Round longer text they stand on two lines, where the end says nothing of the space
      if (last === undefined || !close(last.y, open.y, 6)) return []
      const inner = all.slice(at + 1, to)
      const text = inner.map(glyph => glyph.char).join('')
      if (shut === ')' && !/^o?$/.test(text)) return []
      const gap = (from: Glyph, next: Glyph) => (next.x - from.end) / (open.end - open.x)
      // What is typed fills its field, so its end stands where the text ends
      const gaps = inner.length === 0 ? [gap(open, last)] : typed ? [gap(open, inner[0]!)] : [gap(open, inner[0]!), gap(inner.at(-1)!, last)]
      const tight = gaps.every(each => close(each, 0, 0.4))
      const aired = gaps.every(each => close(each, 1, 0.4))
      const fits = inner.length === 0 ? aired || typed : !typed && /^[x+\-o]$/.test(text) ? tight : aired || (tight && /^(.|[A-Z0-9+\-/.]+)$/.test(text))
      return fits ? [] : [`${named(press)}: ${open.char}${text}${shut} with ${gaps.map(each => each.toFixed(1)).join(' and ')} cells inside`]
    })
  })
  return result(items.flatMap(seen).filter(line => BRACKET.test(line.text)).length, [...placed, ...spaced])
}

// Runs act with the names drawn as these texts in turn, then puts each back
async function renamed(page: Page, selector: string | undefined, texts: string[], act: () => Promise<Result>): Promise<Result> {
  if (selector === undefined) return act()
  const was = await page.evaluateHandle(([selector, texts]) => {
    const nodes = [...document.querySelectorAll(selector)].flatMap(element => [...element.childNodes].filter(node => node instanceof Text && node.data.trim() !== '').slice(0, 1)) as Text[]
    const before = nodes.map(node => [node, node.data] as const)
    nodes.forEach((node, at) => { node.data = texts[at % texts.length]! })
    return before
  }, [selector, texts] as const)
  return act().finally(() => was.evaluate(before => {
    for (const [node, text] of before) node.data = text
  }))
}

// What floats above the plane or stays in place as the page scrolls lies over other text by design
const lift = (item: Item) => above(item).find(each => ['fixed', 'sticky'].includes(each.style.position ?? '') || each.attributes.class?.split(' ').includes('float'))

async function narrow(page: Page, options: Options, width: number): Promise<Result> {
  const items = await read(page, options)
  const failures: string[] = []
  // Each status word, control and row with the lines that are its own
  const owned = new Map<Item, Line[]>()
  for (const item of items) {
    // The nearest of a control and of text that wraps, so a control in prose is still one. A longer text to type opens
    // its bracket on its first line and shuts it on its last
    const nearest = above(item).find(each => marks(each, 'press', 'reads', 'notes', 'code', 'area'))
    const wraps = nearest === undefined || marks(nearest, 'reads', 'notes', 'code', 'area') || nearest.style.display === 'inline'
    const owner = near(item, 'word') ?? near(item, 'badge') ?? (wraps ? undefined : nearest)
    if (owner !== undefined) owned.set(owner, [...owned.get(owner) ?? [], ...item.lines])
  }
  for (const [item, lines] of owned) {
    const middles = lines.map(({ rect }) => rect.y + rect.h / 2)
    if (item.style['writing-mode'] === 'horizontal-tb' && Math.max(...middles) - Math.min(...middles) > 8) failures.push(`${named(item)}: wraps`)
  }
  const shown = items.flatMap(item => seen(item).map(({ rect }) => ({ item, rect })))
  shown.forEach((a, at) => {
    for (const b of shown.slice(at + 1)) {
      if (a.item !== b.item && overlap(a.rect, b.rect) > 2 && lift(a.item) === lift(b.item)) failures.push(`${named(a.item)}: overlaps ${named(b.item)}`)
    }
  })
  for (const item of items.filter(each => near(each, 'press') !== undefined && near(each, 'notes') === undefined)) {
    for (const { text, rect } of item.lines.filter(line => BRACKET.test(line.text) && (item.pseudo || MARK.test(line.text.trim())))) {
      const left = clipped(item, rect)
      if (left.h > 1 && (left.w < rect.w - 1 || rect.x < 0 || rect.x + rect.w > width + 1)) failures.push(`${named(item)}: the bracket ${text.trim()} is cut`)
    }
  }
  return result(owned.size, failures)
}

const LONG = 'a-name-of-sixty-six-characters-that-no-pane-of-25-cells-shows.md'.padEnd(66, 'x')

export const V10: Check = async (page, options) => {
  const was = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, size: document.documentElement.style.fontSize }))
  const resize = async (width: number, size: string) => {
    await page.setViewportSize({ width, height: was.height })
    await page.evaluate(to => { document.documentElement.style.fontSize = to }, size)
  }
  const failures: string[] = []
  let examined = 0
  try {
    for (const size of [13, 18]) {
      const width = Math.ceil(25 * 7.8 * size / 13 / 8) * 8
      await resize(width, `${size}px`)
      const found = await renamed(page, options.names, [LONG], () => narrow(page, options, width))
      examined += found.examined
      failures.push(...found.failures.map(failure => `${failure}, at ${size} px`))
    }
  } finally {
    await resize(was.width, was.size)
  }
  return result(examined, failures)
}

export const V13: Check = (page, options) => renamed(page, options.names, ['中文菜谱', '番茄炒蛋和其他', 'Bread.md', '记'], async () => {
  const items = await read(page, options)
  // Each list's rows by their last column
  const columns = Map.groupBy(items.filter(each => is(each, 'row') && near(each, 'notes') === undefined).flatMap(row => {
    const cells = items.filter(each => each.parent === row && !each.pseudo)
    // A name is aligned left, so its end lines up with nothing
    return cells.length > 1 && !marks(cells.at(-1)!, 'names') ? [{ row, last: cells.at(-1)!, key: `${items.indexOf(row.parent!)} ${cells.at(-1)!.tag} ${cells.at(-1)!.attributes.class}` }] : []
  }), ({ key }) => key)
  // Where its last character ends, spaces after it left out
  const end = (cell: Item) => {
    const ends = items.filter(each => above(each).includes(cell)).flatMap(seen).flatMap(glyphs).map(glyph => glyph.end)
    return Math.round(ends.length === 0 ? cell.rect.x + cell.rect.w : Math.max(...ends))
  }
  return result([...columns.values()].flat().length, [...columns.values()].flatMap(column => column.filter(({ last }) => !close(end(last), end(column[0]!.last), 1))
    .map(({ row, last }) => `${named(row)}: ${named(last)} ends at ${end(last)} px, the first row's at ${end(column[0]!.last)}`)))
})
