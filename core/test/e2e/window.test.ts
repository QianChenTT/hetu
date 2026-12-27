import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { ElectronApplication, Page } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import { StateStore } from '../../backend/boot/state.ts'
import { cleanup, dataWith, editorPage, exited, launch, logged, openByHand, pageAt, repo, setUp, temp, until, writeOpener, noteTab as tab, pickTab } from './helpers.ts'
import { ask, openTrusted } from '../drive.ts'
import { cdp } from './marking.ts'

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
    const showing = (page: Page, expected: string[]) => until(async () => JSON.stringify(await lines(page)) === JSON.stringify(expected), `the lines to be ${JSON.stringify(expected)}`)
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
      await showing(page, ['Plugin not running: "quiet"', unsigned])
      expect(await hide(page).evaluate(node => node === document.activeElement)).toBe(true)
      await page.keyboard.press('Enter')
      expect(await lines(page)).toEqual(['Plugin not running: "quiet"'])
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
    await pickTab(editor, 'Plans/One.md')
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

// A pick of the Edit menu's item over the editor window, run from main
const pick = (app: ElectronApplication, label: 'Undo' | 'Redo' | 'Select All') => app.evaluate(({ BrowserWindow, Menu }, label) => {
  const window = BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === 'hetu://editor/')!
  const edit = Menu.getApplicationMenu()!.items.find(item => item.label === 'Edit')!
  edit.submenu!.items.find(item => item.label === label)!.click(undefined, window, window.webContents)
}, label)

describe.skipIf(process.platform !== 'darwin')('the Edit menu\'s Undo and Redo on macOS', () => {
  it('reach the note\'s own history with nothing typed since it opened', async () => {
    const { app, editor } = await noted()
    await openByHand(editor, 'Plans/One.md')
    await note(editor).click()
    const opened = await note(editor).innerText()
    await editor.keyboard.press('Meta+a')
    await editor.keyboard.press('Backspace')
    const cut = await note(editor).innerText()
    expect(cut).not.toBe(opened)
    await pick(app, 'Undo')
    await until(async () => (await note(editor).innerText()) === opened, 'the note as it opened')
    await pick(app, 'Redo')
    await until(async () => (await note(editor).innerText()) === cut, 'the note cut again')
  })

  it('reach a text box\'s own history outside a note, leaving the note as it is', async () => {
    const { app, editor } = await noted()
    await openByHand(editor, 'Plans/One.md')
    await note(editor).click()
    await editor.keyboard.type('kept')
    const typed = await note(editor).innerText()
    await editor.evaluate(() => {
      const box = document.body.appendChild(document.createElement('input'))
      box.setAttribute('aria-label', 'A box')
      box.focus()
    })
    await editor.keyboard.type('x')
    const box = editor.getByRole('textbox', { name: 'A box' })
    expect(await box.inputValue()).toBe('x')
    await pick(app, 'Undo')
    await until(async () => (await box.inputValue()) === '', 'the box empty')
    await pick(app, 'Redo')
    await until(async () => (await box.inputValue()) === 'x', 'the box typed again')
    expect(await note(editor).innerText()).toBe(typed)
  })
})

describe.skipIf(process.platform !== 'darwin')('the Edit menu\'s Select All on macOS', () => {
  it('takes a text box\'s own text with focus there and leaves the note as it is', async () => {
    const { app, editor } = await noted()
    await openByHand(editor, 'Plans/One.md')
    await note(editor).click()
    await editor.evaluate(() => {
      const box = document.body.appendChild(document.createElement('input'))
      box.setAttribute('aria-label', 'A box')
      box.value = 'in the box'
      box.focus()
    })
    const box = editor.getByRole('textbox', { name: 'A box' })
    await pick(app, 'Select All')
    await until(() => box.evaluate(element => (element as HTMLInputElement).selectionStart === 0 && (element as HTMLInputElement).selectionEnd === 10), 'the box selected')
    await editor.keyboard.type('z')
    expect(await box.inputValue()).toBe('z')
    await note(editor).focus()
    await editor.keyboard.type('q')
    expect(await note(editor).innerText()).toBe('textq')
  })

  // By way of the menu, main and back, a letter typed meanwhile would be added. Sent raw, as a driven press selects by itself
  it('leaves Cmd+A in a text box to the page, so a letter typed right after it goes in place of the text', async () => {
    const { app, editor } = await noted()
    await editor.evaluate(() => {
      const box = document.body.appendChild(document.createElement('input'))
      box.setAttribute('aria-label', 'A box')
      box.value = 'in the box'
      box.focus()
    })
    await cdp(app, 'Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 4 })
    await cdp(app, 'Input.dispatchKeyEvent', { type: 'keyDown', key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, text: 'z' })
    expect(await editor.getByRole('textbox', { name: 'A box' }).inputValue()).toBe('z')
  })

  it('is told by main alone: a frame\'s word for it selects nothing', async () => {
    const { editor } = await noted()
    await openByHand(editor, 'Plans/One.md')
    await note(editor).click()
    await editor.evaluate(() => {
      window.addEventListener('message', event => void (event.source !== window && document.body.setAttribute('data-heard', '')))
      document.body.appendChild(document.createElement('iframe'))
    })
    await until(() => editor.frames().some(frame => frame.url() === 'about:blank'), 'the frame')
    await editor.frames().find(frame => frame.url() === 'about:blank')!.evaluate(() => window.parent.postMessage({ hetu: 'edit', edit: 'selectAll' }, '*'))
    // Heard by every listener of the page before this one, which was added last
    await until(async () => await editor.locator('body[data-heard]').count() === 1, 'the word heard')
    await note(editor).focus()
    await editor.keyboard.type('q')
    expect(await note(editor).innerText()).toBe('textq')
  })
})

// Chromium keeps one undo list for the whole page, so an Undo takes back what was typed last anywhere, a note or another
// box, even with typing left to undo where focus is, and moves focus there. The two ways a human undoes: the key,
// and on macOS the Edit menu, which the driven key doesn't pass
describe('Undo and Redo with nothing to undo where focus is', () => {
  type Press = (app: ElectronApplication, editor: Page, which: 'Undo' | 'Redo') => Promise<void>
  const ways: [string, Press][] = [
    ['the key', (_app, editor, which) => editor.keyboard.press(which === 'Undo' ? 'ControlOrMeta+z' : 'ControlOrMeta+Shift+z')],
    ...(process.platform === 'darwin' ? [['the Edit menu', (app: ElectronApplication, _editor: Page, which: 'Undo' | 'Redo') => pick(app, which)] as [string, Press]] : []),
  ]
  // What stands on the page beside the note: a box typed in, an empty one and a view that holds focus itself
  const beside = (editor: Page) => editor.evaluate(() => {
    for (const [name, label] of [['input', 'typed'], ['input', 'empty'], ['div', 'view']] as const) {
      const element = document.body.appendChild(document.createElement(name))
      element.setAttribute('aria-label', label)
      element.tabIndex = 0
    }
  })
  const places: [string, string][] = [['an empty text box', '[aria-label="empty"]'], ['a view', '[aria-label="view"]'], ['the title', '#title']]
  const holds = (editor: Page, place: string) => editor.locator(place).evaluate(element => element === document.activeElement)
  const typed = (editor: Page) => editor.locator('[aria-label="typed"]').inputValue()

  it.each(ways.flatMap(([way, press]) => places.map(([where, place]) => [way, where, press, place] as const)))('by %s in %s leaves the note, another box and focus as they are', async (_way, _where, press, place) => {
    const { app, editor } = await noted()
    await openByHand(editor, 'Plans/One.md')
    await beside(editor)
    await editor.locator('[aria-label="typed"]').focus()
    await editor.keyboard.type('box')
    await note(editor).click()
    await editor.keyboard.type('kept')
    const text = await note(editor).innerText()
    await editor.locator(place).focus()
    // More than once, since the first may only move focus and the next then acts where it went
    for (const which of ['Undo', 'Undo', 'Undo', 'Redo'] as const) {
      await press(app, editor, which)
      // Nothing says that nothing came of it, and the pick goes by way of main, so a moment for it to land
      await sleep(300)
      expect([await note(editor).innerText(), await typed(editor), await holds(editor, place)]).toEqual([text, 'box', true])
    }
    // The note's own Undo still knows what was typed in it
    await note(editor).focus()
    await press(app, editor, 'Undo')
    await until(async () => !(await note(editor).innerText()).includes('kept'), 'the note without what was typed')
    expect(await typed(editor)).toBe('box')
  })
})

// The page's word to main for the window's own Undo, Redo or Select All, which it says for the Edit menu with focus in no note
it('the window\'s own Undo, Redo and Select All are asked for by its own page alone', async () => {
  const { app } = await noted()
  const did = await app.evaluate(({ BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === 'hetu://editor/')!.webContents
    const did: string[] = []
    contents.undo = () => did.push('undo')
    contents.redo = () => did.push('redo')
    contents.selectAll = () => did.push('selectAll')
    const frame = { url: 'hetu://editor/', parent: contents.mainFrame, detached: false, isDestroyed: () => false }
    for (const senderFrame of [null, frame]) contents.ipc.emit('hetu:own-edit', { senderFrame }, 'undo')
    did.push('own page')
    for (const told of ['undo', 'redo', 'selectAll', 'cut', null]) contents.ipc.emit('hetu:own-edit', { senderFrame: contents.mainFrame }, told)
    return did
  })
  expect(did).toEqual(['own page', 'undo', 'redo', 'selectAll'])
})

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
    await pickTab(editor, 'Plans/One.md')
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
    const reads = (word: string) => until(async () => (await size.innerText()) === word, `the size button to read ${word}`)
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

describe('Close at the window\'s corner', () => {
  // The bar's (the strip's) right edge is the window's, so a press flung into the top right corner lands on Close as on Windows' own.
  // A bar that wraps has Close on a lower row, where the press is at the same right edge on Close's own top
  const reaches = (page: Page, strip: string) => page.evaluate(strip => {
    const bar = document.querySelector(strip)!.getBoundingClientRect()
    const close = document.querySelector('[data-hetu="window-close"]')!.getBoundingClientRect()
    const x = Math.min(document.documentElement.clientWidth, bar.right) - 1
    const hit = document.elementFromPoint(x, Math.max(1, close.top + 1))
    return { edge: Math.abs(close.right - bar.right) < 0.5, hit: hit?.closest('[data-hetu="window-close"]') != null }
  }, strip)
  // What the corner pixel hits where Close is on a lower row: the bar or strip's drag region, never a button, an input or a link
  const corner = (page: Page, strip: string) => page.evaluate(strip => {
    const hit = document.elementFromPoint(Math.min(document.documentElement.clientWidth, document.querySelector(strip)!.getBoundingClientRect().right) - 1, 1)
    return { control: hit?.closest('button, input, a, [data-hetu]') != null, region: hit == null ? null : getComputedStyle(hit).getPropertyValue('-webkit-app-region') }
  }, strip)
  const closeAt = (page: Page) => until(async () => (await page.locator('[data-hetu="window-close"]').count()) === 1)
  const good = { edge: true, hit: true }

  it('gives an empty window bar no margin, so the words keep the strip\'s end padding where the system draws the buttons', async () => {
    const app = await launch(await dataWith({}))
    const editor = await editorPage(app)
    await openTrusted(editor)
    const page = await pageAt(app, 'hetu://trusted/')
    expect(await page.evaluate(() => {
      const empty = document.createElement('div')
      empty.id = 'window-bar'
      document.querySelector('header.swap')!.append(empty)
      const margin = getComputedStyle(empty).marginRight
      empty.remove()
      return margin
    })).toBe('0px')
    if (process.platform !== 'darwin') await closeAt(page)
    if (process.platform !== 'darwin') expect(await page.evaluate(() => getComputedStyle(document.querySelector('#window-bar')!).marginRight)).not.toBe('0px')
  })

  it.skipIf(process.platform === 'darwin')('has the editor bar\'s Close at the bar\'s right edge and under the pixel in the top right corner, at a normal width and 420 wide', async () => {
    const app = await launch(await dataWith({}))
    const editor = await editorPage(app)
    await closeAt(editor)
    expect(await reaches(editor, '#bar')).toEqual(good)
    // At a normal width Close stands on the bar's first row, so the corner itself is Close
    expect(await editor.evaluate(() => document.elementFromPoint(document.documentElement.clientWidth - 1, 1)?.closest('[data-hetu="window-close"]') != null)).toBe(true)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === 'hetu://editor/')!.setContentSize(420, 600))
    await until(() => editor.evaluate(() => window.innerWidth < 500))
    expect(await reaches(editor, '#bar')).toEqual(good)
    // Close is on a lower row there, so the corner is the bar's drag region and no other control
    expect(await editor.evaluate(() => document.querySelector('[data-hetu="window-close"]')!.getBoundingClientRect().top > 20)).toBe(true)
    expect(await corner(editor, '#bar')).toEqual({ control: false, region: 'drag' })
  })

  it.skipIf(process.platform === 'darwin').each([[624, 681, 13], [277, 420, 18]])('has the trusted strip\'s Close at the strip\'s right edge and under the pixel at it in a window of %i by %i with text of %i px', async (width, height, size) => {
    const app = await launch(await dataWith({}))
    const editor = await editorPage(app)
    await openTrusted(editor)
    const page = await pageAt(app, 'hetu://trusted/')
    await page.evaluate(px => document.documentElement.style.setProperty('--hetu-font-size', px), `${size}px`)
    await page.setViewportSize({ width, height })
    await closeAt(page)
    expect(await reaches(page, 'header.swap')).toEqual(good)
    // Where the strip holds one row the corner itself is Close
    if (width > 500) expect(await page.evaluate(() => document.elementFromPoint(Math.min(document.documentElement.clientWidth, document.querySelector('header.swap')!.getBoundingClientRect().right) - 1, 1)?.closest('[data-hetu="window-close"]') != null)).toBe(true)
    else expect(await corner(page, 'header.swap')).toEqual({ control: false, region: 'drag' })
  })
})
