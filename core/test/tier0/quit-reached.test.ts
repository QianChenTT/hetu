// How far a hung quit is said to have got, from the marks main wrote and hetu's log, and the public line it makes
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { ElectronApplication } from 'playwright'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hungQuit } from './instance.ts'
import { publicMessage } from './public-report.ts'
import { askQuit, quitReached } from './quit-reached.ts'

let data = ''
beforeEach(async () => {
  data = await mkdtemp(path.join(os.tmpdir(), 'hetu-reached-'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(data, { recursive: true, force: true, maxRetries: 5 })
})

const log = async (...events: string[]) => {
  await mkdir(path.join(data, 'events'), { recursive: true })
  await writeFile(path.join(data, 'events', 'events-1.jsonl'), events.map(event => `${JSON.stringify({ event })}\n`).join(''))
}

// Main as the marks meet it: its app, whose quit raises before-quit, and its process's exit, kept off the test's own
function fakeMain(does: { quit?: () => void } = {}) {
  const ends: (() => void)[] = []
  const once = process.once.bind(process)
  vi.spyOn(process, 'once').mockImplementation(((name: string, run: () => void) => (name === 'exit' ? (ends.push(run), process) : once(name as 'exit', run))) as typeof process.once)
  const exits: number[] = []
  const app = Object.assign(new EventEmitter(), {
    quit: does.quit ?? (() => void app.emit('before-quit')),
    exit: (code: number) => void exits.push(code),
  })
  const evaluate = async (run: (main: unknown, arg: unknown) => unknown, arg: unknown) => run({ app }, arg)
  return { app, exits, end: () => ends.forEach(run => run()), driven: { evaluate } as unknown as ElectronApplication }
}
// The public line a quit hung now would leave
const line = async () => publicMessage(String(hungQuit(await quitReached(data), 'plugin.stopped, words of a plugin')))
const said = 'the quit took over 20 s and the app was killed: '
const after = ', \\d+ ms after it was asked$'

describe('a hung quit\'s public line', () => {
  it('says main never took the quit', async () => {
    expect(await line()).toBe(`${said}main never took the quit`)
  })

  it('names each step as the quit reaches it, from this run\'s log alone', async () => {
    // The run before stopped all it had
    const boot = ['boot.check', 'core.stopping', 'module.state', 'boot.check', 'module.state', 'core.ready']
    await log(...boot)
    const main = fakeMain()
    const begun = new Promise<void>(resolve => main.app.once('before-quit', resolve))
    await askQuit(main.driven, data)
    expect(await line()).toBe(`${said}main took the quit and never began it`)
    await begun
    await vi.waitFor(async () => expect(await line()).toMatch(new RegExp(`^${said}hetu began to quit and logged no stop${after}`)))
    await log(...boot, 'core.stopping', 'plugin.stopped')
    expect(await line()).toBe(`${said}hetu was stopping its plugins`)
    await log(...boot, 'core.stopping', 'plugin.stopped', 'module.state')
    expect(await line()).toBe(`${said}hetu had stopped its plugins and was not done`)
    main.app.exit(3)
    expect(main.exits).toEqual([3])
    expect(await line()).toMatch(new RegExp(`^${said}hetu was done and its process did not end${after}`))
    main.end()
    expect(await line()).toMatch(new RegExp(`^${said}its process said it ends and stayed${after}`))
  })

  it('keeps no word but the steps', () => {
    for (const reached of ['words of a plugin', 'main never took the quit of words', 'hetu was stopping its plugins, words ms after it was asked']) {
      expect(publicMessage(String(hungQuit(reached, 'core.ready'))), reached).toBe('message withheld, it may hold plugin text')
    }
  })
})

describe('asking for the quit', () => {
  it('quits when no mark can be written', async () => {
    const quit = vi.fn()
    const main = fakeMain({ quit })
    await askQuit(main.driven, path.join(data, 'gone'))
    await vi.waitFor(() => expect(quit).toHaveBeenCalledOnce())
    main.app.exit(0)
    expect(main.exits).toEqual([0])
  })
})
