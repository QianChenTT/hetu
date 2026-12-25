import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication, Page } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import { FIRST_IN_LINE_MS } from '../../api/trusted.ts'
import { defaultSwitches, StateStore } from '../../backend/boot/state.ts'
import { buildPlugin } from '../../sdk/build/esbuild.ts'
import { ask } from '../drive.ts'
import { filesFor, workerManifest, writeApproved, writeFolder } from '../plugins-manager-fakes.ts'
import { cleanup, editorPage, launch, logged, openByHand, setUp, temp, until, visibleWindows, writeOpener } from './helpers.ts'

// The editor window's core layer, drawn by React: a press under way and focus through a redraw, a draw that throws and
// the page's policy. What each part draws is in its unit tests

afterEach(cleanup)

// The window's own buttons at the bar's end, none on macOS, where the system keeps its own (D-904)
const OWN_BUTTONS = process.platform === 'darwin' ? [] : ['Minimize', 'Maximize', 'Close']
const unsigned = (count: number) => `${count} plugin build${count === 1 ? '' : 's'} trusted with no signature`
const lines = (page: Page) => page.locator('#banner li').evaluateAll(items => items.map(item => item.firstChild!.textContent))
const shows = (page: Page, line: string) => until(async () => (await lines(page)).includes(line), `the line "${line}" among the page's lines`)
const hide = (page: Page, count: number) => page.getByRole('button', { name: `Hide: ${unsigned(count)}`, exact: true })
const notice = (page: Page, value: string) => page.locator('#notices').getByRole('button', { name: value })
const noted = (editor: Page) => editor.locator('.editor:not([hidden]) .cm-content')

// A change that waits for its Confirm, which the core layer shows as a notice
async function asked(editor: Page, change: object): Promise<string> {
  const reply = await ask(editor, 'security.request', { change })
  expect(reply.ok).toBe(true)
  return (reply.result as { held: string }).held
}
const limit = { kind: 'limit.set', constant: 'readyMs', value: 20000, plugin: null }

const kill = (app: ElectronApplication, id: string) => app.evaluate(({ BrowserWindow }, id) => {
  const contents = BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === `hetu://workers/?for=${id}`)!.webContents
  process.kill(contents.getOSProcessId(), 'SIGKILL')
}, id)

// quiet runs and its build is trusted unsigned, as the opener's is with notes
async function started(notes: Record<string, string> = {}, prepare: (dataDir: string) => Promise<void> = async () => {}) {
  const folder = await temp()
  for (const [name, text] of Object.entries(notes)) await writeFile(path.join(folder, name), text)
  const dataDir = await temp()
  const store = new StateStore(dataDir)
  await store.writeSwitches({ ...defaultSwitches(), off: [] })
  await store.writeLuoshu({ folder })
  if (Object.keys(notes).length > 0) await writeOpener(dataDir)
  await setUp(dataDir)
  await prepare(dataDir)
  const app = await launch(dataDir)
  const editor = await editorPage(app)
  await until(() => logged(dataDir, 'plugin.started', { plugin: 'quiet' }))
  return { app, editor, dataDir, folder }
}

describe('a status redraw of the core layer', () => {
  it('leaves a held Space on the hide control its press, though a line came before it', async () => {
    const { app, editor } = await started()
    await shows(editor, unsigned(1))
    await hide(editor, 1).focus()
    await editor.keyboard.down('Space')
    await kill(app, 'quiet')
    await shows(editor, 'Plugin not running: "quiet"')
    expect(await lines(editor)).toContain(unsigned(1))
    await editor.keyboard.up('Space')
    await until(async () => !(await lines(editor)).includes(unsigned(1)))
    expect(await lines(editor)).toEqual(['Plugin not running: "quiet"'])
  })

  it('leaves the mouse held on the hide control its press and a notice the focus it has', async () => {
    const { editor } = await started()
    await shows(editor, unsigned(1))
    await hide(editor, 1).hover()
    await editor.mouse.down()
    await asked(editor, limit)
    await until(async () => (await notice(editor, 'A limit change for every plugin').count()) === 1)
    await editor.mouse.up()
    await until(async () => !(await lines(editor)).includes(unsigned(1)))
    await notice(editor, 'A limit change for every plugin').focus()
    await asked(editor, { kind: 'plugin.off', plugin: 'gate' })
    await until(async () => (await notice(editor, 'Switching off').count()) === 1)
    expect(await notice(editor, 'A limit change for every plugin').evaluate(node => node === document.activeElement)).toBe(true)
  })

  // The line pressed on is gone with its count, so the press hides no count the human didn't press
  it('drops a press on a hide control whose count changed, focus going to the new one', async () => {
    const { editor, dataDir } = await started({ 'a.md': 'alpha' })
    await shows(editor, unsigned(2))
    const hash = /"allowUnsigned": \[\s*"([0-9a-f]{64})"/.exec(await readFile(path.join(dataDir, 'state', 'switches.json'), 'utf8'))![1]!
    await hide(editor, 2).focus()
    await editor.keyboard.down('Space')
    expect((await ask(editor, 'security.request', { change: { kind: 'allowUnsigned', hash, on: false } })).ok).toBe(true)
    await shows(editor, unsigned(1))
    expect(await hide(editor, 1).evaluate(node => node === document.activeElement)).toBe(true)
    await editor.keyboard.up('Space')
    // Space was just released and a late hide of the line would come from it, which no event announces, so 300 ms is given before the line is read as still shown
    await editor.waitForTimeout(300)
    expect(await lines(editor)).toContain(unsigned(1))
  })
})

// A frame in a plugin's view, whose document a test marks to see it is the same one
async function writeFramed(dataDir: string): Promise<void> {
  const granted = [{ type: 'ui.view' as const }]
  const root = path.join(dataDir, 'plugins', 'framed')
  const manifest = workerManifest('framed', {
    capabilities: granted, entries: { worker: 'worker.js', frames: { board: 'board.html' } }, views: { board: { title: 'Board', kind: 'view', frame: 'board' } },
  })
  const quiet = await readFile(path.join(dataDir, 'plugins', 'quiet', 'worker.js'), 'utf8')
  await writeFolder(root, filesFor(manifest, { 'worker.js': quiet, 'board.html': '<!doctype html><title>board</title><p>board</p>' }))
  await writeApproved(new StateStore(dataDir), 'framed', root, { granted })
}

// A plugin that locks a.md as it starts
async function writeLocker(dataDir: string): Promise<void> {
  const sdk = path.join(import.meta.dirname, '..', '..', 'sdk', 'index.ts').split(path.sep).join('/')
  const source = await temp()
  await writeFolder(source, { 'src/worker.ts': `import { definePlugin } from '${sdk}'
export default definePlugin({ async start(ctx) { await ctx.lock.set({ paths: ['a.md'], ms: 600000 }) } })` })
  const [built] = await buildPlugin(source, { entries: { 'worker.js': 'src/worker.ts' }, workers: ['worker.js'], write: false })
  const granted = [{ type: 'luoshu.read' as const, paths: ['**'] }, { type: 'lock.set' as const, paths: ['**'] }]
  const root = path.join(dataDir, 'plugins', 'locker')
  await writeFolder(root, filesFor(workerManifest('locker', { capabilities: granted }), { 'worker.js': built!.text }))
  await writeApproved(new StateStore(dataDir), 'locker', root, { granted, class: 4, confirmed: granted })
}

// The next line of the banner throws as it is made
const plantThrow = (editor: Page) => editor.evaluate(() => {
  const real = document.createElement.bind(document)
  document.createElement = ((tag: string, options?: ElementCreationOptions) => {
    if (tag === 'li') throw new Error('planted')
    return real(tag, options)
  }) as typeof document.createElement
})

describe('a draw of the core layer that throws', () => {
  it('says so and leaves the notes, their unsaved text, focus and the frames as they were', async () => {
    const { app, editor, folder } = await started({ 'a.md': 'alpha' }, writeFramed)
    await openByHand(editor, 'a.md')
    await noted(editor).click()
    await editor.keyboard.press('ControlOrMeta+End')
    await editor.keyboard.type(' one')
    const board = () => editor.frames().find(frame => frame.url().startsWith('hetu://framed.views/'))
    await until(() => board() !== undefined)
    await board()!.evaluate(() => { (window as unknown as { marked: boolean }).marked = true })
    const kept = await Promise.all(['.editor:not([hidden])', 'iframe.hetu-frame', '#editors', '#base'].map(each => editor.locator(each).elementHandle()))
    await plantThrow(editor)
    await kill(app, 'quiet')
    const alert = editor.getByRole('alert')
    await until(async () => (await alert.count()) === 1)
    expect(await alert.innerText()).toBe('hetu couldn’t draw its warnings here. Your notes still work below. Save them, then quit and start hetu again')
    expect(await alert.isVisible()).toBe(true)
    for (const each of kept) expect(await each!.evaluate(node => node.isConnected)).toBe(true)
    expect(await board()!.evaluate(() => (window as unknown as { marked: boolean }).marked)).toBe(true)
    expect(await noted(editor).evaluate(node => node === document.activeElement)).toBe(true)
    await editor.keyboard.type(' two')
    expect(await noted(editor).innerText()).toBe('alpha one two')
    await editor.keyboard.press('ControlOrMeta+s')
    await until(async () => (await readFile(path.join(folder, 'a.md'), 'utf8')) === 'alpha one two')
    // The core keys and the page's other layers work without it
    await editor.keyboard.press('ControlOrMeta+/')
    await until(async () => (await editor.locator('#raw-text').innerText()) === 'alpha one two')
    expect(await editor.locator('#bar').getByRole('button').allInnerTexts()).toEqual(['Real text', 'Views and look', 'Plugins and security…', ...OWN_BUTTONS])
    expect(await editor.locator('#title').innerText()).toBe('a.md')
  })

  it('in the banner leaves Take over for a locked note there and working and the notice of a request', async () => {
    const { app, editor, dataDir, folder } = await started({ 'a.md': 'alpha' }, writeLocker)
    await until(() => logged(dataDir, 'plugin.started', { plugin: 'locker' }))
    await openByHand(editor, 'a.md')
    await editor.keyboard.type('1')
    await editor.keyboard.press('ControlOrMeta+s')
    const takeOver = editor.locator('#note-bar').getByRole('button', { name: 'Take over' })
    await until(async () => (await takeOver.count()) === 1)
    await plantThrow(editor)
    await kill(app, 'quiet')
    await until(async () => (await editor.getByRole('alert').count()) === 1)
    expect(await editor.locator('#banner').getByRole('alert').count()).toBe(1)
    await asked(editor, limit)
    await until(async () => (await notice(editor, 'A limit change for every plugin').count()) === 1)
    expect(await readFile(path.join(folder, 'a.md'), 'utf8')).toBe('alpha')
    await takeOver.click()
    await until(async () => (await readFile(path.join(folder, 'a.md'), 'utf8')) === '1alpha')
    await until(async () => !(await editor.locator('#note-bar').isVisible()))
    // A part that failed holds back no request's notice either
    // A notice takes a press once it has been on screen for FIRST_IN_LINE_MS
    await editor.waitForTimeout(2 * FIRST_IN_LINE_MS)
    await notice(editor, 'A limit change for every plugin').click()
    await until(async () => (await visibleWindows(app)).includes('hetu://trusted/'))
  })

  it('takes the focus of what went, to its words, and leaves focus that is elsewhere', async () => {
    const { app, editor } = await started()
    await shows(editor, unsigned(1))
    await hide(editor, 1).focus()
    await plantThrow(editor)
    await kill(app, 'quiet')
    await until(async () => (await editor.getByRole('alert').count()) === 1)
    expect(await editor.evaluate(() => document.activeElement!.id)).toBe('banner-failed')
    await editor.locator('#views').focus()
    await asked(editor, limit)
    await until(async () => (await notice(editor, 'A limit change for every plugin').count()) === 1)
    expect(await editor.evaluate(() => document.activeElement!.id)).toBe('views')
  })
})

describe('the Views menu under the bar', () => {
  const box = (editor: Page, id: string) => editor.locator(id).evaluate(node => node.getBoundingClientRect().toJSON() as DOMRect)
  // Whether a press at the middle of each of the bar's buttons lands on it
  const reached = (editor: Page) => editor.locator('#bar button').evaluateAll(buttons => buttons.map(button => {
    const { left, top, width, height } = button.getBoundingClientRect()
    return button.contains(document.elementFromPoint(left + width / 2, top + height / 2))
  }))
  async function below(editor: Page): Promise<void> {
    const [bar, menu] = [await box(editor, '#bar'), await box(editor, '#menu')]
    expect(menu.top).toBeGreaterThanOrEqual(bar.bottom)
    expect(menu.bottom).toBeLessThanOrEqual(await editor.evaluate(() => window.innerHeight))
    // Under its button, from the button's left edge or, where that leaves the window, within it
    const [views, width] = [await box(editor, '#views'), await editor.evaluate(() => document.documentElement.clientWidth)]
    expect(menu.left).toBeGreaterThanOrEqual(0)
    expect(menu.right).toBeLessThanOrEqual(width)
    if (views.left + menu.width <= width) expect(menu.left).toBe(views.left)
    expect(await reached(editor)).toEqual(['Real text', 'Views and look', 'Plugins and security…', ...OWN_BUTTONS].map(() => true))
  }

  it('starts below it with a banner, with a notice more and in a small window holding more than fits', async () => {
    const { app, editor } = await started()
    await shows(editor, unsigned(1))
    await editor.locator('#views').click()
    await until(async () => await editor.locator('#menu').isVisible())
    await below(editor)
    const first = await box(editor, '#menu')
    // No taller than what it lists
    expect(first.height).toBeLessThan(400)
    await asked(editor, limit)
    await until(async () => (await notice(editor, 'A limit change for every plugin').count()) === 1)
    await below(editor)
    // The bar is the window's top row, so a notice comes under it and the menu stays where it was (D-904)
    expect((await box(editor, '#menu')).top).toBe(first.top)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === 'hetu://editor/')!.setContentSize(420, 320))
    await until(() => editor.evaluate(() => window.innerWidth < 500 && window.innerHeight < 400))
    await editor.evaluate(() => {
      const more = document.createElement('div')
      more.style.height = '2000px'
      more.style.flexShrink = '0'
      document.getElementById('menu-body')!.append(more)
    })
    await below(editor)
    // What doesn't fit scrolls in it
    expect(await editor.locator('#menu-body').evaluate(node => node.scrollHeight > node.clientHeight && node.clientHeight > 0)).toBe(true)
  })

  it('keeps a usable height over a banner and notices as tall as the window and with little room below them', async () => {
    const { app, editor } = await started()
    await shows(editor, unsigned(1))
    await asked(editor, limit)
    await until(async () => (await notice(editor, 'A limit change for every plugin').count()) === 1)
    await editor.locator('#views').click()
    await until(async () => await editor.locator('#menu').isVisible())
    await editor.evaluate(() => {
      const more = document.createElement('div')
      more.style.height = '2000px'
      more.style.flexShrink = '0'
      document.getElementById('menu-body')!.append(more)
    })
    // At most 80 hundredths of the window's height with room for it, its borders in or out
    expect(Math.abs((await box(editor, '#menu')).height - 0.8 * await editor.evaluate(() => window.innerHeight))).toBeLessThan(3)
    // Half the window each, less what room leaves to the bar and below it
    const fill = (room: number) => editor.evaluate(room => {
      for (const id of ['banner', 'notices']) {
        const part = document.getElementById(id)!
        part.style.boxSizing = 'border-box'
        part.style.flex = `0 0 ${(window.innerHeight - room) / 2}px`
      }
    }, room)
    const usable = async () => {
      const menu = await box(editor, '#menu')
      const height = await editor.evaluate(() => window.innerHeight)
      expect(menu.top).toBeGreaterThanOrEqual(0)
      expect(menu.bottom).toBeLessThanOrEqual(height)
      expect(menu.height).toBeGreaterThanOrEqual(Math.min(160, height - 26))
      // Its Close takes a press there and its list scrolls
      expect(await editor.locator('#menu-close').evaluate(button => {
        const { left, top, width, height } = button.getBoundingClientRect()
        return button.contains(document.elementFromPoint(left + width / 2, top + height / 2))
      })).toBe(true)
      expect(await editor.locator('#menu-body').evaluate(node => node.clientHeight)).toBeGreaterThan(0)
    }
    for (const room of [100, 0]) {
      await fill(room)
      // The bar stays the window's top row above them, in the system's title bar's place (D-904)
      expect((await box(editor, '#bar')).top).toBeLessThan(1)
      await usable()
    }
    // A window smaller than that height
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === 'hetu://editor/')!.setContentSize(420, 60))
    await until(() => editor.evaluate(() => window.innerHeight < 160))
    await fill(0)
    await usable()
    await editor.locator('#menu-close').click()
    await until(async () => !(await editor.locator('#menu').isVisible()))
  })

  it('with a banner shown leaves the bar\'s buttons their press', async () => {
    const { app, editor } = await started({ 'a.md': 'alpha' })
    await shows(editor, unsigned(2))
    await openByHand(editor, 'a.md')
    const menu = editor.locator('#menu')
    const open = async () => {
      await editor.locator('#views').click()
      await until(async () => await menu.isVisible())
    }
    await open()
    await editor.locator('#raw-open').click()
    await until(async () => await editor.locator('#raw').isVisible())
    expect(await menu.isVisible()).toBe(false)
    await open()
    await editor.locator('#views').click()
    await until(async () => !(await menu.isVisible()))
    await open()
    await editor.locator('#security').click()
    await until(async () => (await visibleWindows(app)).includes('hetu://trusted/'))
  })
})

describe('the editor page under its policy', () => {
  it('breaks it nowhere in drawing, hiding and answering its core layer', async () => {
    const { app, editor, folder } = await started({ 'a.md': 'alpha' })
    await app.context().addInitScript(() => {
      const broken: string[] = (window as unknown as { broken: string[] }).broken = []
      document.addEventListener('securitypolicyviolation', event => broken.push(`${event.violatedDirective} ${event.blockedURI}`))
    })
    await editor.reload()
    const broken = () => editor.evaluate(() => (window as unknown as { broken: string[] }).broken)
    await shows(editor, unsigned(2))
    await hide(editor, 2).click()
    await openByHand(editor, 'a.md')
    await noted(editor).click()
    await editor.keyboard.type('x')
    await writeFile(path.join(folder, 'a.md'), 'outside')
    const bar = editor.locator('#note-bar')
    await until(async () => await bar.isVisible())
    await bar.getByRole('button', { name: 'Keep mine' }).click()
    await until(async () => !(await bar.isVisible()))
    await asked(editor, limit)
    await until(async () => (await notice(editor, 'A limit change for every plugin').count()) === 1)
    await editor.locator('#views').click()
    await until(async () => await editor.locator('#menu').isVisible())
    await editor.keyboard.press('ControlOrMeta+/')
    await until(async () => await editor.locator('#raw').isVisible())
    // zod tries whether it may compile code once and goes on without
    expect(await broken()).toEqual(['script-src eval'])
    // The same watch sees one
    await editor.evaluate(() => {
      const style = document.createElement('style')
      style.textContent = 'p { color: red }'
      document.head.append(style)
    })
    await until(async () => (await broken()).length === 2)
  })
})
