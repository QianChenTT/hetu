import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Page } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import { StateStore } from '../../backend/boot/state.ts'
import { cleanup, dataWith, editorPage, launch, logged, repo, setUp, temp, until } from './helpers.ts'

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
