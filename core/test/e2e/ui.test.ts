import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { build } from 'esbuild'
import type { Page } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import type { Capability } from '../../api/capabilities.ts'
import { defaultSwitches, StateStore } from '../../backend/boot/state.ts'
import { buildMain, pageOptions } from '../../build/main.ts'
import { buildPlugin } from '../../sdk/build/esbuild.ts'
import { filesFor, workerManifest, writeFolder, writeApproved } from '../plugins-manager-fakes.ts'
import { DRAWN } from '../waits.ts'
import { cleanup, drivenApp, editorPage, launch, logged, repo, temp, tick, until } from './helpers.ts'

// The widgets in the built app, under the editor page's policy, beside a plugin's frame and pressed through main. The
// editor page's own script is built once more with ui-page.tsx around it, which hetu ships nowhere. Read by role and by
// data-hetu alone, so what is inside a widget may change with none of these changing

afterEach(cleanup)

const sdk = path.join(import.meta.dirname, '..', '..', 'sdk', 'index.ts').split(path.sep).join('/')
const worker = `
import { definePlugin } from '${sdk}'
export default definePlugin({ start(ctx) { ctx.ui.on('view.opened', () => {}) } })
`
const frameScript = `
var field = document.querySelector('input')
document.addEventListener('pointerdown', function (event) { field.focus(); event.preventDefault() })
`
const frameHtml = '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="board.css"></head><body><input><script src="board.js"></script></body></html>'

// The app as built, its editor page's script the test page's
async function appWithPage(): Promise<string> {
  const app = await temp()
  const { version } = JSON.parse(await readFile(path.join(repo, 'package.json'), 'utf8')) as { version: string }
  await writeFolder(app, { 'package.json': JSON.stringify({ name: 'hetu', version, type: 'module', main: 'core/dist/main.js' }) })
  const dist = path.join(app, 'core', 'dist')
  await mkdir(dist, { recursive: true })
  await buildMain(dist)
  await build(pageOptions(path.join(import.meta.dirname, 'ui-page.tsx'), path.join(dist, 'frontend', 'editor', 'page.js'), ''))
  return app
}

async function started() {
  const folder = await temp()
  await writeFile(path.join(folder, 'a.md'), 'alpha')
  const dataDir = await temp()
  const store = new StateStore(dataDir)
  await store.writeSwitches({ ...defaultSwitches(), off: [] })
  await store.writeLuoshu({ folder })
  const source = await temp()
  await writeFolder(source, { 'src/worker.ts': worker })
  const [built] = await buildPlugin(source, { entries: { 'worker.js': 'src/worker.ts' }, workers: ['worker.js'], write: false })
  const granted: Capability[] = [{ type: 'ui.view' }]
  const manifest = workerManifest('kanban', { capabilities: granted, entries: { worker: 'worker.js', frames: { board: 'board.html' } }, views: { board: { title: 'Board', kind: 'view', frame: 'board' } } })
  const root = path.join(dataDir, 'plugins', 'kanban')
  await writeFolder(root, filesFor(manifest, { 'worker.js': built!.text, 'board.html': frameHtml, 'board.js': frameScript, 'board.css': 'body { margin: 0; height: 100vh }' }))
  await writeApproved(store, 'kanban', root, { granted })
  const app = await launch(dataDir, {}, [], { app: await appWithPage() })
  const editor = await editorPage(app)
  const frame = editor.locator('#editors iframe.hetu-frame')
  await until(async () => ((await frame.boundingBox())?.width ?? 0) > 0)
  await until(async () => (await editor.locator('#ui-page [role="tablist"]').count()) === 1)
  // The frame is laid out before its page is: a press in it before its page commits is lost, and the commit then takes
  // the focus it gave, so a press waits for the frame's own load
  await until(() => editor.frames().some(each => each !== editor.mainFrame() && each.url() !== '' && each.url() !== 'about:blank'))
  await Promise.all(editor.frames().filter(each => each !== editor.mainFrame()).map(each => each.waitForLoadState('load')))
  return { editor, dataDir }
}

const named = (editor: Page, name: string) => editor.locator(`[data-hetu="${name}"]`)
const isOpen = async (editor: Page, name: string) => (await named(editor, name).count()) === 1 && await named(editor, name).isVisible()
const opened = (editor: Page, name: string) => until(() => isOpen(editor, name), DRAWN, `${name} to be open`)
const closed = (editor: Page, name: string) => until(async () => !(await isOpen(editor, name)), DRAWN, `${name} to be closed`)
const said = (editor: Page) => editor.evaluate('window.uiPage.said') as Promise<string[]>
const show = (editor: Page, which: string | null) => editor.evaluate(`window.uiPage.show(${JSON.stringify(which)})`)
// Where focus is, as its data-hetu name, else its id, else its tag
const focus = (editor: Page) => editor.evaluate(() => {
  const at = document.activeElement as HTMLElement | null
  return at?.dataset.hetu ?? (at?.id || (at?.getAttribute('aria-label') ?? at?.tagName))
})
const focusIs = async (editor: Page, where: string) => {
  await until(async () => (await focus(editor)) === where, DRAWN, `focus to be in ${where}`).catch(async () => expect(await focus(editor)).toBe(where))
}
const frameAt = async (editor: Page) => {
  const box = (await editor.locator('#editors iframe.hetu-frame').boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height - 10 }
}
// A press in the plugin's frame, which takes focus from it
async function pressFrame(editor: Page): Promise<void> {
  const at = await frameAt(editor)
  await editor.mouse.click(at.x, at.y)
  await until(async () => (await editor.evaluate(() => document.activeElement?.tagName)) === 'IFRAME', DRAWN)
}
// Opened as the human opens it, or by the page while focus is wherever it is
const open: Record<string, (editor: Page) => Promise<unknown>> = {
  commands: editor => named(editor, 'commands-button').click(),
  side: editor => named(editor, 'side-button').click(),
  look: editor => named(editor, 'look-button').click(),
  ask: editor => show(editor, 'ask'),
  text: editor => show(editor, 'text'),
  kept: editor => show(editor, 'kept'),
}

describe.skipIf(drivenApp !== undefined)('the widgets in the editor window', () => {
  it('answer the keys and the mouse by their roles', async () => {
    const { editor } = await started()
    // A menu: the arrows skip what is disabled and Enter picks, which closes it
    await named(editor, 'commands-button').focus()
    await editor.keyboard.press('Enter')
    await opened(editor, 'commands')
    expect(await named(editor, 'commands').getAttribute('role')).toBe('menu')
    expect(await named(editor, 'commands-button').getAttribute('aria-expanded')).toBe('true')
    await until(async () => (await editor.evaluate(() => document.activeElement?.getAttribute('role'))) === 'menuitem', DRAWN)
    await editor.keyboard.press('ArrowDown')
    expect(await editor.evaluate(() => document.activeElement?.textContent)).toBe('Ask first')
    await editor.keyboard.press('ArrowUp')
    await editor.keyboard.press('Enter')
    await closed(editor, 'commands')
    await focusIs(editor, 'commands-button')
    // Tab leaves it and moves on from its button
    await editor.keyboard.press('ArrowDown')
    await opened(editor, 'commands')
    await until(async () => (await editor.evaluate(() => document.activeElement?.getAttribute('role'))) === 'menuitem', DRAWN)
    await editor.keyboard.press('Tab')
    await closed(editor, 'commands')
    await focusIs(editor, 'look-button')

    // A select in a popover, whose list is inside the popover for a press
    await named(editor, 'look-button').click()
    await opened(editor, 'look')
    expect(await named(editor, 'theme-button').innerText()).toBe('Light')
    await named(editor, 'theme-button').click()
    await opened(editor, 'theme')
    const dark = named(editor, 'theme').getByRole('option', { name: 'Dark' })
    expect(await named(editor, 'theme').getByRole('option', { name: 'Light' }).getAttribute('aria-selected')).toBe('true')
    await dark.click()
    await closed(editor, 'theme')
    await focusIs(editor, 'theme-button')
    expect(await named(editor, 'theme-button').innerText()).toBe('Dark')
    expect(await isOpen(editor, 'look')).toBe(true)
    // By the keys
    await editor.keyboard.press('ArrowDown')
    await opened(editor, 'theme')
    await until(async () => (await editor.evaluate(() => document.activeElement?.textContent)) === 'Dark', DRAWN)
    await editor.keyboard.press('ArrowUp')
    await editor.keyboard.press('Enter')
    await closed(editor, 'theme')
    await until(async () => (await named(editor, 'theme-button').innerText()) === 'Light', DRAWN)

    // A toggle
    const star = named(editor, 'look').getByRole('button', { name: 'Favorite', pressed: false })
    await star.click()
    expect(await named(editor, 'star').getAttribute('aria-pressed')).toBe('true')

    // Tabs
    await editor.keyboard.press('Escape')
    const tab = (name: string) => named(editor, 'kinds').getByRole('tab', { name })
    expect(await tab('One').getAttribute('aria-selected')).toBe('true')
    await tab('One').focus()
    await editor.keyboard.press('ArrowRight')
    await until(async () => (await tab('Two').getAttribute('aria-selected')) === 'true', DRAWN)
    expect(await editor.getByRole('tabpanel', { name: 'Two' }).innerText()).toBe('shows two')

    // A modal dialog takes the rest out of use
    await named(editor, 'asks').click()
    await opened(editor, 'ask')
    await until(async () => (await editor.evaluate(() => document.activeElement?.textContent)) === 'Yes', DRAWN)
    expect(await named(editor, 'ask').getAttribute('role')).toBe('dialog')
    expect(await editor.locator('#stage').evaluate(stage => stage.closest('[inert]') !== null)).toBe(true)
    await editor.keyboard.press('Escape')
    await closed(editor, 'ask')
    await focusIs(editor, 'asks')
    expect(await editor.locator('#stage').evaluate(stage => stage.closest('[inert]') !== null)).toBe(false)
    expect(await said(editor)).toEqual(['go', 'theme dark', 'theme light', 'closed ask'])
  })

  it('are drawn in the one element of the core layer and nowhere else in the page', async () => {
    const { editor } = await started()
    const around = () => editor.evaluate(() => [...document.body.children].map(child => child.id || child.tagName))
    const before = await around()
    for (const [name, start] of Object.entries(open)) {
      await start(editor)
      await opened(editor, name)
      expect(await named(editor, name).evaluate(element => element.closest('#ui-layer') !== null), name).toBe(true)
      expect(await around(), name).toEqual(before)
      expect(await editor.evaluate(() => document.body.getAttribute('style') ?? document.documentElement.getAttribute('style')), name).toBeNull()
      await editor.keyboard.press('Escape')
      await closed(editor, name)
    }
    expect(await editor.evaluate(() => document.querySelector('#ui-layer')!.childElementCount)).toBe(0)
  })

  it('keep the page\'s policy and every prototype as they were', async () => {
    const { editor } = await started()
    for (const [name, start] of Object.entries(open)) {
      await start(editor)
      await opened(editor, name)
      // A layer stays open past the press that opened it and nothing marks that press over, so 150 ms is given before Escape is pressed
      await tick(150)
      await editor.keyboard.press('Escape')
      await closed(editor, name)
    }
    // zod's probe for eval, which the editor page runs with or without a widget. page-bundles.test.ts holds the widgets to none
    const refused = async () => (await editor.evaluate('window.uiPage.watch.refused') as string[]).filter(each => each !== 'script-src eval ')
    const patched = () => editor.evaluate('window.uiPage.watch.patched()') as Promise<string[]>
    expect(await refused()).toEqual([])
    expect(await patched()).toEqual([])
    expect(await editor.evaluate(() => document.querySelectorAll('style:not(head style)').length)).toBe(0)
    // Both would be seen
    await editor.evaluate(() => {
      const style = document.createElement('style')
      style.textContent = 'p { color: red }'
      document.head.append(style)
      const real = HTMLElement.prototype.focus
      HTMLElement.prototype.focus = function focus(...args) { return real.apply(this, args) }
    })
    await until(async () => (await refused()).length === 1, DRAWN)
    expect((await refused())[0]).toMatch(/^style-src-elem inline/)
    expect(await patched()).toEqual(['HTMLElement.focus.value'])
  })

  it('never give focus back to a frame that had it, nor leave a theft recorded against its plugin', async () => {
    const { editor, dataDir } = await started()
    for (const name of ['ask', 'text', 'kept']) {
      await pressFrame(editor)
      await open[name]!(editor)
      await opened(editor, name)
      await until(async () => (await editor.evaluate(() => document.activeElement?.closest('[role="dialog"]') !== null)), DRAWN)
      await editor.keyboard.press('Escape')
      await closed(editor, name)
      await focusIs(editor, 'note-title')
      // A late move of focus off the title after the layer closed would show within this time, so 200 ms is given before the focus is read as still on it
      await tick(200)
      expect(await focus(editor), name).toBe('note-title')
    }
    // With a button of their own, which they go back to
    for (const name of ['commands', 'side', 'look']) {
      await pressFrame(editor)
      await open[name]!(editor)
      await opened(editor, name)
      await until(async () => (await editor.evaluate(() => document.activeElement?.closest('#ui-layer') !== null)), DRAWN)
      await editor.keyboard.press('Escape')
      await closed(editor, name)
      await focusIs(editor, `${name}-button`)
      // A late move of focus off the layer's button after it closed would show within this time, so 200 ms is given before the focus is read as still on it
      await tick(200)
      expect(await focus(editor), name).toBe(`${name}-button`)
    }
    // Opened by the page over the frame, and its button gone with it
    await pressFrame(editor)
    await show(editor, 'look')
    await opened(editor, 'look')
    await until(async () => (await editor.evaluate(() => document.activeElement?.closest('#ui-layer') !== null)), DRAWN)
    await editor.evaluate('window.uiPage.dropLook()')
    await focusIs(editor, 'note-title')
    // The look layer was dropped by the page and a late focus move into a frame or a theft would show within this time, so 800 ms is given before the focus and the log are read
    await tick(800)
    expect(await focus(editor)).toBe('note-title')
    expect(await logged(dataDir, 'frame.focus-taken')).toBe(false)
  })

  it('close on a press in a plugin\'s frame, which keeps the focus the press gave it, but for one that stays', async () => {
    const { editor, dataDir } = await started()
    for (const name of ['commands', 'side', 'look', 'text']) {
      await open[name]!(editor)
      await opened(editor, name)
      await until(async () => (await editor.evaluate(() => document.activeElement?.closest('#ui-layer') !== null)), DRAWN)
      await pressFrame(editor)
      await closed(editor, name)
      // A late move of focus away from the frame the human pressed in would show within this time, so 200 ms is given before the focus is read as still in it
      await tick(200)
      expect(await focus(editor), name).toBe('IFRAME')
    }
    await open.kept!(editor)
    await opened(editor, 'kept')
    await pressFrame(editor)
    // A layer must stay open past the press in the frame and a late close would show within this time, so 400 ms is given before it is read as open
    await tick(400)
    expect(await isOpen(editor, 'kept')).toBe(true)
    expect(await focus(editor)).toBe('IFRAME')
    expect(await logged(dataDir, 'frame.focus-taken')).toBe(false)
  })

  it('close on a press outside of them in the page, stay on one inside and close once on their own button', async () => {
    const { editor } = await started()
    for (const name of ['commands', 'side', 'look', 'text']) {
      await open[name]!(editor)
      await opened(editor, name)
      await named(editor, 'elsewhere').click()
      await closed(editor, name)
      // A late move of focus off the control that was clicked would show within this time, so 200 ms is given before the focus is read as still on it
      await tick(200)
      expect(await focus(editor), name).toBe('elsewhere')
    }
    for (const name of ['commands', 'side', 'look']) {
      await open[name]!(editor)
      await opened(editor, name)
      // A layer opened by a button stays open past the press that opened it and a late close would show within this time, so 300 ms is given before it is read as open
      await tick(300)
      expect(await isOpen(editor, name), name).toBe(true)
      await named(editor, `${name}-button`).click()
      await closed(editor, name)
      // A late reopening of the layer after the button closed it would show within this time, so 300 ms is given before it is read as closed
      await tick(300)
      expect(await isOpen(editor, name), name).toBe(false)
    }
    // A modal one by a press on what lies outside of it, and open past the press that opened it
    await named(editor, 'asks').click()
    await opened(editor, 'ask')
    // A modal layer stays open past the press that opened it and a late close would show within this time, so 300 ms is given before it is read as open
    await tick(300)
    expect(await isOpen(editor, 'ask')).toBe(true)
    await named(editor, 'ask').getByRole('button', { name: 'Yes' }).click()
    // A press on the outside of the modal layer must keep it open and a late close would show within this time, so 300 ms is given before it is read as open
    await tick(300)
    expect(await isOpen(editor, 'ask')).toBe(true)
    const at = await frameAt(editor)
    await editor.mouse.click(at.x, at.y)
    await closed(editor, 'ask')
    expect(await said(editor)).toEqual(['closed text', 'closed ask'])
  })

  // Known red on macOS since 2026-11-30: the test fails on some runs, last seen 2026-12-03. Fixed in the batch round for macOS reds, not per PR (EP-28.25)
  it('close one at a time on Escape, the last opened first, and not on one a handler claimed', async () => {
    const { editor } = await started()
    await named(editor, 'look-button').click()
    await opened(editor, 'look')
    // A control inside that claims it
    await named(editor, 'look').getByLabel('Claims').focus()
    await editor.keyboard.press('Escape')
    // The Escape inside a control that claims it must not close the layer and a late close would show within this time, so 200 ms is given before it is read as open
    await tick(200)
    expect(await isOpen(editor, 'look')).toBe(true)
    // The page's own layer, which closes alone
    await named(editor, 'star').focus()
    await editor.keyboard.press('Control+/')
    await until(async () => await editor.locator('#raw').isVisible(), DRAWN)
    await editor.keyboard.press('Escape')
    await until(async () => !(await editor.locator('#raw').isVisible()), DRAWN)
    // The raw view's Escape must not close the look layer and a late close would show within this time, so 200 ms is given before it is read as open
    await tick(200)
    expect(await isOpen(editor, 'look')).toBe(true)
    // The list first, then the popover it is in
    await named(editor, 'theme-button').click()
    await opened(editor, 'theme')
    await until(async () => (await editor.evaluate(() => document.activeElement?.closest('[data-hetu="theme"]') !== null)), DRAWN)
    // Held down, it closes one, and each is claimed before the plugins' bindings hear it
    await editor.evaluate(() => {
      const heard: boolean[] = []
      Object.assign(window, { heard })
      window.addEventListener('keydown', event => heard.push(event.defaultPrevented))
    })
    await editor.keyboard.down('Escape')
    await closed(editor, 'theme')
    await focusIs(editor, 'theme-button')
    await editor.keyboard.down('Escape')
    await editor.keyboard.up('Escape')
    // The held Escape and its release close the popover and its list one at a time and a late close of the look layer would show within this time, so 200 ms is given before it is read as open
    await tick(200)
    expect(await isOpen(editor, 'look')).toBe(true)
    expect(await editor.evaluate('window.heard')).toEqual([true, true])
    await editor.keyboard.press('Escape')
    await closed(editor, 'look')
    await focusIs(editor, 'look-button')
    expect((await said(editor)).filter(line => line.startsWith('theme'))).toEqual([])
    // A dialog opened from a menu, whose item went with the menu
    await named(editor, 'commands-button').click()
    await named(editor, 'commands').getByRole('menuitem', { name: 'Ask first' }).click()
    await opened(editor, 'ask')
    await closed(editor, 'commands')
    await until(async () => (await editor.evaluate(() => document.activeElement?.textContent)) === 'Yes', DRAWN)
    await editor.keyboard.press('Escape')
    await closed(editor, 'ask')
    await focusIs(editor, 'commands-button')
  })
})
