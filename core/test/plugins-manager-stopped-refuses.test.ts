import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { capabilityKey, type Capability } from '../api/capabilities.ts'
import type { Change } from '../api/changes.ts'
import type { Caller } from '../api/envelope.ts'
import { StateStore, type Plugin } from '../backend/boot/state.ts'
import type { Failure } from '../backend/runtime/header.ts'
import { beforeWindowAction } from '../backend/plugins-manager/plugins-manager.ts'
import { allowAll, cleanup, entryFor, filesFor, harness, until, workerManifest, type Harness } from './plugins-manager-fakes.ts'

// What the core refuses while hetu is stopped, so the stopped page is not the only holder of what it offers (EP-29.5):
// with the log failed only the log's switch-off

afterEach(cleanup)

const trusted: Caller = { kind: 'window', role: 'trusted', n: 1 }
const editor: Caller = { kind: 'window', role: 'editor', n: 1 }
const code = (work: Promise<unknown>) => work.then(() => null, (err: { code?: string }) => err.code ?? String(err))
const skip: Change = { kind: 'skipVerification', on: true }
const recordingOff: Change = { kind: 'plugin.off', plugin: 'recording' }
const anywhere: Capability = { type: 'net.fetch', hosts: ['*'] }
const plugins = (entry: Partial<Plugin> = {}) => ({
  folder: { alpha: filesFor(workerManifest('alpha', { capabilities: entry.granted ?? [] })) }, entries: { alpha: (root: string) => entryFor(root, entry) },
})

// Stopped by the log failing a second time, the restart marker holding an earlier failure. meanwhile runs once the
// editor's request is held and before the log fails
async function logFailed({ entry = {}, recordMs, meanwhile = () => {} }: { entry?: Partial<Plugin>, recordMs?: number, meanwhile?: (made: Harness, raised: string) => unknown } = {}) {
  const failures: Failure[] = []
  const made = await harness({
    ...plugins(entry),
    pluginsManager: { onFailure: failure => { failures.push(failure) }, confirmRecordMs: recordMs },
    before: async ({ dataDir }) => writeFile(path.join(dataDir, 'failed-once'), 'log'),
  })
  await made.pluginsManager.start()
  const raised = ((await made.pluginsManager.request(skip, editor)) as { held: string }).held
  await meanwhile(made, raised)
  made.pluginsManager.controlFailed('log', 'log-failing')
  await until(() => failures.length > 0)
  expect(made.pluginsManager.stopped()).toMatchObject({ why: 'failed', control: 'log' })
  return { ...made, raised }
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
    const { pluginsManager } = await logFailed()
    const answer = await pluginsManager.request(recordingOff, trusted) as { held: string }
    expect(typeof answer.held).toBe('string')
    expect(await code(pluginsManager.confirm(answer.held, {}))).toBe('invalid')
    expect(await code(pluginsManager.confirm(answer.held, { typed: 'recording' }))).toBeNull()
  })

  it('drops a request held before it stopped, so the log\'s switch-off is first in line at once (EP-29.16)', async () => {
    const { pluginsManager, raised } = await logFailed()
    expect(pluginsManager.pending()).toEqual([])
    expect(await code(pluginsManager.confirm(raised, {}))).toBe('not-found')
    const answer = await pluginsManager.request(recordingOff, trusted) as { held: string }
    expect(pluginsManager.pending().map(one => one.id)).toEqual([answer.held])
    expect(await code(pluginsManager.confirm(answer.held, { typed: 'recording' }))).toBeNull()
  })

  it('keeps the log\'s switch-off held before it stopped and records each request it drops', async () => {
    let off = ''
    const { pluginsManager, link } = await logFailed({ meanwhile: async made => {
      off = ((await made.pluginsManager.request(recordingOff, trusted)) as { held: string }).held
    } })
    expect(pluginsManager.pending().map(one => one.id)).toEqual([off])
    expect(link.events('security.withdrawn')).toMatchObject([{ kind: 'skipVerification', window: 'editor' }])
    expect(await code(pluginsManager.confirm(off, { typed: 'recording' }))).toBeNull()
  })

  // Every record made from the failure on waits as it does while the log can't write
  it.each([
    ['never lands', 'failed', 200], ['lands after all', 'not-found', undefined],
  ])('stops and applies nothing for a Confirm whose record %s', async (_how, answer, recordMs) => {
    let confirming: Promise<string | null> = Promise.resolve(null)
    let land = () => {}
    const { pluginsManager, dataDir } = await logFailed({ recordMs, meanwhile: async ({ pluginsManager, link }, raised) => {
      const waits = new Promise<void>(waiting => {
        link.landing = (event, _fields, signal) => new Promise(resolve => {
          if (event !== 'security.confirm') return
          land = () => resolve('landed')
          signal?.addEventListener('abort', () => resolve('lost'), { once: true })
          waiting()
        })
      })
      confirming = code(pluginsManager.confirm(raised, {}))
      await waits
    } })
    if (recordMs === undefined) land()
    expect(await confirming).toBe(answer)
    expect(pluginsManager.pending()).toEqual([])
    expect((await new StateStore(dataDir).load()).state.switches.skipVerification).toBe(false)
  })

  it('refuses the Confirm of a request raised once it stopped', async () => {
    const { pluginsManager } = await logFailed({ entry: { granted: [anywhere], class: 4, firstUse: [anywhere] } })
    const late = pluginsManager.asks.raise(capabilityKey(anywhere), { caller: { kind: 'plugin', id: 'alpha', half: 'worker', incarnation: 1 } } as Parameters<typeof pluginsManager.asks.raise>[1])
    expect(typeof late).toBe('string')
    expect(await code(pluginsManager.confirm(late as string, {}))).toBe('not-granted')
  })
})

describe('a change asked for in the other states', () => {
  it('is taken as before while hetu runs and for a control that failed at start', async () => {
    const running = await harness(plugins())
    await running.pluginsManager.start()
    expect(typeof ((await running.pluginsManager.request(skip, trusted)) as { held: string }).held).toBe('string')
    expect(() => running.pluginsManager.beforeWindowAction('app.relaunch', undefined)).not.toThrow()
    const gate = allowAll()
    gate.throws = true
    const stopped = await harness({ modules: { gate } })
    await stopped.pluginsManager.start()
    expect(stopped.pluginsManager.stopped()).toMatchObject({ control: 'gate', why: 'start-failed' })
    expect(typeof ((await stopped.pluginsManager.request({ kind: 'plugin.off', plugin: 'gate' }, trusted)) as { held: string }).held).toBe('string')
    expect(() => stopped.pluginsManager.beforeWindowAction('app.relaunch', undefined)).not.toThrow()
  })

  it('lets hetu start again with the log failed, which Try again on the stopped page asks for', async () => {
    const { pluginsManager } = await logFailed()
    expect(() => pluginsManager.beforeWindowAction('app.relaunch', undefined)).not.toThrow()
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
