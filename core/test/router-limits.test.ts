import { afterEach, describe, expect, it } from 'vitest'
import { coreModuleIds, doorId } from '../api/ids.ts'
import { defaultLimits } from '../api/limits.ts'
import { Limits } from '../backend/router/limits.ts'
import { createFloodControl } from '../backend/flood-control/flood-control.ts'
import type { HumanLimits } from '../api/policy-jobs.ts'
import type { Port } from '../backend/router/header.ts'
import { cleanup, code, editor, harness, tick, until, windowWay, worker } from './router-fakes.ts'

afterEach(cleanup)

describe('limits', () => {
  const human = (limits: Partial<HumanLimits>) => new Limits(() => ({ all: {}, plugins: {}, ...limits }))

  it('starts from core/api\'s limits', () => {
    const limits = human({})
    expect(limits.of('search', 'callsInFlight')).toBe(defaultLimits.callsInFlight)
    expect(limits.of(null, 'messagesPerSecond')).toBe(1000)
  })

  it('gives a plugin 30 s to start and the core\'s modules and the door 10 s, since hetu waits for those', () => {
    expect(human({}).of('search', 'readyMs')).toBe(30_000)
    for (const id of [...coreModuleIds, doorId]) expect(human({}).of(id, 'readyMs')).toBe(10_000)
    // Any other limit of a module is the one every plugin has
    expect(human({}).of('exec', 'callsInFlight')).toBe(defaultLimits.callsInFlight)
  })

  it('takes the human\'s start time for all for a core module too', () => {
    expect(human({ all: { readyMs: 60_000 } }).of('gate', 'readyMs')).toBe(60_000)
    expect(human({ all: { readyMs: 5000 } }).of('gate', 'readyMs')).toBe(5000)
  })

  it('takes the human\'s value for the plugin over the one for all, raising or lowering, and only the one for all for a window', () => {
    const limits = human({ all: { callsInFlight: 128 }, plugins: { search: { callsInFlight: 8 } } })
    expect(limits.of('search', 'callsInFlight')).toBe(8)
    expect(limits.of('git', 'callsInFlight')).toBe(128)
    expect(limits.of(null, 'callsInFlight')).toBe(128)
  })

  it.each([0, -1, 1.5, '64', null, Number.POSITIVE_INFINITY])('ignores a human value of %j', value => {
    const limits = human({ all: { callsInFlight: value as number }, plugins: { search: { callsInFlight: value as number } } })
    expect(limits.of('search', 'callsInFlight')).toBe(64)
  })

  it('reads only a table\'s own values', () => {
    const plugins = Object.create({ search: { callsInFlight: 1000 } })
    expect(human({ plugins }).of('search', 'callsInFlight')).toBe(64)
  })

  it('falls back to the limits when the state can not be read', () => {
    const limits = new Limits(() => { throw new Error('no state') })
    expect(limits.of('search', 'resultBytes')).toBe(defaultLimits.resultBytes)
  })
})

// A window that lowered a value for all locked the trusted window out of every request. The values for all
// reach windows only where they raise the fixed value, while the core-wide ones follow the human either way
describe('the limits a window runs on', () => {
  const human = (all: Record<string, number>) => new Limits(() => ({ all, plugins: {} }))

  it('never go below the fixed value for a window, so no lowered value locks the trusted window out', () => {
    const limits = human({ argumentBytes: 8, bytesInFlight: 1, messagesPerSecond: 1, callDeadlineMs: 1 })
    for (const name of ['argumentBytes', 'bytesInFlight', 'messagesPerSecond', 'callDeadlineMs'] as const) {
      expect(limits.of(null, name)).toBe(defaultLimits[name])
    }
  })

  it('take a value for all that raises the fixed value', () => {
    expect(human({ argumentBytes: 4 * 1024 * 1024 }).of(null, 'argumentBytes')).toBe(4 * 1024 * 1024)
  })

  it('leave the core-wide ones to the human both ways', () => {
    const limits = human({ auditQueue: 5, coreRecordBacklog: 7, logFailMs: 60_000 })
    expect([limits.of(null, 'auditQueue'), limits.of(null, 'coreRecordBacklog'), limits.of(null, 'logFailMs')]).toEqual([5, 7, 60_000])
  })

  it('still give a plugin the lowered value for all', () => {
    expect(human({ argumentBytes: 8 }).of('search', 'argumentBytes')).toBe(8)
  })
})

describe('the ceiling', () => {
  it('throttles a caller past its calls in flight before the gate hears of it', async () => {
    const { connect, pluginsManager, gate } = harness()
    pluginsManager.sandboxed('git', { log: {} })
    gate.grants.search = [{ type: 'plugin.call', targets: ['git'] }]
    pluginsManager.human.plugins.search = { callsInFlight: 2 }
    const search = connect(worker('search'))
    const git = connect(worker('git'))
    const first = search.call('git.log')
    search.call('git.log')
    await tick(10)
    const asked = gate.asked.length
    expect(asked).toBe(4)
    expect(code(await search.ask('git.log'))).toBe('throttled')
    expect(gate.asked).toHaveLength(asked)
    const [got] = git.inbox.filter(message => message.kind === 'call')
    git.answer(got.callId, null)
    await search.reply(first)
    expect((await search.ask('core.self')).ok).toBe(true)
  })

  it('throttles a caller past its bytes in flight', async () => {
    const { connect, pluginsManager } = harness()
    pluginsManager.policyJobs.gate = 'off'
    pluginsManager.sandboxed('git', { log: {} })
    pluginsManager.human.plugins.search = { bytesInFlight: 1000 }
    const search = connect(worker('search'))
    connect(worker('git'))
    search.call('git.log', 'x'.repeat(600))
    await tick(10)
    expect(code(await search.ask('git.log', 'y'.repeat(600)))).toBe('throttled')
    expect((await search.ask('core.self')).ok).toBe(true)
  })

  it('charges a sub-call to the root of its parent links as well as to its caller', async () => {
    const { connect, pluginsManager } = harness()
    pluginsManager.policyJobs.gate = 'off'
    pluginsManager.sandboxed('scribe', { handle: {} })
    pluginsManager.sandboxed('git', { log: {} })
    pluginsManager.human.plugins['mcp-http-handler'] = { callsInFlight: 2 }
    const http = connect(worker('mcp-http-handler'))
    const scribe = connect(worker('scribe'))
    connect(worker('git'))
    http.call('scribe.handle')
    const parent = await scribe.delivered('scribe.handle')
    const one = scribe.call('git.log', undefined, { parent: parent.callId })
    await tick(10)
    expect(scribe.repliesTo(one)).toEqual([])
    // http holds two now, its own and the sub-call
    expect(code(await scribe.ask('git.log', undefined, { parent: parent.callId }))).toBe('throttled')
    expect(code(await http.ask('scribe.handle'))).toBe('throttled')
    // scribe's own calls are charged to scribe only
    scribe.call('git.log')
    await tick(10)
    expect(scribe.inbox.filter(message => message.kind === 'reply' && (message.refusal as { code?: string } | undefined)?.code === 'throttled')).toHaveLength(1)
  })

  it('frees the bytes of a call that ended while another is still in flight', async () => {
    const { connect, pluginsManager } = harness()
    pluginsManager.policyJobs.gate = 'off'
    pluginsManager.sandboxed('git', { log: {} })
    pluginsManager.human.plugins.search = { bytesInFlight: 1000 }
    const search = connect(worker('search'))
    const git = connect(worker('git'))
    const first = search.call('git.log', 'x'.repeat(600))
    search.call('git.log')
    const got = await git.delivered('git.log')
    git.answer(got.callId, null)
    await search.reply(first)
    const third = search.call('git.log', 'y'.repeat(600))
    await tick(20)
    expect(search.repliesTo(third)).toEqual([])
    expect(git.inbox.filter(message => message.kind === 'call')).toHaveLength(3)
  })

  // A window runs on the fixed ceiling, which a value for all lowered by mistake can't take below
  it('keeps a ceiling per window at the fixed value', async () => {
    const { router, connect, pluginsManager } = harness()
    pluginsManager.policyJobs.gate = 'off'
    pluginsManager.sandboxed('git', { log: {} })
    pluginsManager.human.all = { callsInFlight: 1 }
    const git = connect(worker('git'))
    const way = windowWay(router, { 'editor-1': editor, 'editor-2': { kind: 'window', role: 'editor', n: 2 } })
    for (let id = 100; id < 100 + defaultLimits.callsInFlight; id++) way.post('editor-1', { v: 1, kind: 'call', id, action: 'git.log', args: {} })
    for (let waited = 0; git.inbox.filter(message => message.kind === 'call').length < defaultLimits.callsInFlight; waited++) {
      if (waited > 200) throw new Error('the calls never arrived')
      await tick(5)
    }
    expect((await way.ask('editor-2', 'core.self')).ok).toBe(true)
    expect(code(await way.ask('editor-1', 'core.self'))).toBe('throttled')
  })

  it('keeps one ceiling across a plugin\'s halves', async () => {
    const { connect, pluginsManager } = harness()
    pluginsManager.policyJobs.gate = 'off'
    pluginsManager.sandboxed('git', { log: {} })
    pluginsManager.human.plugins.search = { callsInFlight: 1 }
    const search = connect(worker('search'))
    const panel = connect({ kind: 'plugin', id: 'search', half: 'panel', incarnation: 1 })
    connect(worker('git'))
    search.call('git.log')
    await tick(10)
    expect(code(await panel.ask('git.log'))).toBe('throttled')
  })
})

describe('the rate', () => {
  it('drops one over the rate with no reply and starts again each second', async () => {
    let clock = 1_000_000
    const { connect, pluginsManager } = harness({ clock: () => clock })
    pluginsManager.human.plugins.search = { messagesPerSecond: 5 }
    const search = connect(worker('search'))
    const ids = Array.from({ length: 8 }, () => search.call('core.self'))
    await search.reply(ids[4])
    await tick(20)
    expect(ids.map(id => search.repliesTo(id).length)).toEqual([1, 1, 1, 1, 1, 0, 0, 0])
    clock += 1000
    const more = Array.from({ length: 6 }, () => search.call('core.self'))
    await search.reply(more[4])
    await tick(20)
    expect(search.repliesTo(more[5])).toEqual([])
    expect(more.slice(0, 5).map(id => search.repliesTo(id).length)).toEqual([1, 1, 1, 1, 1])
  })

  it('counts a message that could not be read against the rate', async () => {
    const clock = 1_000_000
    const { router, pluginsManager } = harness({ clock: () => clock })
    pluginsManager.human.plugins.search = { messagesPerSecond: 1 }
    const listeners: Record<string, (value: unknown) => void> = {}
    const sent: unknown[] = []
    const port: Port = {
      postMessage: message => { sent.push(message) },
      start: () => {},
      close: () => {},
      on: (event, listener) => { listeners[event] = listener },
    }
    router.register(port, worker('search'))
    listeners.messageerror(undefined)
    listeners.message({ v: 1, kind: 'call', id: 1, action: 'core.self', args: {} })
    await tick()
    expect(sent).toEqual([])
  })

  it('counts every message, not only calls', async () => {
    const clock = 1_000_000
    const { connect, pluginsManager } = harness({ clock: () => clock })
    pluginsManager.human.plugins.search = { messagesPerSecond: 3 }
    const search = connect(worker('search'))
    search.post({ v: 1, kind: 'pong' })
    search.post({ v: 1, kind: 'cancel', id: 99 })
    search.post({ v: 2, kind: 'call' })
    const id = search.call('core.self')
    await tick(20)
    expect(search.repliesTo(id)).toEqual([])
  })

  // Past the fixed flood cap too, since a window's way is never closed and a value for all can't lower its rate
  it('answers a window\'s calls over the rate throttled, never run and never closing its way in', async () => {
    const clock = 1_000_000
    const { router, pluginsManager } = harness({ clock: () => clock })
    pluginsManager.human.all = { messagesPerSecond: 2, floodMs: 1000, floodFactor: 1 }
    const way = windowWay(router, { 'editor-1': editor })
    const sent = defaultLimits.messagesPerSecond * defaultLimits.floodFactor + 10
    for (let i = 1; i <= sent; i++) way.post('editor-1', { v: 1, kind: 'call', id: i, action: 'core.self', args: {} })
    await tick(50)
    // Each once, so nothing in the page waits for good
    expect(way.replies.map(reply => reply.id as number).sort((a, b) => a - b)).toEqual(Array.from({ length: sent }, (_, n) => n + 1))
    expect(way.replies.filter(reply => reply.ok && (reply.id as number) > defaultLimits.messagesPerSecond)).toEqual([])
    expect(way.replies.find(reply => reply.id === sent)).toEqual({ v: 1, kind: 'reply', id: sent, ok: false, refusal: { code: 'throttled' } })
    expect(pluginsManager.crashes).toEqual([])
  })

  it('answers nothing over the rate that is no call of a window, nor anything past the flood cap', async () => {
    const { router } = harness({ clock: () => 1_000_000 })
    const way = windowWay(router, { 'editor-1': editor })
    const post = (count: number, message: (n: number) => unknown) => {
      for (let n = 0; n < count; n++) way.post('editor-1', message(n))
    }
    post(defaultLimits.messagesPerSecond, () => ({ v: 1, kind: 'ack', seq: 1 }))
    const hostile = { v: 1, kind: 'call', get id(): number { throw new Error('read') } }
    for (const message of [{ v: 1, kind: 'ack', seq: 1 }, { v: 1, kind: 'call', id: 'x' }, { v: 1, kind: 'call' }, { v: 2, kind: 'call', id: 1 }, null, 'call', hostile]) way.post('editor-1', message)
    await tick(5) // nothing answers, so no event ends this: some turns for a reply sent wrongly
    expect(way.replies).toEqual([])
    post(defaultLimits.messagesPerSecond * defaultLimits.floodFactor * defaultLimits.floodMs / 1000, () => ({ v: 1, kind: 'ack', seq: 1 }))
    way.post('editor-1', { v: 1, kind: 'call', id: 7, action: 'core.self', args: {} })
    await tick(5) // nothing answers, so no event ends this: some turns for a reply sent wrongly
    expect(way.replies).toEqual([])
  })

  it('keeps a window\'s way in open past the fixed flood cap and answers it once the windows start again', async () => {
    let clock = 1_000_000
    const { router, pluginsManager } = harness({ clock: () => clock })
    const way = windowWay(router, { 'editor-1': editor })
    const cap = defaultLimits.messagesPerSecond * defaultLimits.floodFactor * defaultLimits.floodMs / 1000
    for (let i = 0; i <= cap + 10; i++) way.post('editor-1', { v: 1, kind: 'pong' })
    clock += defaultLimits.floodMs + 1000
    expect((await way.ask('editor-1', 'core.self')).ok).toBe(true)
    expect(pluginsManager.crashes).toEqual([])
  })
})

describe('the flood cap', () => {
  it('closes the port, reports the plugin crashed with flood once and answers what it held crashed', async () => {
    const clock = 1_000_000
    const { connect, pluginsManager, gate } = harness({ clock: () => clock })
    pluginsManager.sandboxed('search', { query: {} })
    gate.grants.scribe = [{ type: 'plugin.call', targets: ['search'] }]
    pluginsManager.human.plugins.search = { messagesPerSecond: 2, floodMs: 1000 }
    const scribe = connect(worker('scribe'))
    const search = connect(worker('search'))
    const id = scribe.call('search.query')
    await search.delivered('search.query')
    const closed = new Promise(resolve => search.port.once('close', resolve))
    for (let i = 0; i < 21; i++) search.post({ v: 1, kind: 'pong' })
    await closed
    expect(code(await scribe.reply(id))).toBe('crashed')
    await tick(20)
    expect(pluginsManager.crashes).toEqual([{ caller: worker('search'), reason: 'flood' }])
    // Only the first 2 of the first second reached the plugins manager
    expect(pluginsManager.lifecycle).toHaveLength(2)
  })

  it('stays under the cap below ten times the rate', async () => {
    const clock = 1_000_000
    const { connect, pluginsManager } = harness({ clock: () => clock })
    pluginsManager.human.plugins.search = { messagesPerSecond: 2, floodMs: 1000 }
    const search = connect(worker('search'))
    for (let i = 0; i < 20; i++) search.post({ v: 1, kind: 'pong' })
    await tick(30)
    expect(pluginsManager.crashes).toEqual([])
  })

  // A lowering is a throttle. Messages sent under the rate in force when each was sent never make a flood
  it('closes no port for what it sent before the human lowered its rate', async () => {
    let clock = 1_000_000
    const { connect, pluginsManager } = harness({ clock: () => clock })
    pluginsManager.human.plugins.search = { messagesPerSecond: 200 }
    pluginsManager.sandboxed('search')
    const search = connect(worker('search'))
    for (let second = 0; second < 3; second++) {
      clock = 1_000_000 + second * 1000
      for (let i = 0; i < 200; i++) search.post({ v: 1, kind: 'pong' })
      await until(() => pluginsManager.lifecycle.length >= (second + 1) * 200)
    }
    pluginsManager.human.plugins.search = { messagesPerSecond: 10 }
    clock = 1_002_500
    search.post({ v: 1, kind: 'pong' })
    await tick(20)
    expect(pluginsManager.crashes).toEqual([])
    expect(pluginsManager.lifecycle).toHaveLength(600)
  })
})

// The router asks flood control and acts on its answer: drops a message, closes a way or throttles a call. Flood
// control off answers yes to everything, for plugins and windows alike
describe('flood control in the path', () => {
  it('drops nothing, closes nothing and throttles nothing while flood control is off', async () => {
    const clock = 1_000_000
    const { router, connect, pluginsManager } = harness({ clock: () => clock, floodControl: () => null })
    pluginsManager.policyJobs.gate = 'off'
    pluginsManager.sandboxed('git', { log: {} })
    pluginsManager.human.all = { messagesPerSecond: 1, floodMs: 1000, floodFactor: 1, callsInFlight: 1 }
    const search = connect(worker('search'))
    connect(worker('git'))
    const ids = Array.from({ length: 5 }, () => search.call('core.self'))
    await search.reply(ids[4])
    expect(ids.map(id => search.repliesTo(id).length)).toEqual([1, 1, 1, 1, 1])
    search.call('git.log')
    search.call('git.log')
    await tick(10)
    expect((await search.ask('core.self')).ok).toBe(true)
    const way = windowWay(router, { 'editor-1': editor })
    const sent = defaultLimits.messagesPerSecond + 10
    for (let i = 1; i <= sent; i++) way.post('editor-1', { v: 1, kind: 'call', id: i, action: 'core.self', args: {} })
    await tick(50)
    expect(way.replies).toHaveLength(sent)
    expect(pluginsManager.crashes).toEqual([])
  })

  it('drops the one message whose count throws and records the fault, the next counted again', async () => {
    let broken = true
    const { connect, log, router } = harness({
      floodControl: () => ({
        admit: () => { if (broken) throw new Error('broken'); return 'pass' },
        acquire: () => ({ principals: [], bytes: 0 }),
        release: () => {},
      }),
    })
    const search = connect(worker('search'))
    const first = search.call('core.self')
    await tick(20)
    expect(search.repliesTo(first)).toEqual([])
    broken = false
    expect((await search.ask('core.self')).ok).toBe(true)
    router.close()
    await tick()
    expect(log.events('fault').map(record => record.fields)).toEqual([{ plugin: 'flood-control', step: 'admit', count: 1 }])
  })

  it('drops a message counted with an answer outside the list', async () => {
    const { connect } = harness({
      floodControl: () => ({ admit: () => 'maybe' as never, acquire: () => ({ principals: [], bytes: 0 }), release: () => {} }),
    })
    const search = connect(worker('search'))
    const id = search.call('core.self')
    await tick(20)
    expect(search.repliesTo(id)).toEqual([])
  })

  it('answers failed for a call whose acquire throws and records the fault, asking no gate', async () => {
    const { connect, log, router, gate } = harness({
      floodControl: () => ({ admit: () => 'pass', acquire: () => { throw new Error('broken') }, release: () => {} }),
    })
    const search = connect(worker('search'))
    expect(code(await search.ask('luoshu.read', { path: 'a.md' }))).toBe('failed')
    expect(gate.asked).toEqual([])
    router.close()
    await tick()
    expect(log.events('fault').map(record => record.fields)).toEqual([{ plugin: 'flood-control', step: 'acquire', count: 1 }])
  })

  it('answers a call whose release throws and records the fault', async () => {
    const { connect, log, router } = harness({
      floodControl: () => ({ admit: () => 'pass', acquire: () => ({ principals: [], bytes: 0 }), release: () => { throw new Error('broken') } }),
    })
    const search = connect(worker('search'))
    expect((await search.ask('core.self')).ok).toBe(true)
    router.close()
    await tick()
    expect(log.events('fault').map(record => record.fields)).toEqual([{ plugin: 'flood-control', step: 'release', count: 1 }])
  })

  it('gives a call\'s release to the flood control that acquired it, though it was switched off meanwhile', async () => {
    const real = createFloodControl({ limit: (_plugin, name) => (name === 'callsInFlight' ? 1 : defaultLimits[name]), clock: () => 0 })
    let on = true
    const { connect, pluginsManager } = harness({ floodControl: () => (on ? real : null) })
    pluginsManager.policyJobs.gate = 'off'
    pluginsManager.sandboxed('git', { log: {} })
    const search = connect(worker('search'))
    const git = connect(worker('git'))
    const first = search.call('git.log')
    const got = await git.delivered('git.log')
    on = false
    git.answer(got.callId, null)
    await search.reply(first)
    on = true
    const second = search.call('git.log')
    await git.delivered('git.log')
    expect(search.repliesTo(second)).toEqual([])
  })
})

// The room a call took goes back however the call ends, one that threw while it was built included
describe('a call that throws while it is built', () => {
  it('gives back the room flood control charged it, so the caller is not throttled after', async () => {
    const flood = createFloodControl({ limit: (_plugin, name) => (name === 'callsInFlight' ? 1 : defaultLimits[name]), clock: () => 0 })
    let reads = 0
    // The call reads the clock when it starts and again while it is built, which throws for the first call alone
    const { connect } = harness({ floodControl: () => flood, now: () => { reads++; if (reads === 2) throw new Error('broken'); return Date.now() } })
    const search = connect(worker('search'))
    const first = search.call('core.self')
    await tick(20)
    expect(search.repliesTo(first)).toEqual([])
    expect((await search.ask('core.self')).ok).toBe(true)
  })
})
