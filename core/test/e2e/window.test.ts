import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication, Page } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import { StateStore } from '../../backend/boot/state.ts'
import { cleanup, dataWith, editorPage, exited, launch, logged, openByHand, pageAt, repo, setUp, temp, until, writeOpener } from './helpers.ts'
import { ask, openTrusted } from '../drive.ts'

afterEach(cleanup)

// The window's own caller, asked through the shell's bridge as the shell asks
const self = (page: Page) => page.evaluate(() => new Promise(resolve => {
  const bridge = (window as unknown as { hetu: { send(m: unknown): void, listen(f: (m: unknown) => void): void } }).hetu
  bridge.listen(message => {
    const reply = message as { kind?: string, id?: number, result?: unknown }
    if (reply.kind === 'reply' && reply.id === 900) resolve(reply.result)
  })
  bridge.send({ v: 1, kind: 'call', id: 900, action: 'core.self', args: undefined })
}))

describe('a window\'s way in', () => {
  it('shows the banner the shell draws from core.status', async () => {
    const app = await launch(await dataWith({}))
    const page = await editorPage(app)
    // The core holds the gate and the grant risk classifier, so once both started only the notes folder is left to pick
    const settled = ['no notes folder is picked yet']
    await until(async () => JSON.stringify(await page.locator('#banner li').allTextContents()) === JSON.stringify(settled))
    expect(await page.locator('#banner li').allTextContents()).toEqual(settled)
  })

  describe('the unsigned builds line', () => {
    const unsigned = '1 plugin build trusted with no signature'
    const picked = 'no notes folder is picked yet'
    // The lines without their hide controls
    const lines = (page: Page) => page.locator('#banner li').evaluateAll(items => items.map(item => item.firstChild!.textContent))
    const showing = (page: Page, expected: string[]) => until(async () => JSON.stringify(await lines(page)) === JSON.stringify(expected))
    const hide = (page: Page) => page.getByRole('button', { name: `Hide: ${unsigned}`, exact: true })
    const focused = (page: Page) => page.evaluate(() => document.activeElement!.id)

    it('hides at a press of its control, the other lines stay and it is back when the window opens again', async () => {
      const dataDir = await dataWith({})
      await setUp(dataDir)
      const app = await launch(dataDir)
      const page = await editorPage(app)
      await showing(page, [unsigned, picked])
      expect(await page.locator('#banner').getByRole('button').count()).toBe(1)
      // A script's click is no press
      await hide(page).evaluate(node => (node as HTMLElement).click())
      expect(await lines(page)).toEqual([unsigned, picked])
      // A press of the mouse leaves focus where it was
      await page.locator('#views').focus()
      await hide(page).click()
      expect(await lines(page)).toEqual([picked])
      expect(await page.locator('#banner').getByRole('button').count()).toBe(0)
      expect(await focused(page)).toBe('views')
      await app.close()
      const again = await editorPage(await launch(dataDir))
      await showing(again, [unsigned, picked])
      // By keyboard, focus goes to the banner that stays
      await hide(again).focus()
      await again.keyboard.press('Enter')
      expect(await lines(again)).toEqual([picked])
      expect(await focused(again)).toBe('banner')
    })

    it('takes the banner with it as its only line, focus going to the title under it', async () => {
      const dataDir = await dataWith({})
      await setUp(dataDir)
      await new StateStore(dataDir).writeLuoshu({ folder: await temp() })
      const page = await editorPage(await launch(dataDir))
      await showing(page, [unsigned])
      await hide(page).focus()
      await page.keyboard.press('Space')
      expect(await page.locator('#banner').isVisible()).toBe(false)
      expect(await focused(page)).toBe('title')
      // Nothing is stored, so the window's next load in the same run shows it too
      expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0)
      await page.reload()
      await showing(page, [unsigned])
    })

    it('keeps focus on its control as the banner is drawn again with another line', async () => {
      const dataDir = await dataWith({})
      await setUp(dataDir)
      await new StateStore(dataDir).writeLuoshu({ folder: await temp() })
      const app = await launch(dataDir)
      const page = await editorPage(app)
      await showing(page, [unsigned])
      await until(() => logged(dataDir, 'plugin.started', { plugin: 'quiet' }))
      await hide(page).focus()
      await app.evaluate(({ BrowserWindow }) => {
        const contents = BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === 'hetu://workers/?for=quiet')!.webContents
        process.kill(contents.getOSProcessId(), 'SIGKILL')
      })
      await showing(page, ['down: quiet', unsigned])
      expect(await hide(page).evaluate(node => node === document.activeElement)).toBe(true)
      await page.keyboard.press('Enter')
      expect(await lines(page)).toEqual(['down: quiet'])
      expect(await focused(page)).toBe('banner')
    })
  })

  it('says which state file failed its check after one was edited by hand and nothing once a start finds it as written', async () => {
    const dataDir = await dataWith({})
    const switches = path.join(dataDir, 'state', 'switches.json')
    const written = await readFile(switches, 'utf8')
    // The hash line stays as it was, so the edit fails the check
    const byHand = written.replace('"confirmOff": false', '"confirmOff": true')
    expect(byHand).not.toBe(written)
    await writeFile(switches, byHand)
    const line = 'state files that failed their check at start: switches'
    const edited = await launch(dataDir)
    const page = await editorPage(edited)
    await until(async () => (await page.locator('#banner li').allTextContents()).includes(line))
    await edited.close()
    await writeFile(switches, written)
    const clean = await launch(dataDir)
    const again = await editorPage(clean)
    await until(async () => (await again.locator('#banner li').allTextContents()).includes('no notes folder is picked yet'))
    expect(await again.locator('#banner li').allTextContents()).not.toContain(line)
  })

  it('gives each load of the window its own way: a reload takes the next n', async () => {
    const app = await launch(await dataWith({}))
    const page = await editorPage(app)
    expect(await self(page)).toEqual({ kind: 'window', role: 'editor', n: 1 })
    await page.reload()
    await page.waitForLoadState()
    expect(await self(page)).toEqual({ kind: 'window', role: 'editor', n: 2 })
  })

  it('answers the reload after the editor\'s renderer crashed, as the next load', async () => {
    const app = await launch(await dataWith({}))
    const page = await editorPage(app)
    expect(await self(page)).toEqual({ kind: 'window', role: 'editor', n: 1 })
    // Playwright gives up on a page whose renderer crashed, so the reloaded page is asked from main, in its main world
    // where the bridge is
    const answer = await app.evaluate(async ({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === 'hetu://editor/')!.webContents
      const gone = new Promise(resolve => contents.once('render-process-gone', resolve))
      // forcefullyCrashRenderer does nothing on Linux in Electron 45.2.3, so the renderer's process is ended as a crash
      // would end it, which every system reports as gone
      process.kill(contents.getOSProcessId(), 'SIGKILL')
      await gone
      const loaded = new Promise(resolve => contents.once('did-finish-load', () => resolve(null)))
      contents.reload()
      await loaded
      return contents.executeJavaScript(`new Promise(resolve => {
        window.hetu.listen(message => { if (message.kind === 'reply' && message.id === 77) resolve(message.result) })
        window.hetu.send({ v: 1, kind: 'call', id: 77, action: 'core.self', args: undefined })
        setTimeout(() => resolve(null), 3000)
      })`)
    })
    expect(answer).toEqual({ kind: 'window', role: 'editor', n: 2 })
  })

  it('answers nothing to a window the core didn\'t make, though it has the same page and preload', async () => {
    const app = await launch(await dataWith({}))
    // The control: the window the core made answers through the same bridge
    expect(await self(await editorPage(app))).toMatchObject({ kind: 'window', role: 'editor' })
    const preload = path.join(repo, 'core', 'dist', 'editor-preload.js')
    const answered = await app.evaluate(async ({ BrowserWindow, session }, editorPreload) => {
      const window = new BrowserWindow({
        show: false,
        webPreferences: {
          session: session.fromPartition('hetu-editor'), sandbox: true, contextIsolation: true,
          preload: editorPreload,
        },
      })
      await window.loadURL('hetu://editor/')
      const got = await window.webContents.executeJavaScript(`new Promise(resolve => {
        window.hetu.listen(message => { if (message && message.id === 901) resolve(true) })
        window.hetu.send({ v: 1, kind: 'call', id: 901, action: 'core.self', args: undefined })
        setTimeout(() => resolve(false), 1000)
      })`)
      window.destroy()
      return got as boolean
    }, preload)
    expect(answered).toBe(false)
  })

  it('gives a frame inside the window no bridge of its own', async () => {
    const app = await launch(await dataWith({}))
    const page = await editorPage(app)
    const inFrame = await page.evaluate(() => new Promise(resolve => {
      const frame = document.createElement('iframe')
      frame.src = 'about:blank'
      frame.onload = () => resolve(typeof (frame.contentWindow as unknown as { hetu?: unknown }).hetu)
      document.body.append(frame)
    }))
    expect(inFrame).toBe('undefined')
  })
})

// Notes to open by hand, one of them in a folder
async function noted(names = ['Plans/One.md', 'two.md.md']) {
  const folder = await temp()
  await mkdir(path.join(folder, 'Plans'))
  for (const name of names) await writeFile(path.join(folder, name), 'text')
  const dataDir = await dataWith({})
  await new StateStore(dataDir).writeLuoshu({ folder })
  await setUp(dataDir)
  await writeOpener(dataDir)
  const app = await launch(dataDir)
  return { app, editor: await editorPage(app), dataDir }
}
const note = (editor: Page) => editor.locator('.editor:not([hidden]) .cm-content')
const tab = (editor: Page, name: string) => editor.locator('[data-hetu-tab^="n"]', { hasText: name })
const osTitle = (app: ElectronApplication) => app.evaluate(({ BrowserWindow }) =>
  BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === 'hetu://editor/')!.getTitle())

describe('the window\'s title', () => {
  it('is hetu with no note and else the name of the note in front, with no folder, no .md and no unsaved mark', async () => {
    const { app, editor } = await noted()
    expect(await osTitle(app)).toBe('hetu')
    await openByHand(editor, 'Plans/One.md')
    await until(async () => (await osTitle(app)) === 'One - hetu')
    await note(editor).click()
    await editor.keyboard.type('x')
    await until(async () => (await editor.locator('#title').innerText()) === 'Plans/One.md (unsaved)')
    expect(await osTitle(app)).toBe('One - hetu')
    await openByHand(editor, 'two.md.md')
    await until(async () => (await osTitle(app)) === 'two.md - hetu')
    await tab(editor, 'Plans/One.md').click()
    await until(async () => (await osTitle(app)) === 'One - hetu')
  })

  // A path with a control character is never listed, so no note has one to open
  it('draws each mark that sets the direction of text as U+FFFD', async () => {
    const { app, editor } = await noted(['a\u202eb\u2066c\u200fd.md'])
    await openByHand(editor, 'a\u202eb\u2066c\u200fd.md')
    await until(async () => (await osTitle(app)) !== 'hetu')
    expect(await osTitle(app)).toBe('a\ufffdb\ufffdc\ufffdd - hetu')
  })
})

// Each call of the window's setDocumentEdited from now on, a line of a file, which a quit leaves there. Electron keeps
// the dot on macOS alone and answers false elsewhere
async function dots(app: ElectronApplication, dataDir: string) {
  const file = path.join(dataDir, 'dots.txt')
  await writeFile(file, '')
  await app.evaluate(({ BrowserWindow }, file) => {
    const { appendFileSync } = process.getBuiltinModule('node:fs')
    const window = BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === 'hetu://editor/')!
    const real = window.setDocumentEdited.bind(window)
    window.setDocumentEdited = edited => {
      appendFileSync(file, `${edited}\n`)
      real(edited)
    }
  }, file)
  return async () => (await readFile(file, 'utf8')).split('\n').slice(0, -1)
}
const dotted = (app: ElectronApplication) => app.evaluate(({ BrowserWindow }) =>
  BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === 'hetu://editor/')!.isDocumentEdited())

describe('macOS\'s edited dot', () => {
  it('follows the unsaved state of the note in front: typing, a switch to a saved note and back, a save and a reload', async () => {
    const { app, editor, dataDir } = await noted()
    const told = await dots(app, dataDir)
    const mac = process.platform === 'darwin'
    await openByHand(editor, 'Plans/One.md')
    await note(editor).click()
    await editor.keyboard.type('x')
    await until(async () => (await told()).join() === 'true')
    expect(await dotted(app)).toBe(mac)
    // Told once, not at each key
    await editor.keyboard.type('y')
    await openByHand(editor, 'two.md.md')
    await until(async () => (await told()).join() === 'true,false')
    expect(await dotted(app)).toBe(false)
    await tab(editor, 'Plans/One.md').click()
    await until(async () => (await told()).join() === 'true,false,true')
    await editor.keyboard.press('ControlOrMeta+s')
    await until(async () => (await told()).join() === 'true,false,true,false')
    await note(editor).click()
    await editor.keyboard.type('z')
    await until(async () => (await told()).join() === 'true,false,true,false,true')
    await editor.reload()
    await until(async () => (await told()).at(-1) === 'false')
  })

  it('goes as hetu quits and nothing the page says after brings it back', async () => {
    const { app, editor, dataDir } = await noted()
    const told = await dots(app, dataDir)
    await openByHand(editor, 'Plans/One.md')
    await note(editor).click()
    await editor.keyboard.type('x')
    await until(async () => (await told()).join() === 'true')
    const done = exited(app)
    await app.evaluate(({ app, BrowserWindow }, file) => {
      const contents = BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === 'hetu://editor/')!.webContents
      app.quit()
      process.getBuiltinModule('node:fs').appendFileSync(file, 'quit\n')
      contents.ipc.emit('hetu:edited', { senderFrame: contents.mainFrame }, { edited: true })
    }, path.join(dataDir, 'dots.txt'))
    expect(await done).toBe(0)
    const after = (await told()).slice(1)
    // At the quit, then at the page's word
    expect(after.slice(0, 3)).toEqual(['false', 'quit', 'false'])
    expect(after).not.toContain('true')
  })

  it('is set by the window\'s own page alone, and cleared by anything but true', async () => {
    const { app, dataDir } = await noted()
    const told = await dots(app, dataDir)
    const say = (sender: 'none' | 'own' | 'frame', message: unknown) => app.evaluate(({ BrowserWindow }, [sender, message]) => {
      const contents = BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === 'hetu://editor/')!.webContents
      const top = contents.mainFrame
      const frame = { url: 'hetu://editor/', parent: top, detached: false, isDestroyed: () => false }
      contents.ipc.emit('hetu:edited', { senderFrame: sender === 'none' ? null : sender === 'own' ? top : frame }, message)
    }, [sender, message] as const)
    await say('none', { edited: true })
    await say('frame', { edited: true })
    expect(await told()).toEqual([])
    for (const message of [{ edited: true }, { edited: 'true' }, {}, null]) await say('own', message)
    expect(await told()).toEqual(['true', 'false', 'false', 'false'])
  })
})

describe('the hint with no note open', () => {
  it('says the key Real text opens by here and where to open a note', async () => {
    const page = await editorPage(await launch(await dataWith({})))
    const [here, other] = process.platform === 'darwin' ? ['⌘/', 'Ctrl+/'] : ['Ctrl+/', '⌘/']
    const hint = (key: string) => `No note is open. Open one from a plugin's view, such as a file list. ${key} shows the real text of a note`
    expect(await page.locator('#empty').innerText()).toBe(hint(here!))
    // As on the other systems, by what the page is told it runs on
    const agent = process.platform === 'darwin' ? 'Windows NT 10.0' : 'Macintosh; Intel Mac OS X'
    await page.context().addInitScript(agent => Object.defineProperty(navigator, 'userAgent', { get: () => agent }), agent)
    await page.reload()
    await until(async () => (await page.locator('#empty').innerText()) === hint(other!))
  })
})

// A window's own Minimize, Maximize and Close (D-904): main acts on the calling window alone and only for its own top
// frame (threat model row 101)
describe('the window\'s own buttons', () => {
  type Shape = { minimized: boolean, maximized: boolean, gone: boolean }
  const shapes = (app: ElectronApplication) => app.evaluate(({ BrowserWindow }) => Object.fromEntries(BrowserWindow.getAllWindows()
    .filter(window => /^hetu:\/\/(editor|trusted)\/$/.test(window.webContents.getURL()))
    .map(window => [window.webContents.getURL(), { minimized: window.isMinimized(), maximized: window.isMaximized(), gone: window.isDestroyed() }]))) as Promise<Record<string, Shape>>
  const still: Shape = { minimized: false, maximized: false, gone: false }

  it('are refused from a plugin\'s frame, a frame on the window\'s own host and a frame on another host, which change no window', async () => {
    const app = await launch(await dataWith({}))
    const editor = await editorPage(app)
    await openTrusted(editor)
    const trusted = await pageAt(app, 'hetu://trusted/')
    const answered = await app.evaluate(async ({ BrowserWindow }) => {
      const answers: unknown[] = []
      for (const window of BrowserWindow.getAllWindows()) {
        const url = window.webContents.getURL()
        if (url !== 'hetu://editor/' && url !== 'hetu://trusted/') continue
        const contents = window.webContents
        const top = contents.mainFrame
        const frame = (at: string, parent: unknown) => ({ url: at, parent, detached: false, isDestroyed: () => false, send: (_channel: string, reply: unknown) => answers.push(reply) })
        const senders = [
          frame('hetu://alpha.views/0123456789abcdef0123456789abcdef/board.html', top),
          frame(url, top),
          frame(url === 'hetu://editor/' ? 'hetu://trusted/' : 'hetu://editor/', null),
          frame('hetu://alpha.views/0123456789abcdef0123456789abcdef/board.html', null),
        ]
        let id = 700
        for (const sender of senders) {
          for (const action of ['app.minimize', 'app.maximize', 'app.close']) contents.ipc.emit('hetu:window', { senderFrame: sender }, { v: 1, kind: 'call', id: id++, action })
        }
      }
      await new Promise(resolve => setTimeout(resolve, 1000))
      return answers
    })
    expect(answered).toEqual([])
    expect(await shapes(app)).toEqual({ 'hetu://editor/': still, 'hetu://trusted/': still })
    // The control: the same action from a window's own top frame, through its bridge, acts on that window and no other
    expect((await ask(trusted, 'app.minimize')).ok).toBe(true)
    await until(async () => (await shapes(app))['hetu://trusted/']!.minimized)
    expect((await shapes(app))['hetu://editor/']).toEqual(still)
    expect((await ask(editor, 'app.minimize')).ok).toBe(true)
    await until(async () => (await shapes(app))['hetu://editor/']!.minimized)
  })

  it.skipIf(process.platform === 'darwin')('maximize the editor window at Maximize and restore it at Restore, which follows the window however it changed', async () => {
    const app = await launch(await dataWith({}))
    const editor = await editorPage(app)
    // A maximized window covers a display, so it takes no click from the person at the machine while it does
    await app.evaluate(({ BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) window.setIgnoreMouseEvents(true) })
    const size = editor.locator('#bar [data-hetu="window-maximize"]')
    const reads = (word: string) => until(async () => (await size.innerText()) === word)
    const maximized = async () => (await shapes(app))['hetu://editor/']!.maximized
    try {
      await reads('Maximize')
      await size.click()
      await until(maximized)
      await reads('Restore')
      await size.click()
      await until(async () => !(await maximized()))
      await reads('Maximize')
      // As Win+Up, a snap or a double click on the bar does, with no press of the button
      const main = (act: 'maximize' | 'unmaximize') => app.evaluate(({ BrowserWindow }, act) => {
        BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === 'hetu://editor/')![act]()
      }, act)
      await main('maximize')
      await reads('Restore')
      // A page loaded while the window is maximized reads Restore from the start
      await editor.reload()
      await editor.waitForLoadState()
      await reads('Restore')
      await main('unmaximize')
      await reads('Maximize')
    } finally {
      await app.evaluate(({ BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) if (window.isMaximized()) window.unmaximize() })
    }
  })

  it('leave the system\'s own buttons where macOS keeps them and draw none of hetu\'s there, the bar keeping room for them', async () => {
    const app = await launch(await dataWith({}))
    const editor = await editorPage(app)
    const buttons = editor.locator('#bar .window-controls button')
    const own = process.platform === 'darwin' ? [] : ['Minimize', 'Maximize', 'Close']
    await until(async () => (await buttons.count()) === own.length)
    expect(await buttons.allInnerTexts()).toEqual(own)
    // The bar is the window's top row, its title and empty part dragging the window and its buttons not
    expect(await editor.evaluate(() => {
      const bar = document.getElementById('bar')!
      const region = (node: Element) => getComputedStyle(node).getPropertyValue('-webkit-app-region') || getComputedStyle(node).getPropertyValue('app-region')
      return [bar.getBoundingClientRect().top < 1, region(bar), region(document.getElementById('title')!) !== 'no-drag', [...bar.querySelectorAll('button')].every(node => region(node) === 'no-drag')]
    })).toEqual([true, 'drag', true, true])
    const agent = process.platform === 'darwin' ? 'Windows NT 10.0' : 'Macintosh; Intel Mac OS X'
    await editor.context().addInitScript(agent => Object.defineProperty(navigator, 'userAgent', { get: () => agent }), agent)
    await editor.reload()
    await editor.waitForLoadState()
    const other = process.platform === 'darwin' ? ['Minimize', 'Maximize', 'Close'] : []
    await until(async () => (await editor.locator('#bar').count()) === 1 && (await buttons.count()) === other.length)
    expect(await editor.evaluate(() => document.documentElement.classList.contains('system-buttons'))).toBe(process.platform !== 'darwin')
  })
})
