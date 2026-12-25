import { existsSync } from 'node:fs'
import path from 'node:path'
import { type Browser, chromium, type Page } from 'playwright'
import { cleanup, repo } from '../e2e/helpers.ts'
import { quietWindow } from './page.ts'

// The page a bench look run reads: the quiet window of Electron's Chromium, as the other look runs open (page.ts), or a
// headless Chrome where HETU_LOOK_CHROME names one, for a machine where no window may open
const CHROME = process.env.HETU_LOOK_CHROME

// Whether the plugins repo the bench reads is there, as bench/editor/serve.ts finds it. With none there is no bench
export const hasPlugins = existsSync(process.env.HETU_PLUGINS ?? path.join(repo, '..', 'hetu-plugins'))

let headless: Promise<Browser> | null = null

export async function benchPage(size = { width: 1280, height: 800 }): Promise<Page> {
  // A bench page's timers and frames keep running unseen, which a page that places its parts on a frame needs to settle
  // after a resize as it does on screen
  if (CHROME === undefined) return (await quietWindow({ ...size, useContentSize: true }, { backgroundThrottling: false })).page
  headless ??= chromium.launch({ headless: true, executablePath: CHROME })
  return (await headless).newPage({ viewport: size })
}

export async function closeBenchPages(): Promise<void> {
  await (await headless)?.close()
  headless = null
  await cleanup()
}
