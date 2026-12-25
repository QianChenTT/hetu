import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildMain } from '../build/main.ts'
import { tempDir } from './temp-dir.ts'

// The look's sheet and what the trusted window's own stylesheet may hold. How the window draws is end to end

const core = path.join(import.meta.dirname, '..')
const read = (...at: string[]) => readFile(path.join(core, ...at), 'utf8')
const sheet = () => read('sdk', 'hetu.css')
const own = async () => (await read('frontend', 'trusted', 'trusted.css')).replaceAll(/\/\*[^]*?\*\//g, '')
// Each color a stylesheet's root gives outright by its name, the first one written
const colors = (css: string) => Object.fromEntries([...css.matchAll(/--((?:ground|ink|ok|warn|deny)(?:-x)?):\s*(?:var\([\w-]+,\s*)?(#[0-9a-f]{3,6})/g)].reverse().map(([, name, color]) => [name, color]))

// The build names docs/ for the faces' folder alone: its one definition, and the one copy of that folder whole
function reachesDocs(build: string): boolean {
  const rest = build
    .replace("const FONTS = path.join(core, '..', 'docs', 'fonts')", '')
    .replace("await cp(FONTS, path.join(to, 'fonts'), { recursive: true })", '')
  return /\bFONTS\b|['"`/]docs['"`/]/.test(rest)
}

describe('the look’s sheet', () => {
  it('is copied beside the trusted page, which links it before its own', async () => {
    const out = await tempDir('hetu-look-')
    await buildMain(out)
    const built = path.join(out, 'frontend', 'trusted')
    expect(await readFile(path.join(built, 'hetu.css'), 'utf8')).toBe(await sheet())
    const linked = [...(await readFile(path.join(built, 'index.html'), 'utf8')).matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map(match => match[1])
    expect(linked).toEqual(['hetu.css', 'trusted.css'])
  })

  // The faces the sheet names are the one thing the build takes from docs/
  it('is read from docs/ by nothing in the build but the faces\' folder', async () => {
    const build = await read('build', 'main.ts')
    expect(reachesDocs(build)).toBe(false)
    // A second path under docs/, by name or out of the faces' folder
    expect(reachesDocs(`${build}\nawait copyFile(path.join(FONTS, '..', 'hetu.css'), to)`)).toBe(true)
    expect(reachesDocs(`${build}\nawait copyFile(path.join(core, '..', 'docs', 'hetu.css'), to)`)).toBe(true)
  })
})

describe('the trusted window’s own stylesheet', () => {
  it('fixes the profile’s dark colors, hues and their swapped values and holds no other color', async () => {
    const css = await own()
    const light = colors(await sheet())
    expect(Object.keys(light).sort()).toEqual(['deny', 'deny-x', 'ground', 'ink', 'ok', 'ok-x', 'warn', 'warn-x'])
    const dark = { ground: '#000', ink: '#fff', ok: '#00d26a', warn: '#ffd400', deny: '#ff4d4d', 'ok-x': '#006e31', 'warn-x': '#6e5800', 'deny-x': '#b8141a' }
    expect(colors(css)).toEqual(dark)
    expect(css).toContain('color-scheme: dark')
    const used = [...css.matchAll(/#[0-9a-f]{3,8}|(?:rgba?|hsla?|oklch|oklab|lab|lch|color)\([^)]*\)/gi)].map(([color]) => color)
    expect(used.filter(color => !Object.values(dark).includes(color))).toEqual([])
    expect(css).not.toMatch(/(?:white|black|red|orange|yellow|green|blue|gr[ae]y|silver)\s*[;!}]/)
  })

  it('takes the eight colours the sheet names, each in both themes', async () => {
    const names = ['ground', 'ink', 'ok', 'warn', 'deny', 'ok-x', 'warn-x', 'deny-x']
    const css = (await sheet()).replaceAll(/\/\*[^]*?\*\//g, '')
    const block = (selector: string) => css.slice(css.indexOf(`${selector} {`)).split('}')[0] ?? ''
    for (const selector of [':root, [data-theme]', ':root[data-theme=light], [data-theme=light]']) {
      const body = block(selector)
      expect(names.filter(name => !new RegExp(`--${name}:`).test(body)), selector).toEqual([])
    }
  })

  it('holds no radius, shadow, gradient, weight, motion or opacity, and no font or file of its own', async () => {
    expect(await own()).not.toMatch(/border-radius|box-shadow|text-shadow|gradient\(|font-weight|\bbold\b|transition|animation|opacity|@font-face|url\(/)
  })

  // A press reaches 4 px past what is drawn and its fill stays on the drawn part, and every word of an id is read
  it('lets a press reach past its fill, wraps a fold’s name anywhere and lets a tab’s mark go under its name', async () => {
    const css = await own()
    expect(css).toContain('button:not([role="tab"]) { padding-block: 4px; margin-block: -4px; background-clip: content-box; }')
    // A shorthand would set the clip back to the border box and light the whole hit area
    expect([...css.matchAll(/([^{}]*button[^{}]*)\{([^{}]*)\}/g)].filter(([, , body]) => /(?:^|[;\s])background:/.test(body!)).map(([, selector]) => selector!.trim())).toEqual([])
    const rule = (selector: string) => new RegExp(`(?:^|\n)${selector.replaceAll('.', '\\.')}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? ''
    expect(rule('button.twist-name')).toContain('overflow-wrap: anywhere')
    expect(rule('.tab.tab')).toContain('flex-wrap: wrap')
    expect(rule('.tab .mark')).toContain('overflow-wrap: normal')
  })

  it('cuts no text', async () => {
    const rules = [...(await own()).matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, , body]) => /text-overflow|overflow: hidden|white-space: nowrap/.test(body!))
    // The status line, which is read out and not drawn
    expect(rules.map(([, selector]) => selector!.trim())).toEqual(['.status'])
  })
})
