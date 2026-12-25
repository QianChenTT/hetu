import { type ChildProcess, execFile, spawn } from 'node:child_process'
import { readFile, utimes, writeFile } from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import { promisify } from 'node:util'
import type { Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { repo, tick } from '../e2e/helpers.ts'
import { APP_STARTED, DRIVEN_SHORT, SETTLED } from '../waits.ts'
import { benchPage, closeBenchPages, hasPlugins } from './bench-page.ts'

// A look run reads the bench's page for minutes and the bench reloads that page on any change esbuild reports, so a reload
// that nothing asked for loses a rule's readings. Only a change to what the page is made of may reload it: not a second
// server started in the same worktree and not a touch of index.html or hetu.css

// The servers this file starts are on ports found from 5259 up where nothing listens (never 5178 or 5256, which
// editor.look.ts and bench-start.look.ts use), and a server counts as up only when its own process says so, so a server of
// another worktree on any port is never the one the tests talk to
const FROM = 5259
const servers: ChildProcess[] = []

const free = (port: number) => new Promise<boolean>(resolve => {
  const probe = net.createServer()
  probe.once('error', () => resolve(false))
  probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)))
})
async function freePort(): Promise<number> {
  for (let port = FROM; port < FROM + 200; port++) {
    if (servers.some(server => server.spawnargs.at(-1) === String(port))) continue
    if (await free(port)) return port
  }
  throw new Error(`no free port from ${FROM}`)
}

// Starts a bench server of this worktree and resolves with its port once it has said it is serving there
const start = (): Promise<number> => freePort().then(port => new Promise<number>((resolve, reject) => {
  const server = spawn(process.execPath, ['bench/editor/serve.ts', String(port)], { cwd: repo, stdio: ['ignore', 'pipe', 'ignore'] })
  servers.push(server)
  const timer = setTimeout(() => reject(new Error(`the bench did not say it was serving on ${port}`)), APP_STARTED)
  let said = ''
  server.stdout!.on('data', (chunk: Buffer) => {
    said += chunk.toString()
    if (said.includes(`:${port}/`)) {
      clearTimeout(timer)
      resolve(port)
    }
  })
  server.once('exit', code => {
    clearTimeout(timer)
    reject(new Error(`the bench on ${port} exited with ${code}`))
  })
}))

let first = 0
beforeAll(async () => { if (hasPlugins) first = await start() })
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

describe.skipIf(!hasPlugins)('the editor bench does not reload its page for what changes nothing the page is made of', () => {
  it('keeps the page when a second bench server starts in the same worktree', async () => {
    const page = await marked()
    await start()
    await tick(SETTLE)
    expect(await kept(page)).toBe(true)
    // Stopped, so it does not copy the sheet again beside the control below
    servers.at(-1)!.kill()
  })

  it.for(['core/frontend/editor/index.html', 'core/sdk/hetu.css'])('keeps the page when %s is touched and not changed', async (file) => {
    const page = await marked()
    const now = new Date()
    await utimes(path.join(repo, file), now, now)
    await tick(SETTLE)
    expect(await kept(page)).toBe(true)
  })

  // The control for the tests above: that they would see a reload at all. A real change to the sheet, put back byte for byte after
  it('reloads the page when what it is made of really changes', async () => {
    const sheet = path.join(repo, 'core/sdk/hetu.css')
    const original = await readFile(sheet)
    const page = await marked()
    try {
      await writeFile(sheet, Buffer.concat([original, Buffer.from('\n/* a real change */\n')]))
      await expect.poll(() => kept(page).catch(() => false), { timeout: SETTLED, interval: 250 }).toBe(false)
    } finally {
      await writeFile(sheet, original)
    }
    expect((await readFile(sheet)).equals(original)).toBe(true)
    expect((await promisify(execFile)('git', ['status', '--porcelain', '--', 'core/sdk/hetu.css'], { cwd: repo })).stdout).toBe('')
  })
})
