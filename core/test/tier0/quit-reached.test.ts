// How far a hung quit is said to have got, from the marks main wrote and hetu's log, and the public line it makes
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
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

// Each record as its event, its stamp in ms and its reason
type Rec = [event: string, at: number, reason?: string]
const log = async (...records: Rec[]) => {
  await mkdir(path.join(data, 'events'), { recursive: true })
  await writeFile(path.join(data, 'events', 'events-1.jsonl'), records.map(([event, at, reason]) => `${JSON.stringify({ event, at: new Date(at).toISOString(), reason })}\n`).join(''))
}
const marks = (text: string) => writeFile(path.join(data, 'quit-marks.txt'), text)

// Main as the marks meet it: its app, whose before-quit the test raises, and its process's exit, kept off the test's own
function fakeMain(does: { quit: () => void }) {
  const ends: (() => void)[] = []
  const once = process.once.bind(process)
  vi.spyOn(process, 'once').mockImplementation(((name: string, run: () => void) => (name === 'exit' ? (ends.push(run), process) : once(name as 'exit', run))) as typeof process.once)
  const exits: number[] = []
  const app = Object.assign(new EventEmitter(), {
    quit: does.quit,
    exit: (code: number) => void exits.push(code),
  })
  const evaluate = async (run: (main: unknown, arg: unknown) => unknown, arg: unknown) => run({ app }, arg)
  return { app, exits, end: () => ends.forEach(run => run()), driven: { evaluate } as unknown as ElectronApplication }
}
// The public line a quit asked for at asked and hung now would leave
const line = async (asked: number, launched = asked) => publicMessage(String(hungQuit(await quitReached(data, launched, asked), 'plugin.stopped, words of a plugin')))
const said = 'the quit took over 20 s and the app was killed: '

describe('a hung quit\'s public line', () => {
  it('names the last step main marked, with its time from the ask', async () => {
    expect(await line(1000)).toBe(`${said}main left no mark of the quit`)
    await marks('1010 asked\n')
    expect(await line(1000)).toBe(`${said}main took the quit and left no mark of beginning it`)
    await marks('1010 asked\n1500 begun\n')
    expect(await line(1000)).toBe(`${said}hetu began to quit and logged no stop, 500 ms after it was asked`)
    await marks('1010 asked\n1500 begun\n1900 done\n')
    expect(await line(1000)).toBe(`${said}hetu was done and its process did not end, 900 ms after it was asked`)
    await marks('1010 asked\n1500 begun\n1900 done\n1950 ending\n')
    expect(await line(1000)).toBe(`${said}its process said it ends and stayed, 950 ms after it was asked`)
  })

  it('reads the stop from this run\'s records alone, a module that failed meanwhile being no end of it', async () => {
    await marks('5010 asked\n5020 begun\n')
    const before: Rec[] = [['core.stopping', 1000], ['module.state', 1100, 'shutdown'], ['core.ready', 3000]]
    await log(...before)
    expect(await line(5000)).toBe(`${said}hetu began to quit and logged no stop, 20 ms after it was asked`)
    await log(...before, ['core.stopping', 5030], ['module.state', 5040, 'state-changed'])
    expect(await line(5000)).toBe(`${said}hetu was stopping its plugins and logged no end of that`)
    await log(...before, ['core.stopping', 5030], ['module.state', 5050, 'shutdown'])
    expect(await line(5000)).toBe(`${said}hetu had stopped its plugins and left no mark of being done`)
    // Asked again after a quit its test began with the keys
    await log(...before, ['core.stopping', 4500], ['module.state', 4600, 'shutdown'])
    expect(await line(5000, 4000)).toBe(`${said}hetu had stopped its plugins and left no mark of being done`)
  })

  it('says what could not be read and claims nothing about main then', async () => {
    await marks('5010 asked\n5020 begun\n')
    await mkdir(path.join(data, 'events', 'events-1.jsonl'), { recursive: true })
    expect(await line(5000)).toBe(`${said}hetu began to quit and its log could not be read`)
    await rm(path.join(data, 'quit-marks.txt'))
    await mkdir(path.join(data, 'quit-marks.txt'))
    expect(await line(5000)).toBe(`${said}how far is not known, its marks could not be read`)
  })

  it('keeps no word but the steps', () => {
    for (const reached of ['words of a plugin', 'main left no mark of the quit of words', 'its process said it ends and stayed, words ms after it was asked']) {
      expect(publicMessage(String(hungQuit(reached, 'core.ready'))), reached).toBe('message withheld, it may hold plugin text')
    }
  })
})

describe('asking for the quit', () => {
  it('marks each step as main reaches it, the quit begun before hetu\'s own listener runs', async () => {
    const quit = vi.fn()
    const main = fakeMain({ quit })
    const asked = Date.now()
    // What stands in the file as hetu's own listener, there first, starts
    const atListener = new Promise<string>(resolve => main.app.once('before-quit', () => resolve(readFileSync(path.join(data, 'quit-marks.txt'), 'utf8'))))
    await askQuit(main.driven, data)
    expect(await quitReached(data, asked, asked)).toBe('main took the quit and left no mark of beginning it')
    await vi.waitFor(() => expect(quit).toHaveBeenCalledOnce())
    main.app.emit('before-quit')
    expect(await atListener).toMatch(/ begun\n$/)
    expect(await quitReached(data, asked, asked)).toMatch(/^hetu began to quit and logged no stop, \d+ ms/)
    main.app.exit(3)
    expect(main.exits).toEqual([3])
    expect(await quitReached(data, asked, asked)).toMatch(/^hetu was done and its process did not end, \d+ ms/)
    main.end()
    expect(await quitReached(data, asked, asked)).toMatch(/^its process said it ends and stayed, \d+ ms/)
  })

  it('takes an earlier quit\'s marks away, so a main that never answers shows none', async () => {
    await marks('10 asked\n20 begun\n30 done\n40 ending\n')
    void askQuit({ evaluate: () => new Promise(() => {}) } as unknown as ElectronApplication, data)
    await vi.waitFor(async () => expect(await quitReached(data, 1000, 1000)).toBe('main left no mark of the quit'))
  })

  it('quits when no mark can be written', async () => {
    const quit = vi.fn()
    const main = fakeMain({ quit })
    await askQuit(main.driven, path.join(data, 'gone'))
    await vi.waitFor(() => expect(quit).toHaveBeenCalledOnce())
    main.app.exit(0)
    expect(main.exits).toEqual([0])
  })
})
