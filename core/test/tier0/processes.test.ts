import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { until } from '../until.ts'
import { CORE_ANSWER, LONG_TEST_BODY } from '../waits.ts'
import { killTree, listenerOn, parentOf } from './processes.ts'

let server: net.Server | null = null
afterEach(() => new Promise<void>(resolve => {
  if (server === null) return resolve()
  server.close(() => resolve())
  server = null
}))
async function listening(): Promise<number> {
  const opened = net.createServer()
  server = opened
  await new Promise<void>(resolve => opened.listen(0, '127.0.0.1', resolve))
  return (opened.address() as net.AddressInfo).port
}

// Whether this process went on with other work while the ask ran. An ask that holds it answers before any does
async function wentOn(ask: () => unknown): Promise<boolean> {
  let went = false
  setImmediate(() => { went = true })
  await ask()
  return went
}

describe('the processes read from the OS', () => {
  it('names the process listening on a port and the one that started it', async () => {
    expect(await listenerOn(await listening())).toBe(process.pid)
    expect(await parentOf(process.pid)).toBe(process.ppid)
  }, LONG_TEST_BODY)

  // Playwright runs in the test's process and pauses each page and worker the app opens until it answers, so an ask that
  // held the process kept a plugin's worker from starting until its start timed out
  it('leaves the process free while the OS answers', async () => {
    const port = await listening()
    expect(await wentOn(() => listenerOn(port))).toBe(true)
    expect(await wentOn(() => parentOf(process.pid))).toBe(true)
  }, LONG_TEST_BODY)
})

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe('ending an app Playwright launched', () => {
  // Started as Playwright 1.65 starts Electron: through cmd.exe on Windows, at the top of its own group elsewhere. The
  // app here starts a process of its own, as hetu starts its helpers
  it('ends the app and what it started, not the child alone', async () => {
    const windows = process.platform === 'win32'
    const folder = await mkdtemp(path.join(os.tmpdir(), 'hetu-tree-'))
    const script = path.join(folder, 'app.mjs')
    await writeFile(script, `import { spawn } from 'node:child_process'
const helper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
console.log(process.pid + ' ' + helper.pid)
setInterval(() => {}, 1000)
`)
    const child = windows
      ? spawn([process.execPath, script].map(part => `"${part}"`).join(' '), [], { shell: true, windowsHide: true })
      : spawn(process.execPath, [script], { detached: true })
    try {
      let said = ''
      child.stdout.on('data', chunk => { said += String(chunk) })
      await until(() => /^\d+ \d+\s/.test(said), LONG_TEST_BODY / 2)
      const pids = said.trim().split(' ').map(Number)
      expect(pids.map(alive)).toEqual([true, true])
      expect(pids.includes(child.pid!)).toBe(!windows)
      await killTree(child)
      await until(() => !pids.some(alive), CORE_ANSWER)
    } finally {
      await killTree(child)
      await rm(folder, { recursive: true, force: true, maxRetries: 5 })
    }
  }, LONG_TEST_BODY)
})
