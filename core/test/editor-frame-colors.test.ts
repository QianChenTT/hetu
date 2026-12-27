import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { coreActions } from '../api/actions.ts'
import { contrast, MIN_CONTRAST, type Tokens } from '../api/ui.ts'
import type { Look } from '../frontend/editor/settings.ts'
import { themeStyle } from '../frontend/editor/theme.ts'
import { nightManifest } from './tier0/night-theme.ts'

// The colors a plugin frame and a plugin's own nodes are handed: each token as shell.css draws it in a look, with a
// theme's variables over it

const css = (await readFile(path.join(import.meta.dirname, '..', 'frontend', 'editor', 'shell.css'), 'utf8')).replaceAll(/\/\*[^]*?\*\//g, '')

// The sheet the tones are in
const sheet = (await readFile(path.join(import.meta.dirname, '..', 'sdk', 'hetu.css'), 'utf8')).replaceAll(/\/\*[^]*?\*\//g, '')

function declared(selector: string): Record<string, string> {
  const block = css.split(`\n${selector} {`)[1]!.split('\n}')[0]!
  return Object.fromEntries([...block.matchAll(/^\s*(--hetu-[a-z0-9-]+):\s*(.*);$/gm)].map(([, name, value]) => [name!, value!]))
}

const DARK = declared('#base,\n#editors')
const SHEET: Readonly<Record<Look, Record<string, string>>> = {
  dark: DARK,
  light: { ...DARK, ...declared(':root[data-theme="light"] #base,\n:root[data-theme="light"] #editors') },
}

// A value with each variable it names put in, as the page's computed style gives it
function handed(look: Look, tokens: Tokens | null): Record<string, string> {
  const set = { ...SHEET[look], ...themeStyle(tokens === null ? null : { tokens }, look).variables }
  const resolve = (value: string): string => value.replace(/var\((--[a-z0-9-]+)\)/g, (_, name: string) => resolve(set[name]!))
  return Object.fromEntries(Object.entries(set).map(([name, value]) => [name, resolve(value)]))
}

const ratio = (colors: Record<string, string>, text: string, ground: string) => contrast(colors[`--hetu-color-${text}`]!, colors[`--hetu-color-${ground}`]!)

const LOOKS: readonly Look[] = ['dark', 'light']

describe('the colors a plugin is handed', () => {
  // The text and ground pairs the shipped plugins draw: Files, Search and Note history put fg on selection
  it.each(LOOKS)('keeps every pair the shipped plugins use readable in hetu\'s own %s look', look => {
    const colors = handed(look, null)
    for (const [text, ground] of [['fg', 'bg'], ['fg', 'surface'], ['fg', 'selection'], ['muted', 'bg'], ['muted', 'surface']]) {
      expect(ratio(colors, text!, ground!), `${text} on ${ground}`).toBeGreaterThanOrEqual(MIN_CONTRAST)
    }
    // A selected row still shows as one
    expect(colors['--hetu-color-selection']).not.toBe(colors['--hetu-color-bg'])
  })

  const themes: [string, Tokens][] = [
    ['the night theme', nightManifest.theme.tokens],
    ['text and ground alone, light', { 'color-fg': '#000000', 'color-bg': '#ffffff' }],
    ['text and ground alone, dark', { 'color-fg': '#eeeeee', 'color-bg': '#101010' }],
    ['a selection the text\'s own color', { 'color-fg': '#eeeeee', 'color-bg': '#101010', 'color-selection': '#eeeeee' }],
    ['a selection alone the text is lost on', { 'color-selection': '#888888' }],
    ['text a mid gray', { 'color-fg': '#777777', 'color-bg': '#000000' }],
    ['text the ground\'s own color', { 'color-fg': '#202020', 'color-bg': '#202020' }],
  ]

  it.each(themes)('keeps the text readable on the selection under %s, dark and light', (_, tokens) => {
    for (const look of LOOKS) expect(ratio(handed(look, tokens), 'fg', 'selection'), look).toBeGreaterThanOrEqual(MIN_CONTRAST)
  })

  it('keeps a theme\'s selection while the text reads on it', () => {
    expect(handed('dark', nightManifest.theme.tokens)['--hetu-color-selection']).toBe('#264f78')
  })

  // main writes the variables into a stylesheet and refuses the whole call for one value it won't
  it.each(LOOKS)('are values main takes, in the %s look', look => {
    const faint = { 'color-editor-fg': '#00fc05', 'color-editor-bg': '#bb0069' }
    for (const tokens of [null, faint]) expect(coreActions['editor.theme'].args.safeParse({ variables: handed(look, tokens) }).error?.issues).toBeUndefined()
  })
})

// The classes drawn in tones of an ink over a ground sit on the note's own two colors
describe('the note\'s tones', () => {
  const note = css.split('\n.editor {')[1]!.split('\n}')[0]!
  const named = (property: string) => new RegExp(`^\\s*${property}:\\s*var\\((--hetu-color-[a-z-]+)\\);$`, 'm').exec(note)?.[1]
  // What .editor mixes from: its own two, else what it inherits from the layer, which are the theme's general two
  const pair = (colors: Record<string, string>) => [colors[named('--i') ?? '--hetu-color-fg']!, colors[named('--g') ?? '--hetu-color-bg']!] as const
  const mixed = (ink: string, ground: string, part: number) => `#${[1, 3, 5].map(at => Math.round(part * Number.parseInt(ink.slice(at, at + 2), 16) + (1 - part) * Number.parseInt(ground.slice(at, at + 2), 16)).toString(16).padStart(2, '0')).join('')}`
  // The sheet's second rank: seven tenths of the ink over the ground
  const tone = (ink: string, ground: string) => mixed(ink, ground, 0.7)

  const themes: [string, Tokens][] = [
    ['text the ground\'s own color and a readable editor pair', { 'color-fg': '#101010', 'color-bg': '#101010', 'color-editor-fg': '#f0f0f0', 'color-editor-bg': '#101010' }],
    ['an editor pair refused', { 'color-fg': '#111111', 'color-bg': '#131313', 'color-editor-fg': '#fefefe', 'color-editor-bg': '#ffffff' }],
    ['a light theme with a dark editor', { 'color-fg': '#000000', 'color-bg': '#ffffff', 'color-editor-fg': '#eeeeee', 'color-editor-bg': '#101010' }],
  ]

  it.each(themes)('mixes from the note\'s two colors under %s, dark and light', (_, tokens) => {
    for (const look of LOOKS) {
      const colors = handed(look, tokens)
      const [ink, ground] = pair(colors)
      expect([ink, ground], look).toEqual([colors['--hetu-color-editor-fg'], colors['--hetu-color-editor-bg']])
      expect(contrast(tone(ink, ground), ground), look).toBeGreaterThanOrEqual(MIN_CONTRAST)
    }
  })

  // What each rule for something in the note declares
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selector: selector!.trim(), body: body! }))
  const drawn = rules.filter(({ selector }) => selector.includes('.cm-')).flatMap(({ selector, body }) => body.split(';').filter(each => each.includes(':')).map(each => {
    const [property, ...value] = each.split(':')
    return { selector, property: property!.trim(), value: value.join(':').trim() }
  }))

  // The pair, a tone of it, the link's color or what stands in for a tone too faint, which the theme's check holds
  it('are all it is drawn in but for a link\'s, whatever property names the color', () => {
    for (const kind of ['.cm-hetu-widget', '.cm-hetu-muted', '.cm-hetu-line-front', '.editor .cm-line.cm-hetu-line-quote']) expect(drawn.filter(({ selector, property }) => selector === kind && property === 'color')).toHaveLength(1)
    // No color written out and no variable but the note's colors, its fonts and the height of its rows
    const known = /var\(--hetu-color-editor-rule, var\(--t14\)\)|var\(--(?:t5|t14|t70|second|second-on-highlight|on-highlight|hetu-color-editor-(?:fg|bg|link)|hetu-font-(?:title|editor)|R)\)|calc\(/g
    // A name for a color can stand in these alone, so they hold the words for lines and nothing else
    const colored = /color|background|border|outline|shadow|decoration|emphasis|rule|fill|stroke|image/
    // And nothing makes one fainter than it is
    const faint = /opacity|filter|mask|blend/
    const plain = (value: string) => value.split(/\s+/).every(word => /^(?:|none|solid|dashed|dotted|wavy|underline|line-through|collapse|\d+(?:px)?)$/.test(word))
    expect(drawn.filter(({ property, value }) => {
      const rest = value.replaceAll(known, '')
      return (property.startsWith('--') && property !== '--on-highlight' && property !== '--second') || faint.test(property) || /#|[a-z-]\(/i.test(rest) || (colored.test(property) && !plain(rest))
    })).toEqual([])
    // None is hidden from this in a rule within a rule, and the tones are the sheet's
    expect(rules.filter(({ selector }) => selector.includes(';') || selector.includes('&'))).toEqual([])
    expect(css).not.toMatch(/--t\d+\s*:/)
    // The colors a tone gives way to are set for the whole note once, and nowhere else but by the note's own rules below
    const named = rules.filter(({ selector }) => !selector.includes('.cm-')).flatMap(({ selector, body }) => [...body.matchAll(/(--(?:second|second-on-highlight|on-highlight)):\s*([^;]*);?/g)].map(([, property, value]) => [selector, property, value]))
    expect(named).toEqual([
      ['.editor', '--second', 'var(--hetu-color-editor-second, var(--t70))'],
      ['.editor', '--second-on-highlight', 'var(--hetu-color-editor-second-on-highlight, var(--t70))'],
      ['.editor', '--on-highlight', 'var(--i)'],
    ])
    // Text on a highlight is told its color by each rule that gives one and by no other, and second rank within one is too
    expect(drawn.filter(({ property }) => property === '--second')).toEqual([{ selector: '.cm-hetu-highlight', property: '--second', value: 'var(--second-on-highlight)' }])
    const told = drawn.filter(({ property }) => property === '--on-highlight')
    const giving = drawn.filter(({ selector, property }) => property === 'color' && /cm-(?:hetu|native)-/.test(selector) && selector !== '.cm-hetu-highlight')
    expect(told).toEqual(giving.map(({ selector, value }) => ({ selector, property: '--on-highlight', value: value === 'var(--second)' ? 'var(--second-on-highlight)' : value })))
  })

  // The colors theme.ts sets in place of a tone, and none of them where every tone is readable
  const faint = (tokens: Tokens, look: Look = 'dark') => Object.entries(themeStyle({ tokens }, look).variables).filter(([name]) => /-(?:second|second-on-highlight|rule)$/.test(name))

  it('are the sheet\'s own in hetu\'s two looks and under a theme they read in', () => {
    for (const look of LOOKS) expect(faint({ radius: '6px' }, look)).toEqual([])
    expect(faint(nightManifest.theme.tokens)).toEqual([])
    expect(faint({ 'color-fg': '#f8f8f2', 'color-bg': '#282a36' })).toEqual([])
  })

  it('give way one by one, each only where it is too faint', () => {
    expect(faint({ 'color-fg': '#d8dee9', 'color-bg': '#2e3440' })).toEqual([['--hetu-color-editor-second-on-highlight', '#d8dee9']])
    expect(faint({ 'color-fg': '#839496', 'color-bg': '#002b36' })).toEqual([
      ['--hetu-color-editor-second', '#839496'], ['--hetu-color-editor-second-on-highlight', '#839496'], ['--hetu-color-editor-rule', mixed('#839496', '#002b36', share('t70'))],
    ])
  })

  const share = (name: string) => Number(new RegExp(`--${name}: color-mix\\(in srgb, var\\(--i\\) (\\d+)%, var\\(--g\\)\\);`).exec(sheet)![1]) / 100

  // A widget nobody can see would still count as seen to the rules on hidden text, and so would a line hidden under a rule.
  // The second rank keeps 4.5 to 1 wherever the ink itself does and is the ink where it can't
  it('keep the second rank and a rule\'s line in sight under any pair the theme\'s check takes', () => {
    let seed = 1965
    const next = () => (seed = (seed * 1664525 + 1013904223) % 2 ** 32) / 2 ** 32
    const any = () => `#${[0, 0, 0].map(() => Math.floor(next() * 256).toString(16).padStart(2, '0')).join('')}`
    // The lowest a search of the pairs found, on the ground and on each fill, light on dark and dark on light
    const pairs = [['#00fc05', '#bb0069'], ['#6e7868', '#ffffd1'], ['#0dfc69', '#b70087'], ['#527137', '#c2f878'], ['#a7d9bf', '#4d5c4f'], ['#7a7163', '#edffc2']]
    while (pairs.length < 20_000) pairs.push([any(), any()])
    let taken = 0
    // Asked once at the end, since a check for each of the pairs is most of the test's time
    const faded: string[] = []
    for (const [fg, bg] of pairs) {
      const { variables, editorFallback } = themeStyle({ tokens: { 'color-editor-fg': fg!, 'color-editor-bg': bg! } })
      if (editorFallback) continue
      taken++
      const [ink, ground] = [variables['--hetu-color-editor-fg']!, variables['--hetu-color-editor-bg']!]
      const tone = mixed(ink, ground, share('t70'))
      const second = variables['--hetu-color-editor-second'] ?? tone
      for (const [color, under] of [[second, 0], [second, share('t5')], [variables['--hetu-color-editor-second-on-highlight'] ?? tone, share('t14')]] as const) {
        const fill = mixed(ink, ground, under)
        const held = contrast(color, fill)
        if (held <= 3 || (color !== ink && held < MIN_CONTRAST)) faded.push(`${ink} on ${ground}, the fill ${under}: ${held}`)
      }
      const line = contrast(variables['--hetu-color-editor-rule'] ?? mixed(ink, ground, share('t14')), ground)
      if (line < 1.3) faded.push(`a rule, ${ink} on ${ground}: ${line}`)
    }
    expect(faded).toEqual([])
    expect(taken).toBeGreaterThan(1000)
  })
})
