import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultLimits } from '../api/limits.ts'
import { CoreLink } from '../frontend/editor/link.ts'
import { fakeCore, settle } from './editor-fakes.ts'

describe("the window's link to the core", () => {
  it('sends a call and settles with its reply', async () => {
    const core = fakeCore({ 'core.self': () => ({ ok: true, result: { kind: 'window' } }) })
    const link = new CoreLink(core.bridge)
    link.start()
    expect(await link.call('core.self')).toEqual({ ok: true, result: { kind: 'window' } })
    expect(core.sent[0]).toEqual({ v: 1, kind: 'call', id: 1, action: 'core.self', args: undefined })
  })

  it('names onBehalf when asked', async () => {
    const core = fakeCore({ 'luoshu.write': () => ({ ok: true, result: { version: 'v' } }) })
    const link = new CoreLink(core.bridge)
    link.start()
    await link.call('luoshu.write', { path: 'a.md', text: 'x' }, { onBehalf: 'alpha,beta' })
    expect(core.sent[0].onBehalf).toBe('alpha,beta')
  })

  it('settles a refusal as a reply that is not ok', async () => {
    const core = fakeCore({ 'luoshu.read': () => ({ ok: false, refusal: { code: 'not-found' } }) })
    const link = new CoreLink(core.bridge)
    link.start()
    expect(await link.call('luoshu.read', { path: 'a.md' })).toEqual({ ok: false, refusal: { code: 'not-found' } })
  })

  it('acks each event once before its handlers run, then calls each handler for its topic', async () => {
    const core = fakeCore()
    const link = new CoreLink(core.bridge)
    const heard: string[] = []
    link.on('luoshu.outside', event => heard.push(`a ${event.path}`))
    link.on('luoshu.outside', event => {
      heard.push(`b ${event.path}`)
      link.call('core.self')
    })
    link.start()
    core.event('luoshu.outside', 'n.md')
    core.event('core.status')
    expect(heard).toEqual(['a n.md', 'b n.md'])
    expect(core.sent.map(message => message.kind)).toEqual(['ack', 'call', 'ack'])
  })

  it('hands on whether this window is maximized from core.window, acked like any event, and nothing else that comes with it', () => {
    const core = fakeCore()
    const link = new CoreLink(core.bridge)
    const heard: unknown[] = []
    link.on('core.window', event => heard.push(event))
    link.start()
    for (const extra of [{ maximized: true }, { maximized: false }, { maximized: 'yes', text: 'x' }]) core.hears({ v: 1, kind: 'event', seq: 1, topic: 'core.window', ...extra })
    expect(heard).toEqual([{ topic: 'core.window', maximized: true }, { topic: 'core.window', maximized: false }, { topic: 'core.window' }])
    expect(core.sent.map(message => message.kind)).toEqual(['ack', 'ack', 'ack'])
  })

  it('subscribes to topics and keeps a handler that throws from stopping the others', async () => {
    const core = fakeCore({ 'events.subscribe': () => ({ ok: true, result: { standing: [] } }) })
    const link = new CoreLink(core.bridge)
    link.start()
    const heard: string[] = []
    link.on('core.security', () => {
      throw new Error('broken')
    })
    link.on('core.security', () => heard.push('second'))
    await link.subscribe(['core.security'])
    core.event('core.security')
    await settle()
    expect(core.calls('events.subscribe')[0].args).toEqual({ topics: ['core.security'] })
    expect(heard).toEqual(['second'])
  })

  it('ignores a reply it never asked for and anything that is no message', () => {
    const core = fakeCore()
    const link = new CoreLink(core.bridge)
    link.start()
    core.hears({ v: 1, kind: 'reply', id: 99, ok: true })
    core.hears(null)
    core.hears('text')
    expect(core.sent).toEqual([])
  })
})

describe('events the window missed past its credits', () => {
  it('hands each topic events.dropped names to its handlers with no path, and acks nothing for the signal', () => {
    const core = fakeCore()
    const link = new CoreLink(core.bridge)
    link.start()
    const heard: string[] = []
    link.on('core.security', event => heard.push(`${event.topic} ${event.path ?? '-'}`))
    link.on('luoshu.changed', event => heard.push(`${event.topic} ${event.path ?? '-'}`))
    core.hears({ v: 1, kind: 'event', topic: 'events.dropped', topics: ['luoshu.changed', 'core.security', 'other.topic'] })
    expect(heard).toEqual(['luoshu.changed -', 'core.security -'])
    expect(core.sent).toEqual([])
  })

  it('ignores an events.dropped whose topics are no list of names', () => {
    const core = fakeCore()
    const link = new CoreLink(core.bridge)
    link.start()
    const heard: string[] = []
    link.on('core.status', event => heard.push(event.topic))
    core.hears({ v: 1, kind: 'event', topic: 'events.dropped', topics: 'core.status' })
    core.hears({ v: 1, kind: 'event', topic: 'events.dropped', topics: [7, 'core.status'] })
    expect(heard).toEqual(['core.status'])
  })

  // EP-19.82: what plugins make the window ask shares one rate with the human's own calls, and the core drops what is over
  describe('past what the window may send in a second', () => {
    const rate = defaultLimits.messagesPerSecond
    type Sent = { action: string, plugin: string | undefined, path: string | undefined, at: number }
    function linked() {
      vi.useFakeTimers()
      const sent: Sent[] = []
      const link = new CoreLink({
        send: message => {
          const { action, args } = message as { action: string, args?: { plugin?: string, path?: string } }
          sent.push({ action, plugin: args?.plugin, path: args?.path, at: performance.now() })
        },
        listen: () => {},
      })
      const ask = (plugin: string, count: number, action = 'gate.reach') => Array.from({ length: count }, (_, n) => link.call(action, { plugin, path: `${n}.md` }))
      return { link, sent, ask }
    }
    afterEach(() => { vi.useRealTimers() })

    it.each(['luoshu.write', 'luoshu.read', 'storage.set', 'storage.get', 'lock.clear', 'editor.draftsKept', 'app.quit', 'app.openSecurity', 'core.status', 'editor.focusTaken', 'editor.dropToken'])(
      'sends the human\'s own %s at once, before what waits', async action => {
        const { link, sent, ask } = linked()
        ask('alpha', 900)
        expect(sent.length).toBeLessThan(rate / 2)
        void link.call(action)
        expect(sent.at(-1)?.action).toBe(action)
      })

    it('never sends the rest faster than leaves room for those, wherever a second starts', async () => {
      const { sent, ask } = linked()
      for (let n = 0; n < 60; n++) {
        for (const plugin of ['alpha', 'beta', 'gamma']) ask(plugin, 100, n % 2 === 0 ? 'editor.image' : 'gate.reach')
        await vi.advanceTimersByTimeAsync(50)
      }
      const most = Math.max(...sent.map(({ at }) => sent.filter(one => one.at >= at && one.at < at + 1000).length))
      expect(most).toBeLessThanOrEqual(rate * 0.8)
      expect(most).toBeGreaterThan(rate * 0.5)
    })

    it('keeps one plugin\'s flood from holding another\'s calls up, each plugin\'s in the order asked', async () => {
      const { link, sent, ask } = linked()
      ask('alpha', 1400)
      for (let n = 0; n < 5; n++) void link.call('editor.image', { plugin: 'beta', path: `${n}` })
      const { length } = sent
      await vi.advanceTimersByTimeAsync(100)
      const after = sent.slice(length)
      expect(after.filter(one => one.plugin === 'beta')).toHaveLength(5)
      expect(after.slice(0, 10).map(one => one.plugin)).toEqual(['alpha', 'beta', 'alpha', 'beta', 'alpha', 'beta', 'alpha', 'beta', 'alpha', 'beta'])
    })

    it('answers every call: sent once there is room, or refused past what may wait of its plugin', async () => {
      const { sent, ask } = linked()
      const asked = [...ask('alpha', 5000), ...ask('beta', 300)]
      const refused = (await Promise.all(asked.map(each => Promise.race([each, Promise.resolve(null)])))).filter(each => each !== null)
      expect(refused.every(each => !each.ok && each.refusal?.code === 'throttled')).toBe(true)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(sent.length + refused.length).toBe(5300)
      expect(sent.filter(one => one.plugin === 'beta')).toHaveLength(300)
    })

    it('gives a plugin\'s opens their turns by what each costs, and none past what may wait', async () => {
      const { link } = linked()
      const got: boolean[] = []
      for (let n = 0; n < 2000; n++) void link.turn('alpha', 8).then(room => void got.push(room))
      await vi.advanceTimersByTimeAsync(0)
      expect(got.filter(room => room)).toHaveLength(rate * 0.4 / 8)
      expect(got.filter(room => !room)).toHaveLength(2000 - rate * 0.4 / 8 - 1000)
      const before = got.length
      await vi.advanceTimersByTimeAsync(1000)
      expect(got.length - before).toBeLessThanOrEqual(rate * 0.4 / 8 + 1)
      expect(got.length).toBeGreaterThan(before)
    })

    it('keeps the order each plugin asked in, a call that names its plugin apart among them', async () => {
      const { link, sent, ask } = linked()
      ask('alpha', 500)
      void link.call('editor.frameGone', { url: 'u', navigated: false }, { by: 'beta' })
      void link.call('editor.frame', { plugin: 'beta', frame: 'f' })
      await vi.advanceTimersByTimeAsync(60)
      const beta = sent.map(one => one.action).filter(action => action.startsWith('editor.frame'))
      expect(beta).toEqual(['editor.frameGone', 'editor.frame'])
    })

    it('refuses the opens a plugin that ended waits for and still sends the page\'s own calls about it', async () => {
      const { link, sent, ask } = linked()
      ask('alpha', 400)
      const turns = [link.turn('beta', 8), link.turn('beta', 8)]
      ask('beta', 2, 'editor.image')
      link.ended('beta')
      expect(await Promise.all(turns)).toEqual([false, false])
      await vi.advanceTimersByTimeAsync(100)
      expect(sent.filter(one => one.plugin === 'beta')).toHaveLength(2)
      link.ended('nobody')
    })

    // What the link sent of the plugin's since from, a frame or a check, as fast as its turns come
    async function turns(sent: Sent[], from: number, plugin = 'alpha') {
      await vi.advanceTimersByTimeAsync(10_000)
      return sent.slice(from).filter(one => one.plugin === plugin).map(one => one.action)
    }

    it('sends a plugin\'s frame ahead of its access checks that wait, in the turn that was theirs', async () => {
      const { sent, ask } = linked()
      ask('alpha', 500)
      ask('beta', 100)
      ask('alpha', 1, 'editor.frame')
      const { length } = sent
      await vi.advanceTimersByTimeAsync(40)
      expect(sent.slice(length, length + 4).map(one => `${one.plugin} ${one.action}`)).toEqual(['alpha editor.frame', 'beta gate.reach', 'alpha gate.reach', 'beta gate.reach'])
    })

    it('sends a plugin\'s own reach, which its views wait for, ahead of its checks of notes too', async () => {
      const { link, sent, ask } = linked()
      ask('alpha', 500)
      void link.call('gate.reach', { plugin: 'alpha' })
      void link.call('editor.frame', { plugin: 'alpha', frame: 'f' })
      const { length } = sent
      await vi.advanceTimersByTimeAsync(10_000)
      const after = sent.slice(length)
      expect([after[0], after[2]].map(one => `${one!.action} ${one!.path}`)).toEqual(['gate.reach undefined', 'editor.frame undefined'])
    })

    it('sends a check between any two frames that went ahead, so asking for frames without end holds up no check for good', async () => {
      const { sent, ask } = linked()
      ask('alpha', 403)
      const { length } = sent
      ask('alpha', 900, 'editor.frame')
      expect((await turns(sent, length)).slice(0, 6)).toEqual(['editor.frame', 'gate.reach', 'editor.frame', 'gate.reach', 'editor.frame', 'gate.reach'])
    })

    it('lets a frame ahead only while a check of a note is first in line', async () => {
      const { sent, ask } = linked()
      ask('alpha', 400)
      const { length } = sent
      ask('alpha', 1, 'editor.viewKeys')
      ask('alpha', 1)
      ask('alpha', 1, 'editor.frame')
      expect(await turns(sent, length)).toEqual(['editor.viewKeys', 'editor.frame', 'gate.reach'])
    })

    it('then lets it past all that waits behind that check too', async () => {
      const { sent, ask } = linked()
      ask('alpha', 400)
      const { length } = sent
      ask('alpha', 1)
      ask('alpha', 1, 'editor.frameGone')
      ask('alpha', 1, 'editor.viewKeys')
      ask('alpha', 1, 'editor.frame')
      expect(await turns(sent, length)).toEqual(['editor.frame', 'gate.reach', 'editor.frameGone', 'editor.viewKeys'])
    })

    it('keeps what a plugin\'s views wait for in the order asked among itself', async () => {
      const { link, sent, ask } = linked()
      ask('alpha', 500)
      for (const frame of ['a', 'b']) {
        void link.call('gate.reach', { plugin: 'alpha' })
        void link.call('editor.frame', { plugin: 'alpha', frame })
      }
      const { length } = sent
      await vi.advanceTimersByTimeAsync(10_000)
      expect(sent.slice(length).filter(one => one.path === undefined).map(one => one.action)).toEqual(['gate.reach', 'editor.frame', 'gate.reach', 'editor.frame'])
    })

    it('holds nothing back at a normal pace', () => {
      const { sent, ask } = linked()
      ask('alpha', 300)
      expect(sent).toHaveLength(300)
    })
  })
})
