import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// The look's sheet, the one file hetu's windows and each plugin's build take. How it draws is end to end

const core = path.join(import.meta.dirname, '..')
const read = (...at: string[]) => readFile(path.join(core, ...at), 'utf8')

describe('the look’s sheet', () => {
  it('is the one the gallery shows, byte for byte', async () => {
    expect(await read('sdk', 'hetu.css')).toBe(await read('..', 'docs', 'hetu.css'))
  })

  it('is exported by the SDK', async () => {
    expect((JSON.parse(await read('sdk', 'package.json')) as { exports: Record<string, string> }).exports['./hetu.css']).toBe('./hetu.css')
  })

  it('carries V1’s drawing for each part V2 leaves open, focus included', async () => {
    const css = (await read('sdk', 'hetu.css')).replaceAll(/\/\*[^]*?\*\//g, '').replaceAll(/\s+/g, ' ')
    const rules = [
      // focus is one ring of ink
      ':focus-visible { outline: 2px solid var(--i); outline-offset: -2px; }',
      // the current item
      ':is([role=option], [role=treeitem], .rows > li):is([aria-selected=true], [aria-current=true])::before { content: "\\203a" / ""; }',
      ':is([role=option], [role=treeitem], [role=row], .rows > li):is([aria-selected=true], [aria-current=true]) { background: var(--t10); }',
      // the current tab
      '[role=tab][aria-selected=true] { color: var(--i); box-shadow: inset 0 -2px var(--i); }',
      // a link
      'a { color: inherit; text-decoration: underline; text-underline-offset: 3px; }',
      // the rule between groups
      'hr { border: 0; border-top: 1px solid var(--t14); margin: calc(var(--R) / 2) 0 calc(var(--R) / 2 - 1px); }',
      // a changed line
      '.add { background: color-mix(in srgb, var(--s-ok) 14%, var(--g)); }',
      '.del { background: color-mix(in srgb, var(--s-deny) 14%, var(--g)); }',
      // a refused field
      '.field:has([aria-invalid=true])::before, .field:has([aria-invalid=true])::after { color: var(--s-deny); }',
      // what gives way first
      '@container (width < 21.6rem) { .hint { display: none; } }',
      '@container (width < 15.6rem) { .meta:not(.sorted) { display: none; } }',
      // the foot line
      '.foot { border-top: 1px solid var(--t14); padding: calc(var(--R) / 4) 2ch; overflow-wrap: anywhere; }',
      // waiting
      '.spin::before { content: "|" / ""; animation: hetu-spin .5s step-end infinite; }',
    ]
    expect(rules.filter(rule => !css.includes(rule))).toEqual([])
  })
})
