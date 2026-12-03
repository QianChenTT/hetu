import type { Page } from 'playwright'
import { contrast, MIN_CONTRAST } from '../../api/ui.ts'
import { above, type Check, clipped, close, is, type Item, named, near, overlap, px, read, rowOf, seen, sizeOf, result, type Theme, themeOf } from './layout.ts'

// The checks of sizes, colors and motion: V1 to V5, V11 and V12

// Dark is the default and light is picked by data-theme on the root, which the sheet draws whatever the system's theme
const scheme = (page: Page) => page.evaluate(() => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'))

// ---- colors, each as red, green, blue and alpha

type Color = [number, number, number, number]
// Any function but the two that are none, so a color in a syntax not known here is found too
const COLORS = /\b(?!url\(|calc\()[a-z][a-z-]*\([^()]*\)/g
// One that can't be read is no number, so it is like no other color and reaches no contrast
const UNREAD: Color = [Number.NaN, Number.NaN, Number.NaN, Number.NaN]
function color(text: string): Color {
  if (text.startsWith('#')) return [...[1, 3, 5].map(at => Number.parseInt(text.slice(at, at + 2), 16)), 1] as Color
  if (!/^(rgba?\(|color\(srgb )/.test(text) || text.includes('none')) return UNREAD
  const [r, g, b, a = 1] = text.match(/-?[\d.]+(?:e-?\d+)?/g)!.map(Number) as Color
  return text.startsWith('color') ? [r * 255, g * 255, b * 255, a] : [r, g, b, a]
}
const over = (top: Color, under: Color, alpha: number = top[3]) => [0, 1, 2].map(at => top[at]! * alpha + under[at]! * (1 - alpha)).concat(1) as Color
const hex = (of: Color) => `#${of.slice(0, 3).map(value => Math.round(value).toString(16).padStart(2, '0')).join('')}`
const same = (a: Color, b: Color) => a.every((value, at) => close(value, b[at]!, at === 3 ? 0.001 : 1.01))
// Ink and ground both ways round, since a swapped surface is the same rule
const surfaces = ([ground, ink]: Theme) => [[ground!, ink!], [ink!, ground!]].map(pair => pair.map(color) as [Color, Color])
const hues = (theme: Theme) => theme.slice(2).map(color)
// A diff's, of ok and deny
const tints = (theme: Theme) => surfaces(theme).flatMap(([ground]) => [2, 4, 5, 7].map(at => over(color(theme[at]!), ground, 0.14)))
const palette = (theme: Theme) => [...surfaces(theme).flatMap(([ground, ink]) => [0, 5, 10, 14, 40, 70, 100].map(p => over(ink, ground, p / 100))), ...hues(theme), ...tints(theme)]
const isHue = (theme: Theme, of: Color) => hues(theme).some(hue => same(hue, of))

// Every color an item paints, by the property it is in, and how a failure says it
function painted(item: Item): [string, Color, string][] {
  const { style } = item
  const properties = [
    ...(seen(item).length === 0 ? [] : style['text-decoration-line'] === 'none' ? ['color'] : ['color', 'text-decoration-color']),
    'background-color', 'background-image', 'box-shadow', 'text-shadow',
    ...['border-top', 'border-right', 'border-bottom', 'border-left', 'outline'].filter(edge => style[`${edge}-style`] !== 'none' && px(item, `${edge}-width`) > 0).map(edge => `${edge}-color`),
  ]
  return properties.flatMap(property => (style[property]?.match(COLORS) ?? []).map((text): [string, Color, string] => {
    const of = color(text)
    return [property, of, of === UNREAD ? `${text}, which can't be read` : `${hex(of)}${of[3] < 1 ? ` at ${of[3]}` : ''}`]
  })).filter(([, of]) => of[3] !== 0)
}

export const V1: Check = async (page, options) => {
  const items = await read(page, options)
  const R = rowOf(items)
  // Every vertical size is R, a share of R or 8 px
  const sizes = [0, 8, R / 4, R / 2, R, 2 * R]
  return result(items.length, items.filter(each => !each.pseudo).flatMap(item => {
    const failures: string[] = []
    const { display, 'line-height': line, 'writing-mode': writing } = item.style
    const { w, h: box } = item.rect
    // A press may reach up to 8 px past what is drawn above and below, its padding drawn out by a negative margin and its
    // fill kept to the content box. What is measured is then the drawn box and the reach is no gap of its own
    const reaches = is(item, 'press') && item.style['background-clip'] === 'content-box'
    const h = box - (reaches ? px(item, 'padding-top') + px(item, 'padding-bottom') : 0)
    const divider = item.attributes.role === 'separator'
    const flat = writing === 'horizontal-tb'
    // A link in running text and a key named beside its control are no targets. A divider has 9 px to grab
    if (is(item, 'press') && item.tag !== 'kbd' && !(item.tag === 'a' && display === 'inline')) {
      if (Math.min(w, h) < (divider ? 9 : 24)) failures.push(`a target of ${w} by ${h} px`)
      else if (!divider && flat && !close(h, Math.round(h / R) * R, 1)) failures.push(`${h} px high, not whole rows of ${R}`)
    }
    // A line of 1 px takes its place out of the space beside it
    const edges = px(item, 'border-top-width') + px(item, 'border-bottom-width')
    const gaps = [...['margin', 'padding'].flatMap(space => [`${space}-top`, `${space}-bottom`]), ...(display!.endsWith('grid') || (display!.endsWith('flex') && (item.style['flex-wrap'] !== 'nowrap' || item.style['flex-direction']!.startsWith('column'))) ? ['row-gap'] : [])]
    const vertical = ['margin-top', 'margin-bottom', 'padding-top', 'padding-bottom']
    for (const property of display === 'inline' || divider || !flat || is(item, 'measured') ? [] : gaps.filter(each => !(reaches && vertical.includes(each) && Math.abs(px(item, each)) <= 8))) {
      // A part drawn out to the edge of what holds it takes its padding back
      const value = Math.abs(px(item, property))
      if (!Number.isNaN(value) && !sizes.some(size => close(value, size) || close(value + edges, size))) failures.push(`${property} ${value} px, not one of ${sizes.join(' ')}`)
    }
    const lines = near(item, 'notes') === undefined ? [R] : [R, 1.5 * R, 2 * R]
    if (item.lines.length > 0 && flat && !is(item, 'badge') && !lines.some(size => close(Number.parseFloat(line!), size))) failures.push(`line-height ${line}, not ${lines.join(' or ')} px`)
    return failures.map(failure => `${named(item)}: ${failure}`)
  }))
}

export const V2: Check = async (page, options) => {
  const items = await read(page, options)
  const texts = items.filter(item => seen(item).length > 0 && near(item, 'notes') === undefined)
  return result(texts.length, texts.flatMap(item => [
    ...(close(px(item, 'font-size'), sizeOf(items), 0.05) ? [] : [`${named(item)}: text of ${item.style['font-size']} beside ${sizeOf(items)}px`]),
    // Weight is the one accent: ink weight 600 where a part says strong, 400 anywhere else
    ...(item.style['font-weight'] === (above(item).some(each => ['b', 'strong'].includes(each.tag) || (each.attributes.class ?? '').split(/\s+/).includes('strong')) ? '600' : '400') ? [] : [`${named(item)}: weight ${item.style['font-weight']}`]),
  ]))
}

export const V3: Check = async (page, options) => {
  const mode = await scheme(page)
  const items = await read(page, options)
  return result(items.flatMap(painted).length, items.flatMap(item => {
    const allowed = palette(themeOf(item, mode))
    const native = ['checkbox', 'radio', 'range', 'color'].includes(item.attributes.type ?? '') || ['select', 'progress', 'meter'].includes(item.tag)
    return [
      ...painted(item).filter(([, of]) => !allowed.some(each => same(each, of))).map(([property, , says]) => `${named(item)}: ${property} ${says}`),
      ...(item.style.opacity === '1' ? [] : [`${named(item)}: opacity ${item.style.opacity}, a gray that is no tone`]),
      ...(native && item.style.appearance !== 'none' ? [`${named(item)}: drawn by the browser in colors of its own`] : []),
    ]
  }))
}

const contrasts: Check = async (page, options) => {
  const failures: string[] = []
  let examined = 0
  for (const mode of ['light', 'dark'] as const) {
    await page.evaluate(to => document.documentElement.setAttribute('data-theme', to), mode)
    const items = await read(page, options)
    const root = items.filter(each => each.tag === 'html' || each.tag === 'body').map(each => color(each.style['background-color']!)).find(of => of[3] !== 0)
    const fills = items.map((item, at) => ({ item, at, of: color(item.style['background-color']!), rect: clipped(item, item.rect) })).filter(({ item, of }) => of[3] !== 0 && item.tag !== 'html' && item.tag !== 'body')
      .sort((a, b) => a.item.order - b.item.order || a.at - b.at)
    items.forEach((item, at) => {
      if (near(item, 'off') !== undefined) return
      const opacity = above(item).reduce((all, each) => all * Number(each.style.opacity ?? 1), 1)
      for (const { rect } of seen(item)) {
        examined++
        // Every background painted at the middle of the line up to the text, in the order they were painted
        const middle = { x: rect.x + rect.w / 2 - 0.5, y: rect.y + rect.h / 2 - 0.5, w: 1, h: 1 }
        const under = fills.filter(each => (each.item.order < item.order || (each.item.order === item.order && each.at <= at)) && overlap(each.rect, middle) > 0)
          .reduce<Color>((all, each) => over(each.of, all), root ?? [255, 255, 255, 1])
        const text = color(item.style.color!)
        const ratio = contrast(hex(over(text, under, text[3] * opacity)), hex(under))
        if (!(ratio >= MIN_CONTRAST)) failures.push(`${named(item)}: ${ratio.toFixed(2)} to 1 on ${hex(under)}, ${mode}`)
      }
    })
  }
  return result(examined, failures)
}

// Both themes of the root in turn, the root's own picked theme kept
export const V4: Check = async (page, options) => {
  const was = await page.evaluate(() => document.documentElement.getAttribute('data-theme'))
  return contrasts(page, options).finally(() => page.evaluate(to => (to === null ? document.documentElement.removeAttribute('data-theme') : document.documentElement.setAttribute('data-theme', to)), was))
}

const WORD = /(?<![A-Za-z])[A-Z]{2,8}(?![A-Za-z])/

export const V5: Check = async (page, options) => {
  const mode = await scheme(page)
  const items = await read(page, options)
  const R = rowOf(items)
  // The words that show uncut
  const words = items.flatMap(item => item.lines.filter(({ text, rect }) => WORD.test(text) && seen({ ...item, lines: [{ text, rect }] })[0]?.rect.w === rect.w).map(({ rect }) => ({ item, rect })))
  let examined = 0
  const failures = items.flatMap(item => {
    const part = item.pseudo ? item.parent! : item
    const { x, y, w, h } = part.rect
    const around = { x: x - R, y: y - R, w: w + 2 * R, h: h + 2 * R }
    const beside = words.some(word => overlap(word.rect, around) > 0 && (above(word.item).includes(part) || isHue(themeOf(word.item, mode), color(word.item.style.color!))))
    return painted(item).flatMap(([property, of, says]) => {
      const tint = tints(themeOf(item, mode)).some(each => same(each, of))
      if (of === UNREAD) return [`${named(item)}: ${property} ${says}`]
      if (tint || isHue(themeOf(item, mode), of)) examined++
      if (tint && !/^[+-]/.test(seen(item)[0]?.text ?? '')) return [`${named(item)}: a tint with no + or -`]
      return isHue(themeOf(item, mode), of) && !beside ? [`${named(item)}: ${property} ${says} with no word beside it`] : []
    })
  })
  return result(examined, failures)
}

export const V11: Check = async (page, options) => {
  // Started by a script, which no style says
  const scripted = await page.evaluate(() => document.getAnimations().filter(each => !(each instanceof CSSAnimation || each instanceof CSSTransition))
    .map(each => `${(each.effect as KeyframeEffect).target?.tagName.toLowerCase()}: animated by a script`))
  const items = await read(page, options)
  return result(items.length, [...scripted, ...items.flatMap(item => {
    const { style, lines } = item
    const moves = style['transition-property'] !== 'none' && style['transition-duration']!.split(', ').some(time => Number.parseFloat(time) > 0)
    // One of its characters at a time, in steps
    const spinner = lines.length === 1 && /^[|/\\\-o·]$/.test(lines[0]!.text) && /^(steps\(|step-)/.test(style['animation-timing-function']!)
    return [...(moves ? [`${named(item)}: a transition of ${style['transition-property']}`] : []), ...(style['animation-name'] === 'none' || spinner ? [] : [`${named(item)}: the animation ${style['animation-name']}`])]
  })])
}

// A gradient whose neighbors are one color or stand at one place draws lines and no shade
function shades(image: string): boolean {
  const read = [...image.matchAll(new RegExp(`(${COLORS.source}) ([\\d.]+px)(?: ([\\d.]+px))?`, 'g'))]
  const stops = read.flatMap(([, of, from, to]) => [{ of, at: from }, { of, at: to ?? from }])
  return image.includes('gradient') && (read.length !== image.match(COLORS)?.length || stops.some((stop, at) => at > 0 && stop.of !== stops[at - 1]!.of && stop.at !== stops[at - 1]!.at))
}

function notFlat(item: Item): string[] {
  const { style } = item
  const radius = ['top-left', 'top-right', 'bottom-left', 'bottom-right'].map(corner => style[`border-${corner}-radius`]!).find(each => each !== '0px')
  // A line inside the edge, as under the current tab, is a shadow with no blur
  const shadow = style['box-shadow'] !== 'none' && style['box-shadow']!.replaceAll(COLORS, '').split(',').some(each => !/^-?[\d.]+px -?[\d.]+px 0px -?[\d.]+px inset$/.test(each.trim()))
  return [
    ...(radius === undefined ? [] : [`${named(item)}: a radius of ${radius}`]), ...(shadow ? [`${named(item)}: a shadow`] : []),
    ...['text-shadow', 'filter', 'backdrop-filter'].filter(property => style[property] !== 'none').map(property => `${named(item)}: a ${property}`),
    ...(shades(style['background-image']!) ? [`${named(item)}: a gradient`] : []),
  ]
}

export const V12: Check = (page, options) => read(page, options).then(items => result(items.length, items.flatMap(notFlat)))
