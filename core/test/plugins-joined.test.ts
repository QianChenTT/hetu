import { readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Capability } from '../api/capabilities.ts'
import { coreModuleIds, doorId } from '../api/ids.ts'
import { defaultSwitches, StateStore, type Plugin } from '../backend/boot/state.ts'
import { joinedCore } from './joined-core.ts'
import {
  entryFor, filesFor, hashOf, listsFreely, oldFirstPartyEntry, plant, tempBase, until, workerManifest, writeFolder,
  writeApproved,
} from './plugins-manager-fakes.ts'
import { CORE_ANSWER } from './waits.ts'

// Folder plugins on the joined core over a real boot, the core modules as they ship and the log on

const open: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const close of open.splice(0)) await close()
})

type Reply = { ok?: boolean, result?: unknown, refusal?: { code: string } }

// A reply holding these fields. Compared with toEqual a red prints the whole reply, its refusal included, where
// toMatchObject leaves out the fields nobody asked about
const replied = (fields: Reply): unknown => expect.objectContaining(fields)

const listAll: Capability = { type: 'luoshu.list', paths: ['**'] }
const readAll: Capability = { type: 'luoshu.read', paths: ['**'] }
const writeAll: Capability = { type: 'luoshu.write', paths: ['**'] }

// A data folder the test fills before the boot, then the core started on it with the fake runtime. folder is the notes
// folder picked, none when null
async function joined(fill: (dataDir: string, store: StateStore) => Promise<void>, folder: string | null) {
  const { booted, recording, pluginsManager, modules, runtime, dataDir } = await joinedCore({
    picked: folder,
    fill: async ({ dataDir, store }) => fill(dataDir, store),
  })
  // The log's whole lines once what the core holds back is written
  const records = async () => {
    await recording.flush()
    const text = await readFile(path.join(dataDir, 'events', 'events-1.jsonl'), 'utf8')
    return text.split('\n').slice(0, -1).map(line => JSON.parse(line) as Record<string, unknown>)
  }
  // A call from a folder plugin's worker
  const call = async (id: string, action: string, args: unknown) => (await runtime.half(id).ask(action, args, CORE_ANSWER)) as Reply | null
  return { booted, pluginsManager, modules, runtime, dataDir, records, call }
}

const notesFolder = async (notes: Record<string, string>) => {
  const folder = path.join(await tempBase(), 'notes')
  await writeFolder(folder, notes)
  open.push(() => rm(path.dirname(folder), { recursive: true, force: true }))
  return folder
}

// A first-party copy an older build left in the plugin folder, its entry in this format with the first-party signer
const uiView = { type: 'ui.view' } as Capability
const olderCopies: [string, Capability[], Partial<Plugin>][] = [
  ['file-explorer', [listAll, readAll, writeAll, uiView], { class: 4, firstUse: [writeAll] }],
  ['hidden-marks', [{ type: 'ui.read', paths: ['**'] }, { type: 'ui.decoration' }, uiView], { class: 1 }],
]

describe('an old data folder holding a first-party copy', () => {
  it.each(olderCopies)('starts hetu, reads the entry, refuses %s with signer and runs no worker for it', async (id, granted, stored) => {
    const { booted, pluginsManager, runtime, records } = await joined(async (dataDir, store) => {
      const root = path.join(dataDir, 'plugins', id)
      // An older build's copy, written for the API of its day
      await writeFolder(root, filesFor(workerManifest(id, { version: '0.1.0', api: '^5', capabilities: granted })))
      await store.writePlugin(id, oldFirstPartyEntry(await hashOf(root), { version: '0.1.0', granted, ...stored }))
    }, await notesFolder({ 'a.md': 'alpha' }))

    expect(booted.suspect).toBe(false)
    expect(booted.checks).toContainEqual({ check: 'plugin-entry', id, result: 'ok' })
    expect(booted.state.plugins[id]).toMatchObject({ signer: 'hetu first-party', granted })
    const all = await records()
    expect(all.some(record => record.event === 'core.ready')).toBe(true)

    // The plugin is refused and no worker runs for it
    expect(pluginsManager.list().find(row => row.id === id)).toMatchObject({ from: 'folder', state: 'refused', reason: 'signer' })
    expect(all).toContainEqual(expect.objectContaining({ event: 'plugin.refused', plugin: id, reason: 'signer' }))
    expect(runtime.order()).not.toContain(id)
    expect(all.some(record => record.event === 'plugin.started' && record.plugin === id)).toBe(false)
  })
})

// A state file an older build wrote is never read in part: it is invalid whole, hetu starts without it and it stays as
// found until a person changes what it holds
describe('a state file from an older build', () => {
  const allOn = Object.fromEntries(coreModuleIds.map(id => [id, 'on']))
  const states = (modules: Awaited<ReturnType<typeof joined>>['modules']) => Object.fromEntries(coreModuleIds.map(id => [id, modules.state(id)]))

  // Every switch away from its default, tightened ones too: the door off and a limit lowered. One taken from the file shows
  const switched = (hash: string) => ({
    off: ['gate', 'recording', doorId], devMode: ['reader'], skipVerification: true, allowUnsigned: [hash], confirmOff: true, execAnyCommand: ['reader'],
    limits: { all: { callsInFlight: 128, parentDepth: 2 }, plugins: { reader: { readyMs: 20000 } } },
  })
  it.each<[string, number, object]>([
    ['in format 2', 2, {}],
    ['in format 2 with revoked labels', 2, { revokedAgents: ['client#4'] }],
    ['holding recordNothing', 3, { recordNothing: true }],
    ['holding removed', 3, { removed: ['search'] }],
    ['naming watchdog in off', 3, { off: ['gate', 'recording', doorId, 'watchdog'] }],
    ['naming leases in off', 3, { off: ['gate', 'recording', doorId, 'leases'] }],
    ['naming net in off', 3, { off: ['gate', 'recording', doorId, 'net'] }],
    ['naming hidden-marks in off', 3, { off: ['gate', 'recording', doorId, 'hidden-marks'] }],
  ])('starts hetu on the default switches with a switches file %s', async (_name, format, over) => {
    let file = ''
    const { booted, pluginsManager, modules, runtime, records } = await joined(async (dataDir, store) => {
      file = path.join(dataDir, 'state', 'switches.json')
      const root = path.join(dataDir, 'plugins', 'reader')
      await writeFolder(root, filesFor(workerManifest('reader', { capabilities: [readAll] })))
      await store.writePlugin('reader', await entryFor(root, { granted: [readAll] }))
      await plant(file, JSON.stringify({ format, ...switched(await hashOf(root)), ...over }))
    }, await notesFolder({ 'a.md': 'alpha' }))
    const before = await readFile(file, 'utf8')

    expect(booted.checks).toEqual([
      { check: 'switches', result: 'invalid' }, { check: 'luoshu', result: 'ok' }, { check: 'plugin-entry', id: 'reader', result: 'ok' },
    ])
    expect(booted.suspect).toBe(true)
    expect(booted.state.switches).toEqual(defaultSwitches())
    expect(pluginsManager.limits()).toEqual({ all: {}, plugins: {} })
    expect(states(modules)).toEqual(allOn)
    const all = await records()
    expect(all).toContainEqual(expect.objectContaining({ event: 'boot.check', check: 'switches', result: 'invalid' }))
    expect(all.some(record => record.event === 'core.ready')).toBe(true)
    // Neither its dev mode nor its trusted build is taken, so the unsigned plugin doesn't run
    expect(pluginsManager.list().find(row => row.id === 'reader')).toMatchObject({ state: 'refused', reason: 'unsigned' })
    expect(runtime.order()).not.toContain('reader')

    // As found until a person changes a switch, which writes the file whole from the defaults
    expect(await readFile(file, 'utf8')).toBe(before)
    await pluginsManager.apply({ kind: 'plugin.off', plugin: 'history' })
    const { state, checks } = await new StateStore(path.dirname(path.dirname(file))).load()
    expect(checks).toContainEqual({ check: 'switches', result: 'ok' })
    expect(state.switches).toEqual({ ...defaultSwitches(), off: ['history'] })
  })

  it.each<[string, number, object]>([
    ['in format 2', 2, {}],
    ['in format 2 with the items of agents', 2, { agents: [{ agent: 'client#1', capability: readAll }], revoked: ['client#3'] }],
    ['granting ui.keys', 3, { granted: [readAll, { type: 'ui.keys' }] }],
    ['granting ui.layout', 3, { granted: [readAll, { type: 'ui.layout' }] }],
    ['owing a notice for copy', 3, { owed: { from: null, cause: 'copy', by: 'reader' } }],
    ['owing a notice for restore', 3, { owed: { from: null, cause: 'restore', by: 'reader' } }],
  ])('starts hetu and nothing of the plugin with a plugin entry %s', async (_name, format, over) => {
    let file = ''
    const { booted, pluginsManager, modules, runtime, records } = await joined(async (dataDir, store) => {
      file = path.join(dataDir, 'state', 'plugins', 'reader.json')
      for (const id of ['reader', 'beside']) {
        const root = path.join(dataDir, 'plugins', id)
        await writeFolder(root, filesFor(workerManifest(id, { capabilities: [readAll] })))
        // The build stays trusted in the switches, so only the entry holds the plugin back
        await writeApproved(store, id, root, { granted: [readAll] })
      }
      await plant(file, JSON.stringify({ format, ...await entryFor(path.join(dataDir, 'plugins', 'reader'), { granted: [readAll] }), ...over }))
    }, await notesFolder({ 'a.md': 'alpha' }))
    const before = await readFile(file, 'utf8')

    expect(booted.checks).toEqual([
      { check: 'switches', result: 'ok' }, { check: 'luoshu', result: 'ok' },
      { check: 'plugin-entry', id: 'beside', result: 'ok' }, { check: 'plugin-entry', id: 'reader', result: 'invalid' },
    ])
    expect(booted.suspect).toBe(true)
    expect(Object.keys(booted.state.plugins)).toEqual(['beside'])
    expect(states(modules)).toEqual(allOn)
    await until(() => pluginsManager.plugin('beside')?.state === 'ready')
    const all = await records()
    expect(all).toContainEqual(expect.objectContaining({ event: 'boot.check', check: 'plugin-entry', id: 'reader', result: 'invalid' }))
    expect(all.some(record => record.event === 'core.ready')).toBe(true)
    // Refused for its entry with nothing granted, started or asked of the human
    expect(pluginsManager.list().find(row => row.id === 'reader')).toMatchObject({ state: 'refused', reason: 'entry' })
    expect(runtime.order()).not.toContain('reader')
    expect(all.some(record => record.event === 'plugin.started' && record.plugin === 'reader')).toBe(false)
    expect(pluginsManager.pending()).toEqual([])

    // As found until a person removes the plugin, which takes the entry with it
    expect(await readFile(file, 'utf8')).toBe(before)
    await pluginsManager.apply({ kind: 'plugin.remove', plugin: 'reader' })
    await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

// The luoshu module is on with no folder picked and answers unavailable, so a plugin requiring it starts and waits on
// nothing
describe('a plugin wanting the luoshu before a folder is picked', () => {
  it('starts with no plugin.waiting and its read answers unavailable', async () => {
    const { pluginsManager, modules, records, call } = await joined(async (dataDir, store) => {
      const root = path.join(dataDir, 'plugins', 'reader')
      await writeFolder(root, filesFor(workerManifest('reader', { requires: ['luoshu'], capabilities: [readAll] })))
      await writeApproved(store, 'reader', root, { granted: [readAll], class: 1 })
    }, null)
    await until(() => pluginsManager.plugin('reader')?.state === 'ready')
    expect(modules.state('luoshu')).toBe('on')
    expect(await call('reader', 'luoshu.read', { path: 'a.md' })).toEqual(replied({ ok: false, refusal: expect.objectContaining({ code: 'unavailable' }) }))
    const all = await records()
    expect(all.some(record => record.event === 'plugin.waiting')).toBe(false)
    expect(all).toContainEqual(expect.objectContaining({ event: 'plugin.started', plugin: 'reader' }))
  })
})

// The luoshu.read calls a plugin made as the audit records count them, each record standing for count calls
const readsBy = (all: Record<string, unknown>[], id: string) => all
  .filter(record => record.event === 'audit.call' && record.action === 'luoshu.read' && String(record.caller).startsWith(`${id}/`))
  .reduce((sum, record) => sum + (typeof record.count === 'number' ? record.count : 1), 0)

describe('the reads the audit counts', () => {
  it('counts no read for a listing and one for each read', async () => {
    const { pluginsManager, records, call } = await joined(async (dataDir, store) => {
      // Written before the approval, which adds the build to these switches
      await store.writeSwitches(listsFreely(defaultSwitches(), 'lister'))
      const root = path.join(dataDir, 'plugins', 'lister')
      await writeFolder(root, filesFor(workerManifest('lister', { capabilities: [listAll, readAll] })))
      await writeApproved(store, 'lister', root, { granted: [listAll, readAll], class: 1 })
    }, await notesFolder({ 'a.md': 'alpha', 'inbox/b.md': 'beta' }))
    await until(() => pluginsManager.plugin('lister')?.state === 'ready')
    for (let i = 0; i < 3; i++) expect(await call('lister', 'luoshu.list', {})).toEqual(replied({ ok: true, result: { paths: ['a.md', 'inbox/b.md'], next: null } }))
    expect(readsBy(await records(), 'lister')).toBe(0)
    expect(await call('lister', 'luoshu.read', { path: 'inbox/b.md' })).toEqual(replied({ ok: true }))
    expect(readsBy(await records(), 'lister')).toBe(1)
  })
})
