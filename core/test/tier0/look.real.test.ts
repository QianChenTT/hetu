// The editor beside the shipped plugins' views on the driven build, in hetu's own look and under a dark theme: nothing
// overlaps, leaves the window or draws blank, the look suite's checks that hold on this page still hold and what the
// editor and the views draw alike stays alike
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, type TestContext } from 'vitest'
import { buildPlugin } from '../../sdk/build/esbuild.ts'
import { V11, V4 } from '../look/drawn.ts'
import { filesFor, writeFolder } from '../plugins-manager-fakes.ts'
import { CORE_ANSWER } from '../waits.ts'
import { start, until, type Instance } from './instance.ts'
import { nightManifest } from './night-theme.ts'
import { readPage, viewRoot } from './state.ts'
import { filesRow, framesDrawn, shownNote, sizeWindow } from './journeys/steps.ts'

const SHIPPED = ['file-explorer', 'search', 'footnotes', 'images', 'links', 'note-history']
// Each column's tab strip and each divider of the default layout
const COLUMNS = ['tabs-left', 'tabs-main', 'tabs-bottom', 'tabs-right']
const DIVIDERS = ['Resize left side', 'Resize right side', 'Resize bottom panel']
// The content size asked for, which holds the default layout. A CI runner's screen is 1024x768, of which macOS leaves a
// window 684 px of height
const WIDTH = 1000
const HEIGHT = 700

let night = ''
beforeAll(async () => {
  night = await mkdtemp(path.join(os.tmpdir(), 'hetu-night-'))
  const built = await buildPlugin(import.meta.dirname, { entries: { 'worker.js': 'night-theme.ts' }, workers: ['worker.js'], write: false })
  await writeFolder(night, filesFor(nightManifest, { 'worker.js': built[0]!.text }))
})
afterAll(() => rm(night, { recursive: true, force: true }))

// The seeded welcome note open, which the Links, Images and History views have something to say about. The waits here
// and below read only what they wait for, where a read of every place takes seconds on a busy machine
async function opened(context: TestContext): Promise<{ instance: Instance, editor: Page }> {
  const instance = await start(context, { seeded: true, tests: { night } })
  const editor = await instance.editor()
  await sizeWindow(instance, editor, WIDTH, HEIGHT)
  await instance.click(await filesRow(editor, 'Welcome'))
  await until(async () => (await readPage(editor)).tabs.some(tab => tab.text === 'Welcome.md') && await shownNote(editor).isVisible(), 'the welcome note open', CORE_ANSWER)
  return { instance, editor }
}

// The night theme picked in the Views menu, as a human picks it
async function pickNight(instance: Instance, editor: Page): Promise<void> {
  await instance.click(editor.getByRole('button', { name: 'Views and look', exact: true }))
  const list = editor.getByRole('radiogroup', { name: 'Theme' })
  await instance.click(list.getByRole('radio', { name: 'Night' }))
  await instance.press(editor, 'Escape')
  await until(async () => !(await list.isVisible()), 'the Views menu closed', CORE_ANSWER)
  await until(async () => (await lookOf(editor, 'editor')).background === 'rgb(16, 16, 16)', 'the night theme on the note')
}

// The shipped view's tab pressed, so its column shows it with something in it
async function bringForward(instance: Instance, editor: Page, owner: string): Promise<void> {
  const tab = (await readPage(editor)).tabs.find(each => each.text.startsWith(`${owner} · `))
  if (tab === undefined) throw new Error(`no ${owner} tab`)
  await instance.click(editor.locator(`#stage [data-hetu-tab="${tab.instance}"]`))
  await until(async () => await editor.locator(`#stage [data-hetu-view][data-hetu-owner="${owner}"]`).isVisible(), `the ${owner} view shown`, CORE_ANSWER)
  if (owner === 'file-explorer') return void await filesRow(editor, 'Welcome')
  const { root } = await viewRoot(editor, owner)
  await until(() => root.evaluate((body: HTMLElement) => body.innerText.trim() !== '' || body.querySelector('input, textarea') !== null), `something in the ${owner} view`, CORE_ANSWER)
}

// Every part of the page that stands on its own: the bar, the banner, each column's strip, title, view, editor and
// divider, those drawn with a size, and the view or editor each strip says is in front
const parts = (editor: Page) => editor.evaluate(() => {
  const all = [...document.querySelectorAll<HTMLElement>('#bar, #banner, #stage [role="tablist"], #stage [data-hetu-tab], #stage [data-hetu-view], #stage [data-hetu-editor], #base .hetu-divider')]
  const owned = (strip: Element) => strip.getAttribute('aria-owns')!.split(' ').map(id => document.getElementById(id)!)
  return {
    window: { width: innerWidth, height: innerHeight },
    fronts: [...document.querySelectorAll('#stage [role="tablist"]')].map(strip => ({
      column: owned(strip)[0]!.dataset.strip!,
      instance: owned(strip).find(title => title.getAttribute('aria-selected') === 'true')?.dataset.hetuTab,
    })),
    parts: all.filter(each => each.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && each.getBoundingClientRect().width > 0 && each.getBoundingClientRect().height > 0).map(each => {
      const { left, top, width, height } = each.getBoundingClientRect()
      const strip = each.getAttribute('role') === 'tablist'
      const name = strip ? owned(each)[0]!.dataset.strip! : each.dataset.hetuOwner ?? each.getAttribute('aria-label') ?? (each.dataset.hetuEditor !== undefined ? 'editor' : each.id)
      return { name, strip, title: each.dataset.hetuTab !== undefined, instance: each.dataset.hetuView ?? each.dataset.hetuEditor, view: each.dataset.hetuOwner !== undefined || each.dataset.hetuEditor !== undefined, left, top, width, height }
    }),
  }
})

// How many colours the pixels inside a box hold, its edges left out: one is a blank box
async function colours(instance: Instance, editor: Page, box: { left: number, top: number, width: number, height: number }): Promise<number> {
  const picture = await editor.screenshot({ clip: { x: box.left + 2, y: box.top + 2, width: box.width - 4, height: box.height - 4 } })
  return instance.app.evaluate(({ nativeImage }, data) => {
    const pixels = nativeImage.createFromBuffer(Buffer.from(data, 'base64')).toBitmap()
    const seen = new Set<number>()
    for (let at = 0; at < pixels.length && seen.size < 8; at += 4) seen.add(pixels.readUInt32LE(at))
    return seen.size
  }, picture.toString('base64'))
}

// What is wrong with where things stand. Absent is what a view still drawing also looks like: a part that should be there
// and isn't, a view or the editor blank. Astray is wrong at any time: two parts over each other, one past the window. A
// strip and the titles on it stand on each other by design
async function misplaced(instance: Instance, editor: Page, owners: readonly string[]): Promise<{ absent: string[], astray: string[] }> {
  const { window, fronts, parts: shown } = await parts(editor)
  const absent: string[] = []
  const astray: string[] = []
  for (const name of [...COLUMNS, ...DIVIDERS, ...owners, 'editor']) if (!shown.some(part => part.name === name)) absent.push(`${name} is not shown`)
  for (const { column, instance } of fronts) if (!shown.some(part => part.instance !== undefined && part.instance === instance)) absent.push(`the view in front of ${column} is not shown`)
  for (const [at, a] of shown.entries()) {
    if (a.left < -0.5 || a.top < -0.5 || a.left + a.width > window.width + 0.5 || a.top + a.height > window.height + 0.5) astray.push(`${a.name} leaves the window`)
    for (const b of shown.slice(at + 1)) {
      if ((a.strip && b.title) || (a.title && b.strip)) continue
      if (Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left) > 0.5 && Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top) > 0.5) astray.push(`${a.name} overlaps ${b.name}`)
    }
    if (a.view && await colours(instance, editor, a) < 2) absent.push(`${a.name} draws nothing`)
  }
  return { absent, astray }
}

// Each shipped view brought forward in turn and the whole page looked at, beside the views its other columns show. Those
// draw once their plugins answer, so what is absent gets that long to come. What is astray fails at the first look
async function everyView(instance: Instance, editor: Page, when: string): Promise<void> {
  for (const owner of SHIPPED) {
    await bringForward(instance, editor, owner)
    let found = await misplaced(instance, editor, [owner])
    for (const end = Date.now() + CORE_ANSWER; found.absent.length > 0 && found.astray.length === 0 && Date.now() < end; await sleep(50)) { // 50 ms is the poll's interval
      found = await misplaced(instance, editor, [owner])
    }
    expect([...found.absent, ...found.astray], `${when}, ${owner} in front`).toEqual([])
  }
}

// What the look of a part is computed as: the ground it stands on, its text's colour and family. A surface drawn in
// the page has no ground of its own and stands on the base layer's
// Read from a view's body and the editor's text: a row, button or field a view styles apart from its body isn't seen
type Look = { background: string, color: string, family: string }
async function lookOf(editor: Page, owner: string): Promise<Look> {
  const read = (element: Element, under: string): Look => {
    const style = getComputedStyle(element)
    return { background: style.backgroundColor === 'rgba(0, 0, 0, 0)' ? under : style.backgroundColor, color: style.color, family: style.fontFamily }
  }
  if (owner === 'editor') {
    const ground = await editor.locator('[data-hetu-editor]:not([hidden]) .cm-editor').evaluate(element => getComputedStyle(element).backgroundColor)
    const text = await editor.locator('[data-hetu-editor]:not([hidden]) .cm-content').evaluate(read, ground)
    return { ...text, background: ground }
  }
  const view = editor.locator(`#stage [data-hetu-view][data-hetu-owner="${owner}"]`)
  if (await view.evaluate(element => element.tagName) !== 'IFRAME') {
    const under = await editor.locator('#base').evaluate(element => getComputedStyle(element).backgroundColor)
    return view.evaluate(read, under)
  }
  const frame = (await (await view.elementHandle())!.contentFrame())!
  return frame.locator('body').evaluate(read, 'rgba(0, 0, 0, 0)')
}

// The bar above each column: its strip and the title in front on it, which in the main column is the note's
const barsAbove = (editor: Page) => editor.evaluate(() => [...document.querySelectorAll('#stage [role="tablist"]')].map(strip => {
  const titles = strip.getAttribute('aria-owns')!.split(' ').map(id => document.getElementById(id)!)
  const title = titles.find(each => each.getAttribute('aria-selected') === 'true') ?? titles[0]!
  const [at, on] = [getComputedStyle(strip), getComputedStyle(title)]
  return {
    column: title.dataset.strip!,
    of: title.dataset.hetuTab!,
    look: {
      ground: at.backgroundColor, under: `${at.borderBottomWidth} ${at.borderBottomStyle} ${at.borderBottomColor}`, height: at.height,
      title: { background: on.backgroundColor, color: on.color, font: on.font },
    },
  }
}))

// The editor follows the theme's font-editor and the views its font-ui, which agree under hetu's own look and not under
// the night theme. Nothing here says the two fonts are one
type Fonts = { editor: string, ui: string }
const MONO = '"IBM Plex Mono", ui-monospace, Consolas, Menlo, "Microsoft YaHei", "PingFang SC", monospace'
const HETU_FONTS = { editor: MONO, ui: MONO }
const NIGHT_FONTS = { editor: 'Courier', ui: 'Georgia' }

async function alike(instance: Instance, editor: Page, theme: string, fonts: Fonts): Promise<void> {
  const { family, ...note } = await lookOf(editor, 'editor')
  expect(family, `the editor's font under ${theme}`).toBe(fonts.editor)
  for (const owner of SHIPPED) {
    await bringForward(instance, editor, owner)
    const { family, ...view } = await lookOf(editor, owner)
    expect(view, `${owner} beside the editor under ${theme}`).toEqual(note)
    expect(family, `${owner}'s font under ${theme}`).toBe(fonts.ui)
  }
  // The title under the pointer takes a fill, and the last one pressed is, so the pointer goes to the note first
  await instance.click(shownNote(editor))
  const bars = await barsAbove(editor)
  expect(bars.map(bar => bar.column).sort(), 'the columns with a bar').toEqual([...COLUMNS].sort())
  const above = bars.find(bar => bar.column === 'tabs-main')!
  expect(above.of, 'the title in front in the main column is the note\'s').toMatch(/^n/)
  for (const bar of bars) expect(bar.look, `the bar above ${bar.column} beside the editor's under ${theme}`).toEqual(above.look)
}

const CONTRAST = ['V4', V4, 'color: #999999; background: #aaaaaa'] as const
const STILL = ['V11', V11, 'transition: color 1s'] as const

// Checks of the look suite on the editor window's own document, which no plugin frame is part of: V4, contrast, under
// hetu's own theme and V11, nothing moving, under each. Each is shown to fail here on a fault put into the page and
// taken out again
async function lookChecks(editor: Page, theme: string): Promise<void> {
  // Set through the style object, which the page's policy takes where a style element is refused
  for (const [name, check, fault] of theme === 'hetu' ? [CONTRAST, STILL] : [STILL]) {
    const passed = await check(editor, {})
    expect(passed.examined, `${name} looked at something`).toBeGreaterThan(0)
    expect(passed.failures, `${name} under ${theme}`).toEqual([])
    const title = editor.locator('#title')
    const before = await title.evaluate((element: HTMLElement, fault) => {
      const held = element.style.cssText
      element.style.cssText = `${held};${fault}`
      return held
    }, fault)
    const failed = await check(editor, {})
    await title.evaluate((element: HTMLElement, held) => { element.style.cssText = held }, before)
    expect(failed.failures.join(), `${name} on a planted fault`).toContain('#title')
  }
}

// How far each divider is dragged and the column it makes that much larger
const DRAGS = [
  { divider: 'Resize left side', column: 'tabs-left', side: 'width', by: 80, x: 80, y: 0 },
  { divider: 'Resize right side', column: 'tabs-right', side: 'width', by: 60, x: -60, y: 0 },
  { divider: 'Resize bottom panel', column: 'tabs-bottom', side: 'height', by: 90, x: 0, y: -90 },
] as const

const columnSize = (editor: Page, column: string, side: 'width' | 'height') => editor.evaluate(([column, side]) => {
  const strip = [...document.querySelectorAll('#stage [role="tablist"]')].find(strip => document.getElementById(strip.getAttribute('aria-owns')!.split(' ')[0]!)!.dataset.strip === column)!
  return strip.parentElement!.getBoundingClientRect()[side]
}, [column, side] as const)

// Each divider dragged out or back, its column's size read before and after, so a layout that didn't move fails
async function dragDividers(instance: Instance, editor: Page, way: 1 | -1): Promise<void> {
  for (const { divider, column, side, by, x, y } of DRAGS) {
    const before = await columnSize(editor, column, side)
    await instance.drag(editor.locator(`#base .hetu-divider[aria-label="${divider}"]`), { x: way * x, y: way * y })
    await until(async () => Math.abs(await columnSize(editor, column, side) - before - way * by) <= 1, `${column} ${by} px ${way === 1 ? 'larger' : 'smaller'} after ${divider}`, CORE_ANSWER)
  }
  await framesDrawn(editor)
}

describe('the editor beside the shipped views on the driven build', () => {
  it('overlaps nothing, stays in the window and draws every view, before and after dividers move', async context => {
    const { instance, editor } = await opened(context)
    for (const name of ['hetu', 'night']) {
      if (name === 'night') await pickNight(instance, editor)
      await everyView(instance, editor, `under ${name}`)
      await lookChecks(editor, name)
      await dragDividers(instance, editor, 1)
      await everyView(instance, editor, `under ${name} after the dividers moved`)
      await dragDividers(instance, editor, -1)
    }
    await instance.quit()
  })

  // D-822: what the editor and the views draw alike today. What they draw differently is left unsaid here
  it('draws the ground, text and the bar above as its neighbours do, each in the font it follows', async context => {
    const { instance, editor } = await opened(context)
    await alike(instance, editor, 'hetu', HETU_FONTS)
    await pickNight(instance, editor)
    await alike(instance, editor, 'night', NIGHT_FONTS)
    await instance.quit()
  })
})
