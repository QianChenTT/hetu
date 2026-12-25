import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication, Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { defaultSwitches, StateStore } from '../../backend/boot/state.ts'
import { ANSWER_MS, tabs } from '../../frontend/trusted/view.ts'
import { ask, openTrusted, stubPicker } from '../drive.ts'
import { filesFor, workerManifest, writeFolder } from '../plugins-manager-fakes.ts'
import { makeZip } from '../zip-maker.ts'
import { CORE_ANSWER, FIRST_IN_LINE_WAIT, INPUT_DELAY_WAIT } from '../waits.ts'
import { cleanup, editorPage, launch, pageAt, setUp, temp, tick, until, visibleWindows } from '../e2e/helpers.ts'
import { checks } from './checks.ts'
import { blanks, placesOf } from './gaps.ts'
import { type Result, result } from './layout.ts'
import { blankPage, LOOK, UNSCALED } from './page.ts'
import { openInstall } from '../trusted-rows.ts'

// The checks on what hetu ships: the sheet's own gallery and the trusted window. Each failure is named by its element

afterAll(cleanup)

// How long the stubbed folder dialog takes to answer, a person's time in it: past the trusted view's ANSWER_MS, the time
// a press waits for its answer, so the dialog answers late. It follows ANSWER_MS if that moves
const DIALOG_MS = ANSWER_MS + 600

const all = Object.entries(checks)
// A check that found nothing to look at is skipped, which is no pass. The gallery holds every part, so for it nothing to look at is a failure
const judged = ({ failures, examined }: Result, skip: (why: string) => void, whole = false) => {
  expect(failures).toEqual([])
  if (whole) expect(examined).toBeGreaterThan(0)
  else if (examined === 0) skip('not applicable, the page has nothing for it')
}

describe.each(['light', 'dark'] as const)('docs/gallery.html in the %s, every cell of the sheet that is drawn in that theme, with the site around them left out', colorScheme => {
  let page: Page
  beforeAll(async () => {
    page = await blankPage(() => '')
    await page.goto(`${LOOK}gallery.html`)
    // The sheet picks its theme by data-theme and each cell of the gallery names its own, so a theme's run takes that theme's cells. Each as wide as the page, so a page of 25 cells holds panes of 25
    await page.evaluate(async theme => {
      const cells = [...document.querySelectorAll<HTMLElement>(`.cell[data-theme="${theme}"]`)]
      document.documentElement.dataset.theme = theme
      document.body.replaceChildren(...cells)
      Object.assign(document.documentElement.style, { scrollbarGutter: 'auto', scrollbarWidth: 'none' })
      document.body.style.padding = '0'
      await document.fonts.ready
    }, colorScheme)
    // The review has a delay of its own
    await tick(FIRST_IN_LINE_WAIT)
  })

  it.for(all)('%s', async ([, check], { skip }) => {
    judged(await check(page, { notes: '.note', reads: '.reads, .foot, .line.read', names: '.name' }), skip, true)
  })
})

describe('the trusted window, each tab with a request and an install to review', () => {
  // A row draws its plugin's id and the review of an install its name too, so both are drawn long and the name Chinese
  const ID = 'a-plugin-whose-id-is-as-long-as-one-may-be'.padEnd(64, 'x')
  const NAMES = ['番茄炒蛋和其他', 'x'.repeat(66)]
  let page: Page
  beforeAll(async () => {
    const dataDir = await temp()
    await new StateStore(dataDir).writeSwitches(defaultSwitches())
    await setUp(dataDir)
    await writeFolder(path.join(dataDir, 'plugins', ID), filesFor(workerManifest(ID, { capabilities: [] }), { 'worker.js': '' }))
    const app = await launch(dataDir, { HETU_INSTALL_DIR: await temp(), HETU_NO_RELAUNCH: '1' }, UNSCALED)
    const editor = await editorPage(app)
    expect((await ask(editor, 'security.request', { change: { kind: 'limit.set', constant: 'readyMs', value: 20000, plugin: null } })).ok).toBe(true)
    await openTrusted(editor)
    page = await pageAt(app, 'hetu://trusted/')
    await until(async () => (await visibleWindows(app)).includes('hetu://trusted/'))
    await until(async () => await page.locator('#panel > *').count() > 0)
    // Past the input delay, which greys every control
    await tick(INPUT_DELAY_WAIT)
    const zip = path.join(await temp(), 'plugins.zip')
    await writeFile(zip, makeZip(NAMES.flatMap((name, at) => Object.entries(filesFor(workerManifest(`named-${at}`, { name, capabilities: [] }), { 'worker.js': '' })).map(([file, data]) => ({ name: `named-${at}/${file}`, data })))))
    await stubPicker(app, zip)
    await page.locator('#tab-plugins').click()
    await openInstall(page)
    await page.getByRole('button', { name: 'Install from a zip' }).first().click()
    for (const name of [ID, ...NAMES]) await page.getByText(name).first().waitFor()
    // The fold is opened, since what is in a closed one isn't drawn
    await page.locator('#tab-switches').click()
    await page.locator('summary').click()
    await until(async () => await page.locator('details[open]').count() > 0)
    // The review has a delay of its own
    await tick(FIRST_IN_LINE_WAIT)
  })

  it.for(all)('%s', async ([, check], { skip }) => {
    const found: Result[] = []
    for (const tab of tabs) {
      // The Identities tab is drawn only while a pair is connected or asking
      if (await page.locator(`#tab-${tab}`).count() === 0) continue
      await page.emulateMedia({ colorScheme: 'light' })
      await page.locator(`#tab-${tab}`).click()
      await until(async () => await page.locator('#panel').getAttribute('aria-labelledby') === `tab-${tab}`)
      // A beat for what the page draws only once it saw where things are, as Show it under a Confirm out of sight. Coming
      // while a check reads the page, it would be read as an element of no kind
      await tick(100)
      // Every word here is read before a Confirm, so a button or a fold longer than a row of its own wraps and is never cut
      found.push(await check(page, { reads: 'p, li, h1, h2, h3, legend, label, button, summary', names: '.name', measured: '.app-actions' }))
    }
    judged(result(found.reduce((all, { examined }) => all + examined, 0), found.flatMap(({ failures }) => failures)), skip)
  })

  it('draws no blank stretch taller than a row on the Plugins tab with the review of an install above it', async () => {
    await page.locator('#tab-plugins').click()
    await until(async () => await page.locator('#panel').getAttribute('aria-labelledby') === 'tab-plugins')
    judged(await blanks(page), () => {}, true)
  })
})

describe('the trusted window, switching tabs and a Confirm raised in a tab', () => {
  let app: ElectronApplication
  let editor: Page
  let page: Page
  beforeAll(async () => {
    const dataDir = await temp()
    await new StateStore(dataDir).writeSwitches(defaultSwitches())
    await setUp(dataDir)
    app = await launch(dataDir, { HETU_INSTALL_DIR: await temp(), HETU_NO_RELAUNCH: '1' }, UNSCALED)
    editor = await editorPage(app)
    await openTrusted(editor)
    page = await pageAt(app, 'hetu://trusted/')
    await until(async () => (await visibleWindows(app)).includes('hetu://trusted/'))
    await until(async () => await page.locator('#panel > *').count() > 0)
    // Past the input delay, which greys every control
    await tick(INPUT_DELAY_WAIT)
  })

  const picked = async (tab: string) => {
    await page.locator(`#tab-${tab}`).click()
    await until(async () => await page.locator('#panel').getAttribute('aria-labelledby') === `tab-${tab}`)
    // A beat for the tab's content to settle before the next read
    await tick(100)
  }

  it('keeps the content of every tab and each element they share where they are, to the pixel', async () => {
    const tabs = (await page.locator('[role=tab]').evaluateAll(each => each.map(one => one.id.replace('tab-', ''))))
    expect(tabs.length).toBeGreaterThan(3)
    // Every tab twice, in an order that goes from a tall one to a short one and back, then fast and without a pause
    const order = [...tabs, ...[...tabs].reverse(), ...tabs, ...tabs]
    await page.evaluate(buffered => {
      const shifts: string[] = []
      Object.assign(window, { shifts })
      // Every shift the page makes, the ones a press is near too
      new PerformanceObserver(list => {
        for (const entry of list.getEntries() as unknown as { value: number, sources: { node: Element | null, previousRect: DOMRect, currentRect: DOMRect }[] }[]) {
          if (entry.value > 0) shifts.push(entry.sources.map(({ node, previousRect: was, currentRect: is }) => `${node?.className || node?.nodeName} "${node?.textContent?.slice(0, 24)}" from ${was.x},${was.y} ${was.width}x${was.height} to ${is.x},${is.y} ${is.width}x${is.height}`).join(', '))
        }
      }).observe({ type: 'layout-shift', buffered })
      // Those of the window opening too but on macOS, where the title makes room for the system's buttons a frame late
    }, process.platform !== 'darwin')
    const seen: Record<string, Record<string, unknown>> = {}
    for (const [at, tab] of order.entries()) {
      await page.locator(`#tab-${tab}`).click()
      // Over the time after the press, since a line or a measure that comes late moves what is under it then
      for (const wait of [0, 50, 150, 800]) {
        await tick(wait)
        seen[`${tab} at ${at}, ${wait} ms`] = await placesOf(page)
      }
    }
    const first = Object.values(seen)[0]!
    for (const [when, places] of Object.entries(seen)) expect(places, `the places on the ${when} against the first tab's`).toEqual(first)
    expect(await page.evaluate(() => (window as unknown as { shifts: string[] }).shifts), 'layout shifts').toEqual([])
  })

  it('draws no blank stretch taller than a row in a tab’s content', async () => {
    const found: Result[] = []
    for (const tab of ['start', 'plugins', 'switches', 'notes', 'limits']) {
      await picked(tab)
      found.push(await blanks(page))
    }
    judged(result(found.reduce((all, { examined }) => all + examined, 0), found.flatMap(({ failures }) => failures)), () => {}, true)
  })

  it('draws no blank stretch taller than a row with the limits opened to Customize, the Install controls open or a Confirm above the tabs', async () => {
    const found: Result[] = []
    await picked('limits')
    await page.getByRole('radio', { name: 'Customize' }).click()
    // A beat for the opened limits to draw
    await tick(100)
    found.push(await blanks(page))
    await picked('plugins')
    await openInstall(page)
    // A beat for the Install controls to draw
    await tick(100)
    found.push(await blanks(page))
    // A Confirm another window raised, above the tabs
    expect((await ask(editor, 'security.request', { change: { kind: 'luoshu.pick', folder: await temp() } })).ok).toBe(true)
    await until(async () => await page.locator('.waiting .request').count() === 1)
    // A Confirm first in line has a delay of its own
    await tick(FIRST_IN_LINE_WAIT)
    found.push(await blanks(page))
    await page.locator('.waiting .request').getByRole('button', { name: 'Cancel' }).click()
    await until(async () => await page.locator('.waiting .request').count() === 0)
    judged(result(found.reduce((all, { examined }) => all + examined, 0), found.flatMap(({ failures }) => failures)), () => {}, true)
  })

  it('closes up around a Confirm for the notes folder that the dialog raised late, with no room kept or line pointing at it', async () => {
    const folder = await temp()
    // The person takes their time in the dialog, longer than a press waits for its answer
    await app.evaluate(({ dialog }, [picked, slow]) => {
      dialog.showOpenDialog = (async () => {
        await new Promise(resolve => setTimeout(resolve, slow))
        return { canceled: false, filePaths: [picked] }
      }) as typeof dialog.showOpenDialog
    }, [folder, DIALOG_MS] as const)
    await picked('notes')
    await page.locator('section.luoshu').getByRole('button', { name: 'Pick a folder' }).click()
    // The dialog's own delay and then the core's answer
    await until(async () => await page.locator('#panel .request').count() === 1, DIALOG_MS + CORE_ANSWER)
    // Quiet before a check that nothing was raised in the waiting strip
    await tick(500)
    expect(await page.locator('.waiting .request').count()).toBe(0)
    expect(await blanks(page)).toEqual({ failures: [], examined: expect.any(Number) })
    expect(await page.locator('.content').innerText()).not.toContain('in the list, in the row of')
    expect(await page.locator('.waiting').evaluate(each => each.getBoundingClientRect().height)).toBe(0)
  })
})
