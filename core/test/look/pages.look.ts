import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { defaultSwitches, StateStore } from '../../backend/boot/state.ts'
import { tabs } from '../../frontend/trusted/view.ts'
import { ask, stubPicker } from '../drive.ts'
import { filesFor, workerManifest, writeFolder } from '../plugins-manager-fakes.ts'
import { makeZip } from '../zip-maker.ts'
import { cleanup, editorPage, launch, pageAt, setUp, temp, tick, until, visibleWindows } from '../e2e/helpers.ts'
import { checks } from './checks.ts'
import { type Result, result } from './layout.ts'
import { blankPage, LOOK, UNSCALED } from './page.ts'

// The checks on what hetu ships: the sheet's own gallery and the trusted window. Each failure is named by its element

afterAll(cleanup)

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
    await tick(1300)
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
    expect((await ask(editor, 'app.openSecurity')).ok).toBe(true)
    page = await pageAt(app, 'hetu://trusted/')
    await until(async () => (await visibleWindows(app)).includes('hetu://trusted/'))
    await until(async () => await page.locator('#panel > *').count() > 0)
    // Past the input delay, which greys every control
    await tick(1300)
    const zip = path.join(await temp(), 'plugins.zip')
    await writeFile(zip, makeZip(NAMES.flatMap((name, at) => Object.entries(filesFor(workerManifest(`named-${at}`, { name, capabilities: [] }), { 'worker.js': '' })).map(([file, data]) => ({ name: `named-${at}/${file}`, data })))))
    await stubPicker(app, zip)
    await page.locator('#tab-plugins').click()
    await page.getByRole('button', { name: 'Install a plugin', exact: true }).click()
    await page.getByRole('button', { name: 'Install from a zip' }).first().click()
    for (const name of [ID, ...NAMES]) await page.getByText(name).first().waitFor()
    // The fold is opened, since what is in a closed one isn't drawn
    await page.locator('#tab-switches').click()
    await page.locator('summary').click()
    await until(async () => await page.locator('details[open]').count() > 0)
    // The review has a delay of its own
    await tick(1300)
  })

  it.for(all)('%s', async ([, check], { skip }) => {
    const found: Result[] = []
    for (const tab of tabs) {
      // The Identities tab is drawn only while a pair is connected or asking
      if (await page.locator(`#tab-${tab}`).count() === 0) continue
      await page.emulateMedia({ colorScheme: 'light' })
      await page.locator(`#tab-${tab}`).click()
      await until(async () => await page.locator('#panel').getAttribute('aria-labelledby') === `tab-${tab}`)
      // Every word here is read before a Confirm, so a button or a fold longer than a row of its own wraps and is never cut
      found.push(await check(page, { reads: 'p, li, h1, h2, h3, legend, label, button, summary', names: '.name', measured: '.app-actions' }))
    }
    judged(result(found.reduce((all, { examined }) => all + examined, 0), found.flatMap(({ failures }) => failures)), skip)
  })
})
