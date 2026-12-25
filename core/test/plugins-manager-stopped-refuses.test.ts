import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { StoppedMode } from '../api/actions.ts'
import type { Change } from '../api/changes.ts'
import type { Caller } from '../api/envelope.ts'
import type { Failure } from '../backend/runtime/header.ts'
import { beforeWindowAction } from '../backend/plugins-manager/plugins-manager.ts'
import { allowAll, cleanup, entryFor, filesFor, harness, until, workerManifest } from './plugins-manager-fakes.ts'

// What the core refuses while hetu is stopped, so the stopped page is not the only holder of what it offers (EP-29.5):
// with the log failed only the log's switch-off, with the install list tampered no change, and no relaunch then

afterEach(cleanup)

const trusted: Caller = { kind: 'window', role: 'trusted', n: 1 }
const editor: Caller = { kind: 'window', role: 'editor', n: 1 }
const code = (work: Promise<unknown>) => work.then(() => null, (err: { code?: string }) => err.code ?? String(err))
const skip: Change = { kind: 'skipVerification', on: true }
const recordingOff: Change = { kind: 'plugin.off', plugin: 'recording' }
const plugins = () => ({ folder: { alpha: filesFor(workerManifest('alpha')) }, entries: { alpha: (root: string) => entryFor(root) } })

// Stopped by the log failing a second time, the restart marker holding an earlier failure
async function logFailed() {
  const failures: Failure[] = []
  const made = await harness({
    ...plugins(),
    pluginsManager: { onFailure: failure => { failures.push(failure) } },
    before: async ({ dataDir }) => writeFile(path.join(dataDir, 'failed-once'), 'log'),
  })
  await made.pluginsManager.start()
  const raised = ((await made.pluginsManager.request(skip, editor)) as { held: string }).held
  made.pluginsManager.controlFailed('log', 'log-failing')
  await until(() => failures.length > 0)
  expect(made.pluginsManager.stopped()).toMatchObject({ why: 'failed', control: 'log' })
  return { ...made, raised }
}

// Stopped with the install list not checking out, a mode only the type has so far, so it is entered as the manager would
async function listTampered() {
  const made = await harness(plugins())
  await made.pluginsManager.start()
  const mode: StoppedMode = { control: 'install', why: 'tampered', reason: 'tampered', again: false }
  await (made.pluginsManager as unknown as { enterStopped(mode: StoppedMode): Promise<void> }).enterStopped(mode)
  return made
}

describe('a change asked for while the log has failed', () => {
  it('is refused not-granted for every change but the log\'s switch-off, a narrowing one too', async () => {
    const { pluginsManager } = await logFailed()
    const refused: Change[] = [
      skip, { kind: 'plugin.off', plugin: 'gate' }, { kind: 'plugin.on', plugin: 'recording' }, { kind: 'confirmOff', on: true },
      { kind: 'devMode', plugin: 'alpha', on: false },
    ]
    for (const change of refused) {
      expect(await code(pluginsManager.request(change, trusted)), JSON.stringify(change)).toBe('not-granted')
      expect(await code(pluginsManager.request(change, editor)), JSON.stringify(change)).toBe('not-granted')
    }
  })

  it('holds the log\'s switch-off for its Confirm and applies it with the word typed', async () => {
    const { pluginsManager, raised } = await logFailed()
    // The request held before is cancelled, so the switch-off is first in line
    await pluginsManager.cancel(raised)
    const answer = await pluginsManager.request(recordingOff, trusted) as { held: string }
    expect(typeof answer.held).toBe('string')
    expect(await code(pluginsManager.confirm(answer.held, {}))).toBe('invalid')
    expect(await code(pluginsManager.confirm(answer.held, { typed: 'recording' }))).toBeNull()
  })

  it('refuses the Confirm of a request held before it stopped, which stays held', async () => {
    const { pluginsManager, raised } = await logFailed()
    expect(await code(pluginsManager.confirm(raised, {}))).toBe('not-granted')
    expect(pluginsManager.pending().map(one => one.id)).toContain(raised)
  })
})

describe('a change asked for while the install list is tampered', () => {
  it('is refused not-granted, the log\'s switch-off too, since the page offers Quit alone', async () => {
    const made = await listTampered()
    for (const change of [skip, recordingOff]) expect(await code(made.pluginsManager.request(change, trusted)), JSON.stringify(change)).toBe('not-granted')
  })

  it('refuses a relaunch, which no other stopped mode does', async () => {
    const tampered = await listTampered()
    expect(() => tampered.pluginsManager.canRelaunch()).toThrowError(expect.objectContaining({ code: 'not-granted' }))
    expect(() => tampered.pluginsManager.beforeWindowAction('app.relaunch', undefined)).toThrowError(expect.objectContaining({ code: 'not-granted' }))
    const failed = await logFailed()
    expect(() => failed.pluginsManager.canRelaunch()).not.toThrow()
  })
})

describe('a change asked for in the other states', () => {
  it('is taken as before while hetu runs and for a control that failed at start', async () => {
    const running = await harness(plugins())
    await running.pluginsManager.start()
    expect(typeof ((await running.pluginsManager.request(skip, trusted)) as { held: string }).held).toBe('string')
    expect(() => running.pluginsManager.canRelaunch()).not.toThrow()
    const gate = allowAll()
    gate.throws = true
    const stopped = await harness({ modules: { gate } })
    await stopped.pluginsManager.start()
    expect(stopped.pluginsManager.stopped()).toMatchObject({ control: 'gate', why: 'start-failed' })
    expect(typeof ((await stopped.pluginsManager.request({ kind: 'plugin.off', plugin: 'gate' }, trusted)) as { held: string }).held).toBe('string')
    expect(() => stopped.pluginsManager.canRelaunch()).not.toThrow()
  })
})

describe('main\'s check before a window\'s action with no plugins manager', () => {
  it('fails closed with unavailable for the two actions it guards and passes the rest', () => {
    for (const action of ['app.openSecurity', 'app.relaunch']) {
      expect(() => beforeWindowAction(null, action, undefined)).toThrowError(expect.objectContaining({ code: 'unavailable' }))
    }
    expect(() => beforeWindowAction(null, 'app.quit', undefined)).not.toThrow()
  })
})
