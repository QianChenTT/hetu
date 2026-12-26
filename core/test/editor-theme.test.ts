import { describe, expect, it } from 'vitest'
import { DEFAULT_LINK_COLOR, linkColor } from '../api/ui.ts'
import { themeStyle } from '../frontend/editor/theme.ts'

describe('a theme as the drawer sets it', () => {
  it('sets nothing for no theme', () => {
    expect(themeStyle(null)).toEqual({ variables: {}, editorFallback: false })
  })

  it('sets a variable for each token, the editor\'s colors among them', () => {
    expect(themeStyle({ tokens: { 'color-bg': '#101010', 'color-fg': '#f0f0f0', radius: '6px' } })).toEqual({
      variables: {
        '--hetu-color-bg': '#101010', '--hetu-color-fg': '#f0f0f0', '--hetu-radius': '6px', '--hetu-color-selection': '#3d3d3d',
        '--hetu-color-editor-fg': '#f0f0f0', '--hetu-color-editor-bg': '#101010', '--hetu-color-editor-link': '#f0f0f0',
      },
      editorFallback: false,
    })
  })

  it('draws the editor in the colors of hetu\'s look, dark or light, when the theme\'s fall under 4.5 to 1, and says so', () => {
    const spec = { tokens: { 'color-editor-fg': '#fefefe', 'color-editor-bg': '#ffffff', 'color-accent': '#ff0000' } }
    expect(themeStyle(spec)).toEqual({
      variables: { '--hetu-color-accent': '#ff0000', '--hetu-color-editor-fg': '#ffffff', '--hetu-color-editor-bg': '#000000', '--hetu-color-editor-link': '#ff0000' },
      editorFallback: true,
    })
    expect(themeStyle(spec, 'light').variables).toMatchObject({ '--hetu-color-editor-fg': '#000000', '--hetu-color-editor-bg': '#ffffff', '--hetu-color-editor-link': DEFAULT_LINK_COLOR })
  })

  it('keeps the editor in the look\'s colors under a theme that names none, and pairs a theme\'s one color with the look\'s other', () => {
    expect(themeStyle({ tokens: { radius: '6px' } }, 'dark').variables).toMatchObject({ '--hetu-color-editor-fg': '#ffffff', '--hetu-color-editor-bg': '#000000' })
    expect(themeStyle({ tokens: { radius: '6px' } }, 'light').variables).toMatchObject({ '--hetu-color-editor-fg': '#000000', '--hetu-color-editor-bg': '#ffffff' })
    expect(themeStyle({ tokens: { 'color-fg': '#eeeeee' } }, 'dark')).toMatchObject({ editorFallback: false, variables: { '--hetu-color-editor-fg': '#eeeeee', '--hetu-color-editor-bg': '#000000' } })
  })

  it('draws links in the accent while it keeps 4.5 to 1 on the editor, else hetu\'s link color, else the text color', () => {
    expect(linkColor({ 'color-accent': '#8ab4f8' }, { fg: '#e8e8e8', bg: '#101010' })).toBe('#8ab4f8')
    expect(linkColor({ 'color-accent': '#202020' }, { fg: '#e8e8e8', bg: '#101010' })).toBe('#e8e8e8')
    expect(linkColor({ 'color-accent': '#ffff00' }, { fg: '#1f1f1f', bg: '#ffffff' })).toBe(DEFAULT_LINK_COLOR)
    expect(linkColor({}, { fg: '#1f1f1f', bg: '#ffffff' })).toBe(DEFAULT_LINK_COLOR)
    expect(themeStyle({ tokens: { 'color-editor-bg': '#101010', 'color-editor-fg': '#e8e8e8', 'color-accent': '#8ab4f8' } }).variables['--hetu-color-editor-link']).toBe('#8ab4f8')
  })
})
