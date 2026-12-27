// An app that never ends, as tier 0 meets it, with Playwright's launch faked: a node process stands for hetu, so no
// Electron starts and no lock of the machine is taken. The platform is set, so each one's own command shows on any machine
import { type ChildProcess, spawn } from 'node:child_process'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron } from 'playwright'
import type { TestContext } from 'vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeZip } from '../zip-maker.ts'
import { start, type RunFacts } from './instance.ts'
import { killTree } from './processes.ts'

const real = process.platform
const seen = vi.hoisted(() => ({ commands: [] as string[], end: () => {} }))
vi.mock('node:child_process', async original => {
  const execFile = (file: string, args: string[], _options: unknown, done: (err: null, out: string) => void) => {
    seen.commands.push([file, ...args].join(' '))
    seen.end()
    done(null, '')
  }
  return { ...await original<typeof import('node:child_process')>(), execFile }
})
vi.mock('playwright', () => ({ _electron: { launch: vi.fn() } }))
vi.mock('./lock.ts', () => ({ takeLock: async () => async () => {} }))
// How long a close may take before the kill, cut short here
vi.mock('../waits.ts', async original => ({ ...await original<typeof import('../waits.ts')>(), SETTLED: 200 }))

let folder = ''
let child: ChildProcess
let hooks: ((context: { task: { result: { state: string } } }) => Promise<void>)[] = []
const never = new Promise<never>(() => {})
const context = { onTestFinished: (hook: typeof hooks[number]) => hooks.push(hook), signal: new AbortController().signal, skip: () => {} } as unknown as TestContext
// The test's cleanup, its body having passed
const cleanup = async () => { for (const hook of hooks) await hook({ task: { result: { state: 'pass' } } }) }

// What main answers a call into it: its windows, nothing at all or an error
let main: 'answers' | 'silent' | 'fails'

beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'hetu-hung-'))
  vi.stubEnv('HETU_TIER0_RUN', folder)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  hooks = []
  seen.commands = []
  main = 'answers'
  child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  seen.end = () => void child.kill('SIGKILL')
  // A kill of a group is written down and ends the stand-in alone
  const kill = process.kill.bind(process)
  vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
    if (pid >= 0) return kill(pid, signal)
    seen.commands.push(`kill ${pid} ${String(signal)}`)
    seen.end()
    return true
  })
  const answer = async () => (main === 'silent' ? never : main === 'fails' ? Promise.reject(new Error('main is stuck')) : ['hetu://editor/'])
  const page = { url: () => 'hetu://editor/', waitForLoadState: async () => {}, on: () => {}, workers: () => [] }
  vi.mocked(electron.launch).mockImplementation(async options => {
    const events = path.join(options!.env!.HETU_DATA_DIR!, 'events')
    await mkdir(events, { recursive: true })
    await writeFile(path.join(events, 'events-1.jsonl'), '{"event":"core.ready"}\n')
    return {
      process: () => child, on: () => {}, windows: () => [page], evaluate: answer, close: () => never,
      context: () => ({ setDefaultTimeout: () => {}, setDefaultNavigationTimeout: () => {}, tracing: { start: async () => {}, stop: async () => (main === 'silent' ? never : undefined) } }),
    } as never
  })
})
afterEach(async () => {
  on(real)
  child.kill('SIGKILL')
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(folder, { recursive: true, force: true, maxRetries: 5 })
})

async function started() {
  const zip = path.join(folder, 'plugins.zip')
  await writeFile(zip, makeZip([{ name: 'some/hetu-plugin.json', data: Buffer.from('{}') }]))
  const facts = { build: { app: 'hetu' }, os: {}, plugins: { zip, sha256: '' } } as unknown as RunFacts
  return start(context, { profile: { name: 'hung', plugins: [] }, facts, free: () => 99, quitHangMs: 200 })
}
const on = (platform: NodeJS.Platform) => Object.defineProperty(process, 'platform', { value: platform })
const ended = () => child.exitCode !== null || child.signalCode !== null
const commandOn = (platform: NodeJS.Platform) => (platform === 'win32' ? `taskkill /pid ${child.pid} /T /F` : `kill -${child.pid} SIGKILL`)
const hung = 'the quit took over 20 s and the app was killed: main left no mark of the quit. The log\'s last records: core.ready'
const left = async () => readdir(path.join(folder, (await readdir(folder)).find(name => name.startsWith('hung-'))!))

describe.each(['win32', 'darwin'] as const)('an app that never ends, on %s', platform => {
  it('is ended with all it started once its quit hung', async () => {
    const instance = await started()
    on(platform)
    await expect(instance.quit()).rejects.toThrow(hung)
    expect(seen.commands).toEqual([commandOn(platform)])
    expect(ended()).toBe(true)
  })

  it('is ended with all it started when it got only halfway up', async () => {
    main = 'fails'
    await expect(started()).rejects.toThrow('main is stuck')
    expect(ended()).toBe(false)
    on(platform)
    await cleanup()
    expect(seen.commands).toEqual([commandOn(platform)])
    await vi.waitFor(() => expect(ended()).toBe(true))
  })

  it('is not killed by its number once it ended', async () => {
    main = 'fails'
    await expect(started()).rejects.toThrow('main is stuck')
    child.kill('SIGKILL')
    await vi.waitFor(() => expect(ended()).toBe(true))
    on(platform)
    await cleanup()
    await killTree(child)
    expect(seen.commands).toEqual([])
  })
})

describe('a quit that hung', () => {
  it('fails the test at its cleanup when its body caught the error, and keeps the folders', async () => {
    const instance = await started()
    await instance.quit().catch(() => {})
    await expect(cleanup()).rejects.toThrow(hung)
    expect(await left()).toEqual(expect.arrayContaining(['data', 'notes', 'record.json']))
    expect(seen.commands).toHaveLength(1)
  })

  it('fails the test when its log cannot be read either', async () => {
    const instance = await started()
    await writeFile(path.join(instance.data, 'events', 'events-2.jsonl'), 'no record\n')
    await instance.quit().catch(() => {})
    await expect(cleanup()).rejects.toThrow('main left no mark of the quit. The log\'s last records: not read')
  })

  it('is ended too when main was stuck before the quit was asked for', async () => {
    const instance = await started()
    main = 'silent'
    await expect(instance.quit()).rejects.toThrow(hung)
    expect(ended()).toBe(true)
  })
})
