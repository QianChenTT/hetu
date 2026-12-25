import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Capability } from '../api/capabilities.ts'
import type { Change } from '../api/changes.ts'
import type { Call, Prepared } from '../api/policy-jobs.ts'
import { createLuoshu } from '../backend/providers/luoshu/luoshu.ts'
import { joinedCore } from './joined-core.ts'
import { luoshuModule } from './modules-fakes.ts'
import { DOOR_CODE, filesFor, workerManifest, writeFolder, type Half } from './plugins-manager-fakes.ts'
import { pollUntil } from './poll-until.ts'
import { CORE_ANSWER } from './waits.ts'

// The refusal code of a call cut off by one change in the trusted window, over the joined core with the real gate. A
// change can stop the plugin that made the call, the one it was handed to or neither

const read: Capability = { type: 'luoshu.read', paths: ['**'] }
const asks: Capability[] = [read, { type: 'plugin.call', targets: ['answerer'] }]
const handles: Capability[] = [{ type: 'door.handle' }]

// asker reads notes and calls answerer, leaner reads notes and requires answerer, holder holds door.handle and bystander
// nothing. A read of the note waits in perform until let go
async function joined() {
  const luoshu = createLuoshu()
  let letGo = () => {}
  const held = new Promise<void>(resolve => { letGo = resolve })
  let performing = 0
  const provider = {
    prepare: luoshu.provider.prepare,
    release: luoshu.provider.release,
    perform: async (call: Call, prepared: Prepared) => {
      performing++
      await held
      return luoshu.provider.perform(call, prepared)
    },
  }
  const plugin = (id: string, granted: Capability[], extra: object = {}) => ({ files: filesFor(workerManifest(id, { capabilities: granted, ...extra })), entry: { granted } })
  const core = await joinedCore({
    door: DOOR_CODE,
    plugins: {
      asker: plugin('asker', asks),
      leaner: plugin('leaner', [read], { requires: ['answerer'] }),
      answerer: plugin('answerer', [], { provides: { actions: { query: {} } } }),
      holder: plugin('holder', handles),
      bystander: plugin('bystander', []),
    },
    fill: ({ folder }) => writeFolder(folder, { 'a.md': 'alpha' }),
    wire: { modules: { luoshu: luoshuModule(provider, luoshu.role) } },
    ready: true,
    close: () => { letGo(); luoshu.close() },
  })
  const { runtime, recording, dataDir } = core
  const reading = async (id: string) => {
    const before = performing
    const reply = runtime.half(id).ask('luoshu.read', { path: 'a.md' }, CORE_ANSWER)
    await pollUntil(() => performing > before, { timeout: CORE_ANSWER, interval: 2, what: 'the read in perform' })
    return { reply }
  }
  const delivered = async (from: Half, to: string, action: string, args: unknown, extra: object = {}) => {
    const reply = from.ask(action, args, CORE_ANSWER, extra)
    await pollUntil(() => runtime.half(to).got('call').length > 0, { timeout: CORE_ANSWER, interval: 2, what: `${action} delivered` })
    return { reply }
  }
  const open = {
    'own read': () => reading('asker'),
    'dependent read': () => reading('leaner'),
    'plugin call': () => delivered(runtime.half('asker'), 'answerer', 'answerer.query', {}),
    'role call': () => delivered(runtime.half('mcp-http-handler', 1, 'utility'), 'holder', 'door.handle', { body: '{}', headers: {} }, { onBehalf: 'client-1' }),
  }
  // The code of each record of a call that ended refused
  const codes = async () => {
    await recording.flush()
    const text = await readFile(path.join(dataDir, 'events', 'events-1.jsonl'), 'utf8')
    return text.split('\n').slice(0, -1).map(line => JSON.parse(line) as { event: string, action?: string, code?: string })
      .filter(record => record.event === 'audit.call' && ['luoshu.read', 'answerer.query', 'door.handle'].includes(record.action!) && record.code !== undefined && record.code !== 'ok')
      .map(record => record.code)
  }
  return { ...core, open, codes, letGo: () => letGo() }
}

type Open = keyof Awaited<ReturnType<typeof joined>>['open']
const off = (plugin: string): Change => ({ kind: 'plugin.off', plugin })
const remove = (plugin: string): Change => ({ kind: 'plugin.remove', plugin })

describe('a call cut off by a change', () => {
  // The code its record keeps. A caller that stopped has no port left to hear a reply on
  it.each<[Open, string, Change, string]>([
    ['own read', 'its plugin is switched off', off('asker'), 'stopped'],
    ['own read', 'its plugin is removed', remove('asker'), 'stopped'],
    ['dependent read', 'what its plugin requires is switched off', off('answerer'), 'stopped'],
    ['dependent read', 'what its plugin requires is removed', remove('answerer'), 'stopped'],
    ['plugin call', 'the plugin it was handed to is switched off', off('answerer'), 'stopped'],
    ['plugin call', 'the plugin it was handed to is removed', remove('answerer'), 'stopped'],
    ['plugin call', 'the plugin that made it is switched off', off('asker'), 'stale'],
    ['role call', 'the role\'s holder is switched off', off('holder'), 'stale'],
    ['role call', 'the role\'s holder is removed', remove('holder'), 'stale'],
    ['role call', 'the door is switched off', off('mcp-http-handler'), 'stopped'],
  ])('%s, when %s', async (which, _when, change, code) => {
    const made = await joined()
    await made.open[which]()
    await made.pluginsManager.apply(change)
    await made.pluginsManager.settled()
    expect(await made.codes()).toEqual([code])
  })

  // The old build stops once the new one's entry is written
  it.each<[Open, string, string]>([
    ['own read', 'asker', 'stopped'],
    ['dependent read', 'answerer', 'stopped'],
    ['plugin call', 'answerer', 'stopped'],
    ['role call', 'holder', 'stopped'],
  ])('%s, when an update of %s is applied', async (which, id, code) => {
    const made = await joined()
    const next = path.join(made.dataDir, 'staging', 'next')
    await writeFolder(next, filesFor({ ...JSON.parse(await readFile(path.join(made.dataDir, 'plugins', id, 'hetu-plugin.json'), 'utf8')), version: '1.1.0' }))
    await made.pluginsManager.update(id, next)
    await made.open[which]()
    await made.pluginsManager.apply({ kind: 'plugin.update', plugin: id })
    await made.pluginsManager.settled()
    expect(made.pluginsManager.plugin(id)).toMatchObject({ state: 'ready', incarnation: 2 })
    expect(await made.codes()).toEqual([code])
  })

  it.each<[Open, string, Change]>([
    ['own read', 'another plugin is switched off', off('bystander')],
    ['own read', 'Confirm-off is switched on', { kind: 'confirmOff', on: true }],
    ['own read', 'the gate is switched off', off('gate')],
  ])('is not the %s when %s, which runs to its end', async (which, _when, change) => {
    const made = await joined()
    const { reply } = await made.open[which]()
    await made.pluginsManager.apply(change)
    await made.pluginsManager.settled()
    expect(await made.codes()).toEqual([])
    made.letGo()
    expect(await reply).toMatchObject({ ok: true, result: { text: 'alpha' } })
  })
})
