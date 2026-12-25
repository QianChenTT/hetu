import { readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication, Page } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import { FIRST_IN_LINE_MS } from '../../api/trusted.ts'
import { defaultSwitches, StateStore } from '../../backend/boot/state.ts'
import { ask, openTrusted, stubPicker } from '../drive.ts'
import { filesFor, workerManifest } from '../plugins-manager-fakes.ts'
import { makeZip } from '../zip-maker.ts'
import { FIRST_IN_LINE_WAIT } from '../waits.ts'
import { cleanup, editorPage, launch, pageAt, setUp, temp, tick, until, visibleWindows } from './helpers.ts'
import { openInstall } from '../trusted-rows.ts'

// What Install found, in the trusted window: which plugins start ticked and which are left out, the bar holding Install
// and Cancel in reach of every card and the delay and the press of the Install in it

afterEach(cleanup)

const GIT = { type: 'exec', commands: [['git', 'status']], env: [] }
const READ = { type: 'luoshu.read', paths: ['notes/**'] }

// hetu with quiet 1.0.0 installed, its trusted window open and past its delay
async function started(): Promise<{ dataDir: string, app: ElectronApplication, editor: Page, page: Page }> {
  const dataDir = await temp()
  await new StateStore(dataDir).writeSwitches(defaultSwitches())
  await setUp(dataDir)
  const app = await launch(dataDir, { HETU_INSTALL_DIR: await temp(), HETU_NO_RELAUNCH: '1' })
  const editor = await editorPage(app)
  await openTrusted(editor)
  const page = await pageAt(app, 'hetu://trusted/')
  await until(async () => (await visibleWindows(app)).includes('hetu://trusted/'))
  await until(async () => await page.locator('#panel > *').count() > 0)
  await tick(FIRST_IN_LINE_WAIT)
  return { dataDir, app, editor, page }
}

// A zip of these plugins by id, each with what its manifest adds, which main's dialog picks next
async function picks(app: ElectronApplication, plugins: Record<string, object>): Promise<void> {
  const zip = path.join(await temp(), 'plugins.zip')
  const entries = Object.entries(plugins).flatMap(([id, extra]) =>
    Object.entries(filesFor(workerManifest(id, { capabilities: [], ...extra }), { 'worker.js': '' })).map(([name, text]) => ({ name: `${id}/${name}`, data: text })))
  await writeFile(zip, makeZip(entries))
  await stubPicker(app, zip)
}

const pickZip = (page: Page) => page.getByRole('button', { name: 'Install from a zip' }).first()
const box = (page: Page) => page.locator('section.installing')
const installOf = (page: Page) => box(page).getByRole('button', { name: 'Install', exact: true })
const cancelOf = (page: Page) => box(page).getByRole('button', { name: 'Cancel', exact: true })
const tickOf = (page: Page, id: string) => box(page).locator(`input[data-key="tick:${id}"]`)
const pending = async (editor: Page) => ((await ask(editor, 'core.status')).result as { pending: { id: string }[] }).pending.length
const send = (app: ElectronApplication, type: 'keyDown' | 'char' | 'keyUp', keyCode: string) => app.evaluate(({ webContents }, [type, keyCode]) => {
  webContents.getAllWebContents().find(each => each.getURL() === 'hetu://trusted/')!.sendInputEvent({ type, keyCode })
}, [type, keyCode] as const)
const eight = Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(letter => [`card-${letter}`, { capabilities: [READ] }]))

describe('the plugins found', () => {
  it('start ticked but for class 4, with one installed at its version named and left out of the install', async () => {
    const { app, editor, page } = await started()
    await picks(app, { greeter: { capabilities: [READ] }, runner: { capabilities: [GIT] }, quiet: {} })
    await openInstall(page)
    await pickZip(page).click()
    await until(async () => await box(page).count() === 1)
    expect(await box(page).locator('fieldset').count()).toBe(2)
    expect(await tickOf(page, 'greeter').isChecked()).toBe(true)
    expect(await box(page).locator('fieldset', { hasText: '(runner)' }).innerText()).toContain('Class 4, Powerful')
    expect(await tickOf(page, 'runner').isChecked()).toBe(false)
    expect(await box(page).innerText()).toContain('Already installed at this version and left out: quiet 1.0.0')
    expect(await box(page).locator('.ticked').innerText()).toBe('1 of 2 ticked')
    await until(() => installOf(page).isEnabled())
    await tickOf(page, 'runner').click()
    await until(async () => await box(page).locator('.ticked').innerText() === '2 of 2 ticked')
    await tickOf(page, 'runner').click()
    await until(async () => await box(page).locator('.ticked').innerText() === '1 of 2 ticked')
    await installOf(page).click()
    await until(async () => await pending(editor) === 1)
    const request = page.locator('section.request:not(.installing)')
    await until(async () => await request.count() === 1)
    const words = await request.innerText()
    expect(words).toContain('(greeter), version 1.0.0')
    expect(words).not.toContain('runner')
    expect(words).not.toContain('quiet')
  })

  // The plugin that replaces another version comes after a new one, which once left it off the Confirm
  it('say one is older than the version it replaces, on its card and on the Confirm, and still install it', async () => {
    const { dataDir, app, editor, page } = await started()
    await picks(app, { greeter: {}, quiet: { version: '0.9.0', capabilities: [READ] } })
    await openInstall(page)
    await pickZip(page).click()
    await until(async () => await box(page).count() === 1)
    const older = 'older than the version 1.0.0 it replaces'
    expect(await box(page).locator('fieldset', { hasText: '(quiet)' }).innerText()).toContain(older)
    await until(() => installOf(page).isEnabled())
    await installOf(page).click()
    await until(async () => await pending(editor) === 1)
    const request = page.locator('section.request:not(.installing)')
    await until(async () => await request.count() === 1)
    expect(await request.locator('.plan-head').allInnerTexts()).toEqual(['"greeter" (greeter), version 1.0.0', `"quiet" (quiet), version 0.9.0, ${older}`])
    expect(await request.locator('.plan').nth(1).innerText()).toContain('Read the notes at "notes/**"')
    await until(() => request.getByRole('button', { name: 'Confirm', exact: true }).isEnabled())
    await request.getByRole('button', { name: 'Confirm', exact: true }).click()
    await until(async () => (await new StateStore(dataDir).load()).state.plugins.quiet?.version === '0.9.0')
  })

  it('offer Cancel alone when every one is installed at its version, which drops the staging', async () => {
    const { dataDir, app, page } = await started()
    await picks(app, { quiet: {} })
    await openInstall(page)
    await pickZip(page).click()
    await until(async () => await box(page).count() === 1)
    expect(await box(page).getByRole('heading').innerText()).toBe('Nothing to install')
    expect(await box(page).innerText()).toContain('Every plugin found is already installed at its version, so there is nothing to install: quiet 1.0.0')
    expect(await box(page).locator('button, input').count()).toBe(1)
    await until(async () => await cancelOf(page).getAttribute('aria-disabled') === null)
    await cancelOf(page).click()
    await until(async () => await box(page).count() === 0)
    await until(async () => (await readdir(path.join(dataDir, 'staging', 'installs'))).length === 0)
  })
})

describe('the bar holding Install and Cancel', () => {
  async function reviewing(): Promise<{ page: Page }> {
    const { app, page } = await started()
    await picks(app, eight)
    await openInstall(page)
    await pickZip(page).click()
    await until(async () => await box(page).locator('fieldset').count() === 8)
    await until(() => installOf(page).isEnabled())
    return { page }
  }
  // Whether each button of the bar is in the window with nothing over it
  const inReach = (page: Page) => box(page).locator('.install-bar button').evaluateAll(all => all.map(each => {
    const { left, right, top, bottom } = each.getBoundingClientRect()
    return top >= 0 && bottom <= window.innerHeight && document.elementFromPoint((left + right) / 2, (top + bottom) / 2) === each
  }))

  it('is in reach at the bottom of the window with eight cards past it, each in full, and rests after the last', async () => {
    const { page } = await reviewing()
    await page.evaluate(() => window.scrollTo(0, 0))
    expect(await page.evaluate(() => [...document.querySelectorAll('fieldset')].at(-1)!.getBoundingClientRect().top > window.innerHeight)).toBe(true)
    expect(await inReach(page)).toEqual([true, true])
    expect(await page.evaluate(() => Math.round(window.innerHeight - document.querySelector('.install-bar')!.getBoundingClientRect().bottom))).toBe(0)
    expect(await box(page).locator('.ticked').innerText()).toBe('8 of 8 ticked')
    for (const letter of 'abcdefgh') {
      const card = box(page).locator('fieldset', { hasText: `(card-${letter})` })
      expect(await card.getByText('Class 1, Reader', { exact: true }).isVisible()).toBe(true)
      expect(await card.getByRole('list', { name: `What card-${letter} may do` }).getByText('Read the notes at "notes/**"').isVisible()).toBe(true)
    }
    await box(page).evaluate(section => section.scrollIntoView({ block: 'end' }))
    const rests = await page.evaluate(() => {
      const bar = document.querySelector('.install-bar')!
      return bar.previousElementSibling!.getBoundingClientRect().bottom <= bar.getBoundingClientRect().top
    })
    expect(rests).toBe(true)
  })

  // Tab from the heading to Cancel and back, each control scrolled clear of the bar as it takes focus. One window takes
  // every size in turn, so each walk starts with the size taken and drawn, the page at its top and focus on the heading
  it('covers no control that takes focus in a window of any size', async () => {
    const { page } = await reviewing()
    const covered = () => page.evaluate(() => {
      const active = document.activeElement as HTMLElement
      const { left, right, top, bottom } = active.getBoundingClientRect()
      const name = active.dataset.key ?? active.textContent
      const over = document.elementFromPoint((left + right) / 2, (top + bottom) / 2)
      const bar = document.querySelector('.install-bar')!
      const under = !bar.contains(active) && bottom > bar.getBoundingClientRect().top && top < bar.getBoundingClientRect().bottom
      return { name, clear: over === active && !under }
    })
    const ticks = [...'abcdefgh'].map(letter => `tick:card-${letter}`)
    for (const [width, height] of [[640, 720], [380, 420], [900, 300], [500, 260], [640, 180], [300, 200], [200, 120], [640, 40]] as const) {
      const at = `in a window of ${width} by ${height}`
      await page.setViewportSize({ width, height })
      expect(await page.evaluate(() => [window.innerWidth, window.innerHeight]), at).toEqual([width, height])
      // The heights of the header and the bar are measured as the window draws
      await page.evaluate(() => new Promise<void>(drawn => requestAnimationFrame(() => requestAnimationFrame(() => drawn()))))
      await page.evaluate(() => window.scrollTo(0, 0))
      const walked: { name: string | null, clear: boolean }[] = []
      await page.locator('#installing-heading').focus()
      for (let step = 0; step < 10; step++) {
        await page.keyboard.press('Tab')
        walked.push(await covered())
      }
      for (let step = 0; step < 9; step++) {
        await page.keyboard.press('Shift+Tab')
        walked.push(await covered())
      }
      // Soft, so a size with a covered control doesn't hide what the sizes after it find
      expect.soft(walked.map(each => each.name), at).toEqual([...ticks, 'Cancel', 'Install', 'Cancel', ...ticks.toReversed()])
      expect.soft(walked.filter(each => !each.clear), at).toEqual([])
    }
  })
})

describe('a note beside the Install controls', () => {
  // The note answers the person's own press, so it grows below Find its release, which stays under the pointer, and
  // its REFUSED is in sight and not under the header (D-856, D-858)
  it('lands below Find its release with its word in sight in a window of 624 by 681', async () => {
    const { page } = await started()
    await page.setViewportSize({ width: 624, height: 681 })
    await openInstall(page)
    await page.locator('.plugins input[data-key="link:list"]').fill('https://gitlab.com/owner/repo')
    const find = page.getByRole('button', { name: 'Find its release', exact: true }).first()
    await find.click()
    const word = page.locator('[data-key="install answer"] [data-status="deny"]')
    await until(async () => await word.count() === 1)
    await tick(300)
    const look = await page.evaluate(() => {
      const head = document.querySelector('header')!.getBoundingClientRect().bottom
      const word = document.querySelector('[data-key="install answer"] [data-status="deny"]')!
      const at = word.getBoundingClientRect()
      const note = document.querySelector('[data-key="install answer"]')!.getBoundingClientRect()
      const find = [...document.querySelectorAll('.plugins button')].find(each => each.textContent === 'Find its release')!.getBoundingClientRect()
      return {
        word: word.textContent, seen: document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2) === word,
        noteInView: note.top >= head && note.bottom <= window.innerHeight, findBelowHead: find.top >= head,
      }
    })
    expect(look).toEqual({ word: 'REFUSED', seen: true, noteInView: true, findBelowHead: true })
  })
})

describe('the Install in the bar', () => {
  it('is drawn disabled with its controls greyed, waits out the delay and takes no focus', async () => {
    const { app, editor, page } = await started()
    await picks(app, eight)
    await page.evaluate(() => {
      const marks: { drawn?: number, first?: boolean[], enabled?: number } = (window as unknown as { marks: object }).marks = {}
      new MutationObserver(() => {
        // Cancel stands first, then Install
        const [cancel, install] = document.querySelectorAll<HTMLButtonElement>('.install-bar button')
        if (install === undefined) return
        marks.drawn ??= performance.now()
        marks.first ??= [install.disabled, cancel!.getAttribute('aria-disabled') === 'true', [...document.querySelectorAll('fieldset input')].every(each => each.getAttribute('aria-disabled') === 'true')]
        if (!install.disabled) marks.enabled ??= performance.now()
      }).observe(document, { subtree: true, childList: true, attributes: true })
    })
    await openInstall(page)
    await pickZip(page).click()
    await until(async () => await installOf(page).count() === 1)
    // A press begun inside the delay and let go after it
    const place = (await installOf(page).boundingBox())!
    await page.mouse.move(place.x + place.width / 2, place.y + place.height / 2)
    expect(await page.evaluate(() => document.activeElement!.id)).toBe('installing-heading')
    await page.mouse.down()
    const down = await installOf(page).isDisabled()
    await until(() => installOf(page).isEnabled())
    await page.mouse.up()
    // A request made late from the mouse's release would show within this time, so 500 ms is given before the pending requests are read as none
    await tick(500)
    expect(down).toBe(true)
    expect(await pending(editor)).toBe(0)
    const marks = await page.evaluate(() => (window as unknown as { marks: { drawn: number, first: boolean[], enabled: number } }).marks)
    expect(marks.first).toEqual([true, true, true])
    expect(marks.enabled - marks.drawn).toBeGreaterThanOrEqual(FIRST_IN_LINE_MS)
  })

  // Each staging's Install is in the same place at the bottom of the window
  it.each(['Enter', 'Space', 'the mouse'])('installs nothing of a newer staging by %s let go after the last one was under it', async press => {
    const { app, editor, page } = await started()
    await picks(app, eight)
    await openInstall(page)
    await pickZip(page).click()
    await until(async () => await installOf(page).count() === 1 && await installOf(page).isEnabled())
    await page.evaluate(() => window.scrollTo(0, 0))
    const old = (await installOf(page).elementHandle())!
    const place = (await installOf(page).boundingBox())!
    await picks(app, Object.fromEntries(Object.keys(eight).map(id => [`new-${id}`, { capabilities: [READ] }])))
    // The staging asked for while the press is down, by the page's own button
    if (press === 'the mouse') {
      await page.mouse.move(place.x + place.width / 2, place.y + place.height / 2)
      await page.mouse.down()
    } else {
      await installOf(page).focus()
      await send(app, 'keyDown', press)
    }
    await openInstall(page)
    await pickZip(page).evaluate(button => (button as HTMLButtonElement).click())
    await until(async () => await tickOf(page, 'new-card-a').count() === 1)
    expect(await old.evaluate(node => node.isConnected)).toBe(false)
    await until(() => installOf(page).isEnabled())
    expect(await installOf(page).boundingBox()).toEqual(place)
    if (press === 'the mouse') await page.mouse.up()
    else await send(app, 'keyUp', press)
    // A request made late from the release of the key or the mouse over the moved button would show within this time, so 500 ms is given before the pending requests are read as none
    await tick(500)
    expect(await pending(editor)).toBe(0)
    expect(await box(page).count()).toBe(1)
    // The next press on it counts
    await installOf(page).click()
    await until(async () => await pending(editor) === 1)
    await until(async () => await box(page).count() === 0 && (await page.locator('section.request').innerText()).includes('(new-card-a)'))
  })

  it('acts on Enter as it is let go', async () => {
    const { app, editor, page } = await started()
    await picks(app, eight)
    await openInstall(page)
    await pickZip(page).click()
    await until(async () => await installOf(page).count() === 1 && await installOf(page).isEnabled())
    expect(await page.evaluate(() => document.activeElement!.id)).toBe('installing-heading')
    await installOf(page).focus()
    await send(app, 'keyDown', 'Enter')
    await send(app, 'char', 'Enter')
    // The key down and the char on the install button ask for nothing before the key up and a late request would show within this time, so 300 ms is given before the pending requests are read as none
    await tick(300)
    expect(await pending(editor)).toBe(0)
    await send(app, 'keyUp', 'Enter')
    await until(async () => await pending(editor) === 1)
  })
})
