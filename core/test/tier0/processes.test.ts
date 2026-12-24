import net from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { LONG_TEST_BODY } from '../waits.ts'
import { listenerOn, parentOf } from './processes.ts'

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
