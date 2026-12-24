import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication, Page } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import { defaultSwitches, StateStore } from '../../backend/boot/state.ts'
import { ask, openTrusted, stubPicker } from '../drive.ts'
import { filesFor, workerManifest, writeApproved, writeFolder } from '../plugins-manager-fakes.ts'
import { makeZip } from '../zip-maker.ts'
import { editLimit, openInstall } from '../trusted-rows.ts'
import { FIRST_IN_LINE_WAIT } from '../waits.ts'
import { cleanup, editorPage, launch, pageAt, setUp, temp, tick, until, visibleWindows, QUIET } from './helpers.ts'

// How the trusted window is drawn: dark whatever the system’s theme, its strip, its brackets, nothing cut or out of the
// window at any width and what decides kept in view

afterEach(cleanup)

// No pair is connected, so the Identities tab isn't drawn
const TABS = ['start', 'plugins', 'switches', 'notes', 'limits'] as const
const LONG = `reader-${'x'.repeat(57)}`
const READ = { type: 'luoshu.read' as const, paths: ['notes/**'] }

// failing makes the plugin one that never says ready, so it fails once its readyMs (a second here) has run out and the
// window draws a failed plugin: the tab's mark, the row with its reason and its Restart button. A test of what the window
// draws takes it, since a check of the trust path is never narrowed to save the second. Any other plugin is a quiet one
// that starts at once, since the editor window waits for every plugin's start and a fixed 10 s of it is no limit that
// waits.ts can divide
async function started(dark: boolean, failing = false): Promise<{ app: ElectronApplication, editor: Page, page: Page }> {
  const dataDir = await temp()
  const store = new StateStore(dataDir)
  const base = { ...defaultSwitches(), skipVerification: true }
  await store.writeSwitches(failing ? { ...base, limits: { all: { readyMs: 1000 }, plugins: {} } } : base)
  await setUp(dataDir)
  const root = path.join(dataDir, 'plugins', LONG)
  await writeFolder(root, filesFor(workerManifest(LONG, { capabilities: [READ] }), { 'worker.js': failing ? '' : QUIET }))
  await writeApproved(store, LONG, root, { granted: [READ] })
  const app = await launch(dataDir, { HETU_INSTALL_DIR: await temp(), HETU_NO_RELAUNCH: '1' })
  await app.evaluate(({ nativeTheme }, theme) => { nativeTheme.themeSource = theme }, dark ? 'dark' as const : 'light' as const)
  const editor = await editorPage(app)
  await openTrusted(editor)
  const page = await pageAt(app, 'hetu://trusted/')
  await until(async () => (await visibleWindows(app)).includes('hetu://trusted/'))
  // Playwright stands light in for the system's theme until told not to
  await page.emulateMedia({ colorScheme: null })
  await until(async () => await page.locator('#panel > *').count() > 0)
  await tick(FIRST_IN_LINE_WAIT)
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
  await openInstall(page)
  await page.getByRole('button', { name: 'Install from a zip' }).first().click()
  await until(async () => await page.locator('section.installing').count() === 1)
  await tick(FIRST_IN_LINE_WAIT)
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
      // The failed plugin is drawn, its mark and its row, since a color of them is a color the window has
      const { editor, page } = await started(dark, true)
      const seen: string[][] = []
      for (const tab of TABS) {
        await page.locator(`#tab-${tab}`).click()
        seen.push(await colors(page))
      }
      await gateOff(editor, page)
      await tick(FIRST_IN_LINE_WAIT)
      seen.push(await colors(page))
      drawn.push(seen)
      const strip = await page.locator('header').evaluate(each => [getComputedStyle(each).backgroundColor, getComputedStyle(each).color])
      // The window is dark whatever the system is: its strip is swapped, ink on the ground
      expect(strip).toEqual(['rgb(255, 255, 255)', 'rgb(0, 0, 0)'])
      expect(await page.evaluate(() => [getComputedStyle(document.body).backgroundColor, getComputedStyle(document.documentElement).colorScheme])).toEqual(['rgb(0, 0, 0)', 'dark'])
      const hues = await page.evaluate(() => ['ok', 'warn', 'deny', 'ok-x', 'warn-x', 'deny-x'].map(name => getComputedStyle(document.documentElement).getPropertyValue(`--${name}`)))
      expect(hues).toEqual(['#00d26a', '#ffd400', '#ff4d4d', '#006e31', '#6e5800', '#b8141a'])
      await cleanup()
    }
    expect(drawn[1]).toEqual(drawn[0])
  })
})

describe('a control', () => {
  it('has its brackets while it can be pressed, none while greyed and its place in the Tab order in both', async () => {
    const { app, editor, page } = await started(false)
    await openInstall(page)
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
    await tick(FIRST_IN_LINE_WAIT)
    await gateOff(editor, page)
    expect(await around(page, '.decide button')).toEqual(['  ', '  '])
    await tick(FIRST_IN_LINE_WAIT)
    // Cancel stands first, and Confirm waits for the typed word
    expect(await around(page, '.decide button:nth-child(1)')).toEqual(['[ ', ' ]'])
    // Confirm has its brackets once the word it waits for is typed
    const word = JSON.parse((await page.locator('section.request:not(.installing) .label').first().innerText())) as string
    await page.getByLabel(`Type ${word} to confirm`).fill(word)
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
    await openInstall(page)
    const field = page.locator('.install-controls .field').first()
    await field.hover()
    expect(await ground('.install-controls .field')).not.toBe('rgba(0, 0, 0, 0)')
    await grey('.install-controls input')
    expect(await ground('.install-controls .field')).toBe('rgba(0, 0, 0, 0)')
  })

  it('that takes focus by a key has a ring of ink', async () => {
    const { page } = await started(false)
    await page.locator('#tab-limits').click()
    // Limits opens on Default, so Customize and a limit's field are what put a radio, a button, a number field and a select in the walk
    await editLimit(page, 'Time to start')
    // The page is dark, so its ink is the light of its own sheet
    const ink = await page.evaluate(() => {
      const probe = document.createElement('span')
      probe.style.color = 'var(--ink)'
      document.body.append(probe)
      const color = getComputedStyle(probe).color
      probe.remove()
      return color
    })
    expect(ink).toBe('rgb(255, 255, 255)')
    await page.locator('#tab-limits').focus()
    await page.keyboard.press('Tab')
    const rings: string[][] = []
    for (let at = 0; at < 40; at++) {
      const ring = await page.evaluate(() => {
        const on = document.activeElement!
        const style = getComputedStyle(on.closest('.field') ?? on)
        return [on.getAttribute('role') ?? on.tagName.toLowerCase(), style.outlineStyle, style.outlineWidth, style.outlineColor]
      })
      rings.push(ring)
      if (await page.evaluate(() => document.activeElement!.closest('.app-actions') !== null)) break
      await page.keyboard.press('Tab')
    }
    // Every control the Tab key reaches, the radio in the order once, the number field and the select of the open limit
    expect(rings.map(([kind]) => kind)).toEqual(expect.arrayContaining(['radio', 'spinbutton', 'select', 'button']))
    expect(rings.filter(([kind]) => kind === 'radio')).toHaveLength(1)
    for (const [kind, style, width, color] of rings) expect([kind, style, width, color], kind).toEqual([kind, 'solid', '2px', ink])
  })
})

describe('the window’s text', () => {
  // One window takes every size in turn, so each take sets the font and the size, leaves focus nowhere and the page at
  // its top, and is done once the window has the size and has drawn it, since the heights of the strip and the bars are
  // measured as it draws
  const SIZES = [[624, 681, 13], [500, 400, 13], [380, 420, 13], [200, 320, 13], [624, 681, 18], [500, 400, 18], [277, 420, 18]] as const
  async function sized(page: Page, width: number, height: number, size: number): Promise<void> {
    await page.evaluate(px => document.documentElement.style.setProperty('--hetu-font-size', px), `${size}px`)
    await page.setViewportSize({ width, height })
    await until(async () => (await page.evaluate(() => [window.innerWidth, window.innerHeight])).join() === `${width},${height}`, `the window to be ${width} by ${height}`)
    await page.evaluate(() => new Promise<void>(drawn => requestAnimationFrame(() => requestAnimationFrame(() => drawn()))))
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur()
      window.scrollTo(0, 0)
    })
  }

  // Known red on macOS since 2026-12-01: the 277 by 420 window at 18 px finds a fault ("wraps with room: BUTTON. Pick the notes folder") on some runs, last seen 2026-12-03. Fixed in the batch round for macOS reds, not per PR (EP-28.25)
  it('is whole and inside the window at every size and text size', async () => {
    // The failed plugin is drawn, its row with the reason and the Restart button, which are text that must stay whole at each size
    const { app, editor, page } = await started(false, true)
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
        if (each.matches('button:not([role=tab])')) {
          const button = each as HTMLElement
          const parent = getComputedStyle(button.parentElement!)
          let room = button.parentElement!.clientWidth - parseFloat(parent.paddingLeft) - parseFloat(parent.paddingRight)
          // In a grid it has the columns it is placed in, since the others hold the row's state and actions beside it
          if (parent.display === 'grid') {
            const tracks = parent.gridTemplateColumns.split(' ').map(parseFloat)
            const gap = parseFloat(parent.columnGap) || 0
            const origin = button.parentElement!.getBoundingClientRect().left + parseFloat(parent.paddingLeft)
            const at = tracks.findIndex((_, track) => Math.abs(origin + tracks.slice(0, track).reduce((sum, width) => sum + width + gap, 0) - box.left) < 1)
            const end = getComputedStyle(button).gridColumnEnd
            const span = end === '-1' ? tracks.length - at : Number(/^span (\d+)$/.exec(end)?.[1] ?? 1)
            if (at >= 0) room = tracks.slice(at, at + span).reduce((sum, width) => sum + width, 0) + gap * (span - 1)
          }
          // It wraps when it is taller than it is on one line, which it needn't when it fits a row of its own
          button.style.cssText = 'white-space: nowrap; width: max-content; max-width: none'
          const single = button.getBoundingClientRect().height
          if (button.offsetWidth <= room && box.height > single + 1) found.push(`wraps with room: ${name}`)
          button.style.cssText = ''
        }
      }
      return found
    })
    // Soft, so a size with a fault doesn't hide what the sizes after it find
    const atEverySize = async (state: string, drawn = async () => {}) => {
      for (const [width, height, size] of SIZES) {
        await sized(page, width, height, size)
        await drawn()
        expect.soft(await faults(), `${state} in a window of ${width} by ${height} with text of ${size} px`).toEqual([])
      }
    }
    for (const tab of TABS) {
      await page.locator(`#tab-${tab}`).click()
      if (tab === 'switches') await page.locator('summary').click()
      await atEverySize(tab)
    }
    await page.locator('#tab-plugins').click()
    await installs(app, page, ['runner'])
    await atEverySize('the install box')
    await gateOff(editor, page)
    await atEverySize('a held request')
    // At the page's end the request is out of view, so the line that names it is drawn too
    await atEverySize('a held request out of view', async () => {
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
      await page.getByRole('button', { name: 'Show it' }).waitFor()
    })
  })
})

describe('a request’s Confirm and Cancel', () => {
  it('stay in view while the request runs past the window, the field above scrolled clear of them', async () => {
    const { editor, page } = await started(false)
    await gateOff(editor, page)
    await tick(FIRST_IN_LINE_WAIT)
    // A window a little lower than the request is tall, so it runs past the bottom
    const tall = await page.locator('section.request').evaluate(each => each.getBoundingClientRect().height)
    await page.setViewportSize({ width: 624, height: Math.max(120, Math.floor(tall * 0.8)) })
    // The window scrolled to the bar by itself, so the top is where the request starts
    await page.evaluate(() => window.scrollTo(0, 0))
    // The resize and the scroll to the top are laid out by the page and nothing announces it, so 300 ms is given before the request's place is read
    await tick(300)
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
    await until(async () => (await page.locator('section.request p.next').allInnerTexts()).includes('Next: Set the limit Time to start (ms) to 20000 for every plugin'))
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

describe('a tab’s mark', () => {
  it('has deny for what failed and warn for the rest, its separator plain and its text as it is', async () => {
    const { page } = await started(false, true)
    const mark = page.locator('#tab-plugins .mark')
    await until(async () => await mark.count() === 1)
    // The editor shows once the core is up, so the trusted window can open before the worker that never says ready runs out its deadline and the mark says it failed (EP-46.1)
    await until(async () => ((await mark.textContent()) ?? '') !== '')
    const drawn = await mark.evaluate(each => [each.textContent, getComputedStyle(each).color, ...[...each.children].map(count => `${(count as HTMLElement).innerText} ${getComputedStyle(count).color}`)])
    expect(drawn).toEqual(['1 failed', 'rgb(255, 255, 255)', '1 FAILED rgb(255, 77, 77)'])
    expect(await page.locator('#tab-switches .mark').evaluate(each => [...each.children].map(count => `${(count as HTMLElement).innerText} ${getComputedStyle(count).color}`))).toEqual(['1 LOOSENED rgb(255, 212, 0)'])
  })
})

describe('what is drawn in a hue', () => {
  // One launch for three: the Advanced line is read first in a window nothing was done in, the refused note types in
  // Limits and the install box, which stays open, comes last
  it('says what is loosened, a refused change and what Install found by the word in the hue', async () => {
    const { app, page } = await started(false)

    // The Advanced line says what is loosened by the word in the hue, the rest of the line plain
    await page.locator('#tab-switches').click()
    const drawn = await page.locator('.loosened').evaluate(each => [each.textContent, getComputedStyle(each).color, ...[...each.querySelectorAll('[data-status]')].flatMap(word => [word.textContent, getComputedStyle(word).color])])
    expect(drawn).toEqual([' · LOOSENED verification skipped · 2 unsigned builds trusted', 'rgb(255, 255, 255)', 'LOOSENED', 'rgb(255, 212, 0)'])

    // A note that a change was refused says the word in the hue with the note read aloud, and one on what was typed doesn’t
    // The core's refusal is a note of its own, what was typed that doesn't parse is said under the field, each with its word in deny
    const said = (selector: string) => page.locator(selector).first().evaluate(each => [each.textContent, ...[...each.querySelectorAll('[data-status]')].map(word => `${(word as HTMLElement).innerText} ${getComputedStyle(word).color}`)])
    await page.locator('#tab-limits').click()
    await editLimit(page, 'Time to start')
    const row = page.locator('.limit', { hasText: 'Time to start' })
    await row.locator('input').fill('99999999999 s')
    await row.getByRole('button', { name: 'Set', exact: true }).click()
    await page.locator('p.note [data-status]').waitFor()
    expect(await said('p.note:has([data-status])')).toEqual(['REFUSED What you typed doesn’t match', 'REFUSED rgb(255, 77, 77)'])
    // The note is read aloud where it is drawn
    expect(await page.locator('p.note:has([data-status])').first().getAttribute('aria-live')).toBe('polite')
    await row.locator('input').fill('ten')
    await row.getByRole('button', { name: 'Set', exact: true }).click()
    await page.locator('.limit-wrong').waitFor()
    expect(await said('.limit-wrong')).toEqual(['REFUSED Type a time with its unit, such as 30 s', 'REFUSED rgb(255, 77, 77)'])

    // What Install found says a high class and an unsigned build in the word and the hue together
    await page.locator('#tab-plugins').click()
    await installs(app, page, ['runner'])
    const states = await page.locator('.installing [data-status]').evaluateAll(all => all.map(each => [(each as HTMLElement).innerText, each.textContent, getComputedStyle(each).color]))
    expect(states).toEqual([['HIGH RISK', 'High risk', 'rgb(255, 212, 0)']])
    // Unsigned is a label hetu vouches for, drawn swapped
    expect(await page.locator('.installing .badge').evaluate(each => [each.textContent, getComputedStyle(each).backgroundColor, getComputedStyle(each).color])).toEqual(['Unsigned', 'rgb(255, 255, 255)', 'rgb(0, 0, 0)'])
    expect(await page.locator('.installing p', { hasText: 'High risk' }).evaluate(each => each.textContent)).toBe('High risk Class 4, Powerful')
  })
})
