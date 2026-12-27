import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Caller } from '../api/envelope.ts'
import { defaultLimits } from '../api/limits.ts'
import { createHeartbeat } from '../backend/heartbeat/heartbeat.ts'
import {
  cleanup, entryFor, fakeExec, fakeHistory, fakeLuoshu, filesFor, harness, reasonOf, stateOf, tick, until, workerManifest, type Files,
  type Harness,
} from './plugins-manager-fakes.ts'
import { FAKE_ANSWER } from './waits.ts'

afterEach(cleanup)

const signed = (extra = {}) => (root: string) => entryFor(root, extra)
const worker = (id: string, extra: object = {}): Files => filesFor(workerManifest(id, extra))
const wkr = (id: string, incarnation = 1): Caller => ({ kind: 'plugin', id, half: 'worker', incarnation })

// The human's Stop or Restart on the core seam, as the router hands one from the trusted window
const trusted: Caller = { kind: 'window', role: 'trusted', n: 1 }
const human = (made: Harness, action: 'core.stop' | 'core.restart', plugin: string) =>
  made.pluginsManager.serve({ callId: 'w', caller: trusted, root: trusted, action, args: { plugin }, deadline: Date.now() + FAKE_ANSWER })

// Every deps sent to a plugin has come down its port. The plugins manager's state moves at once while each deps still
// rides a port, so a count taken before this holds can miss one on its way and later take it for a newer one
const heardAllDeps = (made: Harness, id: string) => made.runtime.half(id).got('deps').length === made.link.sentTo(id, 'deps').length

describe('dependencies and turning down', () => {
  it('leaves a plugin whose requirement is missing waiting with its reason, never started', async () => {
    const made = await harness({ folder: { outline: worker('outline', { requires: ['mapper'] }) }, entries: { outline: signed() } })
    await made.pluginsManager.start()
    expect(stateOf(made.pluginsManager, 'outline')).toBe('waiting')
    expect(reasonOf(made.pluginsManager, 'outline')).toBe('dependency:mapper:absent')
    expect(made.link.events('plugin.waiting')).toEqual([{ plugin: 'outline', reason: 'dependency:mapper:absent' }])
    expect(made.runtime.order()).not.toContain('outline')
  })

  it('refuses every plugin in a requires cycle with cycle and starts the rest', async () => {
    const made = await harness({
      folder: { mapper: worker('mapper', { requires: ['tagger'] }), tagger: worker('tagger', { requires: ['mapper'] }), outline: worker('outline') },
      entries: { mapper: signed(), tagger: signed(), outline: signed() },
    })
    await made.pluginsManager.start()
    expect(reasonOf(made.pluginsManager, 'mapper')).toBe('cycle')
    expect(reasonOf(made.pluginsManager, 'tagger')).toBe('cycle')
    expect(made.link.events('plugin.refused')).toEqual(expect.arrayContaining([
      { plugin: 'mapper', reason: 'cycle' }, { plugin: 'tagger', reason: 'cycle' },
    ]))
    expect(stateOf(made.pluginsManager, 'outline')).toBe('ready')
    expect(made.runtime.order()).toEqual(['outline'])
  })

  it('waits for a requirement to be ready before its dependent starts', async () => {
    const made = await harness({
      folder: { mapper: worker('mapper'), tagger: worker('tagger', { requires: ['mapper'] }) },
      entries: { mapper: signed(), tagger: signed() },
      behave: { mapper: { ready: false } },
    })
    const starting = made.pluginsManager.start()
    await until(() => made.runtime.order().includes('mapper'))
    await tick(20)
    expect(made.runtime.order()).not.toContain('tagger')
    made.runtime.half('mapper').ready()
    await starting
    expect(made.runtime.order()).toEqual(['mapper', 'tagger'])
    expect(made.runtime.half('tagger').got('init')[0].deps).toEqual({ mapper: 'ready' })
  })
})

describe('a crash', () => {
  it('moves every dependent to waiting before the router answers the calls the plugin held', async () => {
    const made = await harness({
      folder: {
        mapper: worker('mapper', { provides: { actions: { query: {} } } }),
        tagger: worker('tagger', { requires: ['mapper'] }),
        summary: worker('summary', { requires: ['tagger'] }),
        outline: worker('outline'),
      },
      entries: { mapper: signed(), tagger: signed(), summary: signed(), outline: signed() },
    })
    await made.pluginsManager.start()
    const states: (string | null)[] = []
    const crashed = made.pluginsManager.crashed.bind(made.pluginsManager)
    made.pluginsManager.crashed = (caller, reason) => {
      crashed(caller, reason)
      states.push(stateOf(made.pluginsManager, 'tagger'), stateOf(made.pluginsManager, 'summary'))
    }
    const outline = made.runtime.half('outline')
    const asking = outline.ask('mapper.query')
    await until(() => made.runtime.half('mapper').got('call').length === 1)
    made.runtime.half('mapper').crash()
    const reply = await asking
    expect((reply?.refusal as { code: string }).code).toBe('crashed')
    // Both were waiting the moment crashed returned, before the router answered the held call
    expect(states).toEqual(['waiting', 'waiting'])
    expect(reasonOf(made.pluginsManager, 'tagger')).toBe('dependency:mapper:crashed')
    expect(reasonOf(made.pluginsManager, 'summary')).toBe('dependency:tagger:waiting')
    expect(stateOf(made.pluginsManager, 'mapper')).toBe('crashed')
    expect(reasonOf(made.pluginsManager, 'mapper')).toBe('closed')
    const order = made.link.timeline
    expect(order.indexOf('record plugin.waiting tagger')).toBeGreaterThan(order.indexOf('record plugin.crashed mapper'))
  })

  it('stops the dependents it left waiting, terminates the dead worker and never restarts anything by itself', async () => {
    const made = await harness({
      folder: { mapper: worker('mapper'), tagger: worker('tagger', { requires: ['mapper'] }) },
      entries: { mapper: signed(), tagger: signed() },
    })
    await made.pluginsManager.start()
    made.runtime.half('mapper').crash()
    await until(() => made.runtime.terminated.some(end => end.id === 'tagger'))
    expect(made.runtime.terminated).toEqual([{ id: 'mapper', incarnation: 1 }, { id: 'tagger', incarnation: 1 }])
    expect(made.runtime.half('tagger').got('stop')).toHaveLength(1)
    await tick(50)
    expect(made.runtime.order().filter(id => id === 'mapper')).toHaveLength(1)
    expect(stateOf(made.pluginsManager, 'tagger')).toBe('waiting')
  })

  it('tells a plugin through deps when a plugin.call target it holds goes away', async () => {
    const made = await harness({
      folder: { mapper: worker('mapper'), outline: worker('outline') },
      entries: { mapper: signed(), outline: signed({ granted: [{ type: 'plugin.call', targets: ['mapper'] }] }) },
    })
    await made.pluginsManager.start()
    // mapper can come ready after outline started, which outline hears as deps too, so only one after the crash counts
    await until(() => stateOf(made.pluginsManager, 'mapper') === 'ready' && stateOf(made.pluginsManager, 'outline') === 'ready'
      && heardAllDeps(made, 'outline'))
    const before = made.runtime.half('outline').got('deps').length
    made.runtime.half('mapper').crash()
    await until(() => made.runtime.half('outline').got('deps').length > before)
    expect(made.runtime.half('outline').got('deps').at(-1)).toEqual({ v: 1, kind: 'deps', deps: { mapper: 'unavailable' } })
    expect(stateOf(made.pluginsManager, 'outline')).toBe('ready')
  })

  // The router judged no open call again on this change, so it ends every one with power (D-646)
  it.each([
    ['', false, [{ plugin: 'router', step: 'changed' }]],
    [', and goes on when ending them throws too,', true, [{ plugin: 'router', step: 'changed' }, { plugin: 'router', step: 'revokeAll' }]],
  ])('records a link.changed that throws and has the router end every open call with power%s still sending deps', async (_name, throws, faults) => {
    const made = await harness({
      folder: { mapper: worker('mapper'), outline: worker('outline') },
      entries: { mapper: signed(), outline: signed({ granted: [{ type: 'plugin.call', targets: ['mapper'] }] }) },
    })
    await made.pluginsManager.start()
    await until(() => stateOf(made.pluginsManager, 'mapper') === 'ready' && stateOf(made.pluginsManager, 'outline') === 'ready'
      && heardAllDeps(made, 'outline'))
    const before = made.runtime.half('outline').got('deps').length
    made.link.changed = () => { throw new Error('a change the router could not take') }
    let revoked = 0
    made.link.revokeAll = () => {
      revoked++
      if (throws) throw new Error('nor could it end them')
    }
    made.runtime.half('mapper').crash()
    await until(() => made.runtime.half('outline').got('deps').length > before)
    expect(made.runtime.half('outline').got('deps').at(-1)).toEqual({ v: 1, kind: 'deps', deps: { mapper: 'unavailable' } })
    expect(revoked).toBeGreaterThan(0)
    expect(made.link.events('fault')).toEqual(expect.arrayContaining(faults))
    if (!throws) expect(made.link.events('fault')).not.toContainEqual({ plugin: 'router', step: 'revokeAll' })
  })

  it('closes a flooding way as crashed with flood', async () => {
    const made = await harness({ folder: { mapper: worker('mapper') }, entries: { mapper: signed() } })
    await made.pluginsManager.start()
    made.pluginsManager.crashed(wkr('mapper'), 'flood')
    expect(stateOf(made.pluginsManager, 'mapper')).toBe('crashed')
    expect(reasonOf(made.pluginsManager, 'mapper')).toBe('flood')
  })

  it('takes a worker the relay cut off for a malformed message as crashed with malformed', async () => {
    const made = await harness({ folder: { mapper: worker('mapper') }, entries: { mapper: signed() } })
    await made.pluginsManager.start()
    made.pluginsManager.crashed(wkr('mapper'), 'malformed')
    expect(stateOf(made.pluginsManager, 'mapper')).toBe('crashed')
    expect(reasonOf(made.pluginsManager, 'mapper')).toBe('malformed')
  })
})

describe('a plugin slow to start', () => {
  // A wait that leaves the fake clock where it is, which vitest's own waits move
  const turns = async (holds: () => boolean) => {
    while (!holds()) await new Promise(resolve => setImmediate(resolve))
  }
  // Only the timers are fake, so 30 s of waiting costs a test nothing
  const slow = async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const made = await harness({
      folder: { mapper: worker('mapper') }, entries: { mapper: signed() }, behave: { mapper: { ready: false } },
      limits: { readyMs: defaultLimits.readyMs },
    })
    const started = made.pluginsManager.start()
    await turns(() => stateOf(made.pluginsManager, 'mapper') === 'starting')
    return { made, started }
  }
  afterEach(() => { vi.useRealTimers() })

  it('comes up when it is ready after 12 s', async () => {
    const { made, started } = await slow()
    vi.advanceTimersByTime(12_000)
    expect(stateOf(made.pluginsManager, 'mapper')).toBe('starting')
    made.runtime.half('mapper').ready()
    await turns(() => stateOf(made.pluginsManager, 'mapper') === 'ready')
    await started
  })

  it('counts as crashed once 30 s passed with no ready', async () => {
    const { made, started } = await slow()
    vi.advanceTimersByTime(29_999)
    expect(stateOf(made.pluginsManager, 'mapper')).toBe('starting')
    vi.advanceTimersByTime(1)
    expect([stateOf(made.pluginsManager, 'mapper'), reasonOf(made.pluginsManager, 'mapper')]).toEqual(['crashed', 'start-timeout'])
    await started
  })
})

describe('a dead incarnation', () => {
  it('is refused: a timed out worker\'s late ready counts for nothing and its port reaches nothing', async () => {
    const made = await harness({
      folder: { mapper: worker('mapper'), outline: worker('outline') },
      entries: { mapper: signed(), outline: signed() },
      behave: { mapper: { ready: false } },
      limits: { readyMs: 40 },
    })
    await made.pluginsManager.start()
    await until(() => stateOf(made.pluginsManager, 'mapper') === 'crashed')
    const dead = made.runtime.half('mapper')
    expect(made.link.ended).toContainEqual({ caller: wkr('mapper'), code: 'crashed' })
    dead.ready()
    // A dead half answers nothing, so the wait runs to its limit, and 100 ms is enough to say so
    expect(await dead.ask('core.self', undefined, 100)).toBe(null)
    await tick(20)
    expect(stateOf(made.pluginsManager, 'mapper')).toBe('crashed')
    // A live half's same call is answered, so it is the incarnation that is refused
    expect((await made.runtime.half('outline').ask('core.self'))?.ok).toBe(true)
  })

  it('is refused after a restart: the old incarnation\'s messages change nothing for the new one', async () => {
    const made = await harness({ folder: { mapper: worker('mapper') }, entries: { mapper: signed() } })
    await made.pluginsManager.start()
    made.runtime.half('mapper').crash()
    await until(() => stateOf(made.pluginsManager, 'mapper') === 'crashed')
    await expect(human(made, 'core.restart', 'mapper')).resolves.toBe(null)
    await until(() => stateOf(made.pluginsManager, 'mapper') === 'ready')
    expect(made.pluginsManager.plugin('mapper')?.incarnation).toBe(2)
    made.pluginsManager.heard(wkr('mapper', 1), 'stopped')
    made.pluginsManager.crashed(wkr('mapper', 1), 'closed')
    made.runtime.half('mapper', 1).send({ v: 1, kind: 'call', id: 1, action: 'core.self' })
    await tick(20)
    expect(stateOf(made.pluginsManager, 'mapper')).toBe('ready')
    expect(made.runtime.half('mapper', 1).got('reply')).toEqual([])
    expect((await made.runtime.half('mapper', 2).ask('core.self'))?.result).toEqual(wkr('mapper', 2))
  })
})

describe('a planned stop', () => {
  it('stops dependents first in reverse graph order, each with stopGraceMs to flush, and names them in the record', async () => {
    const made = await harness({
      folder: {
        alpha: worker('alpha'),
        beta: worker('beta', { requires: ['alpha'] }),
        gamma: worker('gamma', { requires: ['beta'] }),
        delta: worker('delta', { requires: ['alpha'] }),
        other: worker('other'),
      },
      entries: { alpha: signed(), beta: signed(), gamma: signed(), delta: signed(), other: signed() },
      limits: { stopGraceMs: 120 },
    })
    await made.pluginsManager.start()
    await expect(human(made, 'core.stop', 'alpha')).resolves.toBe(null)
    const stops = made.link.timeline.filter(line => line.startsWith('stop ')).map(line => line.slice(5))
    expect(stops).toEqual(['gamma', 'delta', 'beta', 'alpha'])
    // Each one after every plugin that requires it
    for (const [plugin, dependents] of [['alpha', ['beta', 'delta']], ['beta', ['gamma']]] as const) {
      for (const dependent of dependents) expect(stops.indexOf(dependent)).toBeLessThan(stops.indexOf(plugin))
    }
    expect(made.link.sentTo('alpha', 'stop')).toEqual([{ v: 1, kind: 'stop', graceMs: 120 }])
    expect(made.link.events('plugin.stopped').find(fields => fields.plugin === 'alpha')).toEqual({
      plugin: 'alpha', incarnation: 1, reason: 'human', with: 'beta,delta,gamma',
    })
    expect(stateOf(made.pluginsManager, 'alpha')).toBe('stopped')
    expect(reasonOf(made.pluginsManager, 'beta')).toBe('dependency:alpha:stopped')
    expect(reasonOf(made.pluginsManager, 'gamma')).toBe('dependency:beta:waiting')
    expect(stateOf(made.pluginsManager, 'other')).toBe('ready')
  })

  it('ends a plugin that never answers stopped once the grace is over', async () => {
    const made = await harness({
      folder: { alpha: worker('alpha') },
      entries: { alpha: signed() },
      behave: { alpha: { stopped: false } },
      limits: { stopGraceMs: 80 },
    })
    await made.pluginsManager.start()
    const began = Date.now()
    await made.pluginsManager.stop('alpha', 'human')
    expect(Date.now() - began).toBeGreaterThanOrEqual(70)
    expect(made.runtime.terminated).toEqual([{ id: 'alpha', incarnation: 1 }])
    expect(made.pluginsManager.list().find(row => row.id === 'alpha')).toMatchObject({ state: 'stopped', reason: 'human' })
  })

  // Only the human stops or restarts a plugin
  it('changes nothing for a stopped no stop asked for', async () => {
    const made = await harness({ folder: { alpha: worker('alpha') }, entries: { alpha: signed() } })
    await made.pluginsManager.start()
    made.runtime.half('alpha').send({ v: 1, kind: 'stopped' })
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(stateOf(made.pluginsManager, 'alpha')).toBe('ready')
    expect(made.pluginsManager.plugin('alpha')?.incarnation).toBe(1)
    expect(made.link.events('plugin.stopped')).toEqual([])
    expect(made.runtime.terminated).toEqual([])
  })

  it('reads a close during a planned stop as that stop ending, not a crash', async () => {
    const made = await harness({
      folder: { alpha: worker('alpha') },
      entries: { alpha: signed() },
      behave: { alpha: { stopped: false } },
      limits: { stopGraceMs: 2000 },
    })
    await made.pluginsManager.start()
    const stopping = made.pluginsManager.stop('alpha', 'human')
    await until(() => made.runtime.half('alpha').got('stop').length === 1)
    made.runtime.half('alpha').crash()
    await stopping
    expect(stateOf(made.pluginsManager, 'alpha')).toBe('stopped')
    expect(made.link.events('plugin.crashed')).toEqual([])
  })
})

describe('restarts', () => {
  it('come from the human\'s Restart and run the bytes already verified as a new incarnation on a new port', async () => {
    const made = await harness({
      folder: { mapper: worker('mapper'), tagger: worker('tagger', { requires: ['mapper'] }) },
      entries: { mapper: signed(), tagger: signed() },
    })
    await made.pluginsManager.start()
    const first = made.runtime.started.find(start => start.id === 'mapper')!.code
    made.runtime.half('mapper').crash()
    await until(() => stateOf(made.pluginsManager, 'tagger') === 'waiting')
    await human(made, 'core.restart', 'mapper')
    await until(() => stateOf(made.pluginsManager, 'tagger') === 'ready')
    const second = made.runtime.started.filter(start => start.id === 'mapper')
    expect(second.map(start => start.incarnation)).toEqual([1, 2])
    expect(second[1].code).toBe(first)
    expect(made.link.registered.filter(caller => caller.kind === 'plugin' && caller.id === 'mapper').map(caller => (caller as { incarnation: number }).incarnation)).toEqual([1, 2])
    // Each hears why it last went down
    expect(made.runtime.half('mapper', 2).got('init')[0].lastStop).toBe('closed')
    expect(made.runtime.half('tagger', 2).got('init')[0].lastStop).toBe('dependency:mapper:crashed')
  })

  it('restart a running plugin by stopping it with its dependents first', async () => {
    const made = await harness({
      folder: { mapper: worker('mapper'), tagger: worker('tagger', { requires: ['mapper'] }) },
      entries: { mapper: signed(), tagger: signed() },
    })
    await made.pluginsManager.start()
    await human(made, 'core.restart', 'mapper')
    await until(() => stateOf(made.pluginsManager, 'tagger') === 'ready' && made.pluginsManager.plugin('tagger')?.incarnation === 2)
    const lines = made.link.timeline.filter(line => /^(stop|init) (mapper|tagger)$/.test(line))
    expect(lines).toEqual(['init mapper', 'init tagger', 'stop tagger', 'stop mapper', 'init mapper', 'init tagger'])
  })

  it('are refused for a plugin switched off, one that can\'t start and a core module, which is no plugin', async () => {
    const made = await harness({
      folder: { alpha: worker('alpha'), beta: worker('beta', { requires: ['nothing-here'] }) },
      entries: { alpha: signed({ enabled: false }), beta: signed() },
    })
    await made.pluginsManager.start()
    await expect(made.pluginsManager.restart('alpha', 'human')).rejects.toEqual({ code: 'switched-off' })
    await expect(made.pluginsManager.restart('beta', 'human')).rejects.toEqual({ code: 'unavailable' })
    await expect(made.pluginsManager.restart('gate', 'human')).rejects.toEqual({ code: 'not-found' })
    await expect(made.pluginsManager.restart('nobody', 'human')).rejects.toEqual({ code: 'not-found' })
  })

  it('serves core.stop on the core seam and refuses a change outside the schema and an action it does not serve', async () => {
    const made = await harness({ folder: { alpha: worker('alpha') }, entries: { alpha: signed() } })
    await made.pluginsManager.start()
    const call = (action: string, args: unknown) => ({ callId: 'c', caller: trusted, root: trusted, action, args, deadline: Date.now() + FAKE_ANSWER })
    await expect(made.pluginsManager.serve(call('security.request', { change: {} }))).rejects.toEqual({ code: 'invalid' })
    await expect(made.pluginsManager.serve(call('core.stop', { plugin: 'gate' }))).rejects.toEqual({ code: 'not-found' })
    await expect(made.pluginsManager.serve(call('watchdog.stop', { plugin: 'alpha' }))).rejects.toEqual({ code: 'unavailable' })
    await expect(made.pluginsManager.serve(call('core.stop', { plugin: 'alpha' }))).resolves.toBe(null)
    expect(stateOf(made.pluginsManager, 'alpha')).toBe('stopped')
  })
})

describe('a requirement lost and back while another stop holds the pump (EP-46.8)', () => {
  // zoo's stop is the pump's to wait for until the test ends it, so nothing behind it stops or starts meanwhile
  const held = async (tagger: { ready: boolean }) => {
    const made = await harness({
      folder: {
        mapper: worker('mapper'), tagger: worker('tagger', { requires: ['mapper'] }), summary: worker('summary', { requires: ['tagger'] }), zoo: worker('zoo'),
      },
      entries: { mapper: signed(), tagger: signed(), summary: signed(), zoo: signed() },
      behave: { tagger, zoo: { stopped: false } },
      limits: { readyMs: FAKE_ANSWER, stopGraceMs: FAKE_ANSWER },
    })
    void made.pluginsManager.start()
    await until(() => stateOf(made.pluginsManager, 'zoo') === 'ready' && stateOf(made.pluginsManager, 'tagger') === (tagger.ready ? 'ready' : 'starting'))
    if (tagger.ready) await until(() => stateOf(made.pluginsManager, 'summary') === 'ready')
    else await until(() => made.runtime.half('tagger').got('init').length === 1)
    const stopping = human(made, 'core.stop', 'zoo')
    await until(() => made.runtime.half('zoo').got('stop').length === 1)
    return { made, free: async () => {
      made.runtime.half('zoo').crash()
      await stopping
    } }
  }

  it.each([
    ['still starting', false],
    ['ready', true],
  ])('stops a plugin that was %s and starts it again once the requirement is ready', async (_was, ready) => {
    const behave = { ready }
    const { made, free } = await held(behave)
    made.runtime.half('mapper').crash()
    await until(() => stateOf(made.pluginsManager, 'tagger') === 'waiting')
    const restarting = human(made, 'core.restart', 'mapper')
    expect(made.runtime.half('tagger').got('stop')).toEqual([])
    behave.ready = true
    await free()
    await restarting
    await until(() => stateOf(made.pluginsManager, 'summary') === 'ready')
    expect(stateOf(made.pluginsManager, 'tagger')).toBe('ready')
    expect(made.pluginsManager.plugin('tagger')?.incarnation).toBe(2)
    expect(made.link.events('plugin.stopped').find(fields => fields.plugin === 'tagger')).toMatchObject({ incarnation: 1, reason: 'dependency:mapper:crashed' })
    expect(made.runtime.half('tagger', 2).got('init')[0]).toMatchObject({ deps: { mapper: 'ready' }, lastStop: 'dependency:mapper:crashed' })
  })

  it('stops a plugin switched off and on again meanwhile and starts it again', async () => {
    const { made, free } = await held({ ready: true })
    await made.pluginsManager.apply({ kind: 'plugin.off', plugin: 'tagger' })
    expect(stateOf(made.pluginsManager, 'tagger')).toBe('stopping')
    await made.pluginsManager.apply({ kind: 'plugin.on', plugin: 'tagger' })
    expect(made.runtime.half('tagger').got('stop')).toEqual([])
    await free()
    await until(() => stateOf(made.pluginsManager, 'summary') === 'ready')
    expect(stateOf(made.pluginsManager, 'tagger')).toBe('ready')
    expect(made.pluginsManager.plugin('tagger')?.incarnation).toBe(2)
    expect(made.link.events('plugin.stopped').find(fields => fields.plugin === 'tagger')).toMatchObject({ incarnation: 1, reason: 'off' })
  })
})

describe('the heartbeat', () => {
  it('reads a worker that misses heartbeatMisses pings unresponsive, its dependents running on and nothing closed, until it answers', async () => {
    const made = await harness({
      folder: { mapper: worker('mapper'), tagger: worker('tagger', { requires: ['mapper'] }) },
      entries: { mapper: signed(), tagger: signed() },
      limits: { heartbeatMs: 15, heartbeatMisses: 3 },
    })
    await made.pluginsManager.start()
    made.runtime.behave.mapper = { pong: false }
    await until(() => stateOf(made.pluginsManager, 'mapper') === 'unresponsive')
    expect(made.link.events('plugin.unresponsive')).toEqual([{ plugin: 'mapper', incarnation: 1 }])
    expect(made.link.sentTo('mapper', 'ping').length).toBeGreaterThanOrEqual(4)
    expect(stateOf(made.pluginsManager, 'tagger')).toBe('ready')
    expect(made.runtime.terminated).toEqual([])
    expect(made.link.ended).toEqual([])
    made.runtime.half('mapper').send({ v: 1, kind: 'pong' })
    await until(() => stateOf(made.pluginsManager, 'mapper') === 'ready')
  })

  it('has the router answer calls to an unresponsive plugin timeout at once', async () => {
    const made = await harness({
      folder: { mapper: worker('mapper', { provides: { actions: { query: {} } } }), outline: worker('outline') },
      entries: { mapper: signed(), outline: signed() },
      limits: { heartbeatMs: 15, heartbeatMisses: 2 },
    })
    await made.pluginsManager.start()
    made.runtime.behave.mapper = { pong: false }
    await until(() => stateOf(made.pluginsManager, 'mapper') === 'unresponsive')
    // At once is the claim: the refusal comes with no wait for the call's deadline, so 200 ms is the claim and not a
    // hang limit. A router that answers after a second or two fails here
    const reply = await made.runtime.half('outline').ask('mapper.query', {}, 200)
    expect((reply?.refusal as { code: string }).code).toBe('timeout')
  })

  it('pings nothing and marks nothing while the human has it off, so a silent plugin stays ready', async () => {
    const made = await harness({
      folder: { mapper: worker('mapper') }, entries: { mapper: signed() }, switches: { off: ['heartbeat'] },
      limits: { heartbeatMs: 10, heartbeatMisses: 2 },
    })
    await made.pluginsManager.start()
    made.runtime.behave.mapper = { pong: false }
    await tick(80)
    expect(made.link.sentTo('mapper', 'ping')).toEqual([])
    expect(stateOf(made.pluginsManager, 'mapper')).toBe('ready')
  })

  it('reads an unresponsive plugin ready once switched off and pings it again once switched on', async () => {
    const made = await harness({
      folder: { mapper: worker('mapper') }, entries: { mapper: signed() }, limits: { heartbeatMs: 10, heartbeatMisses: 2 },
    })
    await made.pluginsManager.start()
    made.runtime.behave.mapper = { pong: false }
    await until(() => stateOf(made.pluginsManager, 'mapper') === 'unresponsive')
    await made.pluginsManager.apply({ kind: 'plugin.off', plugin: 'heartbeat' })
    expect(stateOf(made.pluginsManager, 'mapper')).toBe('ready')
    expect(made.modules.state('heartbeat')).toBe('off')
    const pinged = made.link.sentTo('mapper', 'ping').length
    await tick(60)
    expect(made.link.sentTo('mapper', 'ping')).toHaveLength(pinged)
    await made.pluginsManager.apply({ kind: 'plugin.on', plugin: 'heartbeat' })
    await until(() => stateOf(made.pluginsManager, 'mapper') === 'unresponsive')
  })

  it('skips a beat the heartbeat threw on with a fault recorded and goes on', async () => {
    const heartbeat = createHeartbeat()
    const heard = heartbeat.heard
    heartbeat.heard = () => { throw new Error('broken') }
    const made = await harness({
      folder: { mapper: worker('mapper') }, entries: { mapper: signed() }, modules: { heartbeat }, limits: { heartbeatMs: 10, heartbeatMisses: 3 },
    })
    await made.pluginsManager.start()
    await until(() => made.link.events('fault').some(fields => fields.plugin === 'heartbeat' && fields.step === 'heard'))
    heartbeat.heard = heard
    expect(stateOf(made.pluginsManager, 'mapper')).not.toBe('crashed')
  })

  it('pings an incarnation no more once it stopped', async () => {
    const made = await harness({ folder: { mapper: worker('mapper') }, entries: { mapper: signed() }, limits: { heartbeatMs: 10 } })
    await made.pluginsManager.start()
    await until(() => made.link.sentTo('mapper', 'ping').length > 0)
    await made.pluginsManager.stop('mapper', 'human')
    const pinged = made.link.sentTo('mapper', 'ping').length
    await tick(60)
    expect(made.link.sentTo('mapper', 'ping')).toHaveLength(pinged)
  })

  it('pings no core module', async () => {
    const made = await harness({ limits: { heartbeatMs: 10 } })
    await made.pluginsManager.start()
    await tick(40)
    expect(made.link.sent.filter(({ message }) => message.kind === 'ping')).toEqual([])
  })
})

describe('shutdown', () => {
  it('tells the router first, then stops plugins in reverse graph order and ends the core modules last in the reverse of their start, the gate answering to the end', async () => {
    const modules = { luoshu: fakeLuoshu(), history: fakeHistory(), exec: fakeExec() }
    const made = await harness({
      folder: { alpha: worker('alpha'), beta: worker('beta', { requires: ['alpha'] }) },
      entries: { alpha: signed(), beta: signed() },
      modules,
    })
    // Each module's close lands on the link's timeline, so its place after the stops shows
    for (const [id, module] of Object.entries(modules)) {
      module.close = () => {
        module.closed++
        made.link.timeline.push(`close ${id}`)
      }
    }
    await made.pluginsManager.start()
    await made.pluginsManager.shutdown()
    const lines = made.link.timeline.slice(made.link.timeline.indexOf('stopping'))
    expect(lines[0]).toBe('stopping')
    expect(lines[1]).toBe('record core.stopping')
    expect(lines.filter(line => line.startsWith('stop ') || line.startsWith('close '))).toEqual([
      'stop beta', 'stop alpha', 'close exec', 'close history', 'close luoshu',
    ])
    for (const row of made.pluginsManager.list()) expect(row).toMatchObject({ state: 'stopped', reason: 'shutdown' })
    expect(made.pluginsManager.policyJob('gate')).toBe('on')
    expect(made.modules.gate()).toBe(made.gate)
    expect(made.link.stopped).toBe(1)
  })

  it('starts nothing once it began', async () => {
    const made = await harness({ folder: { alpha: worker('alpha') }, entries: { alpha: signed() } })
    await made.pluginsManager.start()
    await made.pluginsManager.shutdown()
    await expect(made.pluginsManager.restart('alpha', 'human')).rejects.toEqual({ code: 'stopped' })
    expect(made.runtime.order().filter(id => id === 'alpha')).toHaveLength(1)
  })
})

// main shows the editor once the core modules are up, so a plugin that never says ready holds only itself (EP-46.1)
describe('the core up before the plugins', () => {
  it('settles once the core modules started, while a plugin that never says ready still holds the start (EP-46.1)', async () => {
    const made = await harness({ folder: { alpha: worker('alpha') }, entries: { alpha: signed() }, behave: { alpha: { ready: false } } })
    let ended = false
    const starting = made.pluginsManager.start().then(() => { ended = true })
    expect(await made.pluginsManager.pastCore()).toBe('up')
    expect(made.modules.state('gate')).toBe('on')
    expect(made.pluginsManager.stopped()).toBe(null)
    expect(made.link.events('core.ready')).toEqual([])
    await until(() => made.runtime.order().includes('alpha'))
    expect(ended).toBe(false)
    await starting
    // core.ready still closes the start, once the plugin ran out its ready deadline
    expect(made.link.events('plugin.crashed')).toEqual([expect.objectContaining({ plugin: 'alpha', reason: 'start-timeout' })])
    expect(made.link.events('core.ready')).toHaveLength(1)
  })

  it('settles before any folder plugin starts', async () => {
    const made = await harness({ folder: { alpha: worker('alpha') }, entries: { alpha: signed() } })
    const starting = made.pluginsManager.start()
    expect(await made.pluginsManager.pastCore()).toBe('up')
    expect(made.runtime.order()).toEqual([])
    await starting
    expect(made.runtime.order()).toEqual(['alpha'])
  })

  // A start that throws before the core is up opens no editor, so main's catch alone hears it
  it('settles as ended when the start throws, which the start itself still rejects with (EP-46.1)', async () => {
    const made = await harness({ folder: { alpha: worker('alpha') }, entries: { alpha: signed() } })
    const broken = made.pluginsManager as unknown as { readDoor(): Promise<void> }
    broken.readDoor = async () => { throw new Error('door unreadable') }
    const starting = made.pluginsManager.start()
    expect(await made.pluginsManager.pastCore()).toBe('ended')
    await expect(starting).rejects.toThrow('door unreadable')
    expect(made.runtime.order()).toEqual([])
  })
})
