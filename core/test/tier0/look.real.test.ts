// The editor beside the shipped plugins' views on the driven build, in hetu's own look and under a dark theme: nothing
// overlaps, leaves the window or draws blank, the look suite's checks that hold on this page still hold and what the
// editor and the views draw alike stays alike
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, type TestContext } from 'vitest'
import { buildPlugin } from '../../sdk/build/esbuild.ts'
import { V11, V4 } from '../look/drawn.ts'
import { filesFor, writeFolder } from '../plugins-manager-fakes.ts'
import { APP_STARTED } from '../waits.ts'
import { start, until, type Instance } from './instance.ts'
import { nightManifest } from './night-theme.ts'
import { agree, readState } from './state.ts'
import { openFromFiles, step } from './journeys/steps.ts'

const SHIPPED = ['file-explorer', 'search', 'footnotes', 'images', 'links', 'note-history']

let night = ''
beforeAll(async () => {
  night = await mkdtemp(path.join(os.tmpdir(), 'hetu-night-'))
  const built = await buildPlugin(import.meta.dirname, { entries: { 'worker.js': 'night-theme.ts' }, workers: ['worker.js'], write: false })
  await writeFolder(night, filesFor(nightManifest, { 'worker.js': built[0]!.text }))
})
afterAll(() => rm(night, { recursive: true, force: true }))

// The seeded welcome note open, which the Links, Images and History views have something to say about
async function opened(context: TestContext): Promise<{ instance: Instance, editor: Page }> {
  const instance = await start(context, { seeded: true, tests: { night } })
  const editor = await instance.editor()
  await step(instance, state => (state.files?.rows?.length ?? 0) > 0)
  await openFromFiles(instance, editor, 'Welcome.md')
  return { instance, editor }
}

// The theme picked in the Views menu, as a human picks it. The list is the system's own, which no test can open
async function pickTheme(instance: Instance, editor: Page, id: string): Promise<void> {
  await instance.click(editor.getByRole('button', { name: 'Views', exact: true }))
  await editor.getByRole('combobox', { name: 'Theme' }).selectOption(id)
  instance.usedInput('Playwright selectOption on the Theme list')
  await instance.press(editor, 'Escape')
  await step(instance, state => state.menu === null)
  const background = id === '' ? 'rgb(255, 255, 255)' : 'rgb(16, 16, 16)'
  await until(async () => (await lookOf(editor, 'editor')).background === background, `the ${id || 'hetu'} theme on the note`)
}

// The shipped view's tab pressed, so its column shows it
async function bringForward(instance: Instance, editor: Page, owner: string): Promise<void> {
  const tab = (await readState(instance)).tabs.find(each => each.text.startsWith(`${owner} · `))
  if (tab === undefined) throw new Error(`no ${owner} tab`)
  await instance.click(editor.locator(`#stage [data-hetu-tab="${tab.instance}"]`))
  await until(async () => await editor.locator(`#stage [data-hetu-view][data-hetu-owner="${owner}"]`).isVisible(), `the ${owner} view shown`, APP_STARTED)
  // The state reads Files on its own, the other views with their lines of text
  await step(instance, state => owner === 'file-explorer' ? (state.files?.rows?.length ?? 0) > 0 && state.files!.shown : state.drawer.some(view => view.owner === owner && view.shown && view.lines.length > 0))
}

// Every part of the page that stands on its own: the bar, the banner, each title, view, editor and divider
const parts = (editor: Page) => editor.evaluate(() => {
  const all = [...document.querySelectorAll<HTMLElement>('#bar, #banner, #stage [data-hetu-tab], #stage [data-hetu-view], #stage [data-hetu-editor], #base .hetu-divider')]
  return {
    window: { width: innerWidth, height: innerHeight },
    parts: all.filter(each => each.checkVisibility() && each.getBoundingClientRect().width > 0).map(each => {
      const { left, top, width, height } = each.getBoundingClientRect()
      const name = each.dataset.hetuOwner ?? each.getAttribute('aria-label') ?? (each.dataset.hetuEditor !== undefined ? 'editor' : each.id)
      return { name, view: each.dataset.hetuOwner !== undefined || each.dataset.hetuEditor !== undefined, left, top, width, height }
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

// What is wrong with where things stand: two over each other, one past the window or a view or the editor blank
async function misplaced(instance: Instance, editor: Page, owners: readonly string[]): Promise<string[]> {
  const { window, parts: shown } = await parts(editor)
  const wrong: string[] = []
  for (const owner of [...owners, 'editor']) if (!shown.some(part => part.name === owner)) wrong.push(`${owner} is not shown`)
  for (const [at, a] of shown.entries()) {
    if (a.left < -0.5 || a.top < -0.5 || a.left + a.width > window.width + 0.5 || a.top + a.height > window.height + 0.5) wrong.push(`${a.name} leaves the window`)
    for (const b of shown.slice(at + 1)) {
      if (Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left) > 0.5 && Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top) > 0.5) wrong.push(`${a.name} overlaps ${b.name}`)
    }
    if (a.view && await colours(instance, editor, a) < 2) wrong.push(`${a.name} draws nothing`)
  }
  return wrong
}

// Each shipped view brought forward in turn and the whole page looked at, beside the views its other columns show
async function everyView(instance: Instance, editor: Page, when: string): Promise<void> {
  for (const owner of SHIPPED) {
    await bringForward(instance, editor, owner)
    expect(await misplaced(instance, editor, [owner]), `${when}, ${owner} in front`).toEqual([])
  }
}

// What the look of a part is computed as: the ground it stands on, its text's colour and family. A surface drawn in
// the page has no ground of its own and stands on the base layer's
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

// The bar above each column: its strip and a title on it
const barsAbove = (editor: Page) => editor.evaluate(() => [...document.querySelectorAll('#stage [role="tablist"]')].map(strip => {
  const title = document.getElementById(strip.getAttribute('aria-owns')!.split(' ')[0]!)!
  const [at, on] = [getComputedStyle(strip), getComputedStyle(title)]
  return {
    ground: at.backgroundColor, under: `${at.borderBottomWidth} ${at.borderBottomStyle} ${at.borderBottomColor}`, height: at.height,
    title: { background: on.backgroundColor, color: on.color, font: on.font },
  }
}))

async function alike(instance: Instance, editor: Page, theme: string): Promise<void> {
  for (const owner of SHIPPED) {
    await bringForward(instance, editor, owner)
    expect(await lookOf(editor, owner), `${owner} beside the editor under ${theme}`).toEqual(await lookOf(editor, 'editor'))
  }
  const bars = await barsAbove(editor)
  expect(bars.length, 'left, main, bottom and right').toBe(4)
  for (const bar of bars) expect(bar, `the bar above each column under ${theme}`).toEqual(bars[0])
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

describe('the editor beside the shipped views on the driven build', () => {
  it('overlaps nothing, stays in the window and draws every view, before and after dividers move', async context => {
    const { instance, editor } = await opened(context)
    for (const theme of ['', 'night']) {
      const name = theme || 'hetu'
      if (theme !== '') await pickTheme(instance, editor, theme)
      await everyView(instance, editor, `under ${name}`)
      await lookChecks(editor, name)
      for (const [divider, x, y] of [['Resize left side', 80, 0], ['Resize right side', -60, 0], ['Resize bottom panel', 0, -90]] as const) {
        await instance.drag(editor.locator(`#base .hetu-divider[aria-label="${divider}"]`), { x, y })
      }
      await agree(instance, { landed: () => true })
      await everyView(instance, editor, `under ${name} after the dividers moved`)
      for (const [divider, x, y] of [['Resize left side', -80, 0], ['Resize right side', 60, 0], ['Resize bottom panel', 0, 90]] as const) {
        await instance.drag(editor.locator(`#base .hetu-divider[aria-label="${divider}"]`), { x, y })
      }
      await agree(instance, { landed: () => true })
    }
    await instance.quit()
  })

  // D-822: what the editor and the views draw alike today. What they draw differently is left unsaid here
  it('draws the ground, text, family and the bar above as its neighbours do', async context => {
    const { instance, editor } = await opened(context)
    await alike(instance, editor, 'hetu')
    await pickTheme(instance, editor, 'night')
    await alike(instance, editor, 'night')
    await instance.quit()
  })
})
