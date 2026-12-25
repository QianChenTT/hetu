import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication, Page } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import { FIRST_IN_LINE_MS, INPUT_DELAY_MS } from '../../api/trusted.ts'
import { defaultSwitches, StateStore } from '../../backend/boot/state.ts'
import { ask, openTrusted, stubPicker } from '../drive.ts'
import { filesFor, workerManifest, writeApproved, writeFolder } from '../plugins-manager-fakes.ts'
import { makeZip } from '../zip-maker.ts'
import { editLimit, openInstall } from '../trusted-rows.ts'
import { FIRST_IN_LINE_WAIT } from '../waits.ts'
import { cleanup, editorPage, exited, launch, logged, pageAt, setUp, temp, tick, until, visibleWindows, QUIET } from './helpers.ts'

// What waits for the human in the trusted window, drawn by React: a request swapped under a press, the input delay
// shown, where focus goes, what was typed and a draw that throws

afterEach(cleanup)

const limit = (value: number) => ({ kind: 'limit.set', constant: 'readyMs', value, plugin: null })
const limitLine = (value: number) => `Set the limit Time to start (ms) to ${value} for every plugin`

async function started(): Promise<{ dataDir: string, app: ElectronApplication, editor: Page }> {
  const dataDir = await temp()
  await new StateStore(dataDir).writeSwitches(defaultSwitches())
  await setUp(dataDir)
  const app = await launch(dataDir, { HETU_INSTALL_DIR: await temp(), HETU_NO_RELAUNCH: '1' })
  return { dataDir, app, editor: await editorPage(app) }
}

// Asks for a change that waits for its Confirm, answering the request's id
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
  return page
}

const showing = (page: Page, line: string) => until(async () => (await page.locator('#root').innerText()).includes(line), `${line} in the window`)
// The line under the request that says what waits behind it, the whole line
const showingNext = (page: Page, line: string) => until(async () => (await page.locator('section.request p.next').allInnerTexts()).includes(line), `${line} in the request's next lines`)
const button = (page: Page, name: string) => page.locator('section.request').getByRole('button', { name, exact: true })
const pending = async (editor: Page) => ((await ask(editor, 'core.status')).result as { pending: { id: string }[] }).pending.map(one => one.id)
// What has focus: its tag, then its id or its text
const focused = (page: Page) => page.evaluate(() => {
  const active = document.activeElement!
  return `${active.tagName} ${active.id !== '' ? active.id : active.textContent}`
})
const send = (app: ElectronApplication, type: 'keyDown' | 'char' | 'keyUp', keyCode: string) => app.evaluate(({ webContents }, [type, keyCode]) => {
  webContents.getAllWebContents().find(each => each.getURL() === 'hetu://trusted/')!.sendInputEvent({ type, keyCode })
}, [type, keyCode] as const)

describe('a request that takes another\'s place under a press', () => {
  it.each(['Enter', 'Space', 'the mouse'])('is never answered by %s let go, its Confirm drawn anew', async press => {
    const { dataDir, app, editor } = await started()
    const first = await held(editor, limit(20000))
    const second = await held(editor, limit(30000))
    const page = await opened(app, editor)
    await showing(page, limitLine(20000))
    await tick(FIRST_IN_LINE_WAIT)
    const old = (await button(page, 'Confirm').elementHandle())!
    if (press === 'the mouse') {
      await button(page, 'Confirm').hover()
      await page.mouse.down()
    } else {
      await button(page, 'Confirm').focus()
      await send(app, 'keyDown', press)
    }
    await tick(100)
    // When the next Confirm is drawn and when it first isn't disabled, by the page's clock. Its heading and its notes
    // are each slow to make, which takes nothing from its delay
    await page.evaluate(() => {
      const real = document.createElement.bind(document)
      document.createElement = ((tag: string, options?: ElementCreationOptions) => {
        const end = performance.now() + (tag === 'h1' || tag === 'ul' ? 60 : 0)
        while (performance.now() < end);
        return real(tag, options)
      }) as typeof document.createElement
      const marks: { drawn?: number, enabled?: number } = (window as unknown as { marks: object }).marks = {}
      new MutationObserver(() => {
        if (!document.querySelector('section.request h1')?.textContent?.includes('30000')) return
        marks.drawn ??= performance.now()
        const confirm = [...document.querySelectorAll('section.request button')].find(each => each.textContent === 'Confirm') as HTMLButtonElement
        if (!confirm.disabled) marks.enabled ??= performance.now()
      }).observe(document, { subtree: true, childList: true, attributes: true })
    })
    expect((await ask(page, 'security.cancel', { requestId: first })).ok).toBe(true)
    await showing(page, limitLine(30000))
    expect(await old.evaluate(node => node.isConnected)).toBe(false)
    await until(async () => await button(page, 'Confirm').isEnabled())
    const marks = await page.evaluate(() => (window as unknown as { marks: { drawn: number, enabled: number } }).marks)
    expect(marks.enabled - marks.drawn).toBeGreaterThanOrEqual(FIRST_IN_LINE_MS)
    if (press === 'the mouse') await page.mouse.up()
    else await send(app, 'keyUp', press)
    // A confirm made late from the release of the press would show within this time, so 500 ms is given before the pending requests and the log are read
    await tick(500)
    expect(await pending(editor)).toEqual([second])
    expect(await logged(dataDir, 'security.confirm')).toBe(false)
    // The next press on it counts
    await button(page, 'Confirm').click()
    await until(() => logged(dataDir, 'security.applied', { kind: 'limit.set', by: 'confirm' }))
  })

  it('takes no press that went down on its Confirm inside the delay and was let go after', async () => {
    const { dataDir, app, editor } = await started()
    const page = await opened(app, editor)
    await tick(FIRST_IN_LINE_WAIT)
    const id = await held(editor, limit(20000))
    await showing(page, limitLine(20000))
    const box = (await button(page, 'Confirm').boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    expect(await button(page, 'Confirm').isDisabled()).toBe(true)
    await until(async () => await button(page, 'Confirm').isEnabled())
    await page.mouse.up()
    // A confirm made late from the release of the mouse would show within this time, so 500 ms is given before the pending requests and the log are read
    await tick(500)
    expect(await pending(editor)).toEqual([id])
    expect(await logged(dataDir, 'security.confirm')).toBe(false)
  })
})

// writer reads notes and calls target, which reaches the network, so its approval says it could send notes out. The
// removal of target, applied at once with confirmOff on, changes what the approval waiting says under the same id
describe('a request that changes under its id', () => {
  async function waiting(): Promise<{ dataDir: string, app: ElectronApplication, editor: Page, page: Page, id: string, remove: (key: string) => Promise<void> }> {
    const dataDir = await temp()
    const store = new StateStore(dataDir)
    await store.writeSwitches({ ...defaultSwitches(), confirmOff: true })
    const folder = (id: string) => path.join(dataDir, 'plugins', id)
    const calls = { requires: ['target'], capabilities: [{ type: 'luoshu.read', paths: ['notes/**'] }, { type: 'plugin.call', targets: ['target'] }] }
    await writeFolder(folder('target'), filesFor(workerManifest('target', { provides: { actions: { hello: {} } } }), { 'worker.js': QUIET }))
    await writeApproved(store, 'target', folder('target'), { granted: [{ type: 'net.fetch', hosts: ['example.com'] }], class: 3 })
    await writeFolder(folder('writer'), filesFor(workerManifest('writer', calls), { 'worker.js': QUIET }))
    const app = await launch(dataDir, { HETU_INSTALL_DIR: await temp(), HETU_NO_RELAUNCH: '1' })
    const editor = await editorPage(app)
    await until(() => logged(dataDir, 'core.ready', { 'grant-risk-classifier': 'on' }))
    const id = await held(editor, { kind: 'plugin.approve', plugin: 'writer' })
    const page = await opened(app, editor)
    await showing(page, 'it could send notes out')
    await tick(FIRST_IN_LINE_WAIT)
    // Asked with a key let through on the heading, where it presses nothing
    const remove = async (key: string) => {
      const had = await page.evaluateHandle(() => document.activeElement as HTMLElement)
      await page.locator('section.request h1').focus()
      await send(app, 'keyDown', key)
      await send(app, 'keyUp', key)
      await had.evaluate(element => element.focus())
      expect((await ask(page, 'security.request', { change: { kind: 'plugin.remove', plugin: 'target' } })).result).toMatchObject({ applied: true })
      await until(async () => !(await page.locator('section.request').innerText()).includes('it could send notes out'))
    }
    return { dataDir, app, editor, page, id, remove }
  }

  it.each(['Enter', 'the mouse'])('is never answered by %s let go on what it was, its delay starting again', async press => {
    const { dataDir, app, editor, page, id, remove } = await waiting()
    const old = (await button(page, 'Confirm').elementHandle())!
    if (press === 'the mouse') {
      await button(page, 'Confirm').hover()
      await page.mouse.down()
    } else {
      await button(page, 'Confirm').focus()
      await send(app, 'keyDown', press)
    }
    await page.evaluate(() => {
      const marks: { drawn?: number, disabled?: boolean, enabled?: number } = (window as unknown as { marks: object }).marks = {}
      new MutationObserver(() => {
        if (document.querySelector('section.request')!.textContent!.includes('it could send notes out')) return
        const confirm = [...document.querySelectorAll<HTMLButtonElement>('section.request button')].find(each => each.textContent === 'Confirm')!
        marks.drawn ??= performance.now()
        marks.disabled ??= confirm.disabled
        if (!confirm.disabled) marks.enabled ??= performance.now()
      }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true })
    })
    await remove(press === 'Enter' ? 'Space' : 'Enter')
    expect(await old.evaluate(node => node.isConnected)).toBe(false)
    await until(async () => await button(page, 'Confirm').isEnabled())
    const marks = await page.evaluate(() => (window as unknown as { marks: { drawn: number, disabled: boolean, enabled: number } }).marks)
    expect(marks.disabled).toBe(true)
    expect(marks.enabled - marks.drawn).toBeGreaterThanOrEqual(FIRST_IN_LINE_MS)
    if (press === 'the mouse') await page.mouse.up()
    else await send(app, 'keyUp', press)
    // A confirm made late from the release of the press would show within this time, so 500 ms is given before the pending requests and the log are read for the approval
    await tick(500)
    expect(await pending(editor)).toContain(id)
    expect(await logged(dataDir, 'security.confirm', { kind: 'plugin.approve' })).toBe(false)
  })

  it('keeps its nodes and stays armed through an update that changes nothing it draws', async () => {
    const { editor, page } = await waiting()
    const old = (await button(page, 'Confirm').elementHandle())!
    await held(editor, limit(20000))
    await showingNext(page, `Next: ${limitLine(20000)}`)
    expect(await old.evaluate(node => node.isConnected)).toBe(true)
    expect(await button(page, 'Confirm').isEnabled()).toBe(true)
  })
})

describe('a Confirm and an Install on the page together', () => {
  // A plugin's zip main's dialog picks
  async function picking(app: ElectronApplication): Promise<void> {
    const zip = path.join(await temp(), 'greeter.zip')
    const files = filesFor(workerManifest('greeter', { name: 'Greeter', capabilities: [] }), { 'worker.js': '' })
    await writeFile(zip, makeZip(Object.entries(files).map(([name, text]) => ({ name, data: text }))))
    await stubPicker(app, zip)
  }
  const pickZip = async (page: Page) => {
    await openInstall(page)
    await page.getByRole('button', { name: 'Install from a zip' }).first().click()
  }
  const installOf = (page: Page) => page.locator('section.installing').getByRole('button', { name: 'Install', exact: true })
  const confirmOf = (page: Page) => page.locator('section.request:not(.installing)').getByRole('button', { name: 'Confirm', exact: true })

  // Whether a button was disabled in the commit that drew what came, and when it next wasn't, by the page's clock
  const watch = (page: Page, name: string, came: string) => page.evaluate(([name, came]) => {
    const marks: { came?: number, disabled?: boolean, enabled?: number } = (window as unknown as { marks: object }).marks = {}
    new MutationObserver(() => {
      if (marks.came === undefined && document.querySelector(came) === null) return
      const button = [...document.querySelectorAll<HTMLButtonElement>('section.request button')].find(each => each.textContent === name)!
      marks.came ??= performance.now()
      marks.disabled ??= button.disabled
      if (!button.disabled) marks.enabled ??= performance.now()
    }).observe(document, { subtree: true, childList: true, attributes: true })
  }, [name, came] as const)
  const marksOf = (page: Page) => page.evaluate(() => (window as unknown as { marks: { came: number, disabled: boolean, enabled?: number } }).marks)
  async function waited(page: Page): Promise<void> {
    await until(async () => (await marksOf(page)).enabled !== undefined)
    const marks = await marksOf(page)
    expect(marks.disabled).toBe(true)
    expect(marks.enabled! - marks.came).toBeGreaterThanOrEqual(FIRST_IN_LINE_MS)
  }

  it('holds an armed Install for the delay of a new request, and one that went meanwhile', async () => {
    const { app, editor } = await started()
    await picking(app)
    const page = await opened(app, editor)
    await tick(FIRST_IN_LINE_WAIT)
    await pickZip(page)
    await until(async () => await installOf(page).count() === 1 && await installOf(page).isEnabled())
    await watch(page, 'Install', 'section.request:not(.installing)')
    const first = await held(editor, limit(20000))
    await showing(page, limitLine(20000))
    // The staging's other controls stay live
    expect(await page.locator('section.installing').getByRole('button', { name: 'Cancel' }).isEnabled()).toBe(true)
    await waited(page)

    await watch(page, 'Install', 'section.request:not(.installing)')
    await tick(FIRST_IN_LINE_WAIT)
    // When the request went, whether Install was greyed from then on and when it next was live, by the page's clock
    await page.evaluate(() => {
      const went: { gone?: number, greyed?: boolean, live?: number } = (window as unknown as { went: object }).went = {}
      new MutationObserver(() => {
        if (document.querySelector('section.request:not(.installing)') !== null) return
        went.gone ??= performance.now()
        const install = [...document.querySelectorAll<HTMLButtonElement>('section.installing button')].find(each => each.textContent === 'Install')
        if (install === undefined) return
        const grey = install.disabled || install.getAttribute('aria-disabled') === 'true'
        went.greyed ??= grey
        if (!grey) went.live ??= performance.now()
      }).observe(document, { subtree: true, childList: true, attributes: true })
    })
    expect((await ask(page, 'security.cancel', { requestId: first })).ok).toBe(true)
    await until(async () => await confirmOf(page).count() === 0)
    // The request's own delay is over and starts no second one. What is drawn is another drawing, whose 200 ms main counts,
    // so Install is greyed for that long and not disabled, and never for a request's second
    expect(await installOf(page).evaluate((button: HTMLButtonElement) => button.disabled)).toBe(false)
    await until(async () => await installOf(page).isEnabled())
    const went = await page.evaluate(() => (window as unknown as { went: { gone: number, greyed: boolean, live: number } }).went)
    expect(went.greyed).toBe(true)
    expect(went.live - went.gone).toBeGreaterThanOrEqual(INPUT_DELAY_MS)
    expect(went.live - went.gone).toBeLessThan(FIRST_IN_LINE_MS)
    await watch(page, 'Install', 'section.request:not(.installing)')
    const second = await held(editor, limit(30000))
    await showing(page, limitLine(30000))
    expect((await ask(page, 'security.cancel', { requestId: second })).ok).toBe(true)
    await waited(page)
  })

  it('holds an armed Confirm for the delay of a new staging, its Cancel staying live', async () => {
    const { app, editor } = await started()
    await picking(app)
    await held(editor, limit(20000))
    const page = await opened(app, editor)
    await until(async () => await confirmOf(page).isEnabled())
    await tick(FIRST_IN_LINE_WAIT)
    await watch(page, 'Confirm', 'section.installing')
    await pickZip(page)
    await until(async () => await installOf(page).count() === 1)
    expect(await page.locator('section.request:not(.installing)').getByRole('button', { name: 'Cancel' }).isEnabled()).toBe(true)
    await waited(page)
  })
})

describe('the input delay since the window gained focus', () => {
  it('greys every control, holds each act back and takes focus from none', async () => {
    const { app, editor } = await started()
    const id = await held(editor, limit(20000))
    const page = await opened(app, editor)
    await showing(page, limitLine(20000))
    await tick(FIRST_IN_LINE_WAIT)
    await openInstall(page)
    const root = page.locator('#root')
    const enabled = () => root.locator('button, input, select').evaluateAll(all => all.filter(each => each.getAttribute('aria-disabled') !== 'true').length)
    const all = await root.locator('button, input, select').count()
    expect(await enabled()).toBe(all)
    const top = (await button(page, 'Confirm').boundingBox())!.y

    const link = page.locator('.plugins input[data-key="link:list"]')
    await link.fill('https://a')
    await button(page, 'Cancel').focus()
    // All in one task, so no slow machine reaches the delay's end inside it
    const during = await page.evaluate(() => {
      window.dispatchEvent(new Event('focus'))
      return new Promise<object>(resolve => queueMicrotask(() => {
        const controls = [...document.querySelectorAll<HTMLElement>('#root button, #root input, #root select')]
        const named = (name: string) => controls.find(each => each.textContent === name)!
        named('Cancel').click()
        document.getElementById('tab-limits')!.click()
        const field = document.querySelector<HTMLInputElement>('input[data-key="link:list"]')!
        const typed = field.dispatchEvent(new InputEvent('beforeinput', { data: 'x', bubbles: true, cancelable: true }))
        const arrow = document.getElementById('tab-plugins')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
        setTimeout(() => resolve({
          live: controls.filter(each => each.getAttribute('aria-disabled') !== 'true').length,
          focused: document.activeElement?.textContent, typed, arrow,
          tab: document.querySelector('[role=tab][aria-selected=true]')?.id,
        }), 50)
      }))
    })
    expect(during).toEqual({ live: 0, focused: 'Cancel', typed: false, arrow: false, tab: 'tab-plugins' })
    expect((await button(page, 'Confirm').boundingBox())!.y).toBe(top)

    await until(async () => await enabled() === all)
    expect(await focused(page)).toBe('BUTTON Cancel')
    expect(await link.inputValue()).toBe('https://a')
    expect(await pending(editor)).toEqual([id])
    await button(page, 'Cancel').click()
    await until(async () => (await pending(editor)).length === 0)
  })
})

describe('focus in the trusted window', () => {
  it('goes to a new request\'s heading with the status line saying it, to the next one after a Cancel and stays in the window after the last', async () => {
    const { app, editor } = await started()
    const page = await opened(app, editor)
    await tick(FIRST_IN_LINE_WAIT)
    await page.locator('.app-actions').getByRole('button', { name: 'Quit' }).focus()
    await held(editor, limit(20000))
    await showing(page, limitLine(20000))
    expect(await focused(page)).toBe(`H1 ${limitLine(20000)}`)
    expect(await page.getByRole('status').textContent()).toBe(`Waiting for your Confirm: ${limitLine(20000)}`)
    await held(editor, limit(30000))
    await showingNext(page, `Next: ${limitLine(30000)}`)
    await tick(FIRST_IN_LINE_WAIT)
    await button(page, 'Cancel').click()
    await showing(page, limitLine(30000))
    expect(await focused(page)).toBe(`H1 ${limitLine(30000)}`)
    expect(await page.getByRole('status').textContent()).toBe(`Waiting for your Confirm: ${limitLine(30000)}`)
    await tick(FIRST_IN_LINE_WAIT)
    await button(page, 'Confirm').click()
    await until(async () => await page.locator('section.request').count() === 0)
    expect(await focused(page)).toBe('DIV panel')
  })

  // A plugin picks when its request comes. The browser scrolls by what the request takes above, so what is in view stays
  it('moves to a new request\'s heading with the controls in view where they were', async () => {
    const { app, editor } = await started()
    const page = await opened(app, editor)
    await tick(FIRST_IN_LINE_WAIT)
    await page.getByRole('tab', { name: 'Limits', exact: true }).click()
    await editLimit(page, 'Time to start')
    await page.evaluate(() => window.scrollTo(0, 400))
    // The first control drawn below the top of the window, then its place in it once a draw made it anew
    const name = await page.locator('.limit input').evaluateAll(all => all.find(each => each.getBoundingClientRect().top > 200)!.getAttribute('aria-label')!)
    const place = () => page.getByLabel(name, { exact: true }).evaluate(each => Math.round(each.getBoundingClientRect().top))
    const before = await place()
    expect(before).toBeGreaterThan(200)
    await held(editor, limit(20000))
    await showing(page, limitLine(20000))
    // A late move of focus off the heading or a shift of the field would show within this time, so 200 ms is given before the focus and the field's place are read
    await tick(200)
    expect(await focused(page)).toBe(`H1 ${limitLine(20000)}`)
    expect(await place()).toBe(before)
    expect(await page.locator('section.request h1').evaluate(each => each.getBoundingClientRect().bottom)).toBeLessThan(0)
  })

  it('stays in a field the human types in, the status line saying the request', async () => {
    const { app, editor } = await started()
    const page = await opened(app, editor)
    await openInstall(page)
    const link = page.locator('.plugins input[data-key="link:list"]')
    await link.fill('https://a')
    await held(editor, limit(20000))
    await showing(page, limitLine(20000))
    expect(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.key)).toBe('link:list')
    expect(await page.getByRole('status').textContent()).toBe(`Waiting for your Confirm: ${limitLine(20000)}`)
    expect(await link.inputValue()).toBe('https://a')
  })
})

describe('the word typed for a request', () => {
  it('is kept with its caret across updates and tabs and gone with its request', async () => {
    const { app, editor } = await started()
    const first = await held(editor, { kind: 'plugin.off', plugin: 'gate' })
    const page = await opened(app, editor)
    const word = page.getByLabel('Type gate to confirm')
    await word.fill('gat')
    await word.evaluate(input => (input as HTMLInputElement).setSelectionRange(1, 1))
    await held(editor, { kind: 'plugin.off', plugin: 'lock' })
    await showingNext(page, 'Next: Switch lock off')
    expect(await word.evaluate(input => [(input as HTMLInputElement).value, (input as HTMLInputElement).selectionStart, document.activeElement === input])).toEqual(['gat', 1, true])
    await page.getByRole('tab', { name: 'Limits', exact: true }).click()
    expect(await word.inputValue()).toBe('gat')
    expect((await ask(page, 'security.cancel', { requestId: first })).ok).toBe(true)
    const next = page.getByLabel('Type lock to confirm')
    await until(async () => await next.count() === 1)
    expect(await next.inputValue()).toBe('')
  })
})

describe('Enter on a button that needs no Confirm', () => {
  it('acts as it is let go, on Cancel and on a tab', async () => {
    const { app, editor } = await started()
    const id = await held(editor, limit(20000))
    const page = await opened(app, editor)
    await tick(FIRST_IN_LINE_WAIT)
    await button(page, 'Cancel').focus()
    await send(app, 'keyDown', 'Enter')
    // What a button presses itself on, sent by a real key with its down
    await send(app, 'char', 'Enter')
    // The key down and the char on Cancel cancel nothing before the key up and a late cancel would show within this time, so 300 ms is given before the pending requests are read
    await tick(300)
    expect(await pending(editor)).toEqual([id])
    await send(app, 'keyUp', 'Enter')
    await until(async () => (await pending(editor)).length === 0)
    const tab = page.getByRole('tab', { name: 'Limits', exact: true })
    await until(async () => await page.locator('section.request').count() === 0)
    await tab.focus()
    await send(app, 'keyDown', 'Enter')
    await send(app, 'char', 'Enter')
    // The key down and the char on the Limits tab select nothing before the key up and a late selection would show within this time, so 300 ms is given before the tab is read as not selected
    await tick(300)
    expect(await tab.getAttribute('aria-selected')).toBe('false')
    await send(app, 'keyUp', 'Enter')
    await until(async () => await tab.getAttribute('aria-selected') === 'true')
  })
})

describe('Escape in the trusted window', () => {
  it('does nothing on a Confirm, in a field and on the tabs', async () => {
    const { app, editor } = await started()
    const id = await held(editor, { kind: 'plugin.off', plugin: 'gate' })
    const page = await opened(app, editor)
    await tick(FIRST_IN_LINE_WAIT)
    const word = page.getByLabel('Type gate to confirm')
    await word.fill('gate')
    for (const on of [word, button(page, 'Confirm'), page.getByRole('tab', { selected: true })]) {
      await on.focus()
      const before = await page.locator('body').innerText()
      await send(app, 'keyDown', 'Escape')
      await send(app, 'keyUp', 'Escape')
      // The Escape must change nothing and a late move of focus or change of the page would show within this time, so 200 ms is given before the focus and the text are read
      await tick(200)
      expect(await on.evaluate(element => document.activeElement === element)).toBe(true)
      expect(await page.locator('body').innerText()).toBe(before)
    }
    expect(await word.inputValue()).toBe('gate')
    expect(await pending(editor)).toEqual([id])
    expect(await visibleWindows(app)).toContain('hetu://trusted/')
  })
})

describe('the trusted page under its policy', () => {
  // zod tries whether it may compile code once, on its first object, and goes on without when the policy refuses
  it('breaks it nowhere but in zod\'s one try in drawing, typing and answering a request', async () => {
    const { app, editor } = await started()
    await held(editor, { kind: 'plugin.off', plugin: 'gate' })
    await app.context().addInitScript(() => {
      const broken: string[] = (window as unknown as { broken: string[] }).broken = []
      document.addEventListener('securitypolicyviolation', event => broken.push(`${event.violatedDirective} ${event.blockedURI}`))
    })
    const page = await opened(app, editor)
    await tick(FIRST_IN_LINE_WAIT)
    await page.getByLabel('Type gate to confirm').fill('gate')
    await button(page, 'Cancel').click()
    await until(async () => await page.locator('section.request').count() === 0)
    const broken = () => page.evaluate(() => (window as unknown as { broken: string[] }).broken)
    expect(await broken()).toEqual(['script-src eval'])
    // The same watch sees one
    await page.evaluate(() => {
      const style = document.createElement('style')
      style.textContent = 'p { color: red }'
      document.head.append(style)
    })
    await until(async () => (await broken()).length === 2)
  })
})

describe('a draw of the trusted page that throws', () => {
  it('leaves Restart and Quit with no Confirm and no tabs, and Quit quits', async () => {
    const { app, editor } = await started()
    await app.context().addInitScript(() => {
      if (!location.href.startsWith('hetu://trusted/')) return
      const real = document.createElement.bind(document)
      document.createElement = ((tag: string, options?: ElementCreationOptions) => {
        if (tag === 'h1') throw new Error('planted')
        return real(tag, options)
      }) as typeof document.createElement
    })
    const page = await opened(app, editor)
    await tick(FIRST_IN_LINE_WAIT)
    await held(editor, limit(20000))
    await showing(page, 'hetu couldn’t draw this window, so nothing can be confirmed in it')
    expect(await page.locator('#root button:visible').allInnerTexts()).toEqual(['Restart hetu', 'Quit'])
    const done = exited(app)
    await page.locator('section.stopped').getByRole('button', { name: 'Quit', exact: true }).click()
    expect(await done).toBe(0)
  })
})

describe('a click on a notice that names its request', () => {
  it('opens the trusted window only once main saw the request wait FIRST_IN_LINE_MS, whatever the editor page sent', async () => {
    const { app, editor } = await started()
    const id = await held(editor, limit(20000))
    const early = await ask(editor, 'app.openSecurity', { requestId: id })
    expect(early.ok).toBe(false)
    expect(early.refusal?.code).toBe('throttled')
    expect(await visibleWindows(app)).not.toContain('hetu://trusted/')
    await tick(FIRST_IN_LINE_WAIT)
    expect((await ask(editor, 'app.openSecurity', { requestId: 'no-such-request' })).ok).toBe(false)
    expect((await ask(editor, 'app.openSecurity', { requestId: id })).ok).toBe(true)
    await until(async () => (await visibleWindows(app)).includes('hetu://trusted/'))
  })
})
