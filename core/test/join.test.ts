import { execFile } from 'node:child_process'
import { mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import http from 'node:http'
import net, { type AddressInfo } from 'node:net'
import type { MessagePort } from 'node:worker_threads'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import type { DrawnWord } from '../api/actions.ts'
import { capabilityKey, type Capability } from '../api/capabilities.ts'
import type { Access } from '../api/policy-jobs.ts'
import { doorId } from '../api/ids.ts'
import { boot, type Booted } from '../backend/boot/boot.ts'
import { defaultSwitches, StateStore, type Plugin } from '../backend/boot/state.ts'
import type { RouterDoor, Served } from '../backend/router/header.ts'
import type { WireOptions } from '../backend/wire.ts'
import { createGate } from '../backend/policy/gate/gate.ts'
import { createLuoshu } from '../backend/providers/luoshu/luoshu.ts'
import { httpPlugin } from '../backend/door/keeper.ts'
import { FIRST_IN_LINE_MS, type FolderDialog, INPUT_DELAY_MS, pickFolder, type TrustedWindow } from '../backend/runtime/trusted.ts'
import { run } from '../sdk/plugin.ts'
import { joinedCore } from './joined-core.ts'
import { code, FakeStorage, FakeLuoshu, windowWay as windowWayWithin, worker } from './router-fakes.ts'
import { luoshuModule, storageModule } from './modules-fakes.ts'
import {
  allowAll, DOOR_CODE, FakeRuntime, filesFor, hashOf, listsFreely, reasonOf, tempBase, workerManifest, writeFolder, type Files, type Message,
} from './plugins-manager-fakes.ts'
import { pollUntil } from './poll-until.ts'
import { seenWindow } from './seen-window.ts'
import { untilWithin } from './until.ts'
import { CORE_ANSWER, SETTLED } from './waits.ts'

// The one until, with SETTLED as its limit: a suite that waits on timers and a real boot
const until = untilWithin(SETTLED)

// A window on the real core. A change's reply waits until its record is on disk, behind every record the start made,
// each with a sync of its own, so on a slow disk one reply takes seconds
const windowWay: typeof windowWayWithin = (router, senders, ms = CORE_ANSWER) => windowWayWithin(router, senders, ms)

const open: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const close of open.splice(0)) await close()
})

const tick = (ms = 10) => new Promise(resolve => setTimeout(resolve, ms))
const exists = (file: string) => stat(file).then(() => true, () => false)

// The joined core over a real boot: a temp data folder holding approved folder plugins, the door's code when a test
// hands one, the fake runtime and the core modules, a gate that allows everything and the real others unless modules
// hands its own. before runs on the booted core before anything starts
async function joined(options: {
  door?: string
  folder?: Record<string, Files>
  // More for a folder plugin's approved entry, its grants and switches
  entries?: Record<string, Partial<Plugin>>
  behave?: FakeRuntime['behave']
  modules?: WireOptions['modules']
  before?: (booted: Booted) => void
  // Runs on the data folder before boot reads it
  prepare?: (dataDir: string) => Promise<void>
  wire?: Pick<WireOptions, 'guardsFor' | 'debug' | 'windows' | 'onFailure' | 'limited' | 'confirmDelayMs'>
} = {}) {
  // No guard expected unless a test names its own, so the tests here hold their meaning with the lock module wired
  return joinedCore({
    picked: null,
    door: options.door,
    plugins: Object.fromEntries(Object.entries(options.folder ?? {}).map(([id, files]) => [id, { files, entry: options.entries?.[id] }])),
    fill: async ({ dataDir }) => options.prepare?.(dataDir),
    booted: options.before,
    behave: options.behave,
    wire: { modules: { gate: allowAll(), ...options.modules }, guardsFor: () => [], ...options.wire },
    start: false,
  })
}

// The records the core record lane wrote to the boot's event log, in order, each with its fields
async function coreRecords(dataDir: string): Promise<Record<string, unknown>[]> {
  const text = await readFile(path.join(dataDir, 'events', 'events-1.jsonl'), 'utf8')
  return text.trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>)
}

async function coreRecordEvents(dataDir: string): Promise<string[]> {
  return (await coreRecords(dataDir)).map(record => record.event as string)
}

// A gate built on the fixtures' allow-all one, deciding with decide while it keeps the grants snapshot it was given
function gateDeciding(decide: (access: Access, view: number) => unknown) {
  const gate = allowAll()
  return Object.assign(gate, { decide: (access: Access) => decide(access, gate.views.at(-1) ?? 0) })
}

describe('wiring the core', () => {
  it('builds the router, then the plugins manager on its door, so the plugins manager reaches the real router', async () => {
    const { recording, router, pluginsManager, dataDir } = await joined({ folder: { alpha: filesFor(workerManifest('alpha')) } })
    await pluginsManager.start()
    await recording.flush()
    const events = await coreRecordEvents(dataDir)
    expect(events).toContain('plugin.checked')
    expect(events).toContain('plugin.started')
    expect(router.limit('gate', 'readyMs')).toBe(10000)
    // The router keeps no import of the plugins manager, so the typecheck proves here that its door gives the plugins manager all it needs
    const door: RouterDoor = router
    expect(door).toBe(router)
  })

  it('ends its start with core.ready, which holds every policy job\'s state', async () => {
    const { recording, router, pluginsManager, dataDir } = await joined()
    await pluginsManager.start()
    await recording.flush()
    const records = await coreRecords(dataDir)
    expect(records.filter(record => record.event === 'core.ready')).toHaveLength(1)
    expect(records.at(-1)).toMatchObject({ event: 'core.ready', gate: 'on', 'grant-risk-classifier': 'on' })
    expect(records.at(-1)).not.toHaveProperty('log')
  })

  it('writes no core.ready when shutdown began during the start', async () => {
    const { recording, router, pluginsManager, dataDir } = await joined()
    const started = pluginsManager.start()
    await pluginsManager.shutdown()
    await started
    await recording.flush()
    expect(await coreRecordEvents(dataDir)).not.toContain('core.ready')
  })

  it('hands the runtime a limit the human set once it is written, so each running half gets it', async () => {
    const heard: [string, number][] = []
    const parts: { router: { limit(plugin: string, name: 'messagesPerSecond'): number } | null } = { router: null }
    const { pluginsManager, router } = await joined({ wire: { limited: plugin => void heard.push([plugin, parts.router!.limit(plugin, 'messagesPerSecond')]) } })
    parts.router = router
    await pluginsManager.start()
    await pluginsManager.apply({ kind: 'limit.set', constant: 'messagesPerSecond', value: 20, plugin: 'gate' })
    expect(heard).toEqual([['gate', 20]])
  })
})

// alpha serves alpha.hello and publishes alpha.changed, beta requires alpha, gamma publishes gamma.changed. The gate
// allows everything, so what is under test is the path, not a grant
describe('a plugin\'s life through the joined core', () => {
  async function lives() {
    const gate = allowAll()
    const parts = await joined({
      folder: {
        alpha: filesFor(workerManifest('alpha', { provides: { actions: { hello: {} }, topics: ['changed'] } })),
        beta: filesFor(workerManifest('beta', { requires: ['alpha'] })),
        gamma: filesFor(workerManifest('gamma', { provides: { topics: ['changed'] } })),
      },
      modules: { gate },
    })
    await parts.pluginsManager.start()
    await parts.pluginsManager.settled()
    return { ...parts, gate }
  }

  const events = (messages: Message[], topic: string) =>
    messages.filter(message => message.kind === 'event' && message.topic === topic)

  it('starts a verified plugin through the real router: init, deps, then ready', async () => {
    const { pluginsManager, runtime } = await lives()
    const alpha = runtime.half('alpha')
    expect(alpha.got('init')).toHaveLength(1)
    expect(alpha.got('init')[0]).toMatchObject({ v: 1, kind: 'init', id: 'alpha', incarnation: 1, deps: {} })
    // A dependent learns its requirements' states in its init
    expect(runtime.half('beta').got('init')[0]).toMatchObject({ kind: 'init', id: 'beta', deps: { alpha: 'ready' } })
    expect(pluginsManager.plugin('alpha')?.state).toBe('ready')
    expect(pluginsManager.plugin('beta')?.state).toBe('ready')
  })

  it('takes its call through the eleven steps and records it', async () => {
    const { recording, router, dataDir, runtime } = await lives()
    const alpha = runtime.half('alpha')
    const asked = runtime.half('beta').ask('alpha.hello', { name: 'beta' })
    await until(() => alpha.inbox.some(message => message.kind === 'call' && message.action === 'alpha.hello'))
    const delivered = alpha.inbox.find(message => message.kind === 'call' && message.action === 'alpha.hello')!
    expect(delivered.caller).toEqual(worker('beta'))
    alpha.send({ v: 1, kind: 'reply', callId: delivered.callId, ok: true, result: 'hello beta' })
    expect((await asked)?.result).toBe('hello beta')
    await recording.flush()
    const records = (await coreRecords(dataDir)).filter(record => record.event === 'audit.call' && record.action === 'alpha.hello')
    expect(records.map(record => [record.caller, record.code])).toEqual([['beta/worker#1', null]])
  })

  it('delivers its published event to a subscriber that may read it', async () => {
    const { runtime } = await lives()
    const beta = runtime.half('beta')
    expect((await beta.ask('events.subscribe', { topics: ['alpha.changed'] }))?.result).toEqual({ standing: [] })
    expect((await runtime.half('alpha').ask('events.publish', { topic: 'alpha.changed', path: 'notes/a.md' }))?.ok).toBe(true)
    await until(() => events(beta.inbox, 'alpha.changed').length === 1)
    expect(events(beta.inbox, 'alpha.changed')).toEqual([{ v: 1, kind: 'event', seq: 1, topic: 'alpha.changed', path: 'notes/a.md' }])
  })

  it('drops its subscriptions and credits when it stops', async () => {
    const { pluginsManager, runtime } = await lives()
    const alpha = runtime.half('alpha')
    const first = runtime.half('beta')
    await first.ask('events.subscribe', { topics: ['alpha.changed'] })
    await alpha.ask('events.publish', { topic: 'alpha.changed' })
    await until(() => events(first.inbox, 'alpha.changed').length === 1)
    await pluginsManager.stop('beta', 'human')
    await pluginsManager.restart('beta', 'human')
    await until(() => pluginsManager.plugin('beta')?.state === 'ready')
    const second = runtime.half('beta', 2)
    await alpha.ask('events.publish', { topic: 'alpha.changed' })
    await tick(30)
    // The new incarnation holds no subscription from the old one
    expect(events(second.inbox, 'alpha.changed')).toEqual([])
    await second.ask('events.subscribe', { topics: ['alpha.changed'] })
    await alpha.ask('events.publish', { topic: 'alpha.changed' })
    await until(() => events(second.inbox, 'alpha.changed').length === 1)
    // Its credits start afresh, so its events count from 1 again
    expect(events(second.inbox, 'alpha.changed')[0].seq).toBe(1)
    expect(events(first.inbox, 'alpha.changed')).toHaveLength(1)
  })

  it('drops them when it crashes, moves its dependents to waiting and refuses its old incarnation', async () => {
    const { router, pluginsManager, runtime } = await lives()
    const alpha = runtime.half('alpha')
    await alpha.ask('events.subscribe', { topics: ['gamma.changed'] })
    alpha.crash()
    await until(() => pluginsManager.plugin('alpha')?.state === 'crashed')
    expect(pluginsManager.plugin('beta')?.state).toBe('waiting')
    await runtime.half('gamma').ask('events.publish', { topic: 'gamma.changed' })
    await tick(30)
    expect(events(alpha.inbox, 'gamma.changed')).toEqual([])
    await pluginsManager.restart('alpha', 'human')
    await until(() => pluginsManager.plugin('alpha')?.state === 'ready')
    const second = runtime.half('alpha', 2)
    // A message for the dead incarnation reaches nothing, the new one included
    router.send(worker('alpha', 1), { v: 1, kind: 'stop', graceMs: 3000 })
    await tick(30)
    expect(second.got('stop')).toEqual([])
    expect(alpha.closed).toBe(true)
  })

  it('restarts it as a new incarnation that starts with no subscriptions or credits', async () => {
    const { pluginsManager, runtime } = await lives()
    await runtime.half('alpha').ask('events.subscribe', { topics: ['gamma.changed'] })
    runtime.half('alpha').crash()
    await until(() => pluginsManager.plugin('alpha')?.state === 'crashed')
    await pluginsManager.restart('alpha', 'human')
    await until(() => pluginsManager.plugin('alpha')?.state === 'ready' && pluginsManager.plugin('beta')?.state === 'ready')
    const second = runtime.half('alpha', 2)
    const gamma = runtime.half('gamma')
    await gamma.ask('events.publish', { topic: 'gamma.changed' })
    await tick(30)
    expect(events(second.inbox, 'gamma.changed')).toEqual([])
    await second.ask('events.subscribe', { topics: ['gamma.changed'] })
    await gamma.ask('events.publish', { topic: 'gamma.changed' })
    await until(() => events(second.inbox, 'gamma.changed').length === 1)
    expect(events(second.inbox, 'gamma.changed')[0].seq).toBe(1)
    // Its dependent came back on its own as a new incarnation too
    expect(runtime.half('beta', 2).got('init')).toHaveLength(1)
  })

})

// Shutdown stops sandboxed plugins in reverse graph order, then the core modules close with the log last. A plugin in
// its stop grace can still save, so the core modules it needs serve until every plugin stopped
describe('shutdown through the joined core', () => {
  async function quitting(options: { alphaHolds?: boolean } = {}) {
    const storage = new FakeStorage()
    const gate = allowAll()
    const parts = await joined({
      folder: { alpha: filesFor(workerManifest('alpha')) },
      modules: { gate, storage: storageModule(storage) },
      behave: { alpha: { stopped: options.alphaHolds !== true } },
    })
    await parts.pluginsManager.start()
    await parts.pluginsManager.settled()
    return { ...parts, storage, gate }
  }

  it('keeps the core modules serving while sandboxed plugins stop for shutdown', async () => {
    const { pluginsManager, runtime, storage } = await quitting({ alphaHolds: true })
    const alpha = runtime.half('alpha')
    const shutdown = pluginsManager.shutdown()
    await until(() => alpha.got('stop').length === 1)
    expect(pluginsManager.policyJob('gate')).toBe('on')
    expect((await alpha.ask('storage.set', { key: 'draft', value: 'last words' }))?.ok).toBe(true)
    alpha.send({ v: 1, kind: 'stopped' })
    await shutdown
    expect([...storage.values.values()]).toContain('last words')
  })

  // The gate answers until the end, so its state changes with no stop
  it('records no policy job state when shutdown runs', async () => {
    const { recording, router, dataDir, pluginsManager } = await quitting()
    await pluginsManager.shutdown()
    await recording.flush()
    const records = await coreRecords(dataDir)
    const after = records.slice(records.findIndex(record => record.event === 'core.stopping'))
    const policyJobs = after.filter(record => record.event === 'policy-job.state')
    expect(policyJobs).toEqual([])
  })

  it('records the gate failing during shutdown as failed', async () => {
    const { recording, router, dataDir, pluginsManager, runtime, gate } = await quitting({ alphaHolds: true })
    const alpha = runtime.half('alpha')
    const shutdown = pluginsManager.shutdown()
    await until(() => alpha.got('stop').length === 1)
    // The next grants snapshot throws in the gate's push
    gate.throws = true
    await pluginsManager.apply({ kind: 'confirmOff', on: true })
    await until(() => pluginsManager.policyJob('gate') === 'failed')
    alpha.send({ v: 1, kind: 'stopped' })
    await shutdown
    await recording.flush()
    const records = await coreRecords(dataDir)
    const after = records.slice(records.findIndex(record => record.event === 'core.stopping'))
    const policyJobs = after.filter(record => record.event === 'policy-job.state')
    expect(policyJobs.map(record => [record.policyJob, record.state])).toEqual([['gate', 'failed']])
  })

  // The gate module hears that shutdown began as the router does, so a gate that is down answers stopped there too
  it('answers gate.reach stopped once the gate failed during shutdown', async () => {
    const { router, pluginsManager, runtime, gate } = await quitting({ alphaHolds: true })
    const way = windowWay(router, { editor: { kind: 'window', role: 'editor', n: 1 } })
    const alpha = runtime.half('alpha')
    const shutdown = pluginsManager.shutdown()
    await until(() => alpha.got('stop').length === 1)
    gate.throws = true
    await pluginsManager.apply({ kind: 'confirmOff', on: true })
    await until(() => pluginsManager.policyJob('gate') === 'failed')
    expect(code(await way.ask('editor', 'gate.reach', { plugin: 'alpha', path: 'notes/a.md' }))).toBe('stopped')
    alpha.send({ v: 1, kind: 'stopped' })
    await shutdown
  })

  it('keeps the audit queue through shutdown and writes it on the flush after close', async () => {
    const { recording, router, dataDir, pluginsManager, runtime } = await quitting({ alphaHolds: true })
    const alpha = runtime.half('alpha')
    expect((await alpha.ask('storage.set', { key: 'draft', value: 'one' }))?.ok).toBe(true)
    const shutdown = pluginsManager.shutdown()
    await until(() => alpha.got('stop').length === 1)
    expect((await alpha.ask('storage.set', { key: 'draft', value: 'two' }))?.ok).toBe(true)
    alpha.send({ v: 1, kind: 'stopped' })
    await shutdown
    router.close()
    await recording.flush()
    const records = await coreRecords(dataDir)
    expect(records.filter(record => record.event === 'audit.call' && record.action === 'storage.set')).toHaveLength(2)
    expect(records.filter(record => record.event === 'audit.dropped')).toEqual([])
  })

  // The Confirm behind it already landed, so a narrowing confirmed just before Quit must outlast the run
  it('keeps a security change applied while shutdown runs', async () => {
    const { dataDir, pluginsManager, runtime } = await quitting({ alphaHolds: true })
    const alpha = runtime.half('alpha')
    const shutdown = pluginsManager.shutdown()
    await until(() => alpha.got('stop').length === 1)
    await pluginsManager.apply({ kind: 'plugin.off', plugin: 'alpha' })
    alpha.send({ v: 1, kind: 'stopped' })
    await shutdown
    expect((await new StateStore(dataDir).load()).state.plugins.alpha.enabled).toBe(false)
  })

  it('refuses an update once shutdown began', async () => {
    const { installDir, pluginsManager } = await quitting()
    await pluginsManager.shutdown()
    await expect(pluginsManager.update('alpha', installDir)).rejects.toMatchObject({ code: 'stopped' })
  })
})

// The router must ask the same guards the plugins manager expects and report where the plugins manager's options say
describe('what wireCore hands the router', () => {
  async function writing(wire: Pick<WireOptions, 'guardsFor' | 'debug'>, gate = allowAll(), asking: Capability[] = []) {
    const luoshu = new FakeLuoshu()
    const parts = await joined({
      folder: { alpha: filesFor(workerManifest('alpha', { capabilities: asking })) },
      ...(asking.length > 0 ? { entries: { alpha: { granted: asking, class: 4, firstUse: asking } } } : {}),
      modules: { gate, luoshu: luoshuModule(luoshu) },
      wire,
    })
    await parts.pluginsManager.start()
    await parts.pluginsManager.settled()
    return { ...parts, luoshu }
  }

  // One expected from the start would stop hetu in the fail-safe, so this one goes missing once hetu runs
  it('makes the router ask the guards the plugins manager expects, so one missing while hetu runs refuses the write', async () => {
    let expected: string[] = []
    const { runtime, luoshu } = await writing({ guardsFor: () => expected })
    expected = ['net']
    const reply = await runtime.half('alpha').ask('luoshu.write', { path: 'notes/a.md', text: 'x' })
    expect(code(reply!)).toBe('guard-down')
    expect(luoshu.performed).toEqual([])
  })

  // The start check and the router read the one switch, so a guard the human switched off is no step for either
  it('lets a write past an expected guard the human switched off', async () => {
    const luoshu = new FakeLuoshu()
    const parts = await joined({
      folder: { alpha: filesFor(workerManifest('alpha')) },
      modules: { luoshu: luoshuModule(luoshu) },
      wire: { guardsFor: () => [doorId] },
      before: booted => {
        booted.state.switches = { ...booted.state.switches, off: [doorId] }
      },
    })
    await parts.pluginsManager.start()
    await parts.pluginsManager.settled()
    expect(parts.pluginsManager.stopped()).toBe(null)
    const reply = await parts.runtime.half('alpha').ask('luoshu.write', { path: 'notes/a.md', text: 'x' })
    expect(reply).toMatchObject({ ok: true })
    expect(luoshu.performed).toHaveLength(1)
  })

  it('hands the router the debug sink for a gate that throws', async () => {
    const debug: { plugin: string | null }[] = []
    const gate = gateDeciding(() => { throw new Error('broken') })
    const { runtime } = await writing({ debug: entry => { debug.push(entry) } }, gate)
    expect(code((await runtime.half('alpha').ask('luoshu.read', { path: 'notes/a.md' }))!)).toBe('policy-down')
    expect(debug.map(entry => entry.plugin)).toContain('gate')
  })

  it('hands the router the plugins manager\'s asks, so a gate\'s prompt waits for the human', async () => {
    // Class 4, so it asks at its first use
    const item: Capability = { type: 'luoshu.write', paths: ['**'] }
    const gate = gateDeciding((access, view) => access.stage === 'raw' ? { allow: true, view } : { ask: capabilityKey(item), view })
    const { runtime, pluginsManager, luoshu } = await writing({}, gate, [item])
    const reply = await runtime.half('alpha').ask('luoshu.write', { path: 'notes/a.md', text: 'x' })
    const [held] = pluginsManager.pending()
    expect(held).toMatchObject({ kind: 'item.on', plugin: 'alpha' })
    expect(reply?.refusal).toEqual({ code: 'needs-confirm', action: 'luoshu.write', request: held.id })
    expect(luoshu.performed).toEqual([])
  })
})

describe('core.status, for a window\'s banner', () => {
  const editor = { kind: 'window' as const, role: 'editor' as const, n: 1 }

  it('answers a window with the policy jobs, the plugins crashed and not restarted, the switches that weaken and the luoshu folder', async () => {
    const { router, pluginsManager, runtime } = await joined({ folder: { alpha: filesFor(workerManifest('alpha')) } })
    await pluginsManager.start()
    const way = windowWay(router, { editor })
    const reply = await way.ask('editor', 'core.status')
    expect(reply).toMatchObject({ ok: true })
    expect(reply.result).toEqual({
      policyJobs: { gate: 'on', 'grant-risk-classifier': 'on' },
      crashed: [],
      devMode: [],
      // alpha's build, as its approval allowed it
      allowUnsigned: 1,
      skipVerification: false,
      modulesOff: [],
      logWrites: true,
      luoshuPicked: false,
      pending: [],
      stopped: null,
      suspect: [],
    })
    runtime.half('alpha').crash()
    await until(() => pluginsManager.plugin('alpha')?.state === 'crashed')
    expect((await way.ask('editor', 'core.status')).result).toMatchObject({ crashed: ['alpha'] })
  })

  it('names the switches when they are gone from a data folder hetu ran in before', async () => {
    const { router, pluginsManager } = await joined({
      // A first start leaves its records, then the switches go
      prepare: async dataDir => {
        const first = await boot({ packaged: false, installDir: dataDir, env: { HETU_DATA_DIR: dataDir }, platform: process.platform })
        await first.release()
        await rm(path.join(dataDir, 'state', 'switches.json'))
      },
    })
    await pluginsManager.start()
    const way = windowWay(router, { editor })
    expect((await way.ask('editor', 'core.status')).result).toMatchObject({ suspect: ['switches'] })
  })

  it('names the requests waiting for the human, a plugin found in the folder among them', async () => {
    const { router, pluginsManager, dataDir } = await joined()
    await writeFolder(path.join(dataDir, 'plugins', 'beta'), filesFor(workerManifest('beta')))
    await pluginsManager.start()
    const way = windowWay(router, { editor })
    expect((await way.ask('editor', 'core.status')).result).toMatchObject({ pending: [{ kind: 'plugin.approve', plugin: 'beta' }] })
  })

  it('says the log can\'t write while boot\'s event log is failing', async () => {
    const { router, pluginsManager } = await joined({ before: booted => Object.defineProperty(booted.log, 'healthy', { get: () => false }) })
    await pluginsManager.start()
    const way = windowWay(router, { editor })
    expect((await way.ask('editor', 'core.status')).result).toMatchObject({ logWrites: false })
  })

  it('answers the trusted window too and refuses a plugin, since the banner is the windows\' own', async () => {
    const { router, pluginsManager, runtime } = await joined({ folder: { alpha: filesFor(workerManifest('alpha')) } })
    await pluginsManager.start()
    const way = windowWay(router, { trusted: { kind: 'window', role: 'trusted', n: 1 } })
    expect((await way.ask('trusted', 'core.status')).ok).toBe(true)
    expect(code((await runtime.half('alpha').ask('core.status', {}))!)).toBe('not-granted')
  })
})

describe('the core\'s log through the joined core', () => {
  it('writes each call as audit.call through boot\'s event log and serves log.segments and log.verify to windows', async () => {
    const parts = await joined({
      folder: {
        alpha: filesFor(workerManifest('alpha', { provides: { actions: { hello: {} } } })),
        beta: filesFor(workerManifest('beta')),
      },
    })
    await parts.pluginsManager.start()
    await parts.pluginsManager.settled()
    const alpha = parts.runtime.half('alpha')
    const asked = parts.runtime.half('beta').ask('alpha.hello', {})
    await until(() => alpha.inbox.some(message => message.kind === 'call' && message.action === 'alpha.hello'))
    const delivered = alpha.inbox.find(message => message.kind === 'call' && message.action === 'alpha.hello')!
    alpha.send({ v: 1, kind: 'reply', callId: delivered.callId, ok: true, result: null })
    await asked
    await parts.recording.flush()
    const written = (await coreRecords(parts.dataDir)).filter(record => record.event === 'audit.call')
    expect(written.map(record => [record.action, record.caller, record.code])).toEqual([['alpha.hello', 'beta/worker#1', null]])
    const way = windowWay(parts.router, { editor: { kind: 'window', role: 'editor', n: 1 } })
    const history = await way.ask('editor', 'log.segments')
    expect(history).toMatchObject({ ok: true })
    expect((history.result as { segment: number, breaks: number[] }[]).at(-1)).toMatchObject({ breaks: [] })
    expect(await way.ask('editor', 'log.verify')).toMatchObject({ ok: true, result: { ok: true } })
  })
})

// The guard's policy job states end to end wait for #77, since core/api expects no guard on any action yet. Through the
// shipping wiring here, with the guards the plugins manager and the router both expect
describe('a guard down through the joined core', () => {
  it('stops hetu at start in the fail-safe when nothing holds it, no plugin starting and no write reaching the luoshu', async () => {
    const luoshu = new FakeLuoshu()
    const parts = await joined({
      folder: { alpha: filesFor(workerManifest('alpha')) },
      modules: { luoshu: luoshuModule(luoshu) },
      wire: { guardsFor: () => ['net'] },
      before: booted => {
        booted.state.switches = { ...booted.state.switches, limits: { all: { readyMs: 300 }, plugins: {} } }
      },
    })
    await parts.pluginsManager.start()
    await parts.pluginsManager.settled()
    expect(parts.pluginsManager.stopped()).toEqual({ control: 'net', why: 'start-failed', reason: 'absent', again: false })
    expect(parts.runtime.order()).toEqual([])
    expect(luoshu.performed).toEqual([])
  })
})

// The plugins manager's grants snapshot into the gate module as it ships, for a folder plugin's calls
describe('the gate module on the joined core', () => {
  const read = { type: 'luoshu.read' as const, paths: ['notes/**'] }
  const write = { type: 'luoshu.write' as const, paths: ['notes/**'] }

  async function gated(entry: Partial<Plugin> = {}) {
    const luoshu = new FakeLuoshu()
    luoshu.files.set('notes/a.md', 'a note')
    const parts = await joined({
      folder: { alpha: filesFor(workerManifest('alpha', { capabilities: [read, write] })) },
      entries: { alpha: { granted: [read, write], ...entry } },
      modules: { gate: createGate(), luoshu: luoshuModule(luoshu) },
    })
    await parts.pluginsManager.start()
    await parts.pluginsManager.settled()
    return { ...parts, luoshu }
  }

  it('decides a plugin\'s calls on the grants in its entry, and an item the human switches off answers switched-off', async () => {
    const { pluginsManager, runtime } = await gated()
    const alpha = runtime.half('alpha')
    expect((await alpha.ask('luoshu.read', { path: 'notes/a.md' }))?.ok).toBe(true)
    expect(code((await alpha.ask('luoshu.read', { path: 'journal/a.md' }))!)).toBe('not-granted')
    await pluginsManager.apply({ kind: 'item.off', plugin: 'alpha', capability: read })
    expect(code((await alpha.ask('luoshu.read', { path: 'notes/a.md' }))!)).toBe('switched-off')
    expect((await alpha.ask('luoshu.write', { path: 'notes/a.md', text: 'x' }))?.ok).toBe(true)
  })

  it('keeps an item switched off in the entry off from the first grants snapshot', async () => {
    const { runtime } = await gated({ off: [read] })
    expect(code((await runtime.half('alpha').ask('luoshu.read', { path: 'notes/a.md' }))!)).toBe('switched-off')
  })

  it('fails the gate when it throws on a later grants snapshot, refusing calls with power from then on', async () => {
    const gate = createGate()
    const thrown = { on: false }
    const real = gate.stateChanged.bind(gate)
    gate.stateChanged = view => {
      if (thrown.on) throw new Error('a view it can\'t take')
      real(view)
    }
    const luoshu = new FakeLuoshu()
    luoshu.files.set('notes/a.md', 'a note')
    const parts = await joined({
      folder: { alpha: filesFor(workerManifest('alpha', { capabilities: [read] })) },
      entries: { alpha: { granted: [read] } },
      modules: { gate, luoshu: luoshuModule(luoshu) },
    })
    await parts.pluginsManager.start()
    await parts.pluginsManager.settled()
    expect((await parts.runtime.half('alpha').ask('luoshu.read', { path: 'notes/a.md' }))?.ok).toBe(true)
    thrown.on = true
    await parts.pluginsManager.apply({ kind: 'confirmOff', on: true })
    expect(parts.pluginsManager.policyJob('gate')).toBe('failed')
    expect(parts.modules.reason('gate')).toBe('state-changed')
    expect(code((await parts.runtime.half('alpha').ask('luoshu.read', { path: 'notes/a.md' }))!)).toBe('policy-down')
  })

  // D-646: the human switches alpha's read off while alpha writes, the router can't take the change, so the write its
  // grant still covers ends and alpha's call to its own action holds no power and runs on
  it('ends a plugin\'s open call with power policy-down with a fault when the router can\'t take a change, a call with no power running on', async () => {
    const luoshu = new FakeLuoshu()
    const subscribe = { type: 'events.subscribe' as const, topics: ['luoshu.changed'] }
    const parts = await joined({
      folder: { alpha: filesFor(workerManifest('alpha', { capabilities: [read, write, subscribe], provides: { actions: { hello: {} }, topics: ['changed'] } })) },
      entries: { alpha: { granted: [read, write, subscribe] } },
      modules: { gate: createGate(), luoshu: luoshuModule(luoshu) },
    })
    await parts.pluginsManager.start()
    await parts.pluginsManager.settled()
    const alpha = parts.runtime.half('alpha')
    expect((await alpha.ask('events.subscribe', { topics: ['luoshu.changed', 'alpha.changed'] }))?.result).toEqual({ standing: [] })
    let open!: () => void
    luoshu.hold.perform = new Promise<void>(resolve => { open = resolve })
    const writing = alpha.ask('luoshu.write', { path: 'notes/a.md', text: 'x' })
    await until(() => luoshu.performed.length === 1)
    const own = alpha.ask('alpha.hello', {})
    await until(() => alpha.inbox.some(message => message.kind === 'call' && message.action === 'alpha.hello'))
    parts.router.changed = () => { throw new Error('a change the router could not take') }
    await parts.pluginsManager.apply({ kind: 'item.off', plugin: 'alpha', capability: read })
    expect(luoshu.performed[0].call.signal?.aborted).toBe(true)
    open()
    expect(code((await writing)!)).toBe('policy-down')
    const ended = alpha.inbox.filter(message => message.kind === 'event' && message.topic === 'events.ended')
    expect(ended.map(message => message.topics)).toEqual([['luoshu.changed']])
    const delivered = alpha.inbox.find(message => message.kind === 'call' && message.action === 'alpha.hello')!
    expect(alpha.got('cancel')).toEqual([])
    alpha.send({ v: 1, kind: 'reply', callId: delivered.callId, ok: true, result: 'hello' })
    expect((await own)?.result).toBe('hello')
    await parts.recording.flush()
    expect((await coreRecords(parts.dataDir)).filter(record => record.event === 'fault')).toEqual([
      expect.objectContaining({ plugin: 'router', step: 'changed' }),
    ])
  })
})

// The real luoshu on a folder Obsidian and GitHub would also open, a plugin granted every dot folder by name
describe('dot folders through the joined core', () => {
  const scopes = ['.obsidian/**', '.github/**', 'notes/**', 'cfg/**']
  const granted = (['luoshu.read', 'luoshu.write', 'luoshu.list'] as const).map(type => ({ type, paths: scopes }))

  async function dotted(gate: 'on' | 'off') {
    const folder = path.join(await tempBase(), 'notes folder')
    await mkdir(path.join(folder, '.obsidian', 'plugins', 'x'), { recursive: true })
    await mkdir(path.join(folder, 'notes'), { recursive: true })
    await writeFile(path.join(folder, '.obsidian', 'plugins', 'x', 'main.js'), 'plugin code')
    await writeFile(path.join(folder, 'notes', 'a.md'), 'a note')
    await writeFile(path.join(folder, '.env'), 'secret')
    await symlink(path.join(folder, '.obsidian'), path.join(folder, 'cfg'), 'junction')
    open.push(() => rm(path.dirname(folder), { recursive: true, force: true }))
    const luoshu = createLuoshu()
    open.push(async () => luoshu.close())
    const parts = await joined({
      folder: { alpha: filesFor(workerManifest('alpha', { capabilities: granted })), zero: filesFor(workerManifest('zero')) },
      entries: { alpha: { granted } },
      modules: { gate: createGate(), luoshu },
      prepare: dataDir => new StateStore(dataDir).writeLuoshu({ folder }),
      before: booted => {
        booted.state.switches = listsFreely(booted.state.switches, 'zero')
        if (gate === 'off') booted.state.switches.off = ['gate']
      },
    })
    await parts.pluginsManager.start()
    await parts.pluginsManager.settled()
    return { ...parts, folder, alpha: parts.runtime.half('alpha'), zero: parts.runtime.half('zero') }
  }

  // The 8.3 short names Windows made in a folder, as dir /x shows them, none on another system or a volume that makes none
  async function shortNames(folder: string, names: string[]): Promise<string[]> {
    if (process.platform !== 'win32') return []
    const { stdout } = await promisify(execFile)('cmd.exe', ['/d', '/c', 'dir', '/x', '/a'], { cwd: folder })
    const lines = stdout.split(/\r?\n/).map(line => line.trimEnd())
    return names.flatMap(name => {
      const line = lines.find(found => found.endsWith(` ${name}`))
      const short = line?.slice(0, -name.length).trimEnd().split(/\s+/).at(-1)
      return short?.includes('~') ? [short] : []
    })
  }

  // What a reply tells its caller, without the ids that differ between calls
  const told = (reply: Message | null) => (reply === null ? null : reply.ok ? { ok: true, result: reply.result } : { ok: false, refusal: reply.refusal })

  it.each(['on', 'off'] as const)('refuses reads, writes and listings of a dot folder with the gate %s, invalid as spelled, with a link into one a missing name', async gate => {
    const { alpha, folder } = await dotted(gate)
    expect((await alpha.ask('luoshu.read', { path: 'notes/a.md' }))?.ok).toBe(true)
    for (const where of ['.obsidian/plugins/x/main.js', '.OBSIDIAN/plugins/x/main.js']) {
      expect(code((await alpha.ask('luoshu.read', { path: where }))!), where).toBe('invalid')
      expect(code((await alpha.ask('luoshu.write', { path: where, text: 'planted' }))!), where).toBe('invalid')
    }
    expect(code((await alpha.ask('luoshu.read', { path: 'cfg/plugins/x/main.js' }))!)).toBe('not-found')
    expect(code((await alpha.ask('luoshu.write', { path: 'cfg/plugins/x/main.js', text: 'planted' }))!)).toBe('not-granted')
    expect(code((await alpha.ask('luoshu.write', { path: '.github/workflows/x.yml', text: 'on: push' }))!)).toBe('invalid')
    expect(code((await alpha.ask('luoshu.write', { path: 'cfg/plugins/y/main.js', text: 'planted' }))!)).toBe('not-granted')
    // A vault in a subfolder has its own .obsidian
    expect(code((await alpha.ask('luoshu.write', { path: 'notes/.obsidian/plugins/x/main.js', text: 'planted' }))!)).toBe('invalid')
    expect(code((await alpha.ask('luoshu.list', { folder: '.obsidian' }))!)).toBe('invalid')
    expect(told(await alpha.ask('luoshu.list', { folder: 'cfg' }))).toEqual({ ok: true, result: { paths: [], next: null } })
    expect(await readFile(path.join(folder, '.obsidian', 'plugins', 'x', 'main.js'), 'utf8')).toBe('plugin code')
    expect(await exists(path.join(folder, '.github'))).toBe(false)
    expect(await exists(path.join(folder, '.obsidian', 'plugins', 'y'))).toBe(false)
    expect(await exists(path.join(folder, 'notes', '.obsidian'))).toBe(false)
  })

  // luoshu.list needs no grant, so a refusal for a name spelled with no dot would tell which dot names exist
  it.each(['on', 'off'] as const)('answers a plugin with no grant a listing of a link into a dot folder or a short name of a dot name as one of a missing folder, gate %s', async gate => {
    const { recording, zero, alpha, router, dataDir, folder } = await dotted(gate)
    const missing = told(await zero.ask('luoshu.list', { folder: 'nothing-here' }))
    expect(missing).toMatchObject({ ok: true, result: { paths: [] } })
    const aliases = ['cfg', 'cfg/plugins', ...await shortNames(folder, ['.obsidian', '.env'])]
    if (process.platform === 'win32') expect(aliases).toHaveLength(4)
    for (const alias of aliases) expect(told(await zero.ask('luoshu.list', { folder: alias })), alias).toEqual(missing)
    expect(code((await zero.ask('luoshu.list', { folder: '.obsidian' }))!)).toBe('invalid')
    // A granted read answers as for a missing note. The event log keeps the same record of both
    expect(told(await alpha.ask('luoshu.read', { path: 'cfg/plugins/x/main.js' }))).toEqual(told(await alpha.ask('luoshu.read', { path: 'notes/x/main.js' })))
    await recording.flush()
    // A record of either kind may stand for several calls through its count
    const kept = (await coreRecords(dataDir)).filter(record => record.event === 'audit.call' && String(record.action).startsWith('luoshu.'))
    const shapes = (action: string, code: string | null) => {
      const found = kept.filter(record => record.action === action && record.code === code)
      const shape = (record: Record<string, unknown>) => JSON.stringify([record.caller, record.gate, Object.keys(record.scope ?? {})])
      return { calls: found.reduce((sum, record) => sum + (record.count as number), 0), shapes: new Set(found.map(shape)).size }
    }
    expect(shapes('luoshu.list', null)).toEqual({ calls: aliases.length + 1, shapes: 1 })
    expect(shapes('luoshu.list', 'invalid')).toEqual({ calls: 1, shapes: 1 })
    expect(shapes('luoshu.read', 'not-found')).toEqual({ calls: 2, shapes: 1 })
    expect(kept.filter(record => record.action === 'luoshu.read' && record.code !== 'not-found')).toEqual([])
  })

  it('lists no dot file to a plugin granted the dot folders by name while the gate is on', async () => {
    const { alpha } = await dotted('on')
    const reply = await alpha.ask('luoshu.list', {})
    expect(reply?.ok).toBe(true)
    expect((reply!.result as { paths: string[] }).paths).toEqual(['notes/a.md'])
  })
})

describe('the windows\' own actions', () => {
  const editor = { kind: 'window' as const, role: 'editor' as const, n: 1 }
  const trusted = { kind: 'window' as const, role: 'trusted' as const, n: 1 }

  it('go to the runtime for opening the trusted window, Quit and Restart hetu, and the rest to the plugins manager', async () => {
    const served: string[] = []
    const { router, pluginsManager } = await joined({
      wire: { windows: { serve: async call => { served.push(call.action); return null }, takePress: () => null, first() {} } },
    })
    await pluginsManager.start()
    const way = windowWay(router, { editor, trusted })
    for (const action of ['app.openSecurity', 'app.quit']) expect((await way.ask('editor', action)).ok).toBe(true)
    expect((await way.ask('trusted', 'app.relaunch')).ok).toBe(true)
    expect((await way.ask('editor', 'editor.frame', { plugin: 'alpha', frame: 'board' })).ok).toBe(true)
    const url = 'hetu://alpha.views/0123456789abcdef0123456789abcdef/board.html'
    expect((await way.ask('editor', 'editor.frameGone', { url, navigated: true })).ok).toBe(true)
    expect(served).toEqual(['app.openSecurity', 'app.quit', 'app.relaunch', 'editor.frame', 'editor.frameGone'])
    expect((await way.ask('trusted', 'security.list')).ok).toBe(true)
  })

  // The trusted window's half of the wiring as main.ts makes it: the page's word and the presses go to the window
  const wiredTo = (window: TrustedWindow, serve: Served = async () => null): WireOptions['windows'] => ({
    serve: async call => (call.action === 'app.drawn' ? window.drew(call.caller, call.args as DrawnWord) : serve(call)),
    takePress: caller => window.takePress(caller),
    first: request => window.first(request),
  })
  const skip = { kind: 'skipVerification', on: true }

  // The joined core with a trusted window on a clock moved by hand, its page and its human
  async function atWindow(options: Omit<Parameters<typeof joined>[0] & object, 'wire'> & { serve?: Served, quitting?: () => boolean, confirmDelayMs?: number } = {}) {
    const { serve, quitting, confirmDelayMs, ...rest } = options
    const seen = seenWindow(quitting)
    const parts = await joined({ ...rest, wire: { windows: wiredTo(seen.window, serve), confirmDelayMs: confirmDelayMs ?? 0 } })
    const way = windowWay(parts.router, { trusted, editor })
    const requests = async () => ((await way.ask('trusted', 'security.list')).result as { requests: { id: string, kind: string }[] }).requests
    const skips = async () => ((await way.ask('trusted', 'security.list')).result as { switches: { skipVerification: boolean } }).switches.skipVerification
    return {
      ...seen, ...parts, way, requests, skips,
      confirm: (requestId: string, draw = 1) => way.ask('trusted', 'security.confirm', { requestId, draw }),
      ask: (change: object, from: 'trusted' | 'editor' = 'editor') => way.ask(from, 'security.request', { change }),
      // The page draws the request as the draw named and says so over the bridge
      draws: async (request: string | null, draw = 1) => {
        const word = { showing: 0, draw, request, painted: true }
        const { showing } = (await way.ask('trusted', 'app.drawn', word)).result as { showing: number }
        return (await way.ask('trusted', 'app.drawn', { ...word, showing })).result
      },
    }
  }
  const heldId = (reply: { result?: unknown }) => (reply.result as { held: string }).held

  it('count a Confirm only by a press on its request, taken from the window', async () => {
    const { pluginsManager, ask, confirm, open: opens, draws, pass, click, skips } = await atWindow()
    await pluginsManager.start()
    const id = heldId(await ask(skip))
    opens()
    await draws(id)
    pass(5000)
    expect((await confirm(id)).refusal).toMatchObject({ code: 'throttled' })
    click()
    expect((await confirm(id)).ok).toBe(true)
    expect(await skips()).toBe(true)
  })

  it.each([
    ['confirmOff on', { before: (booted: Booted) => { booted.state.switches.confirmOff = true } }],
    ['the security view off', { before: (booted: Booted) => { booted.state.switches.off.push('security-view') } }],
  ])('apply a request at once with %s only with a press behind it, 200 ms after the drawing (D-768, EP-88)', async (_name, options) => {
    const { pluginsManager, ask, open: opens, draws, drew, pass, click, skips } = await atWindow(options)
    await pluginsManager.start()
    opens()
    await draws(null)
    pass(5000)
    expect((await ask(skip, 'trusted')).refusal).toMatchObject({ code: 'throttled' })
    // A new staging is a new drawing, so a press made before it installs nothing
    click()
    drew({ draw: 2, request: null, painted: false })
    expect((await ask(skip, 'trusted')).refusal).toMatchObject({ code: 'throttled' })
    await draws(null, 2)
    pass(INPUT_DELAY_MS - 1)
    click()
    expect((await ask(skip, 'trusted')).refusal).toMatchObject({ code: 'throttled' })
    expect(await skips()).toBe(false)
    pass(1)
    click()
    expect((await ask(skip, 'trusted')).result).toEqual({ applied: true })
  })

  it('hold a request with no press behind it for its Confirm, which needs one of its own (D-768)', async () => {
    const { pluginsManager, ask, confirm, open: opens, draws, pass, click } = await atWindow()
    await pluginsManager.start()
    const id = heldId(await ask(skip, 'trusted'))
    opens()
    await draws(id)
    pass(5000)
    expect((await confirm(id)).refusal).toMatchObject({ code: 'throttled' })
    // A press that made a held request is spent on it
    click()
    expect((await ask(skip, 'trusted')).result).toEqual({ held: id })
    expect((await confirm(id)).refusal).toMatchObject({ code: 'throttled' })
    click()
    expect((await confirm(id)).ok).toBe(true)
  })

  // With no wait for the second here, so only its own request keeps a press made before from the next one
  it.each(['on', 'off'] as const)('take no press made before a request was first in line, the security view %s (D-800)', async view => {
    const { pluginsManager, ask, confirm, requests, open: opens, draws, pass, click } = await atWindow({
      // Found with no approval, so the core raises one for each
      prepare: async dataDir => {
        for (const id of ['alpha', 'beta']) await writeFolder(path.join(dataDir, 'plugins', id), filesFor(workerManifest(id)))
      },
      before: booted => { if (view === 'off') booted.state.switches.off.push('security-view') },
    })
    opens()
    await draws(null)
    pass(5000)

    // A new one comes first
    click()
    await pluginsManager.start()
    const [first, second] = (await requests()).map(one => one.id)
    expect((await confirm(first!)).refusal).toMatchObject({ code: 'throttled' })
    // The one before it goes, with a second click's press still unspent
    await draws(first!, 2)
    pass(5000)
    click()
    const confirmed = confirm(first!, 2)
    click()
    expect((await confirmed).ok).toBe(true)
    expect((await requests()).map(one => one.id)).toEqual([second])
    expect((await confirm(second!, 2)).refusal).toMatchObject({ code: 'throttled' })
    // Pressed once it is first and drawn. A press spent on a request that is gone counts for no other
    await draws(second!, 3)
    pass(5000)
    click()
    expect((await confirm('gone', 3)).refusal).toMatchObject({ code: 'not-found' })
    expect((await confirm(second!, 3)).refusal).toMatchObject({ code: 'throttled' })
    click()
    expect((await confirm(second!, 3)).ok).toBe(true)

    // One raised behind the first takes nothing from a press for the first
    if (view === 'off') return
    const ahead = heldId(await ask(skip))
    await draws(ahead, 4)
    pass(5000)
    click()
    await ask({ kind: 'confirmOff', on: true })
    expect((await confirm(ahead, 4)).ok).toBe(true)
  })

  // By main's clock it had waited its second long before the window opened, so only the page's greying held it
  it('refuse a Confirm on a request that waited an hour with no window open until it was seen for 1 s (EP-88)', async () => {
    const { pluginsManager, ask, confirm, open: opens, draws, pass, click, skips } = await atWindow({ confirmDelayMs: FIRST_IN_LINE_MS })
    await pluginsManager.start()
    const id = heldId(await ask(skip))
    pass(3_600_000)
    opens()
    expect(await draws(id)).toMatchObject({ input: INPUT_DELAY_MS, confirm: FIRST_IN_LINE_MS })
    for (const ms of [INPUT_DELAY_MS, FIRST_IN_LINE_MS - INPUT_DELAY_MS - 1]) {
      pass(ms)
      click()
      expect((await confirm(id)).refusal).toMatchObject({ code: 'throttled' })
    }
    expect(await skips()).toBe(false)
    pass(1)
    click()
    expect((await confirm(id)).ok).toBe(true)
  })

  it('refuse a Confirm whose click waited while main was stuck, for the 200 ms and for the second (EP-88)', async () => {
    const { pluginsManager, ask, confirm, open: opens, draws, pass, stall, click, skips } = await atWindow({ confirmDelayMs: FIRST_IN_LINE_MS })
    await pluginsManager.start()
    const id = heldId(await ask(skip))
    opens()
    await draws(id)
    pass(20)
    stall(400, click)
    expect((await confirm(id)).refusal).toMatchObject({ code: 'throttled' })
    pass(500)
    stall(5000, click)
    expect((await confirm(id)).refusal).toMatchObject({ code: 'throttled' })
    expect(await skips()).toBe(false)
  })

  it('refuse a Confirm naming a drawing other than the one its press saw, whichever is newer (EP-88)', async () => {
    const { pluginsManager, ask, confirm, open: opens, draws, pass, click, skips } = await atWindow()
    await pluginsManager.start()
    const id = heldId(await ask(skip))
    opens()
    await draws(id, 2)
    // Main's word of draw 3 got lost, then a Confirm of a drawing that went
    for (const draw of [3, 1]) {
      pass(5000)
      click()
      expect((await confirm(id, draw)).refusal).toMatchObject({ code: 'throttled' })
    }
    expect(await skips()).toBe(false)
    click()
    expect((await confirm(id, 2)).ok).toBe(true)
  })

  it('hold a Confirm for its own press and the whole second with the security view off (EP-88)', async () => {
    const { pluginsManager, confirm, requests, open: opens, draws, pass, click } = await atWindow({
      prepare: dataDir => writeFolder(path.join(dataDir, 'plugins', 'alpha'), filesFor(workerManifest('alpha'))),
      before: booted => { booted.state.switches.off.push('security-view') },
      confirmDelayMs: FIRST_IN_LINE_MS,
    })
    await pluginsManager.start()
    const id = (await requests())[0]!.id
    opens()
    // The page draws no Confirm yet, so its press saw none
    await draws(null)
    pass(5000)
    click()
    expect((await confirm(id)).refusal).toMatchObject({ code: 'throttled' })
    // What the page holds its Confirm grey by is the same with the view off
    expect(await draws(id, 2)).toMatchObject({ input: INPUT_DELAY_MS, confirm: FIRST_IN_LINE_MS })
    for (const ms of [INPUT_DELAY_MS - 1, 1, FIRST_IN_LINE_MS - INPUT_DELAY_MS - 1]) {
      pass(ms)
      click()
      expect((await confirm(id, 2)).refusal).toMatchObject({ code: 'throttled' })
    }
    pass(1)
    expect(await draws(id, 2)).toMatchObject({ input: 0, confirm: 0 })
    click()
    expect((await confirm(id, 2)).ok).toBe(true)
  })

  const folder = path.resolve('/notes/picked')

  // The OS dialog closing gives the trusted window focus again, which restarts its input delay. A request the page sent
  // with the folder then was refused throttled, so no folder could be picked
  it('hold the folder picked in main\'s dialog for its Confirm, though closing the dialog restarted the input delay', async () => {
    const parts: { made: Awaited<ReturnType<typeof atWindow>> | null } = { made: null }
    const dialog: FolderDialog = async () => {
      parts.made!.windows[0]!.emit('focus')
      return { canceled: false, filePaths: [folder] }
    }
    parts.made = await atWindow({
      serve: async call => (call.action === 'app.pickFolder' ? pickFolder(parts.made!.window, dialog, change => parts.made!.pluginsManager.request(change, call)) : null),
    })
    const { pluginsManager, way, ask, confirm, requests, open: opens, draws, pass, click } = parts.made
    await pluginsManager.start()
    opens()
    await draws(null)
    // The folder picked waits for the Confirm, so the pick itself is not held by the delay
    const held = heldId(await way.ask('trusted', 'app.pickFolder'))
    expect(typeof held).toBe('string')
    expect(await requests()).toMatchObject([{ id: held, kind: 'luoshu.pick' }])
    // The delay the dialog restarted still holds the Confirm, and a request waits for one of its own
    await draws(held, 2)
    expect((await ask(skip, 'trusted')).ok).toBe(true)
    pass(INPUT_DELAY_MS - 1)
    click()
    expect((await confirm(held, 2)).refusal).toMatchObject({ code: 'throttled' })
    pass(1)
    // The Confirm needs a press of its own
    expect((await confirm(held, 2)).refusal).toMatchObject({ code: 'throttled' })
    click()
    expect((await confirm(held, 2)).ok).toBe(true)
    expect(((await way.ask('trusted', 'security.list')).result as { luoshu: string | null }).luoshu).toBe(folder)
  })

  // The dialog stays open as long as the human likes, so the click that opened it is taken as the call arrives
  it('apply the folder picked at once with confirmOff on, however long the dialog stayed open', async () => {
    const parts: { made: Awaited<ReturnType<typeof atWindow>> | null } = { made: null }
    const dialog: FolderDialog = async () => {
      parts.made!.pass(10 * 60_000)
      parts.made!.windows[0]!.emit('focus')
      return { canceled: false, filePaths: [folder] }
    }
    parts.made = await atWindow({
      before: booted => { booted.state.switches.confirmOff = true },
      serve: async call => (call.action === 'app.pickFolder' ? pickFolder(parts.made!.window, dialog, change => parts.made!.pluginsManager.request(change, call)) : null),
    })
    const { pluginsManager, way, open: opens, draws, pass, click } = parts.made
    await pluginsManager.start()
    opens()
    await draws(null)
    // A press in the delay behind it counts for nothing, since the folder picked would apply at once
    click()
    expect((await way.ask('trusted', 'app.pickFolder')).refusal).toMatchObject({ code: 'throttled' })
    pass(INPUT_DELAY_MS)
    expect((await way.ask('trusted', 'app.pickFolder')).refusal).toMatchObject({ code: 'throttled' })
    click()
    expect((await way.ask('trusted', 'app.pickFolder')).result).toEqual({ applied: true })
  })

  // The floor looks as the pick is asked for, and the human can switch the Confirms off while the dialog is open
  it.each([['with no press', false], ['with a press', true]] as const)('apply a folder picked at once only where the pick came with a press, Confirms switched off while its dialog was open, %s', async (_name, pressed) => {
    const parts: { made: Awaited<ReturnType<typeof atWindow>> | null, booted: Booted | null } = { made: null, booted: null }
    const dialog: FolderDialog = async () => {
      parts.booted!.state.switches.confirmOff = true
      return { canceled: false, filePaths: [folder] }
    }
    parts.made = await atWindow({
      before: booted => { parts.booted = booted },
      serve: async call => (call.action === 'app.pickFolder' ? pickFolder(parts.made!.window, dialog, change => parts.made!.pluginsManager.request(change, call)) : null),
    })
    const { pluginsManager, way, requests, open: opens, draws, pass, click } = parts.made
    await pluginsManager.start()
    opens()
    await draws(null)
    pass(INPUT_DELAY_MS)
    if (pressed) click()
    const reply = await way.ask('trusted', 'app.pickFolder')
    if (pressed) expect(reply.result).toEqual({ applied: true })
    else expect(await requests()).toMatchObject([{ id: heldId(reply), kind: 'luoshu.pick' }])
  })

  // A click still on its way as hetu quits. The request stays held and ends with the run, as one nobody answered does
  it('leave a change that waited for its Confirm unapplied when the Confirm comes after a quit started (EP-23.21)', async () => {
    let quitting = false
    const { pluginsManager, ask, confirm, requests, skips, open: opens, draws, pass, click } = await atWindow({ quitting: () => quitting })
    await pluginsManager.start()
    opens()
    const id = heldId(await ask(skip, 'trusted'))
    await draws(id)
    pass(5000)
    click()
    quitting = true
    expect((await confirm(id)).refusal).toMatchObject({ code: 'throttled' })
    expect([await requests(), await skips()]).toMatchObject([[{ id }], false])
    // The same press counts with no quit under way, so the quit alone refused it
    quitting = false
    expect((await confirm(id)).ok).toBe(true)
    expect([await requests(), await skips()]).toEqual([[], true])
  })

  it('ask for nothing when the human cancels the folder dialog', async () => {
    const asked: unknown[] = []
    const dialog: FolderDialog = async () => ({ canceled: true, filePaths: [] })
    const parts: { made: Awaited<ReturnType<typeof atWindow>> | null } = { made: null }
    parts.made = await atWindow({
      serve: async call => (call.action === 'app.pickFolder' ? pickFolder(parts.made!.window, dialog, async change => { asked.push(change); return null }) : null),
    })
    await parts.made.pluginsManager.start()
    parts.made.open()
    expect((await parts.made.way.ask('trusted', 'app.pickFolder')).result).toBeNull()
    expect(asked).toEqual([])
  })

  // Main opens the trusted window on its startup flow at start while this holds
  it('say the startup flow is due until the plugin folder holds a plugin, approved or not', async () => {
    const bare = await joined()
    await bare.pluginsManager.start()
    expect(bare.pluginsManager.startupDue()).toBe(true)
    const viewed = await joined({
      folder: { tiles: filesFor(workerManifest('tiles', { capabilities: [{ type: 'ui.view' }] })) },
      entries: { tiles: { granted: [{ type: 'ui.view' }] } },
    })
    await viewed.pluginsManager.start()
    expect(viewed.pluginsManager.startupDue()).toBe(false)
    const found = await joined({ folder: { tiles: filesFor(workerManifest('tiles', { capabilities: [{ type: 'ui.view' }] })) } })
    await found.pluginsManager.start()
    expect(found.pluginsManager.startupDue()).toBe(false)
  })

  it('leave opening windows, Quit and Restart hetu unavailable with no runtime to serve them', async () => {
    const { router, pluginsManager } = await joined()
    await pluginsManager.start()
    const way = windowWay(router, { editor })
    expect((await way.ask('editor', 'app.quit')).refusal).toMatchObject({ code: 'unavailable' })
  })
})

describe('a failing log', () => {
  // How long the oldest unwritten record may wait before the log counts as failing. The test lets a record age past it,
  // since the limit is a fact of the code under test and no event says it has passed
  const LOG_FAIL_MS = 100
  it('quits hetu to start it again once its oldest record waited logFailMs unwritten', async () => {
    const failures: unknown[] = []
    const { pluginsManager, runtime } = await joined({
      folder: { alpha: filesFor(workerManifest('alpha')) },
      before: booted => {
        booted.state.switches.limits.all.logFailMs = LOG_FAIL_MS
        Object.defineProperty(booted.log, 'healthy', { get: () => false })
        booted.log.appendMany = async () => { throw new Error('disk full') }
      },
      wire: { onFailure: failure => { failures.push(failure) } },
    })
    await pluginsManager.start()
    await runtime.half('alpha').ask('luoshu.read', { path: 'notes/a.md' })
    await new Promise(resolve => setTimeout(resolve, LOG_FAIL_MS + 50))
    await runtime.half('alpha').ask('luoshu.read', { path: 'notes/b.md' })
    await until(() => failures.length > 0)
    expect(failures).toEqual([{ action: 'relaunch', control: 'log', reason: 'log-failing' }])
  })
})

// #101: every switch keeps this design's fail-safe default and none has an
// off state of its own. What a call answers with each core module switched off, through the joined core, mostly
// against a gate that refuses everything, so a call that passes shows the gate was skipped
describe('the off states', () => {
  // The time each core joined here may take. Starting one took up to about 5 s on a shared Windows runner against
  // vitest's 5 s, so each gets four times that
  const JOIN_MS = 20_000
  async function switchedOff(off: string[], decides: 'refuses' | 'item-off' | 'allows' = 'refuses') {
    const luoshu = new FakeLuoshu()
    luoshu.files.set('notes/a.md', 'x')
    const gate = gateDeciding((_access, view) => decides === 'allows'
      ? { allow: true, view }
      : { allow: false, code: decides === 'item-off' ? 'switched-off' : 'not-granted', view })
    const parts = await joined({
      folder: { alpha: filesFor(workerManifest('alpha')) },
      modules: { gate, luoshu: luoshuModule(luoshu) },
      before: booted => { booted.state.switches.off = off as typeof booted.state.switches.off },
    })
    await parts.pluginsManager.start()
    await parts.pluginsManager.settled()
    return parts
  }
  const read = async (parts: Awaited<ReturnType<typeof switchedOff>>) => {
    const reply = await parts.runtime.half('alpha').ask('luoshu.read', { path: 'notes/a.md' })
    return reply?.ok === true ? 'passes' : code(reply!)
  }

  it.each([
    ['nothing switched off: the gate decides', [], 'not-granted'],
    ['the gate: a call with power passes, still recorded', ['gate'], 'passes'],
    ['the gate and the luoshu: unavailable, since no switch gives a power the framework lacks', ['gate', 'luoshu'], 'unavailable'],
  ])('with %s', async (_name, off, answer) => {
    expect(await read(await switchedOff(off))).toBe(answer)
  }, JOIN_MS)

  // The gate is asked first, so the luoshu's own state shows once the gate allows
  it('with the luoshu: its calls answer unavailable once the gate allowed them', async () => {
    expect(await read(await switchedOff(['luoshu'], 'allows'))).toBe('unavailable')
  }, JOIN_MS)

  // Decision 12: allowing all means all, so a per-item switch lapses while the gate is off
  it('lets the per-item switches lapse with the gate off', async () => {
    expect(await read(await switchedOff([], 'item-off'))).toBe('switched-off')
    expect(await read(await switchedOff(['gate'], 'item-off'))).toBe('passes')
  }, 2 * JOIN_MS)

  it('records the call that passed with the gate off', async () => {
    const parts = await switchedOff(['gate'])
    await read(parts)
    await parts.recording.flush()
    const records = await coreRecords(parts.dataDir)
    expect(records.filter(record => record.event === 'audit.call' && record.action === 'luoshu.read')).toMatchObject([{ gate: 'off', code: null }])
  }, JOIN_MS)
})

// The real http host runs through the SDK on the fake runtime's port and mcp is a plugin-folder worker holding
// door.handle the test answers for, approved unsigned by its hash. A request through a seam that names a client reaches
// mcp as door.handle from http's host half on behalf of that client
describe('the door through the joined core', () => {
  const callMcp = { type: 'plugin.call' as const, targets: ['mcp'] }
  const role = { type: 'door.handle' as const }
  const seam = (text: string | null) => (text === 'Bearer good-token' ? { client: 'https://client.example/metadata#1' } : null)

  async function freePort(): Promise<number> {
    const server = net.createServer()
    await new Promise<void>(resolve => server.listen({ host: '127.0.0.1', port: 0 }, resolve))
    const { port } = server.address() as AddressInfo
    await new Promise(resolve => server.close(resolve))
    return port
  }

  function post(port: number, body: string): Promise<{ status: number, body: string }> {
    return new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1', port, method: 'POST', path: '/mcp', agent: false,
        headers: { Authorization: 'Bearer good-token', 'Mcp-Session-Id': 's-1', 'Content-Length': String(Buffer.byteLength(body)) },
      }, res => {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', chunk => { text += chunk })
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text }))
      })
      req.on('error', reject)
      req.end(body)
    })
  }

  const canConnect = (port: number) => new Promise<boolean>(resolve => {
    const socket = net.connect({ host: '127.0.0.1', port })
    socket.once('connect', () => { socket.destroy(); resolve(true) })
    socket.once('error', () => resolve(false))
  })

  // How mcp sits in the plugin folder: approved unsigned by its hash, unsigned with no allowUnsigned naming its hash, or
  // carrying the first-party signer an older build wrote with its hash approved
  type McpAs = 'approved' | 'unsigned' | 'first-party-signer'

  async function door(mcpAs: McpAs = 'approved') {
    const port = await freePort()
    // The gate's own decisions, so a test can tell a refusal at the gate from one at the action's from list
    const gate = createGate()
    const decisions: { caller: string, target: string | undefined, allow: boolean }[] = []
    const decide = gate.decide.bind(gate)
    gate.decide = access => {
      const decision = decide(access)
      if (access.caller.kind === 'plugin') decisions.push({ caller: access.caller.id, target: access.scope.target, allow: 'allow' in decision && decision.allow })
      return decision
    }
    const parts = await joined({
      door: DOOR_CODE,
      folder: {
        beta: filesFor(workerManifest('beta', { capabilities: [callMcp] })),
        mcp: filesFor(workerManifest('mcp', { capabilities: [role] })),
      },
      entries: { beta: { granted: [callMcp] }, mcp: { granted: [role], signer: mcpAs === 'first-party-signer' ? 'hetu first-party' : null } },
      prepare: async dataDir => {
        const allowUnsigned = [await hashOf(path.join(dataDir, 'plugins', 'beta'))]
        if (mcpAs !== 'unsigned') allowUnsigned.push(await hashOf(path.join(dataDir, 'plugins', 'mcp')))
        await new StateStore(dataDir).writeSwitches({ ...defaultSwitches(), allowUnsigned })
      },
      modules: { gate },
      behave: {
        'mcp-http-handler': {
          utility: start => {
            const port_ = start.port as MessagePort
            run(httpPlugin({ port, token: seam }), { post: message => port_.postMessage(message), listen: next => { port_.on('message', next) } })
          },
        },
      },
    })
    await parts.pluginsManager.start()
    await parts.pluginsManager.settled()
    return { ...parts, port, decisions }
  }

  it('hands a request that passed to the folder mcp as http\'s host half on behalf of the seam\'s client', async () => {
    const { pluginsManager, runtime, port } = await door()
    expect(pluginsManager.plugin('mcp-http-handler')).toMatchObject({ state: 'ready', place: 'utility' })
    expect(pluginsManager.plugin('mcp')).toMatchObject({ state: 'ready' })
    const mcp = runtime.half('mcp')
    const asked = post(port, 'not json {')
    await until(() => mcp.inbox.some(message => message.kind === 'call' && message.action === 'door.handle'))
    const delivered = mcp.inbox.find(message => message.kind === 'call' && message.action === 'door.handle')!
    expect(delivered.caller).toEqual({ kind: 'plugin', id: 'mcp-http-handler', half: 'host', incarnation: 1 })
    expect(delivered.onBehalf).toBe('https://client.example/metadata#1')
    expect(delivered.args).toEqual({ body: 'not json {', headers: { 'mcp-session-id': 's-1' } })
    mcp.send({ v: 1, kind: 'reply', callId: delivered.callId, ok: true, result: { status: 200, body: '{"jsonrpc":"2.0"}' } })
    expect(await asked).toEqual({ status: 200, body: '{"jsonrpc":"2.0"}' })
  })

  it.each([
    ['unsigned', 'unsigned'],
    ['first-party-signer', 'signer'],
  ] as const)('keeps the door shut while the folder mcp held %s is refused %s', async (mcpAs, reason) => {
    const { pluginsManager, runtime, port } = await door(mcpAs)
    expect(pluginsManager.plugin('mcp-http-handler')).toMatchObject({ state: 'ready', place: 'utility' })
    expect(reasonOf(pluginsManager, 'mcp')).toBe(reason)
    expect(pluginsManager.plugin('mcp')).toMatchObject({ state: 'refused' })
    await tick(200) // a door that refused to start has no event, so the test gives it time it would have taken to open
    expect(await canConnect(port)).toBe(false)
    expect(() => runtime.half('mcp')).toThrow()
  })

  // The human's own changes as the trusted window hands them to the plugins manager: mcp switched off, and its hash
  // taken off allowUnsigned, which refuses it unsigned
  const trusted = { kind: 'window' as const, role: 'trusted' as const, n: 1 }
  it.each([
    ['switched off', 'off', async () => ({ kind: 'plugin.off' as const, plugin: 'mcp' })],
    ['refused once its hash leaves allowUnsigned', 'refused', async (dataDir: string) => ({
      kind: 'allowUnsigned' as const, hash: await hashOf(path.join(dataDir, 'plugins', 'mcp')), on: false,
    })],
  ] as const)('closes the open door once the folder mcp is %s', async (_what, state, change) => {
    const { pluginsManager, port, dataDir } = await door()
    await until(() => pluginsManager.plugin('mcp')?.state === 'ready')
    await pollUntil(() => canConnect(port), { timeout: CORE_ANSWER, interval: 20, what: 'the door accepting a connection' })
    expect(await pluginsManager.request(await change(dataDir), trusted)).toEqual({ applied: true })
    await pluginsManager.settled()
    expect(pluginsManager.plugin('mcp')).toMatchObject({ state })
    await pollUntil(async () => !(await canConnect(port)), { timeout: CORE_ANSWER, interval: 20, what: 'the door closed to connections' })
  })

  // The floor admits only a utility half's call to the role, so neither a grant on mcp nor mcp's own action reaches it
  it('refuses another plugin\'s worker holding plugin.call on mcp at door.handle\'s floor, the gate never asked', async () => {
    const { runtime, decisions } = await door()
    const reply = await runtime.half('beta').ask('door.handle', { body: '{}', headers: {} }, CORE_ANSWER, { onBehalf: 'claude-code#1' })
    expect(code(reply!)).toBe('not-granted')
    expect(code((await runtime.half('beta').ask('mcp.handle', { body: '{}', headers: {} }))!)).toBe('not-found')
    expect(decisions.filter(decision => decision.caller === 'beta' && decision.target === undefined)).toEqual([])
    expect(runtime.half('mcp').inbox.filter(message => message.kind === 'call')).toEqual([])
  })
})
