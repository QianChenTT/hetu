// A quit whose deletes never end, over a real plugins manager and its files on disk: it goes on after each step's
// deadline, the next start is the one a finished delete gives or a stricter one and it sweeps what the quit left. A log
// failure nobody saw because hetu was quitting is there for the next start
import { existsSync } from 'node:fs'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Failure } from '../backend/runtime/header.ts'
import { InstallStagings } from '../backend/plugins-manager/stagings.ts'
import { afterFailure, Ending, QUIT_DEADLINES, quitInOrder } from '../backend/runtime/quit.ts'
import { filesFor, harness, tempBase, until, workerManifest, writeFolder, type Harness } from './plugins-manager-fakes.ts'
import { LONG_TEST_BODY } from './waits.ts'

// While on, the delete of a marker or of the install leftovers never settles, as on a disk that stopped answering. While
// held, the write of the restart marker waits. While clearing, its delete waits before it takes anything
const disk = vi.hoisted(() => ({ hangs: false, held: null as Promise<void> | null, clearing: null as Promise<void> | null, asked: 0 }))
vi.mock('node:fs/promises', async original => {
  const real = await original<typeof import('node:fs/promises')>()
  const marker = (file: unknown) => /[\\/](failed-once|starting[\\/][^\\/]+)$/.test(String(file))
  const deleted = (file: unknown) => marker(file) || /[\\/]staging[\\/]installs$/.test(String(file))
  return {
    ...real,
    rm: async (...args: Parameters<typeof real.rm>) => {
      if (disk.hangs && deleted(args[0])) return new Promise<void>(() => {})
      if (marker(args[0])) {
        disk.asked++
        await disk.clearing
      }
      return real.rm(...args)
    },
    rename: async (...args: Parameters<typeof real.rename>) => {
      if (marker(args[1])) await disk.held
      return real.rename(...args)
    },
  }
})
afterEach(() => {
  disk.hangs = false
  disk.held = null
  disk.clearing = null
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

// D-926: nobody sees a log failure while hetu quits, so the quit leaves the restart marker and a second failure stops
// hetu and says so
describe('a log failure nobody saw because hetu was quitting (EP-13.157)', () => {
  const FIRST = 'starts, a log failure then: relaunch'
  const REMEMBERED = 'starts, a log failure then: stopped'
  const fail = (made: Harness) => made.pluginsManager.controlFailed('log', 'log-failing')

  // A run with main's own handling of a failure over the real plugins manager, quitting once told to
  async function running(options: { before?: boolean, box?: boolean, editor?: boolean } = {}) {
    const base = await tempBase()
    const ending = new Ending()
    const did: string[] = []
    const timers: (() => void)[] = []
    const state = { quitting: false }
    const made = await harness({
      base,
      ...(options.box === true ? { switches: { off: ['security-view'] } } : {}),
      before: async ({ dataDir }) => {
        if (options.before !== true) return
        await mkdir(dataDir, { recursive: true })
        await writeFile(path.join(dataDir, RESTART), 'log')
      },
      pluginsManager: {
        onFailure: failure => {
          did.push(failure.action)
          afterFailure(failure, {
            quitting: () => state.quitting, announce: () => {}, quit: (code, again) => { did.push(`quit ${code} ${again}`) }, ending,
            showTrusted: () => { did.push('trusted') }, showBox: () => {
              did.push('box')
              return 'quit'
            },
            closeEditors: () => {}, holdCloses: () => {}, anyEditorOpen: () => options.editor === true, packaged: true, env: {},
            later: run => { timers.push(run) },
          })
        },
      },
    })
    await made.pluginsManager.start()
    return { base, ending, did, timers, state, made }
  }

  const runs = [['a run with no marker', false], ['a run that already restarted once', true]] as const

  it.each(runs)('is remembered from the drafts\' grace of a quit in %s, which starts nothing again', async (_name, before) => {
    const { base, ending, did, state, made } = await running({ before })
    state.quitting = true
    expect(fail(made)).toBe(true)
    await until(() => did.length > 0)
    expect(await quit(made, ending, QUIT_DEADLINES.leave)).toEqual([])
    expect(did.filter(step => step.startsWith('quit'))).toEqual([])
    expect(await nextStart(base)).toBe(REMEMBERED)
  }, LONG_TEST_BODY)

  it.each(runs)('is remembered when it comes right before the quit\'s first step in %s', async (_name, before) => {
    const { base, ending, state, made } = await running({ before })
    state.quitting = true
    fail(made)
    expect(await quit(made, ending, QUIT_DEADLINES.leave)).toEqual([])
    expect(await nextStart(base)).toBe(REMEMBERED)
  }, LONG_TEST_BODY)

  it('is remembered when it came before the quit and its marker was still being written', async () => {
    const { base, ending, did, state, made } = await running()
    let written = () => {}
    disk.held = new Promise(resolve => { written = resolve })
    fail(made)
    state.quitting = true
    const quitting = quit(made, ending, QUIT_DEADLINES.leave)
    written()
    expect(await quitting).toEqual([])
    expect(did).toEqual(['relaunch'])
    expect(await nextStart(base)).toBe(REMEMBERED)
  }, LONG_TEST_BODY)

  it.each(runs)('is remembered when it comes while the quit clears the marker in %s', async (_name, before) => {
    const { base, ending, state, made } = await running({ before })
    const { asked } = disk
    let cleared = () => {}
    disk.clearing = new Promise(resolve => { cleared = resolve })
    state.quitting = true
    const quitting = quit(made, ending, QUIT_DEADLINES.leave)
    await until(() => disk.asked > asked)
    expect(fail(made)).toBe(true)
    // The failure's own marker lands before the delete takes it
    await until(() => existsSync(path.join(made.dataDir, RESTART)))
    cleared()
    expect(await quitting).toEqual([])
    expect(await nextStart(base)).toBe(REMEMBERED)
  }, LONG_TEST_BODY)

  it.each([
    ['while the plugins stop', 'shutdown', false], ['while the plugins stop', 'shutdown', true],
    ['in the last flush', 'flush', false], ['in the last flush', 'flush', true],
  ] as const)('is remembered when it comes %s, after the marker was cleared', async (_name, step, before) => {
    const { base, ending, did, state, made } = await running({ before })
    state.quitting = true
    const { pluginsManager } = made
    let flushes = 0
    const gone: boolean[] = []
    const failing = () => {
      gone.push(!existsSync(path.join(made.dataDir, RESTART)))
      expect(fail(made)).toBe(true)
    }
    let onDisk = false
    const missed = await quitInOrder({
      leave: () => ending.leave(pluginsManager),
      pluginsManager: {
        shutdown: () => {
          const done = pluginsManager.shutdown()
          if (step === 'shutdown') failing()
          return done
        },
        closeStagings: () => pluginsManager.closeStagings(), markerWritten: () => pluginsManager.markerWritten(),
      },
      router: { close: () => {} },
      recording: { flush: async () => { if (++flushes === 2 && step === 'flush') failing() } },
      // The lock goes back last, so the marker is on the disk by then
      release: async () => { onDisk = existsSync(path.join(made.dataDir, RESTART)) },
    })
    expect([gone, missed, onDisk, did]).toEqual([[true], [], true, []])
    // The failing log is asked to record nothing about it
    expect(made.link.events('core.failed')).toEqual([])
    expect(await nextStart(base)).toBe(REMEMBERED)
  }, LONG_TEST_BODY)

  it('is remembered when the quit began before the stopped mode\'s native box opened', async () => {
    const { base, ending, did, timers, state, made } = await running({ before: true, box: true, editor: true })
    fail(made)
    await until(() => timers.length > 0)
    state.quitting = true
    timers[0]!()
    expect(did).toEqual(['stopped', 'quit 1 false'])
    expect(await quit(made, ending, QUIT_DEADLINES.leave)).toEqual([])
    expect(existsSync(path.join(made.dataDir, RESTART))).toBe(true)
    expect(base).not.toBe('')
  }, LONG_TEST_BODY)

  it.each([['the stopped screen', false], ['the native box', true]])('is forgotten by Quit on %s, which somebody saw', async (_name, box) => {
    const { ending, did, made } = await running({ before: true, box })
    fail(made)
    await until(() => did.includes(box ? 'box' : 'trusted'))
    expect(await quit(made, ending, QUIT_DEADLINES.leave)).toEqual([])
    expect(existsSync(path.join(made.dataDir, RESTART))).toBe(false)
  }, LONG_TEST_BODY)

  // Nothing can remember it then. A disk still like that at the next failure stops hetu there and says so
  it('lets the quit end on a disk that refuses the marker, before the marker step and after it', async () => {
    for (const late of [false, true]) {
      const { ending, did, state, made } = await running()
      await mkdir(path.join(made.dataDir, RESTART, 'x'), { recursive: true })
      state.quitting = true
      if (!late) {
        fail(made)
        await until(() => did.length > 0)
      }
      expect(await quit(made, ending, QUIT_DEADLINES.leave)).toEqual([])
      if (late) {
        fail(made)
        await made.pluginsManager.markerWritten()
      }
      expect(did.filter(step => step.startsWith('quit'))).toEqual([])
    }
  }, LONG_TEST_BODY)

  it('holds the quit for a marker that is never written no longer than the flushes may take', async () => {
    const { ending, state, made } = await running()
    state.quitting = true
    const { pluginsManager } = made
    expect(await quitInOrder({
      leave: () => ending.leave(pluginsManager),
      pluginsManager: {
        shutdown: () => {
          disk.held = new Promise(() => {})
          const done = pluginsManager.shutdown()
          fail(made)
          return done
        },
        closeStagings: () => pluginsManager.closeStagings(), markerWritten: () => pluginsManager.markerWritten(),
      },
      router: { close: () => {} }, recording: { flush: async () => {} }, release: async () => {},
    }, { ...QUIT_DEADLINES, flush: 50 })).toEqual(['flush: no answer in 50 ms', 'flush: no answer in 50 ms'])
  }, LONG_TEST_BODY)
})
