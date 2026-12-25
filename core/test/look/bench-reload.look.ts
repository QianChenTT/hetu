import type { ChildProcess } from 'node:child_process'
import { appendFile, copyFile, mkdtemp, utimes } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { repo, tick } from '../e2e/helpers.ts'
import { DRIVEN_SHORT, SETTLED } from '../waits.ts'
import { benchPage, benchSuite, closeBenchPages, hasPlugins, startBench } from './bench-page.ts'

// A look run reads the bench's page for minutes and the bench reloads that page on any change esbuild reports, so a reload
// that nothing asked for loses a rule's readings. Only a change to what the page is made of may reload it: not a second
// server started in the same worktree and not a touch of index.html or hetu.css

// The servers this file starts read a copy of the page's two files, so no test writes or touches a file of the tree
const servers: ChildProcess[] = []
let pageFiles = ''
async function start(): Promise<number> {
  const { port, server } = await startBench({ HETU_BENCH_PAGE: pageFiles })
  servers.push(server)
  return port
}

let first = 0
beforeAll(async () => {
  if (!hasPlugins) return
  pageFiles = await mkdtemp(path.join(os.tmpdir(), 'bench-page-'))
  await copyFile(path.join(repo, 'core/sdk/hetu.css'), path.join(pageFiles, 'hetu.css'))
  await copyFile(path.join(repo, 'core/frontend/editor/index.html'), path.join(pageFiles, 'index.html'))
  first = await start()
})
afterAll(async () => {
  for (const server of servers) server.kill()
  await closeBenchPages()
})

// How long a reload takes to come after what causes it: esbuild's rebuild and the event are well inside it
const SETTLE = 4000

async function marked() {
  const page = await benchPage()
  await page.goto(`http://127.0.0.1:${first}/editor.html?state=fresh`)
  await page.waitForFunction(() => (window as unknown as { benchDone?: boolean }).benchDone === true, undefined, { timeout: DRIVEN_SHORT })
  await page.evaluate(() => Object.assign(window, { notReloaded: true }))
  return page
}
const kept = (page: Page) => page.evaluate(() => (window as unknown as { notReloaded?: boolean }).notReloaded === true)

describe.skipIf(!hasPlugins)(benchSuite('the editor bench does not reload its page for what changes nothing the page is made of'), () => {
  it('keeps the page when a second bench server starts in the same worktree', async () => {
    const page = await marked()
    await start()
    await tick(SETTLE)
    expect(await kept(page)).toBe(true)
    // Stopped, so it does not copy the sheet again beside the control below
    servers.at(-1)!.kill()
  })

  it.for(['index.html', 'hetu.css'])('keeps the page when %s is touched and not changed', async (file) => {
    const page = await marked()
    const now = new Date()
    await utimes(path.join(pageFiles, file), now, now)
    await tick(SETTLE)
    expect(await kept(page)).toBe(true)
  })

  // The control for the tests above: that they would see a reload at all
  it('reloads the page when what it is made of really changes', async () => {
    const page = await marked()
    await appendFile(path.join(pageFiles, 'hetu.css'), '\n/* a real change */\n')
    await expect.poll(() => kept(page).catch(() => false), { timeout: SETTLED, interval: 250 }).toBe(false)
  })
})
