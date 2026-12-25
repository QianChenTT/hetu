import { type ChildProcess, spawn } from 'node:child_process'
import type { Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { repo, tick } from '../e2e/helpers.ts'
import { DRIVEN_SHORT } from '../waits.ts'
import { benchPage, closeBenchPages, hasPlugins } from './bench-page.ts'
import { atRest, still } from './look.ts'

// The editor bench's own end marker (benchDone, bench/editor/frame.ts): a run that waits on it and then on the page's rest
// reads the page after the state's plugins started and drew, however late they did. Its own port, apart from editor.look.ts's

// Apart from the port a person serves the bench on (5178) and the reload run's (from 5259)
const PORT = 5256
const BASE = `http://127.0.0.1:${PORT}/editor.html`
// How long ?start holds the plugins back. Past the 300 ms the first note takes to open and the 500 ms of rest the look wait
// reads for, so a marker that ignored the plugins would end before they drew
const SLOW_START = 2500

let server: ChildProcess | null = null

beforeAll(async () => {
  if (!hasPlugins) return
  server = spawn(process.execPath, ['bench/editor/serve.ts', String(PORT)], { cwd: repo, stdio: 'ignore' })
  const up = () => fetch(BASE).then(answer => answer.ok, () => false)
  // A look for the server every half second, up to a minute
  for (let tries = 0; tries < 120 && !await up(); tries++) await tick(500)
})

afterAll(async () => {
  server?.kill()
  await closeBenchPages()
})

async function opened(): Promise<Page> {
  const page = await benchPage()
  await page.goto(`${BASE}?state=everything&start=${SLOW_START}`)
  await page.waitForFunction(() => (window as unknown as { benchDone?: boolean }).benchDone === true, undefined, { timeout: DRIVEN_SHORT })
  return page
}

describe.skipIf(!hasPlugins)('the editor bench\'s end marker with its plugins slow to start', () => {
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
