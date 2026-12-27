import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { type Browser, chromium, type Page } from 'playwright'
import { cleanup, repo } from '../e2e/helpers.ts'
import { APP_STARTED } from '../waits.ts'
import { quietWindow } from './page.ts'

// The page a bench look run reads: the quiet window of Electron's Chromium, as the other look runs open (page.ts), or a
// headless Chrome where HETU_LOOK_CHROME names one, for a machine where no window may open
const CHROME = process.env.HETU_LOOK_CHROME

// Whether the plugins repo the bench reads is there and built, as bench/editor/serve.ts finds it: hidden-marks' worker is
// what a build makes that the bench runs. Without it there is no bench
export const builtPlugins = (folder: string) => existsSync(path.join(folder, 'hidden-marks', 'dist', 'worker.js'))
export const hasPlugins = builtPlugins(process.env.HETU_PLUGINS ?? path.join(repo, '..', 'hetu-plugins'))
export const NEEDS_PLUGINS = 'needs hetu-plugins beside this repo (or HETU_PLUGINS) with npm run build run there'
// A suite's title, saying why where it is skipped
export const benchSuite = (title: string) => (hasPlugins ? title : `${title} (skipped: ${NEEDS_PLUGINS})`)

// The first port a look run's servers look at, apart from the one a person serves the bench on (5178)
const FIRST_PORT = 5259
const taken = new Set<number>()
const free = (port: number) => new Promise<boolean>(resolve => {
  const probe = net.createServer()
  probe.once('error', () => resolve(false))
  probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)))
})
async function freePort(): Promise<number> {
  for (let port = FIRST_PORT; port < FIRST_PORT + 200; port++) {
    if (!taken.has(port) && await free(port)) {
      taken.add(port)
      return port
    }
  }
  throw new Error(`no free port from ${FIRST_PORT}`)
}

// Starts a bench server of this worktree on a port where nothing listens, and resolves once that process has said it is
// serving there, so a look run never reads a server it did not start, of this worktree or another. A HETU_BENCH_PAGE left
// in the shell is not passed on, so a run reads the tree's page unless its test names a folder
export async function startBench(env: Record<string, string> = {}): Promise<{ port: number, server: ChildProcess }> {
  const port = await freePort()
  const server = spawn(process.execPath, ['bench/editor/serve.ts', String(port)], { cwd: repo, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, HETU_BENCH_PAGE: undefined, ...env } })
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      server.kill()
      reject(new Error(`the bench did not say it was serving on ${port}`))
    }, APP_STARTED)
    let said = ''
    server.stdout!.on('data', (chunk: Buffer) => {
      said += chunk.toString()
      if (said.includes(`:${port}/`)) {
        clearTimeout(timer)
        resolve()
      }
    })
    server.once('exit', code => {
      clearTimeout(timer)
      reject(new Error(`the bench on ${port} exited with ${code}`))
    })
  })
  return { port, server }
}

// Fails on a call the page or a plugin made that the fake core doesn't model (bench/editor/bridge.ts lists them), since
// what was drawn after its refusal is not what hetu would draw
export async function assertModelled(page: Page, state: string): Promise<void> {
  const calls = await page.evaluate(() => (window as unknown as { benchUnmodelled?: string[] }).benchUnmodelled ?? [])
  if (calls.length > 0) throw new Error(`the editor bench, state ${state}: calls the fake core doesn't model: ${calls.join(', ')}`)
}

// The bench's own link and its note of an unmodelled call are no part of the page
export async function dropBenchParts(page: Page): Promise<void> {
  await page.evaluate(() => {
    for (const element of document.querySelectorAll('body > a[href^="/?state="], #bench-unmodelled')) element.remove()
  })
}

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
