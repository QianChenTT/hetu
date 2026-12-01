import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication, Page } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import { defaultSwitches, StateStore } from '../../backend/boot/state.ts'
import { ask, stubPicker } from '../drive.ts'
import { filesFor, workerManifest, writeApproved, writeFolder } from '../plugins-manager-fakes.ts'
import { makeZip } from '../zip-maker.ts'
import { cleanup, editorPage, launch, pageAt, setUp, temp, tick, until, visibleWindows } from './helpers.ts'

// How the trusted window is drawn: light whatever the system's theme, its strip, its brackets, nothing cut or out of the
// window at any width and what decides kept in view

afterEach(cleanup)

// The input delay and a little more, so a press after it lands
const PAST_DELAY = 1300
const TABS = ['start', 'plugins', 'switches', 'notes', 'identities', 'limits'] as const
const LONG = `reader-${'x'.repeat(57)}`
const READ = { type: 'luoshu.read' as const, paths: ['notes/**'] }

async function started(dark: boolean): Promise<{ app: ElectronApplication, editor: Page, page: Page }> {
  const dataDir = await temp()
  const store = new StateStore(dataDir)
  await store.writeSwitches({ ...defaultSwitches(), skipVerification: true })
  await setUp(dataDir)
  const root = path.join(dataDir, 'plugins', LONG)
  await writeFolder(root, filesFor(workerManifest(LONG, { capabilities: [READ] }), { 'worker.js': '' }))
  await writeApproved(store, LONG, root, { granted: [READ] })
  const app = await launch(dataDir, { HETU_INSTALL_DIR: await temp(), HETU_NO_RELAUNCH: '1' })
  await app.evaluate(({ nativeTheme }, theme) => { nativeTheme.themeSource = theme }, dark ? 'dark' as const : 'light' as const)
  const editor = await editorPage(app)
  expect((await ask(editor, 'app.openSecurity')).ok).toBe(true)
  const page = await pageAt(app, 'hetu://trusted/')
  await until(async () => (await visibleWindows(app)).includes('hetu://trusted/'))
  // Playwright stands light in for the system's theme until told not to
  await page.emulateMedia({ colorScheme: null })
  await until(async () => await page.locator('#panel h2').count() > 0)
  await tick(PAST_DELAY)
  expect(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(dark)
  return { app, editor, page }
}

const gateOff = async (editor: Page, page: Page) => {
  expect((await ask(editor, 'security.request', { change: { kind: 'plugin.off', plugin: 'gate' } })).ok).toBe(true)
  await until(async () => await page.locator('section.request:not(.installing)').count() === 1)
}

async function installs(app: ElectronApplication, page: Page, ids: string[]): Promise<void> {
  const zip = path.join(await temp(), 'plugins.zip')
  await writeFile(zip, makeZip(ids.flatMap(id => Object.entries(filesFor(workerManifest(id, { capabilities: [{ type: 'exec', commands: [['git', 'status']], env: [] }] }), { 'worker.js': '' }))
    .map(([name, text]) => ({ name: `${id}/${name}`, data: text })))))
  await stubPicker(app, zip)
  await page.getByRole('button', { name: 'Install from a zip' }).first().click()
  await until(async () => await page.locator('section.installing').count() === 1)
  await tick(PAST_DELAY)
}

// Every color the page draws with, and what it draws before and after a control
const colors = (page: Page) => page.evaluate(() => [...new Set([...document.querySelectorAll('*')].flatMap(each =>
  ['', '::before', '::after'].flatMap(part => {
    const { color, backgroundColor, outlineColor, borderTopColor } = getComputedStyle(each, part || null)
    return [color, backgroundColor, outlineColor, borderTopColor]
  })))].sort())
const around = (page: Page, selector: string) => page.locator(selector).first().evaluate(each => ['::before', '::after'].map(part => /^"([^"]*)"/.exec(getComputedStyle(each, part).content)?.[1] ?? null))

describe('the trusted window with the system dark', () => {
  it('draws each tab and a held request in the colors it has with the system light, its strip swapped', async () => {
    const drawn: string[][][] = []
    for (const dark of [false, true]) {
      const { editor, page } = await started(dark)
      const seen: string[][] = []
      for (const tab of TABS) {
        await page.locator(`#tab-${tab}`).click()
        seen.push(await colors(page))
      }
      await gateOff(editor, page)
      await tick(PAST_DELAY)
      seen.push(await colors(page))
      drawn.push(seen)
      const strip = await page.locator('header').evaluate(each => [getComputedStyle(each).backgroundColor, getComputedStyle(each).color])
      expect(strip).toEqual(['rgb(10, 10, 10)', 'rgb(250, 250, 250)'])
      expect(await page.evaluate(() => [getComputedStyle(document.body).backgroundColor, getComputedStyle(document.documentElement).colorScheme])).toEqual(['rgb(250, 250, 250)', 'light'])
      const hues = await page.evaluate(() => ['ok', 'warn', 'deny', 'ok-x', 'warn-x', 'deny-x'].map(name => getComputedStyle(document.documentElement).getPropertyValue(`--${name}`)))
      expect(hues).toEqual(['#006e31', '#6e5800', '#b8141a', '#00d26a', '#ffd400', '#ff4d4d'])
      await cleanup()
    }
    expect(drawn[1]).toEqual(drawn[0])
  })
})

describe('a control', () => {
  it('has its brackets while it can be pressed, none while greyed and its place in the Tab order in both', async () => {
    const { app, editor, page } = await started(false)
    expect(await around(page, '.app-actions button')).toEqual(['[ ', ' ]'])
    expect(await around(page, '.install-controls button')).toEqual(['[ ', '… ]'])
    expect(await around(page, '.install-controls .field')).toEqual(['[ ', ' ]'])
    expect(await around(page, '.tab[aria-selected=true]')).toEqual(['›', null])
    await page.locator('#tab-switches').click()
    expect((await around(page, 'summary'))[0]).toBe('[+] ')
    await page.locator('#tab-plugins').click()
    await installs(app, page, ['runner'])
    expect((await around(page, 'fieldset input'))[0]).toBe('[ ]')
    await page.locator('fieldset input').click()
    expect((await around(page, 'fieldset input'))[0]).toBe('[x]')
    // Greyed as the window gaining focus greys it, read in the same task, each choice keeping its answer
    const greyed = await page.evaluate(async () => {
      window.dispatchEvent(new Event('focus'))
      await new Promise(resolve => setTimeout(resolve, 50))
      const read = (selector: string) => ['::before', '::after'].map(part => getComputedStyle(document.querySelector(selector)!, part).content)
      return { tick: read('fieldset input')[0], button: read('.app-actions button'), opens: read('.install-controls button'), field: read('.install-controls .field'), index: document.querySelector<HTMLElement>('.app-actions button')!.tabIndex }
    })
    expect(greyed).toEqual({ tick: '" x " / ""', button: ['"  " / ""', '"  " / ""'], opens: ['"  " / ""', '"…  " / ""'], field: ['"  " / ""', '"  " / ""'], index: 0 })
    await tick(PAST_DELAY)
    await gateOff(editor, page)
    expect(await around(page, '.decide button')).toEqual(['  ', '  '])
    await tick(PAST_DELAY)
    expect(await around(page, '.decide button:nth-child(2)')).toEqual(['[ ', ' ]'])
  })

  // Put in by the test, since the window has no button that lists
  it('that opens something loses its brackets while it can’t be pressed and keeps its …', async () => {
    const { page } = await started(false)
    const drawn = await page.evaluate(() => [['role', 'combobox'], ['aria-haspopup', 'dialog']].flatMap(([marks, value]) => [['', ''], ['disabled', ''], ['aria-disabled', 'true']].map(([off, is]) => {
      const button = document.createElement('button')
      button.setAttribute(marks!, value!)
      if (off !== '') button.setAttribute(off!, is!)
      document.querySelector('#panel')!.append(button)
      return ['::before', '::after'].map(part => getComputedStyle(button, part).content.split(' / ')[0])
    })))
    const gone = ['"  "', '"…  "']
    expect(drawn).toEqual([['"[ "', '"… ]"'], gone, gone, ['"[ "', '"… ]"'], gone, gone])
  })

  it('greyed is drawn neither hovered nor pressed', async () => {
    const { page } = await started(false)
    await page.locator('#tab-start').click()
    const next = page.locator('[data-key="guide-next"]')
    const ground = (selector: string) => page.locator(selector).first().evaluate(each => getComputedStyle(each).backgroundColor)
    await next.hover()
    expect(await ground('[data-key="guide-next"]')).toBe('rgba(0, 0, 0, 0)')
    await page.mouse.down()
    expect(await ground('[data-key="guide-next"]')).toBe('rgba(0, 0, 0, 0)')
    await page.mouse.up()
    // A tab drawn keeps its fill and a field has none under the pointer
    await page.locator('#tab-plugins').click()
    const current = await ground('#tab-plugins')
    const grey = (selector: string) => page.locator(selector).first().evaluate(each => each.setAttribute('aria-disabled', 'true'))
    await grey('#tab-plugins')
    await page.mouse.down()
    expect(await ground('#tab-plugins')).toBe(current)
    await page.mouse.up()
    const field = page.locator('.install-controls .field').first()
    await field.hover()
    expect(await ground('.install-controls .field')).not.toBe('rgba(0, 0, 0, 0)')
    await grey('.install-controls input')
    expect(await ground('.install-controls .field')).toBe('rgba(0, 0, 0, 0)')
  })

  it('that takes focus by a key has a ring of ink', async () => {
    const { page } = await started(false)
    await page.locator('#tab-limits').click()
    await page.locator('#tab-limits').press('Tab')
    const rings: unknown[] = []
    for (let at = 0; at < 4; at++) {
      rings.push(await page.evaluate(() => {
        const on = document.activeElement!
        const ring = getComputedStyle(on.closest('.field') ?? on)
        return [on.tagName, ring.outlineStyle, ring.outlineWidth, ring.outlineColor]
      }))
      await page.keyboard.press('Tab')
    }
    expect(rings).toEqual(['INPUT', 'SELECT', 'BUTTON', 'INPUT'].map(tag => [tag, 'solid', '2px', 'rgb(10, 10, 10)']))
  })
})

describe('the window’s text', () => {
  it.each([[624, 681, 13], [500, 400, 13], [380, 420, 13], [200, 320, 13], [624, 681, 18], [500, 400, 18], [277, 420, 18]])('is whole and inside a window of %i by %i with text of %i px', async (width, height, size) => {
    const { app, editor, page } = await started(false)
    await page.evaluate(px => document.documentElement.style.setProperty('--hetu-font-size', px), `${size}px`)
    await page.setViewportSize({ width, height })
    // Nothing that holds text runs past its own edge or the window's, every target has its size and a button's words
    // wrap only where it has no room for them on a row of its own
    const faults = () => page.evaluate(() => {
      const found: string[] = []
      const { scrollWidth, clientWidth } = document.documentElement
      if (scrollWidth > clientWidth) found.push('the page scrolls sideways')
      for (const each of document.querySelectorAll('body *:not(.status, script, option)')) {
        const box = each.getBoundingClientRect()
        if (box.width === 0) continue
        const name = `${each.tagName}.${each.className} ${each.textContent?.slice(0, 40)}`
        if (box.right > clientWidth + 1) found.push(`past the window: ${name}`)
        if (!each.matches('input, select') && getComputedStyle(each).display !== 'inline' && each.clientWidth > 0 && each.scrollWidth > each.clientWidth + 1) found.push(`cut: ${name}`)
        if (each.matches('button, input, select, summary') && (box.height < 24 || box.width < 24)) found.push(`small: ${name}`)
        if (each.matches('button:not([role=tab])') && box.height > parseFloat(getComputedStyle(each).minHeight)) {
          const button = each as HTMLElement
          const parent = getComputedStyle(button.parentElement!)
          const room = button.parentElement!.clientWidth - parseFloat(parent.paddingLeft) - parseFloat(parent.paddingRight)
          button.style.cssText = 'white-space: nowrap; width: max-content; max-width: none'
          if (button.offsetWidth <= room) found.push(`wraps with room: ${name}`)
          button.style.cssText = ''
        }
      }
      return found
    })
    for (const tab of TABS) {
      await page.locator(`#tab-${tab}`).click()
      if (tab === 'switches') await page.locator('summary').click()
      expect(await faults(), tab).toEqual([])
    }
    await page.locator('#tab-plugins').click()
    await installs(app, page, ['runner'])
    expect(await faults(), 'the install box').toEqual([])
    await gateOff(editor, page)
    expect(await faults(), 'a held request').toEqual([])
  })
})

describe('a request’s Confirm and Cancel', () => {
  it('stay in view while the request runs past the window, the field above scrolled clear of them', async () => {
    const { editor, page } = await started(false)
    await page.setViewportSize({ width: 624, height: 260 })
    await gateOff(editor, page)
    await tick(PAST_DELAY)
    expect(await page.locator('section.request').evaluate(each => each.getBoundingClientRect().bottom > window.innerHeight)).toBe(true)
    const inView = await page.locator('.decide button').evaluateAll(all => all.map(each => {
      const { left, right, top, bottom } = each.getBoundingClientRect()
      return top >= 0 && bottom <= window.innerHeight && document.elementFromPoint((left + right) / 2, (top + bottom) / 2) === each
    }))
    expect(inView).toEqual([true, true])
    // One more that waits is said under them, so neither moves
    const places = () => page.locator('.decide button').evaluateAll(all => all.map(each => each.getBoundingClientRect().top))
    const before = await places()
    expect((await ask(editor, 'security.request', { change: { kind: 'limit.set', constant: 'readyMs', value: 20000, plugin: null } })).ok).toBe(true)
    await until(async () => (await page.locator('section.request').innerText()).includes('1 more waiting'))
    expect(await places()).toEqual(before)
    // A window whose bottom edge is just under the field, so the bar stands over it until it takes focus
    await page.evaluate(() => window.scrollTo(0, 0))
    const bottom = await page.locator('section.request input').evaluate(each => each.getBoundingClientRect().bottom)
    await page.setViewportSize({ width: 624, height: Math.ceil(bottom) + 6 })
    await page.locator('section.request h1').focus()
    await page.keyboard.press('Tab')
    const clear = await page.evaluate(() => [document.activeElement!.tagName, document.activeElement!.getBoundingClientRect().bottom <= document.querySelector('.decide')!.getBoundingClientRect().top])
    expect(clear).toEqual(['INPUT', true])
  })

  it('leave each tick of an install in view at 140 by 140, where they have no room beside it', async () => {
    const { app, page } = await started(false)
    await page.locator('#tab-plugins').click()
    await installs(app, page, ['one', 'two'])
    await page.setViewportSize({ width: 140, height: 140 })
    const seen = await page.locator('.installing input[type="checkbox"]').evaluateAll(all => all.map(each => {
      (each as HTMLElement).focus()
      each.scrollIntoView({ block: 'nearest' })
      const { left, right, top, bottom } = each.getBoundingClientRect()
      return top >= 0 && bottom <= window.innerHeight && [top + 1, bottom - 1].every(y => document.elementFromPoint((left + right) / 2, y) === each)
    }))
    expect(seen).toEqual([true, true])
  })
})

describe('a note', () => {
  it('that a change was refused says the word in the hue with the note read aloud, and one on what was typed doesn’t', async () => {
    const { page } = await started(false)
    const note = () => page.locator('.waiting > .note').evaluate(each => [each.getAttribute('aria-live'), each.textContent, ...[...each.querySelectorAll('[data-status]')].map(word => `${(word as HTMLElement).innerText} ${getComputedStyle(word).color}`)])
    await page.locator('#tab-limits').click()
    const row = page.locator('.limit', { hasText: 'Time to start (ms) ·' })
    await row.locator('input').fill('99999999999')
    await row.getByRole('button').click()
    await until(async () => (await note())[1] !== '')
    expect(await note()).toEqual(['polite', 'REFUSED What you typed doesn’t match', 'REFUSED rgb(184, 20, 26)'])
    await row.locator('input').fill('ten')
    await row.getByRole('button').click()
    await until(async () => !(await note())[1]!.includes('match'))
    expect(await note()).toEqual(['polite', 'Type a whole number from 1 up'])
  })
})

describe('a tab’s mark', () => {
  it('has deny for what failed and warn for the rest, its separator plain and its text as it is', async () => {
    const { page } = await started(false)
    const mark = page.locator('#tab-plugins .mark')
    await until(async () => await mark.count() === 1)
    const drawn = await mark.evaluate(each => [each.textContent, getComputedStyle(each).color, ...[...each.children].map(count => `${(count as HTMLElement).innerText} ${getComputedStyle(count).color}`)])
    expect(drawn).toEqual(['1 failed', 'rgb(10, 10, 10)', '1 FAILED rgb(184, 20, 26)'])
    expect(await page.locator('#tab-switches .mark').evaluate(each => [...each.children].map(count => `${(count as HTMLElement).innerText} ${getComputedStyle(count).color}`))).toEqual(['1 LOOSENED rgb(110, 88, 0)'])
  })
})

describe('what is loosened', () => {
  it('is said on the Advanced line by the word in the hue, the rest of the line plain', async () => {
    const { page } = await started(false)
    await page.locator('#tab-switches').click()
    const drawn = await page.locator('.loosened').evaluate(each => [each.textContent, getComputedStyle(each).color, ...[...each.querySelectorAll('[data-status]')].flatMap(word => [word.textContent, getComputedStyle(word).color])])
    expect(drawn).toEqual([' · LOOSENED verification skipped · 2 unsigned builds trusted', 'rgb(10, 10, 10)', 'LOOSENED', 'rgb(110, 88, 0)'])
  })
})

describe('what Install found', () => {
  it('says a high class and an unsigned build in the word and the hue together', async () => {
    const { app, page } = await started(false)
    await installs(app, page, ['runner'])
    const states = await page.locator('.installing [data-status]').evaluateAll(all => all.map(each => [(each as HTMLElement).innerText, each.textContent, getComputedStyle(each).color]))
    expect(states).toEqual([['UNSIGNED', 'Unsigned', 'rgb(110, 88, 0)'], ['POWERFUL', 'Powerful', 'rgb(110, 88, 0)']])
    expect(await page.locator('.installing .high').evaluate(each => each.textContent)).toBe('Higher risk: class 4, Powerful')
  })
})
