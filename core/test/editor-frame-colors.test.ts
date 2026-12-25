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
    const variables = handed(look, null)
    expect(coreActions['editor.theme'].args.safeParse({ variables }).error?.issues).toBeUndefined()
  })
})

// The classes drawn in tones of an ink over a ground sit on the note's own two colors
describe('the note\'s tones', () => {
  const note = css.split('\n.editor {')[1]!.split('\n}')[0]!
  const named = (property: string) => new RegExp(`^\\s*${property}:\\s*var\\((--hetu-color-[a-z-]+)\\);$`, 'm').exec(note)?.[1]
  // What .editor mixes from: its own two, else what it inherits from the layer, which are the theme's general two
  const pair = (colors: Record<string, string>) => [colors[named('--i') ?? '--hetu-color-fg']!, colors[named('--g') ?? '--hetu-color-bg']!] as const
  // The sheet's second rank: seven tenths of the ink over the ground
  const tone = (ink: string, ground: string) => `#${[1, 3, 5].map(at => Math.round(0.7 * Number.parseInt(ink.slice(at, at + 2), 16) + 0.3 * Number.parseInt(ground.slice(at, at + 2), 16)).toString(16).padStart(2, '0')).join('')}`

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
})
