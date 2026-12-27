import { readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { capabilityKey, type Capability } from '../api/capabilities.ts'
import type { Change } from '../api/changes.ts'
import type { Caller } from '../api/envelope.ts'
import type { Call } from '../api/policy-jobs.ts'
import { StateStore, type Plugin, type Switches } from '../backend/boot/state.ts'
import type { Failure } from '../backend/runtime/header.ts'
import { beforeWindowAction } from '../backend/plugins-manager/plugins-manager.ts'
import { Requests } from '../backend/plugins-manager/requests.ts'
import type { Stagings } from '../backend/plugins-manager/header.ts'
import { readPlugin } from '../backend/plugins-manager/verify.ts'
import { folderManifest } from '../api/manifest.ts'
import { allowAll, cleanup, entryFor, filesFor, harness, hashOf, plant, pressOn, reasonOf, stateOf, tempBase, until, workerManifest, writeFolder, type Harness } from './plugins-manager-fakes.ts'
import { TEST_BODY } from './waits.ts'

// What the core refuses while hetu is stopped, so the stopped page is not the only holder of what it offers (EP-29.5):
// with the log failed only the log's switch-off

afterEach(async () => {
  vi.restoreAllMocks()
  await cleanup()
})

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
// editor's request is held and before the log fails. With slow, alpha never says it stopped, so its whole grace passes
// between the refusal and the core modules' close
async function logFailed({ entry = {}, switches = {}, slow = false, recordMs, stagings, meanwhile = () => {} }: { entry?: Partial<Plugin>, switches?: Partial<Switches>, slow?: boolean, recordMs?: number, stagings?: Stagings, meanwhile?: (made: Harness, raised: string) => unknown } = {}) {
  const failures: Failure[] = []
  const made = await harness({
    ...plugins(entry),
    switches,
    ...(slow ? { behave: { alpha: { stopped: false } }, limits: { stopGraceMs: 500 } } : {}),
    pluginsManager: { onFailure: failure => { failures.push(failure) }, confirmRecordMs: recordMs, stagings },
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
      await expect(pluginsManager.request(change, trusted), JSON.stringify(change)).rejects.toEqual({ code: 'not-granted', reason: 'hetu-stopped' })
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

  // The withdrawal misses the request here, which nothing in hetu does, so the Confirm's own check is what refuses it
  it('refuses the Confirm of a request the withdrawal left held and applies nothing', async () => {
    const { pluginsManager, raised, dataDir } = await logFailed({ meanwhile: () => {
      vi.spyOn(Requests.prototype, 'withdraw').mockImplementationOnce(() => {})
    } })
    expect(pluginsManager.pending().map(one => one.id)).toEqual([raised])
    expect(await code(pluginsManager.confirm(raised, {}))).toBe('not-granted')
    expect((await new StateStore(dataDir).load()).state.switches.skipVerification).toBe(false)
  })
})

// A core action as the router hands it over from a plugin's half, under the root's call when one is named
const serve = ({ pluginsManager }: Harness, action: string, args: unknown, under: object = {}) =>
  pluginsManager.serve({ callId: 'c1', caller: alpha, root: alpha, action, args, deadline: Date.now() + TEST_BODY, ...under } as Call)
const alpha: Caller = { kind: 'plugin', id: 'alpha', half: 'worker', incarnation: 1 }
const beta: Caller = { kind: 'plugin', id: 'beta', half: 'worker', incarnation: 1 }

// The log's switch-off asked for after a late request: the only one held and applied by its Confirm
async function switchesOff({ pluginsManager, dataDir }: Harness) {
  expect(pluginsManager.pending()).toEqual([])
  const { held } = await pluginsManager.request(recordingOff, trusted) as { held: string }
  expect(pluginsManager.pending().map(one => one.id)).toEqual([held])
  expect(await code(pluginsManager.confirm(held, { typed: 'recording' }))).toBeNull()
  expect((await new StateStore(dataDir).load()).state.switches.off).toContain('recording')
}

describe('a request raised once the log has failed is never held (EP-29.17)', () => {
  const late: [string, unknown, (made: Harness) => unknown][] = [
    ['a plugin\'s first use', { code: 'not-granted' }, ({ pluginsManager }) =>
      pluginsManager.asks.raise(capabilityKey(anywhere), { caller: alpha } as Parameters<typeof pluginsManager.asks.raise>[1])],
    ['an ask for a pair', 'throttled', made =>
      code(serve(made, 'core.identityAsk', { capabilities: [{ type: 'luoshu.read', paths: ['inbox/**'] }] }, { root: beta, onBehalf: 'client-1' }))],
    ['a connect', 'throttled', made =>
      code(serve(made, 'core.consentAsk', { client: 'client-1', name: null, redirect: null, field: 'client-1#1' }))],
    ['a staged update', { outcome: 'refused', reason: 'not-granted' }, async ({ pluginsManager, dataDir }) => {
      const dir = path.join(dataDir, 'staging', 'alpha-next')
      await writeFolder(dir, filesFor(workerManifest('alpha', { version: '1.1.0', capabilities: [anywhere] })))
      return pluginsManager.update('alpha', dir)
    }],
  ]
  it.each(late)('refuses %s and the log\'s switch-off is still held and confirmed', async (_kind, answer, raise) => {
    const made = await logFailed({ entry: { granted: [anywhere], class: 4, firstUse: [anywhere] } })
    expect(await raise(made)).toEqual(answer)
    expect(made.link.events('security.request')).toHaveLength(1)
    await switchesOff(made)
  })

  it('refuses an install asked for before it stopped whose check ended after', async () => {
    const digest = 'a'.repeat(64)
    const manifest = folderManifest.parse(workerManifest('gamma'))
    const stagings = {
      held: () => ({ source: { kind: 'zip', path: '/tmp/p.zip' }, plugins: [{ id: 'gamma', digest, manifest, problem: null, removedTypes: [] }] }),
      unstage: () => {}, close: async () => {},
    } as unknown as Stagings
    let asked: Promise<string | null> = Promise.resolve(null)
    const made = await logFailed({ stagings, meanwhile: ({ pluginsManager }) => {
      asked = code(pluginsManager.request({ kind: 'plugin.install', staged: 's1', plugins: [{ id: 'gamma', digest }] }, trusted))
    } })
    expect(await asked).toBe('not-granted')
    await switchesOff(made)
  })

  it('holds neither an approval nor a class notice of a start the log failed in, which the next start raises', async () => {
    const options = {
      folder: { ...plugins({ granted: [anywhere] }).folder, newcomer: filesFor(workerManifest('newcomer')) },
      entries: { alpha: (root: string) => entryFor(root, { granted: [anywhere], class: 0 }) },
    }
    const made = await harness({ ...options, before: async ({ dataDir }) => writeFile(path.join(dataDir, 'failed-once'), 'log') })
    const starting = made.pluginsManager.start()
    expect(await made.pluginsManager.pastCore()).toBe('up')
    expect(made.pluginsManager.controlFailed('log', 'log-failing')).toBe(true)
    await starting
    // Both were raised: the scan found the newcomer and the notice is still owed
    expect(made.link.events('plugin.found')).toEqual([{ plugin: 'newcomer' }])
    expect((await made.store.load()).state.plugins.alpha?.owed).toBeDefined()
    await switchesOff(made)
    await made.pluginsManager.shutdown()
    const next = await harness({ base: made.base })
    await next.pluginsManager.start()
    expect(next.pluginsManager.pending().map(one => one.kind).sort()).toEqual(['class.raised', 'plugin.approve'])
  })
})

// Holds back every record of one event until land is called, as a log that can't write does, and none after. waits
// resolves once one came
function holdBack({ link }: Harness, held: string) {
  const landings: (() => void)[] = []
  let landed = false
  const waits = new Promise<void>(waiting => {
    link.landing = event => {
      if (event !== held || landed) return 'landed'
      waiting()
      return new Promise(resolve => { landings.push(() => resolve('landed')) })
    }
  })
  return { waits, land: () => {
    landed = true
    for (const land of landings.splice(0)) land()
  } }
}

describe('a change let on before the log failed applies nothing after (EP-29.18)', () => {
  const stateIn = async (dataDir: string) => (await new StateStore(dataDir).load()).state

  // Each waits in the change queue behind a Confirm whose record can't land
  it.each<[string, Partial<Switches>, Change]>([
    ['a narrowing', { devMode: ['alpha'] }, { kind: 'devMode', plugin: 'alpha', on: false }],
    ['a widening with the Confirms off', { confirmOff: true }, { kind: 'devMode', plugin: 'alpha', on: true }],
    ['a widening with the security view off', { off: ['security-view'] }, { kind: 'devMode', plugin: 'alpha', on: true }],
  ])('refuses %s that waited in the change queue', async (_name, switches, change) => {
    let queued: Promise<unknown> = Promise.resolve(null)
    let land = () => {}
    const viewOff = switches.off !== undefined
    const { pluginsManager, dataDir, link } = await logFailed({ switches: viewOff ? {} : switches, meanwhile: async (made, raised) => {
      const back = holdBack(made, 'security.confirm')
      land = back.land
      void made.pluginsManager.confirm(raised, {}).catch(() => {})
      await back.waits
      // The view goes off once the first request is held, which it holds
      if (viewOff) vi.spyOn(made.modules, 'securityView').mockReturnValue(null)
      queued = made.pluginsManager.request(change, trusted).then(() => null, (err: unknown) => err)
    } })
    const before = (await stateIn(dataDir)).switches
    land()
    expect(await queued).toEqual({ code: 'not-granted', reason: 'hetu-stopped' })
    expect((await stateIn(dataDir)).switches).toEqual(before)
    expect(link.events('security.applied')).toEqual([])
    // Only the Confirm it waited behind made one
    expect(link.events('security.confirm')).toHaveLength(1)
    expect(pluginsManager.pending()).toEqual([])
  })

  it('refuses a change with no Confirm whose record lands after it stopped and records that it failed', async () => {
    let asked: Promise<string | null> = Promise.resolve(null)
    let land = () => {}
    const { dataDir, link } = await logFailed({ switches: { confirmOff: true }, meanwhile: async made => {
      const back = holdBack(made, 'security.confirm')
      land = back.land
      asked = code(made.pluginsManager.request(skip, trusted))
      await back.waits
    } })
    land()
    expect(await asked).toBe('failed')
    expect((await stateIn(dataDir)).switches.skipVerification).toBe(false)
    expect(link.events('security.failed')).toMatchObject([{ kind: 'skipVerification', by: 'confirm-off' }])
    expect(link.events('security.applied')).toEqual([])
  })

  it('still applies the log\'s switch-off whose Confirm waited in the change queue', async () => {
    let off: Promise<string | null> = Promise.resolve(null)
    let land = () => {}
    const { dataDir } = await logFailed({ meanwhile: async (made, raised) => {
      const { held } = await made.pluginsManager.request(recordingOff, trusted) as { held: string }
      const back = holdBack(made, 'security.confirm')
      land = back.land
      void made.pluginsManager.confirm(raised, {}).catch(() => {})
      await back.waits
      off = code(made.pluginsManager.confirm(held, { typed: 'recording', press: pressOn(held) }))
    } })
    land()
    expect(await off).toBeNull()
    expect((await stateIn(dataDir)).switches.off).toContain('recording')
  })

  const digest = 'a'.repeat(64)
  const install: Change = { kind: 'plugin.install', staged: 's1', plugins: [{ id: 'gamma', digest }] }
  const stagingsOf = (read: Stagings['read']) => ({
    held: () => ({ source: { kind: 'zip', path: '/tmp/p.zip' }, plugins: [{ id: 'gamma', digest, manifest: folderManifest.parse(workerManifest('gamma')), problem: null, removedTypes: [] }] }),
    read, unstage: () => {}, close: async () => {},
  }) as unknown as Stagings
  const gamma = async (id: string): Promise<Awaited<ReturnType<Stagings['read']>>> => {
    const dir = path.join(await tempBase(), id)
    await writeFolder(dir, filesFor(workerManifest(id)))
    return readPlugin(dir, id)
  }

  it('refuses an install with the Confirms off whose folder check ended after, before its record', async () => {
    let asked: Promise<string | null> = Promise.resolve(null)
    const made = await logFailed({ switches: { confirmOff: true }, stagings: stagingsOf((_handle, id) => gamma(id)), meanwhile: ({ pluginsManager }) => {
      asked = code(pluginsManager.request(install, trusted))
    } })
    expect(await asked).toBe('not-granted')
    expect(made.link.events('security.confirm')).toEqual([])
    expect((await stateIn(made.dataDir)).plugins.gamma).toBeUndefined()
    await switchesOff(made)
  })

  it('puts nothing into the plugin folder for an install that was still reading its files', async () => {
    let asked: Promise<string | null> = Promise.resolve(null)
    let reading = () => {}
    const read = new Promise<void>(resolve => { reading = resolve })
    let go = () => {}
    const stopped = new Promise<void>(resolve => { go = resolve })
    const made = await logFailed({
      switches: { confirmOff: true },
      stagings: stagingsOf(async (_handle, id) => {
        reading()
        await stopped
        return gamma(id)
      }),
      meanwhile: async ({ pluginsManager }) => {
        asked = code(pluginsManager.request(install, trusted))
        await read
      },
    })
    go()
    expect(await asked).toBe('failed')
    expect((await stateIn(made.dataDir)).plugins.gamma).toBeUndefined()
    expect(await readdir(path.join(made.dataDir, 'plugins'))).toEqual(['alpha'])
    expect(await readdir(path.join(made.dataDir, 'staging'))).toEqual([])
    await switchesOff(made)
  })
  // The build that loads with no Confirm: alpha stays class 0 and allowUnsigned names it
  async function updating(meanwhile: (made: Harness, dir: string) => unknown) {
    const next = path.join(await tempBase(), 'alpha-next')
    await writeFolder(next, filesFor(workerManifest('alpha', { version: '1.1.0' })))
    const old = path.join(await tempBase(), 'alpha')
    await writeFolder(old, filesFor(workerManifest('alpha', { capabilities: [] })))
    return logFailed({ slow: true, entry: { class: 0 }, switches: { allowUnsigned: [await hashOf(old), await hashOf(next)] }, meanwhile: made => meanwhile(made, next) })
  }

  it('refuses a staged update that loads with no Confirm, before its record', async () => {
    let update: Promise<unknown> = Promise.resolve()
    const made = await updating(({ pluginsManager }, dir) => { update = pluginsManager.update('alpha', dir) })
    expect(await update).toEqual({ outcome: 'refused', reason: 'not-granted' })
    expect(made.link.events('plugin.updated')).toEqual([])
    expect((await stateIn(made.dataDir)).plugins.alpha?.version).toBe('1.0.0')
    await switchesOff(made)
  })

  it('swaps nothing in for a staged update whose record lands after it stopped', async () => {
    let update: Promise<string | null> = Promise.resolve(null)
    let land = () => {}
    const made = await updating(async (made, dir) => {
      const back = holdBack(made, 'plugin.updated')
      land = back.land
      update = code(made.pluginsManager.update('alpha', dir))
      await back.waits
    })
    const folder = path.join(made.dataDir, 'plugins', 'alpha')
    const before = await hashOf(folder)
    land()
    expect(await update).toBe('not-granted')
    expect((await stateIn(made.dataDir)).plugins.alpha?.version).toBe('1.0.0')
    expect(await hashOf(folder)).toBe(before)
    // The log says the update by now, so it says as well that nothing came of it
    expect(made.link.events('fault')).toEqual([{ plugin: 'alpha', step: 'update' }])
    await switchesOff(made)
  })

  it('leaves no copy of an update it refused in the staging folder', async () => {
    let update: Promise<string | null> = Promise.resolve(null)
    let land = () => {}
    const made = await updating(async (made, dir) => {
      const back = holdBack(made, 'plugin.updated')
      land = back.land
      update = code(made.pluginsManager.update('alpha', dir))
      await back.waits
    })
    land()
    expect(await update).toBe('not-granted')
    expect(await readdir(path.join(made.dataDir, 'staging'))).toEqual([])
  })

  // The plugin is still in its stop grace as hetu stops, so nothing was deleted yet
  it.each(['plugin.clearStorage', 'plugin.reset'] as const)('deletes nothing for a %s that waited for its plugin to stop, which stays stopped until the next start', async kind => {
    let confirming: Promise<string | null> = Promise.resolve(null)
    const storage = (dataDir: string) => path.join(dataDir, 'storage', 'alpha')
    const made = await logFailed({ slow: true, meanwhile: async ({ pluginsManager, dataDir }) => {
      await plant(path.join(storage(dataDir), 'kept.json'), '{}')
      const { held } = await pluginsManager.request({ kind, plugin: 'alpha' }, trusted) as { held: string }
      confirming = code(pluginsManager.confirm(held, { press: pressOn(held) }))
      await until(() => stateOf(pluginsManager, 'alpha') === 'stopping')
    } })
    expect(await confirming).toBe('failed')
    expect(await readdir(storage(made.dataDir))).toEqual(['kept.json'])
    expect((await stateIn(made.dataDir)).plugins.alpha?.enabled).toBe(true)
    expect(made.link.events('security.failed')).toMatchObject([{ kind }])
    expect([stateOf(made.pluginsManager, 'alpha'), reasonOf(made.pluginsManager, 'alpha')]).toEqual(['stopped', 'control-failed'])
    await switchesOff(made)
    await made.pluginsManager.shutdown()
    const next = await harness({ base: made.base })
    await next.pluginsManager.start()
    expect(stateOf(next.pluginsManager, 'alpha')).toBe('ready')
  })

  it('applies nothing for a Confirm that hetu stopped under as it read the state again', async () => {
    let confirming: Promise<string | null> = Promise.resolve(null)
    const { dataDir, link } = await logFailed({ meanwhile: async (made, raised) => {
      const print = made.store.fingerprint.bind(made.store)
      const reads = new Promise<void>(reading => {
        vi.spyOn(made.store, 'fingerprint').mockImplementation(async id => {
          reading()
          await until(() => made.pluginsManager.stopped() !== null)
          return print(id)
        })
      })
      confirming = code(made.pluginsManager.confirm(raised, {}))
      await reads
    } })
    expect(await confirming).toBe('not-granted')
    expect(link.events('security.confirm')).toEqual([])
    expect((await stateIn(dataDir)).switches.skipVerification).toBe(false)
  })
})

// Its change began to write before hetu stopped, so it goes through. The stop still takes it off the list
describe('a confirmed change being applied as the log fails ends once in the log (EP-29.25)', () => {
  // Every record that ends a request, one for each time it was made
  const endsOf = (link: Harness['link']) =>
    ['applied', 'failed', 'withdrawn', 'lapsed', 'stale', 'cancel'].flatMap(end => link.events(`security.${end}`).map(() => `security.${end}`))

  it.each([
    ['applied', null, null], ['failed', new Error('disk full'), 'failed'],
  ] as const)('as security.%s, with no security.withdrawn beside it', async (end, broken, answer) => {
    let confirming: Promise<string | null> = Promise.resolve(null)
    const { pluginsManager, link } = await logFailed({ meanwhile: async (made, raised) => {
      const write = made.store.writeSwitches.bind(made.store)
      const writes = new Promise<void>(writing => {
        vi.spyOn(made.store, 'writeSwitches').mockImplementationOnce(async switches => {
          writing()
          await until(() => made.pluginsManager.stopped() !== null)
          if (broken !== null) throw broken
          return write(switches)
        })
      })
      confirming = code(made.pluginsManager.confirm(raised, {}))
      await writes
    } })
    expect(await confirming).toBe(answer)
    expect(pluginsManager.pending()).toEqual([])
    expect(endsOf(link)).toEqual([`security.${end}`])
  })

  it('as security.withdrawn alone when the state moved too while its Confirm read it again', async () => {
    let confirming: Promise<string | null> = Promise.resolve(null)
    const { link } = await logFailed({ meanwhile: async (made, raised) => {
      const reads = new Promise<void>(reading => {
        vi.spyOn(made.store, 'fingerprint').mockImplementation(async () => {
          reading()
          await until(() => made.pluginsManager.stopped() !== null)
          return 'moved'
        })
      })
      confirming = code(made.pluginsManager.confirm(raised, {}))
      await reads
    } })
    expect(await confirming).toBe('stale')
    expect(endsOf(link)).toEqual(['security.withdrawn'])
  })

  it('is withdrawn with its record when its apply was put off and it was held again', async () => {
    const { link } = await logFailed({ meanwhile: async (made, raised) => {
      vi.spyOn(made.store, 'writeSwitches').mockRejectedValueOnce({ code: 'unavailable' })
      expect(await code(made.pluginsManager.confirm(raised, {}))).toBe('unavailable')
      expect(made.pluginsManager.pending().map(one => one.id)).toEqual([raised])
    } })
    expect(link.events('security.withdrawn')).toMatchObject([{ kind: 'skipVerification', window: 'editor' }])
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
    expect(typeof ((await stopped.pluginsManager.request(skip, trusted)) as { held: string }).held).toBe('string')
    expect(stopped.pluginsManager.pending().map(one => one.kind)).toEqual(['plugin.off', 'skipVerification'])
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
