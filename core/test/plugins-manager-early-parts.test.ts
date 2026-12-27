import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SecurityList } from '../api/actions.ts'
import type { Change } from '../api/changes.ts'
import type { Caller } from '../api/envelope.ts'
import { doorId, type coreModuleIds } from '../api/ids.ts'
import { capabilityKey } from '../api/capabilities.ts'
import { cleanup, DOOR_CODE, entryFor, filesFor, harness, until, workerManifest } from './plugins-manager-fakes.ts'
import { TEST_BODY } from './waits.ts'

// The parts of hetu switched before the plugin folder's scan ended. The scan makes no record of a part, so nothing it
// does replaces the change, while a plugin's own changes wait for it (EP-23.63)

type ModuleId = typeof coreModuleIds[number]
// Runs once, after a plugin's files were read and before the scan goes on with them
const scan = { onRead: null as null | (() => Promise<void>) }
vi.mock('../backend/plugins-manager/verify.ts', async original => {
  const real = await original<typeof import('../backend/plugins-manager/verify.ts')>()
  return { ...real, readPlugin: async (...args: Parameters<typeof real.readPlugin>) => {
    const read = await real.readPlugin(...args)
    const act = scan.onRead
    scan.onRead = null
    await act?.()
    return read
  } }
})

afterEach(async () => {
  scan.onRead = null
  await cleanup()
})

const trusted: Caller = { kind: 'window', role: 'trusted', n: 1 }
const code = (work: Promise<unknown>) => work.then(() => null, (err: { code?: string }) => err.code ?? String(err))
type Made = Awaited<ReturnType<typeof harness>>
const listed = async (made: Made) => await made.pluginsManager.serve({
  callId: 'c1', caller: trusted, root: trusted, action: 'security.list', args: undefined, deadline: Date.now() + TEST_BODY,
}) as SecurityList

describe('a part of hetu before the plugin folder is scanned', () => {
  it.each<ModuleId | typeof doorId>(['heartbeat', 'recording', 'gate', 'flood-control', 'grant-risk-classifier', 'security-view', 'lock', doorId])('switches %s off and on while the door holds the start, and the scan leaves it so', async id => {
    const made = await harness({ door: DOOR_CODE, folder: { search: filesFor(workerManifest('search')) }, behave: { [doorId]: { ready: false } } })
    const starting = made.pluginsManager.start()
    expect(await made.pluginsManager.pastCore()).toBe('up')
    await until(() => made.runtime.order().includes(doorId))
    const off = async () => (await made.store.load()).state.switches.off.includes(id)
    const change = (kind: 'plugin.on' | 'plugin.off'): Change => ({ kind, plugin: id })
    await made.pluginsManager.apply(change('plugin.off'))
    expect(await off()).toBe(true)
    await made.pluginsManager.apply(change('plugin.on'))
    expect(await off()).toBe(false)
    await made.pluginsManager.apply(change('plugin.off'))
    await starting
    expect(await off()).toBe(true)
    const list = await listed(made)
    expect(list.scanned).toBe(true)
    expect(list.plugins.find(row => row.id === id)).toMatchObject({ on: false })
    expect(list.plugins.find(row => row.id === 'search')).toMatchObject({ from: 'folder' })
  })

  it('still refuses each other change that names a part, and a switch of an id no part has', async () => {
    const made = await harness({ door: DOOR_CODE, folder: { search: filesFor(workerManifest('search')) }, behave: { [doorId]: { ready: false } } })
    const starting = made.pluginsManager.start()
    expect(await made.pluginsManager.pastCore()).toBe('up')
    await until(() => made.runtime.order().includes(doorId))
    const changes: Change[] = [
      { kind: 'plugin.reset', plugin: doorId }, { kind: 'plugin.clearStorage', plugin: doorId }, { kind: 'plugin.remove', plugin: 'gate' },
      { kind: 'plugin.off', plugin: 'search' }, { kind: 'plugin.on', plugin: 'search' }, { kind: 'plugin.off', plugin: 'nobody' },
    ]
    for (const change of changes) expect(await code(made.pluginsManager.apply(change)), JSON.stringify(change)).toBe('unavailable')
    await starting
  })

  // The classifier switched on writes each plugin's class at once, so a scan that took the entry before it read the files
  // would put the old one back for the rest of the run
  it('keeps the class the classifier gives a plugin when it is switched on while the scan reads that plugin', async () => {
    const net = { type: 'net.fetch' as const, hosts: ['example.com'] }
    const made = await harness({
      switches: { off: ['grant-risk-classifier'] }, folder: { sync: filesFor(workerManifest('sync', { capabilities: [net] })) },
      entries: { sync: (root: string) => entryFor(root, { granted: [net], class: 0 }) },
    })
    let ran = false
    scan.onRead = async () => {
      await made.pluginsManager.apply({ kind: 'plugin.on', plugin: 'grant-risk-classifier' })
      await until(async () => (await made.store.load()).state.plugins.sync!.class !== 0)
      ran = true
    }
    await made.pluginsManager.start()
    expect(ran).toBe(true)
    const stored = (await made.store.load()).state.plugins.sync!
    const row = (await listed(made)).plugins.find(one => one.id === 'sync')!
    expect(stored.class).toBeGreaterThan(0)
    expect(row.class).toBe(stored.class)
    expect(row.items.filter(item => item.firstUse).map(item => capabilityKey(item.capability))).toEqual((stored.firstUse ?? []).map(capabilityKey))
  })
})
