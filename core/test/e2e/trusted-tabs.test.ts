import path from 'node:path'
import type { ElectronApplication, Locator, Page } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import { defaultSwitches, type Plugin, StateStore, type Switches } from '../../backend/boot/state.ts'
import { ask, openTrusted } from '../drive.ts'
import { filesFor, workerManifest, writeApproved, writeFolder } from '../plugins-manager-fakes.ts'
import { editLimit, openInstall, rowOf, switchOf } from '../trusted-rows.ts'
import { FIRST_IN_LINE_WAIT } from '../waits.ts'
import { drawNow, hearDraws } from './draw-number.ts'
import { cleanup, editorPage, launch, logged, pageAt, setUp, temp, tick, until, visibleWindows, QUIET } from './helpers.ts'

// The trusted window's tabs: what a press, an Enter, a focus and a field half typed live through, the Tab order, the
// Advanced fold, the window's scroll and what it does when its screen can't be built

afterEach(cleanup)

const limit = (value: number) => ({ kind: 'limit.set', constant: 'readyMs', value, plugin: null })
const limitLine = (value: number) => `Set the limit Time to start (ms) to ${value} for every plugin`

// reader reads notes and reaches the network, each of its items with a switch
async function started(switches: Partial<Switches> = {}, reader: Partial<Plugin> = {}): Promise<{ dataDir: string, app: ElectronApplication, editor: Page }> {
  const dataDir = await temp()
  const store = new StateStore(dataDir)
  await store.writeSwitches({ ...defaultSwitches(), ...switches })
  await setUp(dataDir)
  const root = path.join(dataDir, 'plugins', 'reader')
  await writeFolder(root, filesFor(workerManifest('reader', { capabilities: [{ type: 'luoshu.read', paths: ['**'] }] }), { 'worker.js': QUIET }))
  await writeApproved(store, 'reader', root, { granted: [{ type: 'luoshu.read', paths: ['**'] }], ...reader })
  const app = await launch(dataDir, { HETU_INSTALL_DIR: await temp(), HETU_NO_RELAUNCH: '1' })
  const editor = await editorPage(app)
  await hearDraws(app)
  return { dataDir, app, editor }
}

async function held(editor: Page, change: object): Promise<string> {
  const reply = await ask(editor, 'security.request', { change })
  expect(reply.ok).toBe(true)
  return (reply.result as { held: string }).held
}

async function opened(app: ElectronApplication, editor: Page): Promise<Page> {
  await openTrusted(editor)
  const page = await pageAt(app, 'hetu://trusted/')
  await until(async () => (await visibleWindows(app)).includes('hetu://trusted/'))
  await until(async () => await page.locator('#panel > *').count() > 0)
  await tick(FIRST_IN_LINE_WAIT)
  return page
}

const showing = (page: Page, line: string) => until(async () => (await page.locator('#root').innerText()).includes(line), `${line} in the window`)
const tabOf = (page: Page, name: string) => page.locator('[role=tab]', { hasText: name })
const requests = async (editor: Page) => ((await ask(editor, 'core.status')).result as { pending: { id: string }[] }).pending.length
const same = (on: Locator) => on.evaluate(element => document.activeElement === element)
const send = (app: ElectronApplication, type: 'keyDown' | 'char' | 'keyUp', keyCode: string) => app.evaluate(({ webContents }, [type, keyCode]) => {
  webContents.getAllWebContents().find(each => each.getURL() === 'hetu://trusted/')!.sendInputEvent({ type, keyCode })
}, [type, keyCode] as const)
const readyMsValue = (page: Page) => page.getByLabel('New value for Time to start', { exact: true })
const readyMsWho = (page: Page) => page.getByLabel('Who Time to start is set for', { exact: true })
const readyMsSet = (page: Page) => page.locator('.limit', { hasText: 'Time to start' }).getByRole('button', { name: 'Set', exact: true })
const changeReadyMs = (page: Page) => editLimit(page, 'Time to start')
const focused = (page: Page) => page.evaluate(() => {
  const active = document.activeElement!
  return `${active.tagName} ${active.id !== '' ? active.id : active.textContent}`
})

describe('a request that comes while the human is on a tab', () => {
  // Two wait already, so one more changes a count above and moves nothing under the pointer
  it.each(['Enter', 'the mouse'])('takes nothing from a press on Set by %s and what was typed for it', async press => {
    const { app, editor } = await started()
    await held(editor, limit(30000))
    await held(editor, limit(40000))
    const page = await opened(app, editor)
    await tabOf(page, 'Limits').click()
    await changeReadyMs(page)
    await readyMsValue(page).fill('20 s')
    await readyMsWho(page).selectOption('reader')
    const set = (await readyMsSet(page).elementHandle())!
    if (press === 'the mouse') {
      await readyMsSet(page).hover()
      await page.mouse.down()
    } else {
      await readyMsSet(page).focus()
      await send(app, 'keyDown', 'Enter')
    }
    await held(editor, limit(50000))
    await showing(page, 'and 1 more waiting')
    expect(await set.evaluate(node => node.isConnected)).toBe(true)
    expect([await readyMsValue(page).inputValue(), await readyMsWho(page).inputValue()]).toEqual(['20 s', 'reader'])
    if (press === 'the mouse') await page.mouse.up()
    else await send(app, 'keyUp', 'Enter')
    await showing(page, 'and 2 more waiting')
    expect(await requests(editor)).toBe(4)
    // Answered, so nothing typed is left
    await until(async () => await readyMsValue(page).count() === 0)
    await changeReadyMs(page)
    expect(await readyMsValue(page).inputValue()).toBe('')
    expect(await readyMsWho(page).inputValue()).toBe('')
  })

  it('takes nothing from a press on a tab', async () => {
    const { app, editor } = await started()
    const page = await opened(app, editor)
    await tabOf(page, 'Notes folder').hover()
    await page.mouse.down()
    await held(editor, limit(20000))
    await showing(page, limitLine(20000))
    await page.mouse.up()
    await until(async () => await tabOf(page, 'Notes folder').getAttribute('aria-selected') === 'true')
  })
})

describe('a field half typed', () => {
  it('is kept with its caret across updates and across a tab picked and back, a value refused kept too', async () => {
    const { app, editor } = await started()
    const page = await opened(app, editor)
    await openInstall(page)
    const link = page.locator('.plugins input[data-key="link:list"]')
    await link.fill('https://a/b')
    await link.evaluate(input => (input as HTMLInputElement).setSelectionRange(3, 3))
    await held(editor, limit(20000))
    await showing(page, limitLine(20000))
    expect(await link.evaluate(input => [(input as HTMLInputElement).value, (input as HTMLInputElement).selectionStart, document.activeElement === input])).toEqual(['https://a/b', 3, true])
    await tabOf(page, 'Limits').click()
    await changeReadyMs(page)
    await readyMsValue(page).fill('ten')
    await readyMsSet(page).click()
    await showing(page, 'Type a time with its unit, such as 30 s')
    // Its words are in the page once
    expect(await page.evaluate(() => document.body.textContent!.split('Type a time with its unit, such as 30 s').length)).toBe(2)
    expect(await readyMsValue(page).inputValue()).toBe('ten')
    await tabOf(page, 'Plugins').click()
    expect(await link.inputValue()).toBe('https://a/b')
    await tabOf(page, 'Limits').click()
    expect(await readyMsValue(page).inputValue()).toBe('ten')
  })
})

describe('focus on the tabs', () => {
  it('stays on a tab as the arrows pick the next one, past an end to the other', async () => {
    const { app, editor } = await started()
    const page = await opened(app, editor)
    await tabOf(page, 'Plugins').focus()
    for (const [key, at] of [['ArrowDown', 'tab-switches'], ['ArrowUp', 'tab-plugins'], ['ArrowUp', 'tab-start'], ['ArrowUp', 'tab-limits'], ['ArrowDown', 'tab-start']] as const) {
      await page.keyboard.press(key)
      expect(await focused(page)).toBe(`BUTTON ${at}`)
      expect(await page.locator(`#${at}`).getAttribute('aria-selected')).toBe('true')
      expect(await page.locator('#panel').getAttribute('aria-labelledby')).toBe(at)
      expect(await page.locator('[role=tab][tabindex="0"]').evaluateAll(all => all.map(each => each.id))).toEqual([at])
    }
  })

  it('stays on a control across an update and goes to the one that took its place, a press on it counting for nothing', async () => {
    const { app, editor } = await started()
    const page = await opened(app, editor)
    const row = rowOf(page, 'folder:reader')
    await row.getByRole('button', { name: 'reader', exact: true }).click()
    const item = switchOf(row, 'reader: Read all your notes')
    expect(await page.getByRole('button', { name: 'Remove reader', exact: true }).count()).toBe(1)
    expect(await item.getAttribute('aria-checked')).toBe('true')
    await item.focus()
    await held(editor, limit(20000))
    await showing(page, limitLine(20000))
    // A heading drawn takes it, back on the item for the rest
    await item.focus()
    await held(editor, limit(30000))
    await showing(page, `Next: ${limitLine(30000)}`)
    expect(await same(item)).toBe(true)
    // Narrows, so it applies at once and the switch turns
    const old = (await item.elementHandle())!
    await send(app, 'keyDown', 'Enter')
    await send(app, 'keyUp', 'Enter')
    await until(async () => await item.getAttribute('aria-checked') === 'false')
    expect(await old.evaluate(node => node.isConnected)).toBe(false)
    expect(await same(item)).toBe(true)
  })

  it('goes to the panel with its control gone with the tab, never the body', async () => {
    const { app, editor } = await started()
    const page = await opened(app, editor)
    await tabOf(page, 'Get started').click()
    await page.getByRole('button', { name: 'Go to Plugins' }).click()
    await rowOf(page, 'folder:reader').waitFor()
    expect(await focused(page)).toBe('DIV panel')
  })

  it('is left alone once the human pressed on empty space and a control that had it goes', async () => {
    const { app, editor } = await started()
    const id = await held(editor, limit(20000))
    const page = await opened(app, editor)
    const cancel = page.locator('section.request').getByRole('button', { name: 'Cancel' })
    await cancel.focus()
    await page.locator('header').click()
    expect(await focused(page)).toMatch(/^BODY/)
    expect((await ask(page, 'security.cancel', { requestId: id })).ok).toBe(true)
    await until(async () => await page.locator('section.request').count() === 0)
    expect(await focused(page)).toMatch(/^BODY/)
  })
})

describe('a plugin switched on in its row', () => {
  it('opens its Confirm in the row on Space on its switch and switches on Space on that Confirm, main hearing both, a script’s Confirm answering throttled (D-768)', async () => {
    const { app, editor } = await started({}, { enabled: false })
    const page = await opened(app, editor)
    const row = rowOf(page, 'folder:reader')
    const toggle = switchOf(row, 'reader')
    expect(await toggle.getAttribute('aria-checked')).toBe('false')
    await toggle.focus()
    await send(app, 'keyDown', 'Space')
    await send(app, 'keyUp', 'Space')
    const decide = row.locator('section.request .decide')
    await decide.waitFor()
    expect(await decide.getByRole('button').allInnerTexts()).toEqual(['Cancel', 'Confirm'])
    const confirm = decide.getByRole('button', { name: 'Confirm', exact: true })
    expect(await same(confirm)).toBe(false)
    await until(() => confirm.isEnabled())
    for (let at = 0; at < 6 && !await same(confirm); at++) {
      await send(app, 'keyDown', 'Tab')
      await send(app, 'keyUp', 'Tab')
      await tick(50)
    }
    expect(await same(confirm)).toBe(true)
    // The Confirm stands where the switch was, nothing is on yet and a Confirm a script sends for the request
    // answers throttled. It names the drawing the page last said, so only the missing press refuses it
    expect(await toggle.count()).toBe(0)
    const asked = ((await ask(editor, 'core.status')).result as { pending: { id: string }[] }).pending
    expect(asked.length).toBe(1)
    expect((await ask(page, 'security.confirm', { requestId: asked[0]!.id, draw: await drawNow(app) })).refusal?.code).toBe('throttled')
    expect(await requests(editor)).toBe(1)
    await tick(FIRST_IN_LINE_WAIT)
    await send(app, 'keyDown', 'Space')
    await send(app, 'keyUp', 'Space')
    await until(async () => await switchOf(rowOf(page, 'folder:reader'), 'reader').getAttribute('aria-checked') === 'true')
    expect(await requests(editor)).toBe(0)
    const listed = (await ask(page, 'security.list')).result as { plugins: { id: string, from: string, on: boolean }[] }
    expect(listed.plugins.find(each => each.id === 'reader' && each.from === 'folder')?.on).toBe(true)
  })
})

describe('the Tab order', () => {
  it('goes from the tab picked through the content to Restart and Quit, which stay under the tabs', async () => {
    const { app, editor } = await started()
    const page = await opened(app, editor)
    const last = page.locator('#panel button').last()
    await last.focus()
    await page.keyboard.press('Tab')
    expect(await focused(page)).toBe('BUTTON Restart hetu')
    await page.keyboard.press('Tab')
    expect(await focused(page)).toBe('BUTTON Quit')
    await tabOf(page, 'Plugins').focus()
    await page.keyboard.press('Tab')
    expect(await page.evaluate(() => document.activeElement!.closest('#panel') !== null)).toBe(true)
    // Their place, as the window is at its top and scrolled down
    await tabOf(page, 'Limits').click()
    // Customize draws the whole list, which is long enough to scroll
    await page.getByRole('radio', { name: 'Customize', exact: true }).click()
    const places = async () => {
      const [side, actions, content] = await Promise.all(['.side', '.app-actions', '#panel'].map(each => page.locator(each).boundingBox()))
      return { left: actions!.x - side!.x, under: actions!.y - (side!.y + side!.height), beside: actions!.x + actions!.width <= content!.x, top: side!.y }
    }
    const before = await places()
    expect(before).toMatchObject({ left: 0, beside: true })
    expect(before.under).toBeGreaterThan(8)
    expect(before.under).toBeLessThan(24)
    await page.evaluate(() => window.scrollTo(0, 400))
    // The tabs stick where they rest under the window's top, in the sheet's own line
    const stuck = await page.evaluate(() => {
      const probe = document.createElement('div')
      probe.style.height = 'var(--rest)'
      document.body.append(probe)
      const height = probe.getBoundingClientRect().height
      probe.remove()
      return height
    })
    await until(async () => (await places()).top === stuck)
    const after = await places()
    expect(Math.abs(after.under - before.under)).toBeLessThan(2)
    expect(after).toMatchObject({ left: 0, beside: true })
  })
})

describe('the marks and the note', () => {
  it('fit beside every tab’s name, and the empty note takes no place', async () => {
    const { app, editor } = await started({ confirmOff: true })
    const page = await opened(app, editor)
    expect(await tabOf(page, 'Switches').locator('.mark').innerText()).toBe('1 LOOSENED')
    // Two counts, each of two digits, the longest a mark gets
    const widths = await tabOf(page, 'Switches').evaluate(tab => {
      tab.querySelector('.mark')!.textContent = '10 failed · 10 loosened'
      return { drawn: tab.scrollWidth, holds: tab.clientWidth }
    })
    expect(widths.drawn, JSON.stringify(widths)).toBeLessThanOrEqual(widths.holds)
    const note = await page.locator('p.note[aria-live]').evaluate(each => [each.getBoundingClientRect().height, getComputedStyle(each).margin])
    expect(note).toEqual([0, '0px'])
  })
})

describe('the Advanced section', () => {
  it('is folded, opens by a click and by Enter let go, and stays as it was left across tabs and updates', async () => {
    const { app, editor } = await started()
    const page = await opened(app, editor)
    expect(await rowOf(page, 'core:gate').count()).toBe(0)
    await tabOf(page, 'Switches').click()
    const row = rowOf(page, 'core:gate')
    expect(await row.isVisible()).toBe(false)
    const summary = page.locator('summary')
    await summary.click()
    await until(() => row.isVisible())
    await held(editor, limit(20000))
    await showing(page, limitLine(20000))
    expect(await row.isVisible()).toBe(true)
    await tabOf(page, 'Plugins').click()
    await tabOf(page, 'Switches').click()
    expect(await row.isVisible()).toBe(true)
    await summary.focus()
    await send(app, 'keyDown', 'Enter')
    await send(app, 'char', 'Enter')
    // The key down and the char on the summary do not toggle it before the key up and a late hide of the row would show within this time, so 200 ms is given before the row is read as visible
    await tick(200)
    expect(await row.isVisible()).toBe(true)
    await send(app, 'keyUp', 'Enter')
    await until(async () => !await row.isVisible())
    expect(await same(summary)).toBe(true)
  })

  it('says what is off in its summary, a control one click and its Confirm from off', async () => {
    const { dataDir, app, editor } = await started({ confirmOff: true })
    const page = await opened(app, editor)
    await tabOf(page, 'Switches').click()
    expect(await page.locator('summary').innerText()).toBe('Advanced · LOOSENED Confirms off in this window · 2 unsigned builds trusted')
    await page.locator('summary').click()
    const checks = switchOf(page, 'Check plugin files')
    expect(await checks.getAttribute('aria-checked')).toBe('true')
    await checks.click()
    await until(() => logged(dataDir, 'security.applied', { kind: 'skipVerification' }))
    await until(async () => (await page.locator('summary').innerText()).includes('verification skipped'))
    expect(await checks.getAttribute('aria-checked')).toBe('false')
    await page.locator('summary').click()
    expect(await page.locator('summary').innerText()).toBe('Advanced · LOOSENED Confirms off in this window · verification skipped · 2 unsigned builds trusted')
  })
})

describe('the window’s scroll', () => {
  it('goes to the request the human’s own ask raised', async () => {
    const { app, editor } = await started()
    const page = await opened(app, editor)
    await tabOf(page, 'Limits').click()
    await changeReadyMs(page)
    await readyMsValue(page).fill('20 s')
    await readyMsSet(page).evaluate(button => button.scrollIntoView({ block: 'center' }))
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(200)
    await readyMsSet(page).click()
    await showing(page, limitLine(20000))
    await until(async () => await page.locator('section.request h1').evaluate(each => {
      const { top, bottom } = each.getBoundingClientRect()
      return top >= 0 && bottom <= window.innerHeight
    }), 'the request heading to sit inside the window')
    expect(await focused(page)).toBe(`H1 ${limitLine(20000)}`)
  })
})

describe('a screen that can’t be built', () => {
  // Outside what React draws, as a list the page can't read would
  it('leaves Restart and Quit with no Confirm and no tabs in place of what was there', async () => {
    const { app, editor } = await started()
    await held(editor, limit(20000))
    const page = await opened(app, editor)
    await showing(page, limitLine(20000))
    await page.evaluate(() => {
      const real = JSON.stringify
      JSON.stringify = ((value: unknown, ...rest: []) => {
        if (typeof value === 'object' && value !== null && 'tabs' in value) throw new Error('planted')
        return real(value, ...rest)
      }) as typeof JSON.stringify
    })
    await held(editor, limit(30000))
    await showing(page, 'hetu couldn’t draw this window, so nothing can be confirmed in it')
    expect(await page.locator('#root button:visible').allInnerTexts()).toEqual(['Restart hetu', 'Quit'])
    expect(await focused(page)).toMatch(/^SECTION/)
  })
})

describe('a tab that can’t be drawn', () => {
  it('leaves Restart and Quit with no Confirm and no tabs', async () => {
    const { app, editor } = await started()
    await held(editor, limit(20000))
    const page = await opened(app, editor)
    await page.evaluate(() => {
      const real = document.createElement.bind(document)
      document.createElement = ((tag: string, options?: ElementCreationOptions) => {
        if (tag === 'select') throw new Error('planted')
        return real(tag, options)
      }) as typeof document.createElement
    })
    await tabOf(page, 'Limits').click()
    await changeReadyMs(page)
    await showing(page, 'hetu couldn’t draw this window, so nothing can be confirmed in it')
    expect(await page.locator('#root button:visible').allInnerTexts()).toEqual(['Restart hetu', 'Quit'])
  })
})

describe('the listeners for window focus', () => {
  it('are on the page before anything is drawn', async () => {
    const { app, editor } = await started()
    await app.context().addInitScript(() => {
      if (!location.href.startsWith('hetu://trusted/')) return
      const real = window.addEventListener.bind(window)
      window.addEventListener = ((type: string, ...rest: [() => void]) => {
        if (type === 'focus') (window as unknown as { drawn: number[] }).drawn = [...(window as unknown as { drawn?: number[] }).drawn ?? [], document.querySelectorAll('#panel, .waiting, main > *').length]
        real(type, ...rest)
      }) as typeof window.addEventListener
      // Anything React is given to draw in is watched too
      new MutationObserver(() => {
        const holder = window as unknown as { drawn?: number[], early?: boolean }
        if (document.querySelector('[role=tab], section') !== null) holder.early ??= holder.drawn === undefined
      }).observe(document, { subtree: true, childList: true })
    })
    const page = await opened(app, editor)
    const seen = await page.evaluate(() => ({ drawn: (window as unknown as { drawn: number[] }).drawn, early: (window as unknown as { early: boolean }).early }))
    expect(seen).toEqual({ drawn: [0], early: false })
  })
})
