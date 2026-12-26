import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkHash, withHash } from '../lib/hashed-file.ts'
import { EventLog } from '../lib/event-log.ts'
import { cleanup, entryFor, filesFor, harness, reasonOf, stateOf, workerManifest } from './plugins-manager-fakes.ts'

// Stored names that were renamed with no reader for the old ones: the limit floorBacklog, now coreRecordBacklog, and
// the class cause slot-on, now policy-job-on. These pin what a start does with a data folder that still holds one. A
// file is read by a strict schema, so it is refused whole and more than the old value is lost

const dirs: string[] = []

afterEach(async () => {
  await cleanup()
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

// A state file as an earlier build wrote it: today's file with one part changed and its hash line made again
async function asWrittenBefore(file: string, change: (body: any) => void): Promise<void> {
  const checked = checkHash(await readFile(file))
  if ('result' in checked) throw new Error(checked.result)
  const body = JSON.parse(checked.body.toString())
  change(body)
  await writeFile(file, withHash(Buffer.from(`${JSON.stringify(body, null, 2)}\n`)))
}

const resultOf = (checks: { check: string, id?: string, result: string }[], check: string, id?: string) =>
  checks.find(found => found.check === check && found.id === id)?.result

describe('a stored limit under its old name', () => {
  it.each([
    ['for all', (limits: any) => { limits.all.floorBacklog = 7 }],
    ['for one plugin', (limits: any) => { limits.plugins.alpha = { floorBacklog: 7 } }],
  ])('%s refuses the whole switches file, so every switch and limit is at its default and hetu still starts', async (_name, old) => {
    let switchesFile = ''
    const made = await harness({
      folder: { alpha: filesFor(workerManifest('alpha')) },
      entries: { alpha: root => entryFor(root, { class: 3 }) },
      switches: { confirmOff: true, off: ['history'], limits: { all: { auditQueue: 5 }, plugins: {} } },
      before: async ({ dataDir }) => {
        switchesFile = path.join(dataDir, 'state', 'switches.json')
        await asWrittenBefore(switchesFile, body => old(body.limits))
      },
    })
    const found = await readFile(switchesFile)
    await made.pluginsManager.start()

    const loaded = await made.store.load()
    expect(resultOf(loaded.checks, 'switches')).toBe('invalid')
    expect(loaded.suspect).toBe(true)
    // The other limit, the module switched off and "apply changes in this window without a Confirm" are gone with it
    expect(loaded.state.switches).toMatchObject({ off: [], confirmOff: false, allowUnsigned: [], limits: { all: {}, plugins: {} } })
    // No build is allowed unsigned any more, so the installed plugin is refused though its entry reads
    expect(resultOf(loaded.checks, 'plugin-entry', 'alpha')).toBe('ok')
    expect([stateOf(made.pluginsManager, 'alpha'), reasonOf(made.pluginsManager, 'alpha')]).toEqual(['refused', 'unsigned'])
    expect(made.pluginsManager.stopped()).toBeNull()
    // The start writes nothing over the file. The next change the human makes does, from the defaults
    expect(await readFile(switchesFile)).toEqual(found)
    await made.pluginsManager.apply({ kind: 'limit.set', constant: 'auditQueue', value: 9, plugin: null })
    expect((await made.store.load()).state.switches).toMatchObject({ off: [], confirmOff: false, limits: { all: { auditQueue: 9 }, plugins: {} } })
  })
})

describe('an owed class notice under the old cause', () => {
  it('refuses that plugin\'s entry, grants and notice with it, and leaves the other plugins running', async () => {
    let entryFile = ''
    const made = await harness({
      folder: { alpha: filesFor(workerManifest('alpha')), beta: filesFor(workerManifest('beta')) },
      entries: {
        alpha: root => entryFor(root, { class: 3, granted: [{ type: 'storage' }], owed: { from: 0, cause: 'start', by: null } }),
        beta: root => entryFor(root),
      },
      before: async ({ dataDir }) => {
        entryFile = path.join(dataDir, 'state', 'plugins', 'alpha.json')
        await asWrittenBefore(entryFile, body => { body.owed.cause = 'slot-on' })
      },
    })
    const found = await readFile(entryFile)
    await made.pluginsManager.start()

    const loaded = await made.store.load()
    expect(resultOf(loaded.checks, 'plugin-entry', 'alpha')).toBe('invalid')
    expect(loaded.suspect).toBe(true)
    expect(loaded.state.plugins.alpha).toBeUndefined()
    expect([stateOf(made.pluginsManager, 'alpha'), reasonOf(made.pluginsManager, 'alpha')]).toEqual(['refused', 'entry'])
    expect(made.pluginsManager.pending().filter(held => held.kind === 'class.raised')).toEqual([])
    expect(stateOf(made.pluginsManager, 'beta')).toBe('ready')
    expect(resultOf(loaded.checks, 'switches')).toBe('ok')
    expect(made.pluginsManager.stopped()).toBeNull()
    expect(await readFile(entryFile)).toEqual(found)
  })
})

describe('log records holding the old words', () => {
  it('open, verify and list as any other, since no field of a record is read by a schema', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'hetu-old-names-'))
    dirs.push(dir)
    const before = new EventLog(dir)
    await before.open()
    await before.append('approval.requested', { kind: 'limit.set', target: 'floorBacklog:all' })
    await before.append('plugin.checked', { cause: 'slot-on' })

    const after = new EventLog(dir)
    expect(await after.open()).toEqual({ lastSeq: 2, broken: null, unlinked: null })
    expect(await after.verify()).toMatchObject({ ok: true })
    expect(await after.history()).toMatchObject([{ lines: 2, breaks: [] }])
    const [segment] = await readdir(path.join(dir, 'events'))
    expect(await readFile(path.join(dir, 'events', segment), 'utf8')).toContain('floorBacklog:all')
  })
})
