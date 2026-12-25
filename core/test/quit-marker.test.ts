// A quit whose deletes never end, over a real plugins manager and its files on disk: it goes on after each step's
// deadline, the next start is the one a finished delete gives or a stricter one and it sweeps what the quit left
import { existsSync } from 'node:fs'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Failure } from '../backend/runtime/header.ts'
import { InstallStagings } from '../backend/plugins-manager/stagings.ts'
import { Ending, QUIT_DEADLINES, quitInOrder } from '../backend/runtime/quit.ts'
import { filesFor, harness, tempBase, until, workerManifest, writeFolder, type Harness } from './plugins-manager-fakes.ts'
import { LONG_TEST_BODY } from './waits.ts'

// While on, the delete of a marker or of the install leftovers never settles, as on a disk that stopped answering. While
// held, the write of the restart marker waits
const disk = vi.hoisted(() => ({ hangs: false, held: null as Promise<void> | null }))
vi.mock('node:fs/promises', async original => {
  const real = await original<typeof import('node:fs/promises')>()
  const marker = (file: unknown) => /[\\/](failed-once|starting[\\/][^\\/]+)$/.test(String(file))
  const deleted = (file: unknown) => marker(file) || /[\\/]staging[\\/]installs$/.test(String(file))
  return {
    ...real,
    rm: (...args: Parameters<typeof real.rm>) => (disk.hangs && deleted(args[0]) ? new Promise<void>(() => {}) : real.rm(...args)),
    rename: async (...args: Parameters<typeof real.rename>) => {
      if (marker(args[1])) await disk.held
      return real.rename(...args)
    },
  }
})
afterEach(() => {
  disk.hangs = false
  disk.held = null
})

const RESTART = 'failed-once'
const START = path.join('starting', 'gate')

const quit = (made: Harness, ending: Ending, leave: number) => quitInOrder({
  leave: () => ending.leave(made.pluginsManager), pluginsManager: made.pluginsManager,
  router: { close: () => {} }, recording: { flush: async () => {} }, release: async () => {},
}, { ...QUIT_DEADLINES, leave, leftovers: leave })

// The start after a quit: the control it stops hetu for, else what a log failure in that run then does
async function nextStart(base: string): Promise<string> {
  const failures: Failure[] = []
  const next = await harness({ base, pluginsManager: { onFailure: failure => { failures.push(failure) } } })
  await next.pluginsManager.start()
  const stopped = next.pluginsManager.stopped()
  if (stopped !== null) return `stopped for ${stopped.control}`
  next.pluginsManager.controlFailed('log', 'log-failing')
  await until(() => failures.length > 0)
  return `starts, a log failure then: ${failures[0]!.action}`
}

describe('a quit whose marker delete never ends', () => {
  it.each([
    ['no marker', 'Quit', null, 'starts, a log failure then: relaunch', 'starts, a log failure then: relaunch'],
    ['no marker', 'Try again', null, 'starts, a log failure then: relaunch', 'starts, a log failure then: relaunch'],
    ['the restart marker', 'Quit', RESTART, 'starts, a log failure then: relaunch', 'starts, a log failure then: stopped'],
    ['the restart marker', 'Try again', RESTART, 'starts, a log failure then: stopped', 'starts, a log failure then: stopped'],
    ['a start marker', 'Quit', START, 'stopped for gate', 'stopped for gate'],
    ['a start marker', 'Try again', START, 'starts, a log failure then: relaunch', 'stopped for gate'],
  ])('goes on with %s on disk after %s, its next start never less strict than a finished one\'s', async (_name, how, marker, finished, cut) => {
    for (const [hangs, expected, missed] of [[false, finished, []], [true, cut, ['leave: no answer in 50 ms']]] as const) {
      const base = await tempBase()
      const made = await harness({ base, before: async ({ dataDir }) => {
        if (marker === null) return
        await mkdir(path.dirname(path.join(dataDir, marker)), { recursive: true })
        await writeFile(path.join(dataDir, marker), marker === RESTART ? 'log' : '')
      } })
      await made.pluginsManager.start()
      const ending = new Ending()
      if (how === 'Try again') ending.relaunch()
      disk.hangs = hangs
      // Nothing else is missed, so the shutdown after it waits on the same delete no second time
      expect(await quit(made, ending, hangs ? 50 : QUIT_DEADLINES.leave)).toEqual(missed)
      disk.hangs = false
      expect(await nextStart(base)).toBe(expected)
    }
  }, LONG_TEST_BODY)

  // The write is what bounds the restarts, so the deadline on the delete takes nothing from it
  it('still waits in the shutdown for a restart marker being written, past the deadline', async () => {
    let written = () => {}
    disk.held = new Promise(resolve => { written = resolve })
    const made = await harness({ pluginsManager: { onFailure: () => {} } })
    await made.pluginsManager.start()
    made.pluginsManager.controlFailed('log', 'log-failing')
    const ending = new Ending()
    // Restart hetu, which keeps the marker
    ending.relaunch()
    let ended = false
    const quitting = quit(made, ending, 50).then(missed => {
      ended = true
      return missed
    })
    // Past the 50 ms given to the delete, so the shutdown alone is what still waits. A slow machine only makes it longer
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(ended).toBe(false)
    written()
    expect(await quitting).toEqual([])
    expect(existsSync(path.join(made.dataDir, RESTART))).toBe(true)
  }, LONG_TEST_BODY)
})

describe('a quit whose delete of the install leftovers never ends', () => {
  it('gives up on it at its own deadline and the next start sweeps what stayed', async () => {
    const base = await tempBase()
    const dataDir = path.join(base, 'data')
    const installs = path.join(dataDir, 'staging', 'installs')
    const picked = path.join(base, 'picked')
    await writeFolder(picked, filesFor(workerManifest('search')))
    const stagings = new InstallStagings({ dataDir })
    const made = await harness({ base, pluginsManager: { stagings } })
    await made.pluginsManager.start()
    const staged = await stagings.stagePicked('folder', picked)
    if (!('handle' in staged)) throw new Error(`refused ${staged.problem}`)
    disk.hangs = true
    // Not the shutdown, whose deadline is 30 s
    expect(await quit(made, new Ending(), 50)).toEqual(['leave: no answer in 50 ms', 'leftovers: no answer in 50 ms'])
    disk.hangs = false
    expect(await readdir(installs)).toEqual([staged.handle])
    // Its first staging waits for the sweep, so what is left after it is only its own
    const next = await new InstallStagings({ dataDir }).stagePicked('folder', picked)
    expect(await readdir(installs)).toEqual(['handle' in next ? next.handle : next.problem])
  }, LONG_TEST_BODY)
})
