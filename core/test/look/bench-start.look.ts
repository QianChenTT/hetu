import type { ChildProcess } from 'node:child_process'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DRIVEN_SHORT } from '../waits.ts'
import { assertModelled, benchPage, benchSuite, builtPlugins, closeBenchPages, dropBenchParts, hasPlugins, startBench } from './bench-page.ts'
import { atRest, still } from './look.ts'

// The editor bench's own end marker (benchDone, bench/editor/frame.ts): a run that waits on it and then on the page's rest
// reads the page after the state's plugins started and drew, however late they did

// How long ?start holds the plugins back. Past the 300 ms the first note takes to open and the 500 ms of rest the look wait
// reads for, so a marker that ignored the plugins would end before they drew
const SLOW_START = 2500

let server: ChildProcess | null = null
let base = ''

beforeAll(async () => {
  if (!hasPlugins) return
  const bench = await startBench()
  server = bench.server
  base = `http://127.0.0.1:${bench.port}/editor.html`
})

afterAll(async () => {
  server?.kill()
  await closeBenchPages()
})

async function opened(): Promise<Page> {
  const page = await benchPage()
  await page.goto(`${base}?state=everything&start=${SLOW_START}`)
  await page.waitForFunction(() => (window as unknown as { benchDone?: boolean }).benchDone === true, undefined, { timeout: DRIVEN_SHORT })
  return page
}

describe.skipIf(!hasPlugins)(benchSuite('the editor bench\'s end marker with its plugins slow to start'), () => {
  it('is set once the plugins drew their panes', async () => {
    const page = await opened()
    expect(await page.evaluate(() => document.body.textContent?.includes('bench stand-in: file-explorer frame'))).toBe(true)
  })

  it('leaves nothing to move when the page then rests', async () => {
    const page = await opened()
    expect(await atRest(page)).toBe(true)
    expect((await still(page)).failures).toEqual([])
  })
})

describe('what a look run takes for a built plugins repo', () => {
  it('is not a folder with nothing built in it', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'plugins-'))
    expect(builtPlugins(folder)).toBe(false)
    await mkdir(path.join(folder, 'hidden-marks', 'dist'), { recursive: true })
    await writeFile(path.join(folder, 'hidden-marks', 'dist', 'worker.js'), '')
    expect(builtPlugins(folder)).toBe(true)
  })
})

describe('the bench\'s own parts on a page the rules read', () => {
  it('are taken off, and nothing of the page\'s is', async () => {
    const page = await benchPage()
    await page.setContent('<div>the page\'s own, with no id</div><a href="/?state=fresh">bench</a><div id="bench-unmodelled">bench</div>')
    await dropBenchParts(page)
    expect(await page.evaluate(() => document.body.textContent)).toBe('the page\'s own, with no id')
  })
})

describe.skipIf(!hasPlugins)(benchSuite('a look run\'s own bench server'), () => {
  it('is never one that already answers', async () => {
    // On the port after this file's own server, the next one a start looks at
    const next = Number(new URL(base).port) + 1
    const other = http.createServer((_, answer) => answer.end('another server'))
    // Another look run beside this one may answer there already, which is the same to a start
    await new Promise<void>((resolve, reject) => other.once('error', (err: NodeJS.ErrnoException) => err.code === 'EADDRINUSE' ? resolve() : reject(err)).listen(next, '127.0.0.1', resolve))
    try {
      const { port, server } = await startBench()
      server.kill()
      expect(port).not.toBe(next)
    } finally {
      other.close()
    }
  })

  it('fails the run on a call the fake core doesn\'t model, naming it', async () => {
    const page = await opened()
    await assertModelled(page, 'everything')
    await page.evaluate(() => (window as unknown as { hetu: { send(message: unknown): void } }).hetu.send({ v: 1, kind: 'call', id: 999_999, action: 'history.log', args: {} }))
    await page.waitForSelector('#bench-unmodelled', { timeout: DRIVEN_SHORT })
    await expect(assertModelled(page, 'everything')).rejects.toThrow('window: history.log')
  })
})
