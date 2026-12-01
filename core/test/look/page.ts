import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Page } from 'playwright'
import { launch, repo, temp } from '../e2e/helpers.ts'

// One px of the page is one of the window, whatever the screen's own scale
export const UNSCALED = ['--force-device-scale-factor=1']
export const LOOK = 'http://look.test/'

// A hidden window of Electron's Chromium with nothing of hetu's in it. LOOK answers from docs, its page with html
export async function blankPage(html: () => string): Promise<Page> {
  const folder = await temp()
  await writeFile(path.join(folder, 'package.json'), JSON.stringify({ name: 'blank', main: 'main.cjs' }))
  await writeFile(path.join(folder, 'main.cjs'), `const { app, BrowserWindow } = require('electron')
app.whenReady().then(() => new BrowserWindow({ show: false, webPreferences: { sandbox: true } }).loadURL('about:blank'))`)
  const page = await (await launch(await temp(), {}, UNSCALED, { app: folder })).firstWindow()
  await page.route(`${LOOK}**`, route => {
    const { pathname } = new URL(route.request().url())
    return route.fulfill(pathname === '/' ? { contentType: 'text/html; charset=utf-8', body: html() } : { path: path.join(repo, 'docs', pathname) })
  })
  return page
}
