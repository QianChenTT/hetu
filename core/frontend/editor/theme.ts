import { contrast, editorColors, linkColor, MIN_CONTRAST, type ThemeSpec, themeVariables } from '../../api/ui.ts'
import type { Look } from './settings.ts'

// The note's two colors in hetu's own look, as shell.css draws them with no theme picked
const OWN: Readonly<Record<Look, { fg: string, bg: string }>> = { dark: { fg: '#ffffff', bg: '#000000' }, light: { fg: '#000000', bg: '#ffffff' } }

// A share of the ink over the ground, both in the token grammar's hex
function mix(ink: string, ground: string, share: number): string {
  const channels = (hex: string) => (hex.length === 4 ? [...hex.slice(1)].map(digit => digit + digit) : hex.slice(1).match(/../g)!).map(pair => Number.parseInt(pair, 16))
  const under = channels(ground)
  return `#${channels(ink).map((value, at) => Math.round(share * value + (1 - share) * under[at]!).toString(16).padStart(2, '0')).join('')}`
}

// A selected row in a plugin's frame or nodes is the text color on the selection color. The theme's selection while the
// text reads on it, else a fifth of the text color over the ground, else black or white, one of which every color reads on
function selectionColor(fg: string, bg: string, picked: string | undefined): string {
  const held = [picked, mix(fg, bg, 0.2)].find(color => color !== undefined && contrast(fg, color) >= MIN_CONTRAST)
  return held ?? (contrast(fg, '#000000') > contrast(fg, '#ffffff') ? '#000000' : '#ffffff')
}

// The tones shell.css mixes for the note's second rank and a rule's line, as shares of its ink. The page draws them itself
// while they show, so only what a theme makes too faint is set: the second rank takes the ink where it falls under 4.5 to
// 1, on the ground and code's fill or on a highlight, and a rule's line the second rank's tone, 2.3 to 1 at the least
const SECOND = 0.7
const FILL = 0.05
const LINE = 0.14
const MIN_LINE = 1.3

function faintColors({ fg, bg }: { fg: string, bg: string }): Record<string, string> {
  const second = mix(fg, bg, SECOND)
  const reads = (...shares: number[]) => shares.every(share => contrast(second, mix(fg, bg, share)) >= MIN_CONTRAST)
  return {
    ...reads(0, FILL) ? {} : { '--hetu-color-editor-second': fg },
    ...reads(LINE) ? {} : { '--hetu-color-editor-second-on-highlight': fg },
    ...contrast(mix(fg, bg, LINE), bg) >= MIN_LINE ? {} : { '--hetu-color-editor-rule': second },
  }
}

// A theme as the drawer sets it: a CSS variable per token on the base layer and the editor, never on the core layer.
// The editor's text keeps 4.5 to 1 against its background whatever the theme says, else both fall back to hetu's in the
// look picked. Links keep it too, and so do the second rank and the text on the selection
export function themeStyle(spec: ThemeSpec | null, look: Look = 'dark'): { variables: Record<string, string>, editorFallback: boolean } {
  if (spec === null) return { variables: {}, editorFallback: false }
  const variables = themeVariables(spec.tokens)
  const editor = editorColors(spec.tokens, OWN[look])
  variables['--hetu-color-editor-fg'] = editor.fg
  variables['--hetu-color-editor-bg'] = editor.bg
  variables['--hetu-color-editor-link'] = linkColor(spec.tokens, editor)
  Object.assign(variables, faintColors(editor))
  const { 'color-fg': fg, 'color-bg': bg, 'color-selection': selection } = spec.tokens
  // With none of the three named, the sheet's own selection stands
  if ((fg ?? bg ?? selection) !== undefined) variables['--hetu-color-selection'] = selectionColor(fg ?? OWN[look].fg, bg ?? OWN[look].bg, selection)
  return { variables, editorFallback: !editor.ok }
}
