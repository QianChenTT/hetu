import { editorColors, linkColor, type ThemeSpec, themeVariables } from '../../api/ui.ts'
import type { Look } from './settings.ts'

// The note's two colors in hetu's own look, as shell.css draws them with no theme picked
const OWN: Readonly<Record<Look, { fg: string, bg: string }>> = { dark: { fg: '#ffffff', bg: '#000000' }, light: { fg: '#000000', bg: '#ffffff' } }

// A theme as the drawer sets it: a CSS variable per token on the base layer and the editor, never on the core layer.
// The editor's text keeps 4.5 to 1 against its background whatever the theme says, else both fall back to hetu's in the
// look picked. Links keep it too
export function themeStyle(spec: ThemeSpec | null, look: Look = 'dark'): { variables: Record<string, string>, editorFallback: boolean } {
  if (spec === null) return { variables: {}, editorFallback: false }
  const variables = themeVariables(spec.tokens)
  const editor = editorColors(spec.tokens, OWN[look])
  variables['--hetu-color-editor-fg'] = editor.fg
  variables['--hetu-color-editor-bg'] = editor.bg
  variables['--hetu-color-editor-link'] = linkColor(spec.tokens, editor)
  return { variables, editorFallback: !editor.ok }
}
