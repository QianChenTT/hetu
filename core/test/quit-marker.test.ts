// A quit whose marker delete never ends, over a real plugins manager and the markers on disk: it goes on after the step's
// deadline and the next start is the one a finished delete gives or a stricter one
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Failure } from '../backend/runtime/header.ts'
import { Ending, QUIT_DEADLINES, quitInOrder } from '../backend/runtime/quit.ts'
import { harness, tempBase, until, type Harness } from './plugins-manager-fakes.ts'
import { LONG_TEST_BODY } from './waits.ts'

// While on, the delete of a marker never settles, as on a disk that stopped answering. While held, the write of the
// restart marker waits
const disk = vi.hoisted(() => ({ hangs: false, held: null as Promise<void> | null }))
vi.mock('node:fs/promises', async original => {
  const real = await original<typeof import('node:fs/promises')>()
  const marker = (file: unknown) => /[\\/](failed-once|starting[\\/][^\\/]+)$/.test(String(file))
  return {
    ...real,
    rm: (...args: Parameters<typeof real.rm>) => (disk.hangs && marker(args[0]) ? new Promise<void>(() => {}) : real.rm(...args)),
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
}, { ...QUIT_DEADLINES, leave })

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
