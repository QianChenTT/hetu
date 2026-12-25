import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication, Page } from 'playwright'
import { quietPlacement } from '../../backend/runtime/windows.ts'
import { launch, repo, temp, until } from '../e2e/helpers.ts'

// One px of the page is one of the window, whatever the screen's own scale
export const UNSCALED = ['--force-device-scale-factor=1']
export const LOOK = 'http://look.test/'

export type QuietSize = { width: number, height: number, useContentSize?: boolean }

// A window of Electron's Chromium with nothing of hetu's in it, opened the way hetu's own windows open in a quiet run
// (quietPlacement in backend/runtime/windows.ts, as HETU_QUIET_WINDOWS=hidden sets it): past every display but on macOS,
// which keeps it on one, at zero opacity, unable to take focus off Linux, deaf to the mouse (launch's quiet call sets
// that) and shown without taking focus once drawn. A window made with show: false draws 2 frames a second on a heavy page
// where a shown one draws 230, and every click then waits for the page to stand still. backgroundThrottling: false keeps
// a bench page's timers running where it is unseen
export async function quietWindow(size: QuietSize, options: { backgroundThrottling?: boolean } = {}): Promise<{ app: ElectronApplication, page: Page }> {
  const folder = await temp()
  const { at, hide } = quietPlacement({ packaged: false, env: { HETU_QUIET_WINDOWS: 'hidden' }, displays: [], cursorDisplay: 0 })
  const window = JSON.stringify({
    show: false, ...size, ...at, ...hide,
    webPreferences: { sandbox: true, ...options },
  })
  await writeFile(path.join(folder, 'package.json'), JSON.stringify({ name: 'blank', main: 'main.cjs' }))
  await writeFile(path.join(folder, 'main.cjs'), `const { app, BrowserWindow } = require('electron')
app.whenReady().then(() => {
  const window = new BrowserWindow(${window})
  window.once('ready-to-show', () => window.showInactive())
  window.loadURL('about:blank')
})`)
  const app = await launch(await temp(), {}, UNSCALED, { app: folder })
  const page = await app.firstWindow()
  // The window is shown on ready-to-show, which can come after firstWindow does. Waiting for the window to be shown, not for a time
  await until(() => app.evaluate(({ BrowserWindow }) => {
    const windows = BrowserWindow.getAllWindows()
    return windows.length > 0 && windows.every(found => found.isVisible())
  }))
  return { app, page }
}

// LOOK answers from docs, its page with html
export async function blankPage(html: () => string): Promise<Page> {
  const { page } = await quietWindow({ width: 800, height: 600 })
  await page.route(`${LOOK}**`, route => {
    const { pathname } = new URL(route.request().url())
    return route.fulfill(pathname === '/' ? { contentType: 'text/html; charset=utf-8', body: html() } : { path: path.join(repo, 'docs', pathname) })
  })
  return page
}
