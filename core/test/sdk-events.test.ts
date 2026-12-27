import { afterEach, describe, expect, it, vi } from 'vitest'
import { RESEND_FIRST_MS } from '../sdk/events.ts'
import { definePlugin, type PluginContext, run } from '../sdk/plugin.ts'
import type { Refused } from '../sdk/refused.ts'
import { cleanup, harness, tick, worker, until } from './router-fakes.ts'
import { sdkTransport, type TransportOptions } from './sdk-fakes.ts'
import { FAKE_ANSWER } from './waits.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

type Sent = { kind: string, action?: string, args?: { topics?: string[] }, seq?: number }

// search subscribes to the luoshu's topics and publishes its own indexed. The luoshu publishes from its host handle
async function listening(way: TransportOptions = {}) {
  const parts = harness()
  parts.pluginsManager.sandboxed('search')
  parts.pluginsManager.plugins.search.topics = ['indexed']
  parts.pluginsManager.sandboxed('git')
  parts.gate.grants.search = [{ type: 'luoshu.read', paths: ['**'] }, { type: 'events.subscribe', topics: ['luoshu.changed', 'luoshu.outside'] }]
  parts.gate.grants.git = [{ type: 'luoshu.read', paths: ['**'] }, { type: 'events.subscribe', topics: ['search.indexed'] }]
  let ctx: PluginContext | null = null
  const transport = sdkTransport(parts.router, worker('search'), way)
  run(definePlugin({ start: given => { ctx = given } }), transport)
  parts.router.send(worker('search'), { v: 1, kind: 'init', id: 'search', incarnation: 1, api: 1, deps: {}, lastStop: null, previousVersion: null })
  await until(() => ctx !== null && parts.pluginsManager.lifecycle.some(entry => entry.kind === 'ready'))
  // The luoshu module publishing through the router as the core wires it
  const publish = async (path: string) => parts.router.publishCore('luoshu', 'changed', path)
  const sent = () => transport.sent as Sent[]
  const subscribes = () => sent().filter(message => message.action === 'events.subscribe').map(message => message.args!.topics)
  return { ...parts, ctx: ctx!, transport, publish, sent, subscribes }
}

describe('events through the SDK', () => {
  it('hands each event to the handlers of its topic in order', async () => {
    const { ctx, publish } = await listening()
    const changed: (string | undefined)[] = []
    const outside: (string | undefined)[] = []
    await ctx.events.on('luoshu.changed', event => { changed.push(event.path) })
    await ctx.events.on('luoshu.outside', event => { outside.push(event.path) })
    for (const path of ['notes/a.md', 'notes/b.md', 'notes/c.md']) await publish(path)
    await until(() => changed.length === 3)
    expect(changed).toEqual(['notes/a.md', 'notes/b.md', 'notes/c.md'])
    expect(outside).toEqual([])
  })

  it('subscribes a topic once however many handlers it has and unsubscribes when the last is off', async () => {
    const { ctx, publish, sent, subscribes } = await listening()
    const first: string[] = []
    const second: string[] = []
    const one = await ctx.events.on('luoshu.changed', event => { first.push(event.path!) })
    const two = await ctx.events.on('luoshu.changed', event => { second.push(event.path!) })
    expect(subscribes()).toEqual([['luoshu.changed']])
    await publish('notes/a.md')
    await until(() => first.length === 1 && second.length === 1)
    await one.off()
    expect(sent().filter(message => message.action === 'events.unsubscribe')).toEqual([])
    await publish('notes/b.md')
    await until(() => second.length === 2)
    expect(first).toEqual(['notes/a.md'])
    await two.off()
    expect(sent().filter(message => message.action === 'events.unsubscribe').map(message => message.args!.topics)).toEqual([['luoshu.changed']])
  })

  it('subscribes to core topics in a call of their own', async () => {
    const { ctx, subscribes } = await listening()
    await ctx.events.on(['core.status', 'luoshu.changed'], () => {}).catch(() => {})
    expect(subscribes().sort()).toEqual([['core.status'], ['luoshu.changed']])
  })

  it('reports the topics the bus keeps standing', async () => {
    const { ctx, pluginsManager } = await listening()
    pluginsManager.policyJobs.gate = 'failed'
    const subscription = await ctx.events.on('luoshu.changed', () => {})
    expect(subscription.standing).toEqual(['luoshu.changed'])
  })

  it('acknowledges once a batch is handled and once when idle', async () => {
    const { ctx, publish, sent } = await listening()
    const seen: string[] = []
    await ctx.events.on('luoshu.changed', event => { seen.push(event.path!) })
    await Promise.all(['notes/a.md', 'notes/b.md', 'notes/c.md'].map(path => publish(path)))
    await until(() => seen.length === 3)
    await tick(30)
    expect(sent().filter(message => message.kind === 'ack').map(message => message.seq)).toEqual([3])
  })

  it('acks only what it handled, so credits hold the bus back and a resync follows', async () => {
    const { ctx, pluginsManager, publish } = await listening()
    pluginsManager.human.plugins.search = { eventCredits: 4 }
    let release: () => void = () => {}
    const held = new Promise<void>(resolve => { release = resolve })
    const seen: string[] = []
    const resyncs: string[][] = []
    await ctx.events.on('luoshu.changed', async event => {
      seen.push(event.path!)
      if (seen.length === 1) await held
    }, { onResync: topics => { resyncs.push(topics) } })
    for (let i = 0; i < 10; i++) await publish(`notes/${i}.md`)
    await tick(30)
    expect(seen).toEqual(['notes/0.md'])
    release()
    await until(() => resyncs.length === 1)
    expect(seen).toEqual(['notes/0.md', 'notes/1.md', 'notes/2.md', 'notes/3.md'])
    expect(resyncs).toEqual([['luoshu.changed']])
  })

  it('subscribes again once when the bus ends a subscription and reports the refusal', async () => {
    const { router, ctx, gate, pluginsManager, subscribes } = await listening()
    const ended: { refused: Refused, topics: string[] }[] = []
    const resyncs: string[][] = []
    await ctx.events.on('luoshu.changed', () => {}, {
      onEnded: (refused, topics) => { ended.push({ refused, topics }) },
      onResync: topics => { resyncs.push(topics) },
    })
    gate.grants.search = [{ type: 'luoshu.read', paths: ['**'] }]
    pluginsManager.current = 2
    router.changed()
    await until(() => ended.length === 1)
    expect(ended[0].refused.code).toBe('not-granted')
    expect(ended[0].topics).toEqual(['luoshu.changed'])
    expect(resyncs).toEqual([])
    expect(subscribes()).toEqual([['luoshu.changed'], ['luoshu.changed']])
  })

  it('calls onResync once per gap, after the subscription taken again hears events, and never for a first subscribe', async () => {
    const { router, ctx, publish, subscribes } = await listening()
    const seen: string[] = []
    const resyncs: string[][] = []
    const other: string[][] = []
    await ctx.events.on('luoshu.changed', event => { seen.push(event.path!) }, {
      onResync: topics => {
        resyncs.push(topics)
        // Heard only if the bus already holds the new subscription
        void publish(`notes/gap-${resyncs.length}.md`)
      },
    })
    await ctx.events.on(['luoshu.changed', 'luoshu.outside'], () => {}, { onResync: topics => { other.push(topics) } })
    await tick(30) // a call that must not come would be here by now, in-process it takes a few ms
    expect(resyncs).toEqual([])
    expect(other).toEqual([])
    router.revokeAll()
    await until(() => seen.length === 1)
    router.revokeAll()
    await until(() => seen.length === 2)
    await tick(30) // a call that must not come would be here by now, in-process it takes a few ms
    expect(seen).toEqual(['notes/gap-1.md', 'notes/gap-2.md'])
    expect(resyncs).toEqual([['luoshu.changed'], ['luoshu.changed']])
    expect(other).toEqual([['luoshu.changed', 'luoshu.outside'], ['luoshu.changed', 'luoshu.outside']])
    expect(subscribes()).toHaveLength(4)
  })

  it('leaves onResync to the events.dropped that follows when the subscription taken again stands', async () => {
    const { router, ctx, pluginsManager, subscribes } = await listening()
    const resyncs: string[][] = []
    await ctx.events.on('luoshu.changed', () => {}, { onResync: topics => { resyncs.push(topics) } })
    const up = pluginsManager.policyJobs.gate
    pluginsManager.policyJobs.gate = 'failed'
    router.revokeAll()
    await tick(30) // a call that must not come would be here by now, in-process it takes a few ms
    expect(subscribes()).toHaveLength(2)
    expect(resyncs).toEqual([])
    pluginsManager.policyJobs.gate = up
    router.changed()
    await until(() => resyncs.length === 1)
    await tick(30) // a call that must not come would be here by now, in-process it takes a few ms
    expect(resyncs).toEqual([['luoshu.changed']])
  })

  it('keeps onResync from a handler added during the gap and from one taken off in it', async () => {
    // Runs as the half posts its second subscribe, so the gap has begun and no answer to it is in yet
    let during: (() => void) | null = null
    let posted = 0
    const { router, ctx } = await listening({
      drop: message => {
        if (message.action === 'events.subscribe' && ++posted === 2) during?.()
        return false
      },
    })
    const kept: string[][] = []
    const gone: string[][] = []
    const late: string[][] = []
    await ctx.events.on('luoshu.changed', () => {}, { onResync: topics => { kept.push(topics) } })
    const leaving = await ctx.events.on('luoshu.changed', () => {}, { onResync: topics => { gone.push(topics) } })
    const changes: Promise<unknown>[] = []
    during = () => {
      changes.push(leaving.off(), ctx.events.on('luoshu.changed', () => {}, { onResync: topics => { late.push(topics) } }))
    }
    router.revokeAll()
    await until(() => kept.length === 1)
    await Promise.all(changes)
    await tick(30) // a call that must not come would be here by now, in-process it takes a few ms
    expect(changes).toHaveLength(2)
    expect(gone).toEqual([])
    expect(late).toEqual([])
  })

  it('publishes its own topic with a path', async () => {
    const { connect, ctx } = await listening()
    const git = connect(worker('git'))
    expect((await git.ask('events.subscribe', { topics: ['search.indexed'] })).ok).toBe(true)
    await ctx.events.publish('indexed', 'notes/a.md')
    const event = await git.waitFor(message => message.kind === 'event' && message.topic === 'search.indexed')
    expect(event.path).toBe('notes/a.md')
  })

  it('keeps handling after a handler throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { ctx, publish } = await listening()
    const seen: string[] = []
    await ctx.events.on('luoshu.changed', event => {
      seen.push(event.path!)
      if (seen.length === 1) throw new Error('a bug')
    })
    await publish('notes/a.md')
    await publish('notes/b.md')
    await until(() => seen.length === 2)
  })
})

describe('an ack the router lost', () => {
  // The router drops a message over the rate unread. Losing the ack that frees the last credits would hold the bus
  // back for the rest of the run
  it('goes again, so the bus catches up and sends a resync', async () => {
    let lost = false
    const { ctx, pluginsManager, publish } = await listening({
      drop: message => {
        if (lost || message.kind !== 'ack' || message.seq !== 4) return false
        lost = true
        return true
      },
    })
    pluginsManager.human.plugins.search = { eventCredits: 4 }
    const seen: string[] = []
    const resyncs: string[][] = []
    await ctx.events.on('luoshu.changed', event => { seen.push(event.path!) }, { onResync: topics => { resyncs.push(topics) } })
    // A burst past the credits, so the one ack that would free them is the one lost
    await Promise.all(Array.from({ length: 6 }, (_, i) => publish(`notes/${i}.md`)))
    await until(() => seen.length === 4)
    await tick(100)
    expect(lost).toBe(true)
    expect(seen).toHaveLength(4)
    // The resync waits on the SDK's own timer: the lost ack goes again RESEND_FIRST_MS after it was sent. The wait is that
    // timer and the margin a fake needs, so a short answer limit never cuts it short
    await until(() => resyncs.length === 1, RESEND_FIRST_MS + FAKE_ANSWER)
    await publish('notes/after.md')
    await until(() => seen.includes('notes/after.md'))
  })
})

describe('lock.changed through the SDK', () => {
  it('hands a lock.changed handler the path and the lock state, and a luoshu.changed handler the path alone', async () => {
    const { ctx, gate, router, publish } = await listening()
    gate.grants.search = [{ type: 'luoshu.read', paths: ['**'] }, { type: 'events.subscribe', topics: ['luoshu.changed', 'lock.changed'] }]
    const locks: { path: string, locked: boolean, until: number | null }[] = []
    const heard: object[] = []
    await ctx.events.on('lock.changed', event => { locks.push({ path: event.path, locked: event.locked, until: event.until }) })
    await ctx.events.on(['lock.changed', 'luoshu.changed'], event => { heard.push(event) })
    router.publishCore('lock', 'changed', 'notes/a.md', { locked: true, until: 1_700_000_060_000 })
    router.publishCore('lock', 'changed', 'notes/a.md', { locked: false, until: null })
    await publish('notes/b.md')
    await until(() => heard.length === 3)
    expect(locks).toEqual([
      { path: 'notes/a.md', locked: true, until: 1_700_000_060_000 },
      { path: 'notes/a.md', locked: false, until: null },
    ])
    expect(heard).toStrictEqual([
      { topic: 'lock.changed', path: 'notes/a.md', locked: true, until: 1_700_000_060_000 },
      { topic: 'lock.changed', path: 'notes/a.md', locked: false, until: null },
      { topic: 'luoshu.changed', path: 'notes/b.md' },
    ])
  })
})

describe('lock.changed shaped by the SDK', () => {
  it('narrows a handler of a mixed topic list by the topic', async () => {
    const { ctx, gate, router, publish } = await listening()
    gate.grants.search = [{ type: 'luoshu.read', paths: ['**'] }, { type: 'events.subscribe', topics: ['luoshu.changed', 'lock.changed'] }]
    const heard: string[] = []
    await ctx.events.on(['lock.changed', 'luoshu.changed'], event => {
      if (event.topic === 'lock.changed') heard.push(`${event.path} ${event.locked} ${event.until}`)
      else heard.push(`${event.topic} ${event.path}`)
    })
    router.publishCore('lock', 'changed', 'notes/a.md', { locked: true, until: 5 })
    await publish('notes/b.md')
    await until(() => heard.length === 2)
    expect(heard).toEqual(['notes/a.md true 5', 'luoshu.changed notes/b.md'])
  })

  // No core sends one, so a change of the core's fields shows as a fault rather than events that never arrive
  it('acks a lock.changed with no lock state, runs no handler and reports it once', async () => {
    const { ctx, gate, router, sent } = await listening()
    gate.grants.search = [{ type: 'luoshu.read', paths: ['**'] }, { type: 'events.subscribe', topics: ['lock.changed'] }]
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const heard: unknown[] = []
    await ctx.events.on('lock.changed', event => { heard.push(event) })
    router.send(worker('search'), { v: 1, kind: 'event', seq: 1, topic: 'lock.changed', path: 'notes/a.md' })
    router.send(worker('search'), { v: 1, kind: 'event', seq: 2, topic: 'lock.changed', path: 'notes/a.md', locked: true, until: null })
    await until(() => sent().some(message => message.kind === 'ack' && message.seq === 2))
    expect(heard).toEqual([])
    expect(errors.mock.calls.filter(call => String(call[0]).includes('lock.changed'))).toHaveLength(1)
  })
})
