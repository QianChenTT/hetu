import type { Page } from 'playwright'

// What a page really drew, read from Chromium's own layout: each element and its ::before and ::after with its box, its
// used styles, the lines of text in it and when it was painted. A rule no element matches and what isn't drawn count
// for nothing

export type Rect = { x: number, y: number, w: number, h: number }
export type Line = { text: string, rect: Rect }
// A theme's colors as hex: ground, ink, ok, warn, deny and those three on a swapped surface
export type Theme = string[]
export type Item = {
  tag: string
  attributes: Record<string, string>
  pseudo: boolean
  parent: Item | null
  style: Record<string, string>
  rect: Rect
  order: number
  lines: Line[]
  // The first words drawn in it
  words: string
}

export type Options = {
  // Where note text is, the one place with sizes and weights of its own
  notes?: string
  // Text a human reads or approves, which wraps
  reads?: string
  // The names a page lists, each drawn as another text to see what the layout does with it
  names?: string
  // What stands under something measured, whose height its margin holds
  measured?: string
}

// A check of the profile on a page as it stands. Answers what failed, by element, and how many things it looked at, so a
// page that holds none of them is told from one that passes
export type Result = { failures: string[], examined: number }
export type Check = (page: Page, options: Options) => Promise<Result>

// What an element is, by its selector. A control inside a label is pressed through it, one in a field through the field
const MARKS = {
  row: '[role=option], [role=treeitem], [role=row], [role=menuitem], .rows > li',
  tab: '[role=tab]',
  press: 'button, summary, kbd, a[href], .field, label:has(input, select, textarea):not(:has(.field)), :is(input, select, textarea):not(label *, .field *), '
    + ':is([role=option], [role=treeitem], [role=menuitem], [role=tab], [role=button], [role=switch], [role=checkbox], [role=radio], [role=separator], .rows > li)',
  off: ':disabled, [aria-disabled=true], :is(label, .field):has(:disabled)',
  area: 'textarea, :has(> textarea)',
  word: '[data-status]',
  badge: '.badge',
  code: 'pre, code',
}
type Mark = keyof typeof MARKS | keyof Options
const THEME = ['--ground', '--ink', '--ok', '--warn', '--deny', '--ok-x', '--warn-x', '--deny-x']
// The profile's own colors, for a page that names none
const PROFILE_THEME = {
  light: ['#ffffff', '#000000', '#006e31', '#6e5800', '#b8141a', '#00d26a', '#ffd400', '#ff4d4d'],
  dark: ['#000000', '#ffffff', '#00d26a', '#ffd400', '#ff4d4d', '#006e31', '#6e5800', '#b8141a'],
}
const STYLES = [
  'color', 'background-color', 'background-image', 'font-size', 'font-weight', 'line-height', 'display', 'visibility', 'opacity',
  'overflow-x', 'overflow-y', 'position', 'margin-top', 'margin-bottom', 'padding-top', 'padding-bottom', 'background-clip', 'row-gap', 'flex-wrap', 'flex-direction', 'writing-mode',
  'box-shadow', 'text-shadow', 'filter', 'backdrop-filter', 'appearance', 'text-decoration-line', 'text-decoration-color',
  'transition-property', 'transition-duration', 'animation-name', 'animation-timing-function',
  ...['border-top', 'border-right', 'border-bottom', 'border-left', 'outline'].flatMap(edge => [`${edge}-width`, `${edge}-style`, `${edge}-color`]),
  ...['top-left', 'top-right', 'bottom-left', 'bottom-right'].map(corner => `border-${corner}-radius`),
]

// The marks, the theme where it changes and a field's text, left on the elements as data-look-* while the layout is read
async function marked<T>(page: Page, selectors: [string, string][], take: () => Promise<T>): Promise<T> {
  await page.evaluate(([selectors, names]) => {
    const brush = document.createElement('canvas').getContext('2d')!
    const hex = (color: string) => {
      brush.fillStyle = color
      return brush.fillStyle
    }
    const themeOf = (element: Element | null) => {
      const values = element === null ? [] : names.map(name => getComputedStyle(element).getPropertyValue(name).trim())
      return values.some(value => value === '') ? '' : values.map(hex).join('|')
    }
    for (const element of document.querySelectorAll<HTMLElement>('html, body, body *')) {
      element.dataset.lookMarks = selectors.filter(([, selector]) => element.matches(selector)).map(([mark]) => mark).join(' ')
      if (themeOf(element) !== themeOf(element.parentElement)) element.dataset.lookTheme = themeOf(element)
      // Drawn by the browser, so its text is in no line
      if (element instanceof HTMLSelectElement) element.dataset.lookText = element.selectedOptions[0]?.text ?? ''
      if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) || ['checkbox', 'radio', 'color'].includes(element.type)) continue
      element.dataset.lookText = element.value || element.placeholder
      if (element.value === '') element.dataset.lookColor = getComputedStyle(element, '::placeholder').color
    }
  }, [selectors, THEME] as const)
  return take().finally(() => page.evaluate(() => {
    for (const { dataset } of document.querySelectorAll<HTMLElement>('[data-look-marks]')) {
      for (const key of ['lookMarks', 'lookTheme', 'lookText', 'lookColor']) delete dataset[key]
    }
  }))
}

// Every item drawn, in the order of the page
export async function read(page: Page, options: Options = {}): Promise<Item[]> {
  const cdp = await page.context().newCDPSession(page)
  const taken = await marked(page, Object.entries({ ...MARKS, ...options }), () => cdp.send('DOMSnapshot.captureSnapshot', { computedStyles: STYLES, includePaintOrder: true }))
  await cdp.detach()
  const { nodes, layout, textBoxes } = taken.documents[0]!
  const string = (at: number) => taken.strings[at] ?? ''
  const rect = ([x, y, w, h]: number[]): Rect => ({ x: x!, y: y!, w: w!, h: h! })
  const pseudo = new Set(nodes.pseudoType!.index)
  const items = nodes.nodeName!.map((name, at): Item | null => {
    if (nodes.nodeType![at] !== 1) return null
    const words = nodes.attributes![at]!.map(string)
    const attributes = Object.fromEntries(words.flatMap((key, i) => (i % 2 === 0 ? [[key, words[i + 1]!]] : [])))
    return { tag: string(name).toLowerCase(), attributes, pseudo: pseudo.has(at), parent: null, style: {}, rect: rect([0, 0, 0, 0]), order: 0, lines: [], words: '' }
  })
  items.forEach((item, at) => {
    if (item !== null) item.parent = items[nodes.parentIndex![at]!] ?? null
  })
  layout.nodeIndex.forEach((node, at) => {
    const item = items[node]
    // The box of a ::before comes ahead of the text in it
    if (!item || item.style.color !== undefined) return
    item.rect = rect(layout.bounds[at]!)
    item.style = Object.fromEntries(layout.styles[at]!.map((value, i) => [STYLES[i]!, string(value)]))
    item.order = layout.paintOrders![at]!
    const { 'data-look-text': typed = '', 'data-look-color': color } = item.attributes
    if (typed !== '') item.lines.push({ text: item.words = typed, rect: item.rect })
    if (color !== undefined) item.style.color = color
  })
  textBoxes.layoutIndex.forEach((at, i) => {
    const node = layout.nodeIndex[at]!
    const text = string(layout.text[at]!).slice(textBoxes.start[i]!, textBoxes.start[i]! + textBoxes.length[i]!)
    const item = items[node] ?? items[nodes.parentIndex![node]!]
    if (!item || text.trim() === '') return
    item.lines.push({ text, rect: rect(textBoxes.bounds[i]!) })
    if (!item.pseudo) for (const each of above(item)) each.words ||= text.trim()
  })
  return items.filter(item => item !== null).filter(item => shows(item, item.rect) && !folded(item))
}

// In a fold that is closed, which Chromium lays out and doesn't draw
function folded(item: Item): boolean {
  const all = above(item)
  return all.some((each, at) => each.tag === 'details' && each.attributes.open === undefined && at > 0 && all[at - 1]!.tag !== 'summary')
}

export function above(item: Item): Item[] {
  return item.parent === null ? [item] : [item, ...above(item.parent)]
}
export const marks = (item: Item, ...any: Mark[]) => any.some(mark => item.attributes['data-look-marks']?.split(' ').includes(mark))
// The item or the nearest one it is in that has the mark
export const near = (item: Item, mark: Mark) => above(item).find(each => marks(each, mark))
export const is = (item: Item, mark: Mark) => near(item, mark) === item

// The part of a rect that no ancestor cuts off. The page itself scrolls
export function clipped(item: Item, { x, y, w, h }: Rect): Rect {
  let [left, top, right, bottom] = [x, y, x + w, y + h]
  for (const { style, rect, tag } of above(item)) {
    if (tag === 'body') break
    if ((style['overflow-x'] ?? 'visible') !== 'visible') [left, right] = [Math.max(left, rect.x), Math.min(right, rect.x + rect.w)]
    if ((style['overflow-y'] ?? 'visible') !== 'visible') [top, bottom] = [Math.max(top, rect.y), Math.min(bottom, rect.y + rect.h)]
    if (style.position === 'fixed') break
  }
  return { x: left, y: top, w: right - left, h: bottom - top }
}
// One px both ways is what only a screen reader gets
const shows = (item: Item, { w, h }: Rect) => item.style.visibility === 'visible' && w > 0 && h > 0 && (w > 1 || h > 1) && above(item).every(each => each.style.opacity !== '0')
// The lines a human sees, each cut to what shows of it
export const seen = (item: Item): Line[] => item.lines.map(({ text, rect }) => ({ text, rect: clipped(item, rect) })).filter(line => shows(item, line.rect))

export function themeOf(item: Item, scheme: 'light' | 'dark'): Theme {
  const named = above(item).find(each => each.attributes['data-look-theme'] !== undefined)?.attributes['data-look-theme']
  return named === undefined || named === '' ? PROFILE_THEME[scheme] : named.split('|')
}

// An item as a failure names it
export function named(item: Item): string {
  if (item.pseudo) return `${named(item.parent!)}${item.tag}`
  const { id, class: classes = '', role } = item.attributes
  return [item.tag, id && `#${id}`, ...classes.split(/\s+/).map(each => each && `.${each}`), role && `[${role}]`, item.words && ` "${item.words.slice(0, 24)}"`].filter(Boolean).join('')
}

export const px = (item: Item, property: string) => Number.parseFloat(item.style[property] ?? '')
export const close = (a: number, b: number, by = 0.5) => Math.abs(a - b) <= by
export const sizeOf = (items: Item[]) => px(items.find(item => item.tag === 'body')!, 'font-size')
// The row, which every vertical size comes from
export const rowOf = (items: Item[]) => Math.max(24, Math.ceil(1.8 * sizeOf(items) / 4 - 1e-6) * 4)
// How far two rects lie over each other, the smaller way
export const overlap = (a: Rect, b: Rect) => Math.min(Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))
export const result = (examined: number, failures: string[]): Result => ({ examined, failures: [...new Set(failures)] })
