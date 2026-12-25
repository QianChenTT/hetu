import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Capability } from '../api/capabilities.ts'
import type { Change } from '../api/changes.ts'
import type { Caller } from '../api/envelope.ts'
import type { Opening } from '../api/policy-jobs.ts'
import { StateStore } from '../backend/boot/state.ts'
import { createLock } from '../backend/lock/lock.ts'
import { cleanup, entryFor, fakeHistory, fakeLuoshu, filesFor, harness, workerManifest } from './plugins-manager-fakes.ts'

afterEach(cleanup)

describe('the luoshu\'s folder', () => {
  it('goes to the luoshu with hetu\'s data and install folders once the core starts, null with none picked', async () => {
    const luoshu = fakeLuoshu()
    const made = await harness({ modules: { luoshu } })
    await made.pluginsManager.start()
    expect(made.modules.state('luoshu')).toBe('on')
    expect(luoshu.opened).toEqual([{ folder: null, dataDir: made.dataDir, installDir: made.installDir }])
  })

  // A remove goes to the bin the runtime gave. History reads the same folder and gets no way to delete anything
  it('hands the luoshu the bin the runtime gave the core, and history the folders alone', async () => {
    const luoshu = fakeLuoshu()
    const history = fakeHistory()
    const trash = async () => {}
    const made = await harness({ modules: { luoshu, history, trash } })
    await made.pluginsManager.start()
    expect(luoshu.opened).toEqual([{ folder: null, dataDir: made.dataDir, installDir: made.installDir, trash }])
    expect(history.opened).toEqual([{ folder: null, dataDir: made.dataDir, installDir: made.installDir }])
  })

  it('is the state\'s at start and the new one each time luoshu.pick applies', async () => {
    const luoshu = fakeLuoshu()
    let first = ''
    const made = await harness({
      modules: { luoshu },
      before: async ({ dataDir }) => {
        first = path.join(dataDir, '..', 'notes')
        await new StateStore(dataDir).writeLuoshu({ folder: first })
      },
    })
    await made.pluginsManager.start()
    const second = path.join(made.base, 'other notes')
    await made.pluginsManager.apply({ kind: 'luoshu.pick', folder: second })
    expect(luoshu.opened.map(opening => opening.folder)).toEqual([first, second])
  })

  it('marks the luoshu failed when its open throws, with a fault and nothing stopped, until a pick goes through', async () => {
    const luoshu = fakeLuoshu()
    luoshu.throws = true
    const made = await harness({ modules: { luoshu } })
    await made.pluginsManager.start()
    expect(made.modules.state('luoshu')).toBe('failed')
    expect(made.modules.reason('luoshu')).toBe('state-changed')
    expect(made.link.events('fault')).toContainEqual({ plugin: 'luoshu', step: 'open' })
    expect(made.pluginsManager.stopped()).toBeNull()
    luoshu.throws = false
    await made.pluginsManager.apply({ kind: 'luoshu.pick', folder: path.join(made.base, 'notes') })
    expect(made.modules.state('luoshu')).toBe('on')
  })

  it('hands nothing to a luoshu switched off and the folder once it is switched on again', async () => {
    const luoshu = fakeLuoshu()
    const made = await harness({ modules: { luoshu }, switches: { off: ['luoshu'] } })
    await made.pluginsManager.start()
    expect(made.modules.state('luoshu')).toBe('off')
    const folder = path.join(made.base, 'notes')
    await made.pluginsManager.apply({ kind: 'luoshu.pick', folder })
    expect(luoshu.opened).toEqual([])
    await made.pluginsManager.apply({ kind: 'plugin.on', plugin: 'luoshu' })
    expect(made.modules.state('luoshu')).toBe('on')
    expect(luoshu.opened.map(opening => opening.folder)).toEqual([folder])
    await made.pluginsManager.apply({ kind: 'plugin.off', plugin: 'luoshu' })
    expect(luoshu.closed).toBe(1)
  })

  // A write still running tells its change with the luoshu off, so it has to know when its folder is no longer the one
  it('is none for a luoshu switched off once another is picked, and stays for the same one picked again', async () => {
    const luoshu = fakeLuoshu()
    const made = await harness({ modules: { luoshu } })
    await made.pluginsManager.start()
    const [first, second] = [path.join(made.base, 'notes'), path.join(made.base, 'other notes')]
    await made.pluginsManager.apply({ kind: 'luoshu.pick', folder: first })
    await made.pluginsManager.apply({ kind: 'plugin.off', plugin: 'luoshu' })
    await made.pluginsManager.apply({ kind: 'luoshu.pick', folder: first })
    expect(luoshu.opened.map(opening => opening.folder)).toEqual([null, first])
    await made.pluginsManager.apply({ kind: 'luoshu.pick', folder: second })
    expect(luoshu.opened.map(opening => opening.folder)).toEqual([null, first, null])
    await made.pluginsManager.apply({ kind: 'plugin.on', plugin: 'luoshu' })
    expect(luoshu.opened.at(-1)!.folder).toBe(second)
  })
})

// A harness started on a notes folder of its own, with the folder it was started on
async function started(options: Parameters<typeof harness>[0] = {}) {
  let first = ''
  const made = await harness({
    ...options,
    before: async ({ dataDir }) => {
      first = path.join(dataDir, '..', 'notes')
      await new StateStore(dataDir).writeLuoshu({ folder: first })
    },
  })
  await made.pluginsManager.start()
  return { ...made, first, second: path.join(made.base, 'other notes') }
}

describe('a pick of another folder ends what was begun under the one before', () => {
  it('its open calls and tokens, of the lock, the luoshu and history, never at the folder already picked', async () => {
    let tokens = 0
    const { pluginsManager, link, first, second } = await started({ pluginsManager: { folderLeft: () => { tokens++ } } })
    await pluginsManager.apply({ kind: 'luoshu.pick', folder: first })
    await pluginsManager.apply({ kind: 'confirmOff', on: true })
    expect([link.left, tokens]).toEqual([[], 0])
    await pluginsManager.apply({ kind: 'luoshu.pick', folder: second })
    expect([link.left, tokens]).toEqual([[['lock', 'luoshu', 'history']], 1])
  })

  it('nothing when the pick could not be written', async () => {
    let tokens = 0
    const { pluginsManager, store, link, second } = await started({ pluginsManager: { folderLeft: () => { tokens++ } } })
    store.writeLuoshu = async () => { throw new Error('the disk is full') }
    await expect(pluginsManager.apply({ kind: 'luoshu.pick', folder: second })).rejects.toThrow('the disk is full')
    expect([link.left, tokens]).toEqual([[], 0])
  })

  it('goes on past a step that throws, with a fault for it, and the modules still take the folder', async () => {
    const luoshu = fakeLuoshu()
    const { pluginsManager, link, second } = await started({
      modules: { luoshu }, pluginsManager: { folderLeft: () => { throw new Error('a token that would not end') } },
    })
    link.folderLeft = () => { throw new Error('a call that would not end') }
    await pluginsManager.apply({ kind: 'luoshu.pick', folder: second })
    expect(link.events('fault')).toEqual(expect.arrayContaining([{ plugin: 'router', step: 'folderLeft' }, { plugin: 'runtime', step: 'folderLeft' }]))
    expect(luoshu.opened.at(-1)?.folder).toBe(second)
    expect(link.resynced).toEqual(['luoshu'])
  })
})

describe('a pick tells the luoshu\'s subscribers to read again', () => {

  // What was begun under the folder before ends while the modules still hold it, so nothing left open can act on the
  // one picked. Before the router hears of the new grants snapshot, so a gate that comes back with the pick adds no second one
  it('once what was open ended, then the lock, the luoshu and history took the folder and before the router hears of the change', async () => {
    const order: string[] = []
    const luoshu = fakeLuoshu()
    const history = fakeHistory()
    const lock = createLock({ clock: () => performance.now() })
    for (const [name, role] of [['lock', lock.role], ['luoshu', luoshu.role], ['history', history.role]] as const) {
      const open = role.open.bind(role)
      role.open = (opening: Opening) => {
        order.push(`${name} ${path.basename(opening.folder ?? '')}`)
        open(opening)
      }
    }
    const { pluginsManager, link, second } = await started({
      modules: { lock, luoshu, history }, pluginsManager: { folderLeft: () => { order.push('tokens end') } },
    })
    order.length = 0
    link.folderLeft = () => { order.push('calls end') }
    link.resyncModule = module => { order.push(`resync ${module}`) }
    link.changed = () => { order.push('changed') }
    await pluginsManager.apply({ kind: 'luoshu.pick', folder: second })
    expect(order).toEqual(['calls end', 'tokens end', 'lock other notes', 'luoshu other notes', 'history other notes', 'resync luoshu', 'changed'])
  })

  it('on the first pick and on each pick of another folder, never for the folder already picked or another change', async () => {
    const luoshu = fakeLuoshu()
    const made = await harness({ modules: { luoshu } })
    await made.pluginsManager.start()
    const [first, second] = [path.join(made.base, 'notes'), path.join(made.base, 'other notes')]
    const told: number[] = []
    for (const folder of [first, first, second, second, first]) {
      await made.pluginsManager.apply({ kind: 'luoshu.pick', folder })
      told.push(made.link.resynced.length)
    }
    await made.pluginsManager.apply({ kind: 'confirmOff', on: true })
    expect(told).toEqual([1, 1, 2, 2, 3])
    expect(made.link.resynced).toEqual(['luoshu', 'luoshu', 'luoshu'])
    // The folder already picked is still handed over, which is how a luoshu that failed on it comes back
    expect(luoshu.opened.map(opening => opening.folder)).toEqual([null, first, first, second, second, first])
  })

  // A reader that listed while the luoshu couldn't answer holds nothing or the notes of before, and one that requires no
  // luoshu isn't started again with it
  it('on the folder already picked too when the luoshu that failed on it comes back', async () => {
    const luoshu = fakeLuoshu()
    luoshu.throws = true
    const { pluginsManager, modules, link, first } = await started({ modules: { luoshu } })
    expect(modules.state('luoshu')).toBe('failed')
    await pluginsManager.apply({ kind: 'luoshu.pick', folder: first })
    expect(link.resynced).toEqual([])
    luoshu.throws = false
    await pluginsManager.apply({ kind: 'luoshu.pick', folder: first })
    expect(modules.state('luoshu')).toBe('on')
    expect(link.resynced).toEqual(['luoshu'])
  })

  it('once the luoshu switched on has the folder picked while it was off, before the router hears of the change', async () => {
    const order: string[] = []
    const luoshu = fakeLuoshu()
    const { pluginsManager, link, second } = await started({ modules: { luoshu } })
    await pluginsManager.apply({ kind: 'plugin.off', plugin: 'luoshu' })
    await pluginsManager.apply({ kind: 'luoshu.pick', folder: second })
    const open = luoshu.role.open.bind(luoshu.role)
    luoshu.role.open = (opening: Opening) => {
      order.push(`luoshu ${path.basename(opening.folder ?? '')}`)
      open(opening)
    }
    link.resyncModule = module => { order.push(`resync ${module}`) }
    link.changed = () => { order.push('changed') }
    await pluginsManager.apply({ kind: 'plugin.on', plugin: 'luoshu' })
    expect(order.slice(0, 3)).toEqual(['luoshu other notes', 'resync luoshu', 'changed'])
    order.length = 0
    await pluginsManager.apply({ kind: 'plugin.off', plugin: 'luoshu' })
    await pluginsManager.apply({ kind: 'plugin.on', plugin: 'storage' })
    expect(order).not.toContain('resync luoshu')
  })

  it('tells nobody when the pick could not be written', async () => {
    const { pluginsManager, store, link, second } = await started()
    store.writeLuoshu = async () => { throw new Error('the disk is full') }
    await expect(pluginsManager.apply({ kind: 'luoshu.pick', folder: second })).rejects.toThrow('the disk is full')
    expect(link.resynced).toEqual([])
  })

  it('records a resync that throws as a fault and still hands exec and the router the change', async () => {
    const { pluginsManager, link, second } = await started()
    link.resyncModule = () => { throw new Error('a subscriber the router could not tell') }
    const before = link.changes
    await pluginsManager.apply({ kind: 'luoshu.pick', folder: second })
    expect(link.events('fault')).toContainEqual({ plugin: 'router', step: 'resync' })
    expect(link.changes).toBeGreaterThan(before)
  })
})

// A request says nothing of the notes folder, so the human reads it with the one picked in mind
describe('a request held over a pick of another folder', () => {
  const trusted: Caller = { kind: 'window', role: 'trusted', n: 1 }
  const notes: Capability = { type: 'luoshu.read', paths: ['notes/**'] }
  const on: Change = { kind: 'item.on', plugin: 'alpha', capability: notes }
  const off: Change = { kind: 'item.off', plugin: 'alpha', capability: notes }
  const code = (work: Promise<unknown>) => work.then(() => null, (err: { code?: string }) => err.code ?? String(err))

  // alpha holds notes switched off
  async function waiting() {
    const made = await started({
      folder: { alpha: filesFor(workerManifest('alpha', { capabilities: [notes] })) },
      entries: { alpha: root => entryFor(root, { granted: [notes] }) },
      pluginsManager: { confirmDelayMs: 0 },
    })
    const { pluginsManager, store, second } = made
    await pluginsManager.apply(off)
    const ask = async (change: Change = on) => {
      const answer = await pluginsManager.request(change, trusted)
      if (!('held' in answer)) throw new Error('applied, not held')
      return answer.held
    }
    // Picks folder and does what the test asks once the write of luoshu.json is under way
    const pickDuring = async <T>(during: () => Promise<T>, folder = second): Promise<T> => {
      const write = store.writeLuoshu.bind(store)
      let done: Promise<T> | null = null
      store.writeLuoshu = input => {
        store.writeLuoshu = write
        const written = write(input)
        done = during()
        return written
      }
      await pluginsManager.apply({ kind: 'luoshu.pick', folder })
      return done!
    }
    const isOff = async () => (await store.load()).state.plugins.alpha.off
    return { ...made, ask, pickDuring, isOff }
  }

  it('goes stale at its Confirm when it was raised while the pick was being written', async () => {
    const { pluginsManager, link, ask, pickDuring, isOff } = await waiting()
    const before = await isOff()
    const id = await pickDuring(() => ask())
    expect(await code(pluginsManager.confirm(id, {}))).toBe('stale')
    expect(await isOff()).toEqual(before)
    expect(link.events('security.stale')).toMatchObject([{ kind: 'item.on', target: 'alpha' }])
  })

  it('goes stale though the folder it was raised under is picked again', async () => {
    const { pluginsManager, ask, first, second } = await waiting()
    const id = await ask()
    for (const folder of [second, first]) await pluginsManager.apply({ kind: 'luoshu.pick', folder })
    expect(await code(pluginsManager.confirm(id, {}))).toBe('stale')
  })

  it('gives way to the same change asked again after the pick, whose Confirm counts', async () => {
    const { pluginsManager, link, ask, pickDuring, isOff } = await waiting()
    const before = await pickDuring(() => ask())
    const after = await ask()
    expect(after).not.toBe(before)
    expect(pluginsManager.pending().map(({ id }) => id)).toEqual([after])
    expect(link.events('security.withdrawn')).toMatchObject([{ kind: 'item.on', target: 'alpha' }])
    expect(await code(pluginsManager.confirm(before, {}))).toBe('not-found')
    expect(await ask()).toBe(after)
    expect(await code(pluginsManager.confirm(after, {}))).toBeNull()
    expect(await isOff()).toEqual([])
  })

  it('stays good when the folder already picked is picked again or the pick can\'t be written', async () => {
    const { pluginsManager, store, ask, pickDuring, first, second } = await waiting()
    const id = await pickDuring(() => ask(), first)
    const write = store.writeLuoshu
    store.writeLuoshu = async () => { throw new Error('the disk is full') }
    await expect(pluginsManager.apply({ kind: 'luoshu.pick', folder: second })).rejects.toThrow('the disk is full')
    store.writeLuoshu = write
    expect(await ask()).toBe(id)
    expect(await code(pluginsManager.confirm(id, {}))).toBeNull()
  })

  it('holds back no narrowing asked while the pick is written, which applies with no Confirm', async () => {
    const { pluginsManager, ask, pickDuring, isOff } = await waiting()
    const before = await isOff()
    await pluginsManager.confirm(await ask(), {})
    expect(await isOff()).not.toEqual(before)
    expect(await pickDuring(() => pluginsManager.request(off, trusted))).toEqual({ applied: true })
    expect(await isOff()).toEqual(before)
  })
})
