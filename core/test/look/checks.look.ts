import type { Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { cleanup } from '../e2e/helpers.ts'
import { checks } from './checks.ts'
import type { Options } from './layout.ts'
import { blankPage, LOOK } from './page.ts'

// Each check on a page of docs/hetu.css it passes and on that page with one fault planted, which it names

let page: Page
let html = ''
beforeAll(async () => { page = await blankPage(() => html) })
afterAll(cleanup)

const OPTIONS: Options = { notes: '.note', reads: '.reads, .foot', names: '.name' }
const row = (name: string, meta: string) => `<li role="option"><span class="name">${name}</span><span class="meta">${meta}</span></li>`
const CLEAN = `
<div class="pane">
  <div role="tablist"><button role="tab" aria-selected="true">Files</button><button role="tab">Search</button></div>
  <label class="field"><input placeholder="Filter"></label>
  <ul role="listbox">${row('Bread.md', '2m')}${row('Reading list.md', '2026-11-18')}
    <li role="option" aria-selected="true"><span class="name">old-index</span><span data-status="warn">BROKEN</span><span class="meta">6d</span></li>
    <li role="treeitem"><span class="twist">[-] </span><span class="name">Notes</span></li>
  </ul>
  <div class="swap pad">Security <span class="muted">window</span> <span data-status="deny">DENY</span></div>
  <p class="pad"><span class="badge">agent</span></p>
  <div class="pad"><p class="del">- one hour</p><p class="add">+ twelve hours</p></div>
  <label class="field"><input aria-invalid="true" value="ten"></label><p><span data-status="deny">REFUSED</span> not a number</p>
  <button role="switch" aria-checked="true"><span>Wrap lines</span></button><button role="radio"><span>Dark</span></button>
  <p class="muted reads pad">Searching <span class="spin"></span> a line that is read and wraps when it has no room</p>
  <div class="foot"><div class="actions"><button><span>New</span></button><button aria-disabled="true"><span>Delete…</span></button><kbd>[CTRL-S]</kbd></div></div>
  <hr>
  <div role="separator" aria-orientation="horizontal" tabindex="0"></div>
  <div class="note pad"><h1>Bread</h1><p>Let it <b>rest</b> for <mark>twelve hours</mark></p><h4>Flour</h4></div>
</div>`

const APART = '<p>&nbsp;</p><p>&nbsp;</p>'
// The check, what is planted and what it says. A fault is markup after the clean page's, its style and then its element
const faults: [keyof typeof checks, string, string, RegExp][] = [
  ['V1', 'a low target', '<style>.t { height: 20px }</style><button class="t"><span>Low</span></button>', /button\.t "Low": a target of [\d.]+ by 20 px/],
  ['V1', 'a control of its own height', '<style>.t { height: 30px }</style><button class="t"><span>High</span></button>', /button\.t "High": 30 px high, not whole rows of 24/],
  ['V1', 'a button drawn 32 px tall', '<style>.t { height: 32px }</style><button class="t"><span>Tall</span></button>', /button\.t "Tall": 32 px high, not whole rows of 24/],
  ['V1', 'a hit area grown with its fill drawn whole', '<style>.t { height: auto; padding-block: 4px; margin-block: -4px }</style><button class="t"><span>Grown</span></button>', /button\.t "Grown": 32 px high, not whole rows of 24/],
  ['V1', 'a hit area grown by a gap of 10 px', '<style>.t { height: auto; padding-block: 10px; margin-block: -10px; background-clip: content-box }</style><button class="t"><span>Wide</span></button>', /button\.t "Wide": (padding-top|margin-top) 10 px/],
  ['V1', 'a gap of its own', '<style>.t { margin-top: 10px }</style><p class="t">Text</p>', /p\.t "Text": margin-top 10 px/],
  ['V1', 'a gap of its own in a column', '<style>.t { display: flex; flex-direction: column; gap: 10px }</style><div class="t"><p>One</p><p>Two</p></div>', /div\.t "One": row-gap 10 px/],
  ['V1', 'a line of its own', '<style>.t { line-height: 1.4 }</style><p class="t">Text</p>', /p\.t "Text": line-height 16\.8px/],
  ['V2', 'a second size', '<style>.t { font-size: 11px }</style><p class="t">Small</p>', /p\.t "Small": text of 11px beside 12px/],
  ['V2', 'bold', '<style>.t { font-weight: 700 }</style><p class="t">Bold</p>', /p\.t "Bold": weight 700/],
  ['V2', 'a weight of 600 where nothing says strong', '<style>.t { font-weight: 600 }</style><p class="t">Heavy</p>', /p\.t "Heavy": weight 600/],
  ['V3', 'a literal gray', '<style>.t { color: #808080 }</style><p class="t">Gray</p>', /p\.t "Gray": color #808080/],
  ['V3', 'a line in a color of its own', '<style>.t { border: 1px solid #3366cc }</style><p class="t">Line</p>', /p\.t "Line": border-top-color #3366cc/],
  ['V3', 'a gray by opacity', '<style>.t { opacity: .5 }</style><p class="t">Faint</p>', /p\.t "Faint": opacity 0\.5/],
  ['V3', 'ink let through', '<style>.t { color: rgb(10 10 10 / .6) }</style><p class="t">Thin</p>', /p\.t "Thin": color .* at 0\.6/],
  ['V3', 'a color in a syntax it can\'t read', '<style>.t { border: 1px solid oklch(.6 .2 30) }</style><p class="t">Line</p>', /p\.t "Line": border-top-color oklch\(.*, which can't be read/],
  ['V3', 'a rule of 1 px in a literal', '<style>.t { border-color: #3366cc }</style><hr class="t">', /hr\.t: border-top-color #3366cc/],
  ['V3', 'a checkbox of the browser', '<label><input type="checkbox"> Yes</label>', /input: drawn by the browser/],
  ['V4', 'tone 40 for text', '<style>.t { color: var(--t40) }</style><p class="t">Weak</p>', /p\.t "Weak": 2\.\d+ to 1 on #ffffff, light/],
  ['V4', 'the fill of a box behind the text and not around it', '<style>.b { height: 24px; background: var(--i) } .t { position: relative; margin-top: -24px }</style><div class="b"></div><p class="t">Lost</p>', /p\.t "Lost": 1\.00 to 1 on #000000, light/],
  ['V4', 'text weak in the dark alone', '<style>.t { color: #6e5800 }</style><p class="t">Dark</p>', /^p\.t "Dark": \d\.\d+ to 1 on #000000, dark$/],
  ['V4', 'a weak placeholder', '<style>.t ::placeholder { color: var(--t40) !important }</style><label class="field t"><input placeholder="Weak"></label>', /input "Weak": [23]\.\d+ to 1/],
  ['V4', 'a color in a syntax it can\'t read', '<style>.t { color: color(display-p3 .9 .9 .9) }</style><p class="t">Pale</p>', /p\.t "Pale": NaN to 1/],
  ['V5', 'a hue on a sentence', `${APART}<p data-status="deny">it went wrong</p>`, /p "it went wrong": color #b8141a with no word beside it/],
  ['V5', 'a hue with its word out of sight', `<style>.t { border: 1px solid var(--s-ok); overflow: hidden; height: 24px } .t span { display: block; margin-top: 24px }</style>${APART}<div class="t">Text<span data-status="ok">FITS</span></div>`, /div\.t "Text": border-top-color #006e31 with no word/],
  ['V5', 'a word past 8 letters', `${APART}<p data-status="warn">UNPROTECTED</p>`, /p "UNPROTECTED": color #6e5800 with no word/],
  ['V5', 'a tint with no sign', '<p class="del">one hour</p>', /p\.del "one hour": a tint with no \+ or -/],
  ['V5', 'a color in a syntax it can\'t read', '<style>.t { color: oklab(.6 .2 .1) }</style><p class="t">red</p>', /p\.t "red": color oklab\(.*, which can't be read/],
  ['V7', 'a status in brackets', '<ul role="listbox"><li role="option"><span class="name">a</span><span data-status="warn">[BROKEN]</span></li></ul>', /span "\[BROKEN\]": a bracket on a status/],
  ['V7', 'a writer in brackets', '<p>[Ana]</p>', /p "\[Ana\]": a bracket on what can't be pressed/],
  ['V7', 'the current tab in brackets', '<div role="tablist"><button role="tab" aria-selected="true">[ Files ]</button></div>', /button\[tab\] "\[ Files \]": a bracket on a status, a label or a tab/],
  ['V7', 'a word with no air', '<style>.t::before { content: "[" !important } .t::after { content: "]" !important }</style><button class="t"><span>Save</span></button>', /button\.t "Save": \[Save\] with 0\.\d and -?0\.\d cells inside/],
  ['V7', 'a mark with air', '<style>.t::before { content: "[ x ]" !important }</style><button class="t" role="switch"><span>Wrap</span></button>', /button\.t\[switch\] "Wrap": \[x\] with [01]\.\d and [01]\.\d cells/],
  ['V7', 'too much air', '<style>.t { gap: 2ch }</style><button class="t"><span>Save</span></button>', /button\.t "Save": \[Save\] with [23]\.\d and [23]\.\d cells/],
  ['V7', 'disabled in brackets', '<style>.t::before { content: "[ " !important }</style><button class="t" aria-disabled="true"><span>Save</span></button>', /button\.t "Save"::before: a bracket on what is disabled/],
  ['V10', 'a row that wraps', '<style>li.t { white-space: normal; height: auto } .t .name { overflow-wrap: anywhere }</style><ul role="listbox"><li role="option" class="t"><span class="name">a</span></li></ul>', /^li\.t\[option\] "a-name.*": wraps, at 12 px$/],
  ['V10', 'a button that wraps in text that is read', '<style>.t { white-space: normal; height: auto; max-width: 64px }</style><p class="reads">Text <button class="t"><span>Find its release</span></button></p>', /^button\.t "Find.*": wraps, at 12 px$/],
  ['V10', 'a button that wraps at 18 px alone', '<style>.t { white-space: normal; height: auto; max-width: 160px }</style><button class="t"><span>Find its release</span></button>', /^button\.t "Find its.*": wraps, at 18 px$/],
  ['V10', 'words over each other', '<style>.t { margin-top: -16px }</style><p>Under</p><p class="t">Over</p>', /p "Under": overlaps p\.t "Over", at 12 px/],
  ['V10', 'a bracket cut', '<style>.t { overflow: hidden } .t button { max-width: none }</style><div class="t"><button><span>A label that has more words in it than cells</span></button></div>', /^button "A label.*"::after: the bracket \] is cut, at 12 px$/],
  ['V11', 'a transition', '<style>.t { transition: color .2s }</style><p class="t">Slow</p>', /p\.t "Slow": a transition of color/],
  ['V11', 'an animation that is no spinner', '<style>@keyframes t { to { margin-left: 8px } } .t { animation: t 1s infinite }</style><p class="t">Moves</p>', /p\.t "Moves": the animation t/],
  ['V11', 'a spinner with no steps', '<style>.t .spin::before { animation-timing-function: linear }</style><p class="t"><span class="spin"></span></p>', /span\.spin::before: the animation hetu-spin/],
  ['V12', 'a radius', '<style>.t { border-radius: 4px }</style><p class="t">Round</p>', /p\.t "Round": a radius of 4px/],
  ['V12', 'a shadow', '<style>.t { box-shadow: 0 2px 8px var(--i) }</style><p class="t">Lifted</p>', /p\.t "Lifted": a shadow/],
  ['V12', 'a gradient', '<style>.t { background: linear-gradient(var(--t5), var(--t14)) }</style><p class="t">Shaded</p>', /p\.t "Shaded": a gradient/],
  ['V13', 'columns lined up by counting characters', `<style>li.t { display: block; white-space: pre }</style><ul role="listbox">${[row('aaaa.md', '2m'), row('bbbb.md', '3d')].map(each => each.replace('<li', '<li class="t"').replace('</span><', '</span>    <')).join('')}</ul>`, /li\.t\[option\] ".*": span\.meta "3d" ends at/],
  ['V13', 'a column padded with spaces in a cell of its own width', `<style>.t .meta { width: 14ch; white-space: pre }</style><ul role="listbox" class="t">${row('a.md', '2m        ')}${row('b.md', '2026-11-18')}</ul>`, /span\.meta "2026-11-18" ends at/],
]

async function draw(fault = ''): Promise<void> {
  html = `<!doctype html><html lang="en" data-theme="light"><head><link rel="stylesheet" href="hetu.css"></head><body>${CLEAN}${fault}</body></html>`
  await page.goto(LOOK)
}

// A press may reach 4 px beyond what is drawn, the fill kept to the content box, so its drawn box is what the rows measure
it('V1 measures a press by its drawn box, not by the hit area around it', async () => {
  await draw('<style>.t { height: auto; padding-block: 4px; margin-block: -4px; background-clip: content-box }</style><button class="t"><span>Reach</span></button>')
  const { failures } = await checks.V1(page, OPTIONS)
  expect(failures.filter(failure => failure.includes('"Reach"'))).toEqual([])
})

describe.each(Object.keys(checks) as (keyof typeof checks)[])('%s', id => {
  it('passes the clean page', async () => {
    await draw()
    const { failures, examined } = await checks[id](page, OPTIONS)
    expect(failures).toEqual([])
    expect(examined).toBeGreaterThan(0)
  })

  it.each(faults.filter(([of]) => of === id))('%s catches %s', async (_id, _what, markup, says) => {
    await draw(markup)
    const { failures } = await checks[id](page, OPTIONS)
    expect(failures.filter(failure => says.test(failure)), failures.join('\n')).not.toEqual([])
  })
})

it.each(['V5', 'V7', 'V10', 'V13'] as const)('%s says it examined nothing on a page with nothing for it', async id => {
  html = '<!doctype html><html lang="en"><body><p>Text</p></body></html>'
  await page.goto(LOOK)
  expect(await checks[id](page, OPTIONS)).toEqual({ examined: 0, failures: [] })
})

// The selector throws once the check has changed the page
it.each(['V4', 'V10'] as const)('%s leaves the page as it was when it throws', async id => {
  await draw()
  await page.emulateMedia({ colorScheme: 'dark' })
  const state = () => page.evaluate(() => [innerWidth, innerHeight, document.documentElement.style.fontSize, matchMedia('(prefers-color-scheme: dark)').matches])
  const before = await state()
  await expect(checks[id](page, { names: ':::' })).rejects.toThrow(':::')
  expect(await state()).toEqual(before)
})
