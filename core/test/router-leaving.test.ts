import { afterEach, describe, expect, it } from 'vitest'
import { folderLeavingStates } from '../api/actions.ts'
import { folderLeavingEvent } from '../api/envelope.ts'
import type { Caller } from '../api/envelope.ts'
import { cleanup, code, harness, tick, trusted, windowWay, worker, type Message } from './router-fakes.ts'

// The router's half of leaving the notes folder: which windows are told, whose answer counts and who is refused after
// the swap. The fake core serves the answer and the id as the plugins manager does

afterEach(cleanup)

const TOPIC = 'core.folderLeaving'
const NOTES = ['luoshu', 'lock']
const load = (n: number): Caller => ({ kind: 'window', role: 'editor', n })

function made() {
  const parts = harness({ core: async call => {
    const { pick } = (call.args ?? {}) as { pick: number }
    if (call.action === 'core.notesClosed' && !parts.router.notesClosed(call.caller, pick)) throw { code: 'invalid' }
    if (call.action === 'core.folderId') parts.router.folderIdAnswered(call.caller)
    return null
  } })
  parts.luoshu.files.set('a.md', 'text')
  const way = windowWay(parts.router, { one: load(1), two: load(2), trusted })
  const hears = (sender: string) => way.ask(sender, 'events.subscribe', { topics: [TOPIC] })
  const said = (events: Message[]) => events.filter(event => event.topic === TOPIC).map(({ pick, state }) => [pick, state])
  const read = async (sender = 'one') => code(await way.ask(sender, 'luoshu.read', { path: 'a.md' }))
  const closed = async (pick: number, sender = 'one') => code(await way.ask(sender, 'core.notesClosed', { pick }))
  // Whether the wait is over, once whatever could end it had its turn
  const over = async (leave: { closed: Promise<void> }) => {
    let ended = false
    void leave.closed.then(() => { ended = true })
    // Only promise turns lie between an answer and the end of the wait, so 5 ms is past them all
    await tick(5)
    return ended
  }
  return { ...parts, way, hears, said, read, closed, over }
}

describe('the editor window told that the notes folder is leaving', () => {
  it('hears the pick by its number, then its end, in the contract\'s shape with no folder', async () => {
    const { router, way, hears, said } = made()
    await hears('one')
    const first = router.tellFolderLeaving()
    first.end()
    const second = router.tellFolderLeaving()
    second.swapped(NOTES)
    second.end()
    second.end()
    expect(said(way.events())).toEqual([[1, 'leaving'], [1, 'stays'], [2, 'leaving'], [2, 'swapped']])
    for (const event of way.events()) expect(folderLeavingEvent.safeParse(event).success).toBe(true)
    expect(folderLeavingEvent.shape.state.options).toEqual([...folderLeavingStates])
  })

  it('is the editor window alone: the trusted window hears nothing and is waited for never, a plugin can\'t subscribe', async () => {
    const { router, way, hears, over, connect } = made()
    await hears('trusted')
    expect(code(await connect(worker('search')).ask('events.subscribe', { topics: [TOPIC] }))).toBe('not-granted')
    const leave = router.tellFolderLeaving()
    expect(await over(leave)).toBe(true)
    leave.end()
    expect(way.events()).toEqual([])
  })

  it('hears it past its credits too, since it takes none', async () => {
    const { router, way, hears, said } = made()
    await way.ask('one', 'events.subscribe', { topics: ['core.status'] })
    await hears('one')
    for (let n = 0; n < 400; n++) router.status()
    expect(way.events().length).toBeLessThan(400)
    router.tellFolderLeaving()
    expect(said(way.events())).toEqual([[1, 'leaving']])
  })

  it('is told and waited for when it subscribes in the middle of the wait, and once for each load', async () => {
    const { router, way, hears, said, closed, over } = made()
    await hears('one')
    const leave = router.tellFolderLeaving()
    await hears('two')
    await hears('one')
    expect(said(way.events())).toEqual([[1, 'leaving'], [1, 'leaving']])
    expect(await closed(1)).toBeNull()
    expect(await over(leave)).toBe(false)
    expect(await closed(1, 'two')).toBeNull()
    expect(await over(leave)).toBe(true)
  })
})

describe('the wait for the editor window', () => {
  it('is none when no window hears the topic, and nothing is refused after', async () => {
    const { router, over, read, way } = made()
    await way.ask('one', 'events.subscribe', { topics: ['core.quitting'] })
    const leave = router.tellFolderLeaving()
    expect(await over(leave)).toBe(true)
    leave.swapped(NOTES)
    leave.end()
    expect(await read()).toBeNull()
    expect(way.events()).toEqual([])
  })

  it('ends on the answer to this pick alone, never on a late one to the pick before', async () => {
    const { router, hears, closed, over } = made()
    await hears('one')
    router.tellFolderLeaving().end()
    const second = router.tellFolderLeaving()
    expect(await closed(1)).toBeNull()
    expect(await over(second)).toBe(false)
    expect(await closed(2)).toBeNull()
    expect(await over(second)).toBe(true)
  })

  it('takes no answer for a pick that load was never told of, and none from another window or a plugin', async () => {
    const { router, hears, closed, over, connect } = made()
    expect(await closed(1)).toBe('invalid')
    await hears('one')
    const leave = router.tellFolderLeaving()
    expect(await closed(2)).toBe('invalid')
    expect(await closed(1, 'two')).toBe('invalid')
    expect(await closed(1, 'trusted')).toBe('not-granted')
    expect(code(await connect(worker('search')).ask('core.notesClosed', { pick: 1 }))).toBe('not-granted')
    expect(await over(leave)).toBe(false)
  })

  it('ends when the load is gone, by a crash, a reload or a close', async () => {
    const { router, hears, over } = made()
    await hears('one')
    const leave = router.tellFolderLeaving()
    router.end(load(1))
    expect(await over(leave)).toBe(true)
  })
})

describe('an editor window whose folder went before it closed its notes', () => {
  async function swapped() {
    const parts = made()
    await parts.hears('one')
    const leave = parts.router.tellFolderLeaving()
    expect(await parts.read()).toBeNull()
    leave.swapped(NOTES)
    leave.end()
    return parts
  }
  const asks = [
    ['luoshu.read', { path: 'a.md' }], ['luoshu.write', { path: 'a.md', text: 'late' }], ['luoshu.list', {}],
    ['luoshu.remove', { path: 'a.md', baseVersion: '0'.repeat(64) }], ['luoshu.move', { from: 'a.md', to: 'b.md' }],
    ['lock.set', { paths: ['a.md'], ms: 1000 }], ['lock.clear', { paths: ['a.md'] }], ['lock.held', { paths: ['a.md'] }],
  ] as const

  it.each(['on', 'off'] as const)('is refused every luoshu and lock call unavailable with the gate %s, reaching neither, while its storage goes on', async gate => {
    const { way, luoshu, pluginsManager, providers } = await swapped()
    pluginsManager.policyJobs.gate = gate
    const lock: unknown[] = []
    providers.lock = { prepare: async call => { lock.push(call); return { scope: {} } }, perform: async () => null }
    luoshu.prepared.length = 0
    for (const [action, args] of asks) expect([action, code(await way.ask('one', action, args))]).toEqual([action, 'unavailable'])
    expect([luoshu.prepared, lock]).toEqual([[], []])
    expect(code(await way.ask('one', 'storage.set', { key: 'draft', value: 'late' }))).toBeNull()
  })

  it('is let in once it closed its notes for this pick and read the id, in either order, neither alone being enough', async () => {
    for (const steps of [['closed', 'id'], ['id', 'closed']]) {
      const { way, closed, read } = await swapped()
      const step = (name: string) => (name === 'closed' ? closed(1) : way.ask('one', 'core.folderId'))
      await step(steps[0])
      expect(await read()).toBe('unavailable')
      await step(steps[1])
      expect(await read()).toBeNull()
    }
  })

  it('needs the id read after the swap though it answered in time', async () => {
    const { router, way, hears, closed, read } = made()
    await hears('one')
    const leave = router.tellFolderLeaving()
    await closed(1)
    await way.ask('one', 'core.folderId')
    leave.swapped(NOTES)
    leave.end()
    expect(await read()).toBe('unavailable')
    await way.ask('one', 'core.folderId')
    expect(await read()).toBeNull()
  })

  // The id it holds is of the folder it left, so an answer after the swap isn't enough either
  it('needs the id read after the swap though it read one before and answers late', async () => {
    const { router, way, hears, closed, read } = made()
    await hears('one')
    const leave = router.tellFolderLeaving()
    await way.ask('one', 'core.folderId')
    leave.swapped(NOTES)
    leave.end()
    await closed(1)
    expect(await read()).toBe('unavailable')
    await way.ask('one', 'core.folderId')
    expect(await read()).toBeNull()
  })

  it('is never let in by an answer to the pick before, and is by one to a later pick that came to nothing', async () => {
    const { router, way, closed, read } = await swapped()
    const second = router.tellFolderLeaving()
    second.swapped(NOTES)
    second.end()
    await way.ask('one', 'core.folderId')
    expect(await closed(1)).toBeNull()
    expect(await read()).toBe('unavailable')
    const third = router.tellFolderLeaving()
    third.end()
    expect(await closed(3)).toBeNull()
    expect(await read()).toBeNull()
  })

  it('leaves the next load free, which holds no text of the folder before', async () => {
    const { router, read } = await swapped()
    router.end(load(1))
    expect(await read('two')).toBeNull()
    // A window opened again counts its loads from one, so its name comes back with nothing owed
    expect(await read('one')).toBeNull()
  })

  it('refuses no other caller', async () => {
    const { connect, gate, read } = await swapped()
    gate.grants.search = [{ type: 'luoshu.read', paths: ['**'] }]
    expect(code(await connect(worker('search')).ask('luoshu.read', { path: 'a.md' }))).toBeNull()
    expect(await read('two')).toBeNull()
  })
})

describe('a pick that came to nothing', () => {
  it('refuses nothing, answered or not', async () => {
    const { router, hears, read } = made()
    await hears('one')
    router.tellFolderLeaving().end()
    expect(await read()).toBeNull()
  })
})

describe('the word that hetu quits', () => {
  it('reaches the core\'s listeners before the windows', async () => {
    const { router, way } = made()
    await way.ask('one', 'events.subscribe', { topics: ['core.quitting'] })
    const heard: number[] = []
    router.onQuitting(() => { heard.push(way.events().length) })
    router.quitting()
    expect(heard).toEqual([0])
    expect(way.events()).toHaveLength(1)
  })
})
