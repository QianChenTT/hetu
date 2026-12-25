import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Change } from '../api/changes.ts'
import type { Caller } from '../api/envelope.ts'
import { DRAFT_GRACE_CAP_MS } from '../backend/runtime/header.ts'
import type { Switches } from '../backend/boot/state.ts'
import { atClass4, joinedCore, type Core } from './joined-core.ts'
import { tick, until } from './plugins-manager-fakes.ts'
import { code, windowWay, type Message } from './router-fakes.ts'
import { CORE_ANSWER } from './waits.ts'

// A pick of another notes folder over the joined core with the luoshu, the lock and storage as they ship: the core tells
// a fake editor window, waits for it and holds nothing else up. The picker is the trusted window

const TOPIC = 'core.folderLeaving'
const SAME = 'the same bytes in both'
const editor = (n: number): Caller => ({ kind: 'window', role: 'editor', n })
const picker: Caller = { kind: 'window', role: 'trusted', n: 1 }
const versionOf = (text: string) => createHash('sha256').update(text).digest('hex')
// A wait no test sits out: a test that needs the cap to pass names a short one
const LONG = 60_000
const SHORT = 60

// Nothing to wait on where a pick must not have gone on: 30 ms is many times what a swap takes once its wait is over
const quiet = () => tick(30)

const refusal = (work: Promise<unknown>) => work.then(() => null, (err: { code?: string }) => err.code ?? String(err))

// Work is picked and School is not. Each holds todo.md with the same bytes, as a copied folder does
async function made(options: { capMs?: number, hears?: boolean, failedBefore?: boolean, picked?: null, switches?: Partial<Switches>, plugins?: Parameters<typeof atClass4>[0] } = {}) {
  const core: Core = await joinedCore({
    wire: { leaveCapMs: options.capMs ?? LONG },
    ...(options.picked === null ? { picked: null } : {}),
    // The restart marker of an earlier run, with which the log failing stops hetu
    ...(options.failedBefore === true ? { fill: ({ dataDir }) => writeFile(path.join(dataDir, 'failed-once'), 'log') } : {}),
    ...(options.switches === undefined ? {} : { switches: options.switches }),
    plugins: atClass4(options.plugins ?? {}),
    ready: true,
  })
  const work = core.folder
  const school = path.join(core.base, 'School')
  for (const folder of [work, school]) {
    await mkdir(folder, { recursive: true })
    await writeFile(path.join(folder, 'todo.md'), SAME)
  }
  const { pluginsManager, router } = core
  const way = windowWay(router, { one: editor(1), two: editor(2), trusted: picker }, CORE_ANSWER)
  if (options.hears !== false) await way.ask('one', 'events.subscribe', { topics: [TOPIC, 'core.quitting'] })
  const said = () => way.events().filter((event: Message) => event.topic === TOPIC).map(({ pick, state }) => `${pick} ${state}`)
  const pickOf = (folder: string): Change => ({ kind: 'luoshu.pick', folder })
  const held = async (folder = school) => {
    const answer = await pluginsManager.request(pickOf(folder), picker)
    if (!('held' in answer)) throw new Error('applied, not held')
    return answer.held
  }
  // The human's Confirm of a pick, on its way once the editor window heard of it
  const confirming = async (folder = school) => {
    const id = await held(folder)
    const heard = said().length
    const done = refusal(pluginsManager.confirm(id, {}))
    await until(() => said().length > heard)
    return { id, done }
  }
  const save = (text: string, sender = 'one') => way.ask(sender, 'luoshu.write', { path: 'todo.md', text, baseVersion: versionOf(SAME) })
  const closed = async (pick: number, sender = 'one') => code(await way.ask(sender, 'core.notesClosed', { pick }))
  const folderId = async (sender = 'one') => (await way.ask(sender, 'core.folderId')).result as { id: string | null }
  const note = (folder: string) => readFile(path.join(folder, 'todo.md'), 'utf8')
  const picked = () => pluginsManager.serve({ action: 'security.list', caller: picker } as Parameters<typeof pluginsManager.serve>[0]).then(list => (list as { luoshu: string | null }).luoshu)
  return { ...core, work, school, way, said, pickOf, held, confirming, save, closed, folderId, note, picked }
}

describe('a pick of another notes folder waits for the editor window', () => {
  it('saves its open text in the folder it leaves, swaps on its answer and tells it so', async () => {
    const { work, school, said, confirming, save, closed, folderId, note, picked, way } = await made()
    const { done } = await confirming()
    expect(said()).toEqual(['1 leaving'])
    expect((await save('typed in Work')).ok).toBe(true)
    await quiet()
    expect(await picked()).toBe(work)
    expect(await closed(1)).toBeNull()
    expect(await done).toBeNull()
    expect(await picked()).toBe(school)
    expect(said()).toEqual(['1 leaving', '1 swapped'])
    expect([await note(work), await note(school)]).toEqual(['typed in Work', SAME])
    await folderId()
    expect((await way.ask('one', 'luoshu.read', { path: 'todo.md' })).result).toMatchObject({ text: SAME })
  })

  // Both folders hold todo.md with the same bytes, so the version a late save names fits the wrong note too
  it('goes on without a window that never answers, whose late save lands in neither folder and whose storage takes the draft', async () => {
    const { work, school, said, confirming, save, closed, folderId, note, way } = await made({ capMs: SHORT })
    const { done } = await confirming()
    expect(await done).toBeNull()
    expect(said()).toEqual(['1 leaving', '1 swapped'])
    expect(code(await save('typed in Work'))).toBe('unavailable')
    expect(code(await way.ask('one', 'lock.set', { paths: ['todo.md'], ms: 1000 }))).toBe('unavailable')
    expect(code(await way.ask('one', 'storage.set', { key: 'draft', value: 'typed in Work' }))).toBeNull()
    expect([await note(work), await note(school)]).toEqual([SAME, SAME])
    // Its answer comes late and lets it in with the id
    expect(await closed(1)).toBeNull()
    expect(code(await save('typed in Work'))).toBe('unavailable')
    await folderId()
    expect((await save('typed in School')).ok).toBe(true)
    expect([await note(work), await note(school)]).toEqual([SAME, 'typed in School'])
  })

  it('goes on at once when the window is gone, and lets the next load in', async () => {
    const { router, school, confirming, picked, way } = await made()
    const { done } = await confirming()
    router.end(editor(1))
    expect(await done).toBeNull()
    expect(await picked()).toBe(school)
    expect(code(await way.ask('two', 'luoshu.read', { path: 'todo.md' }))).toBeNull()
  })

  it('waits for nobody when no window hears it, and refuses nothing after', async () => {
    const { pluginsManager, school, held, picked, save, note } = await made({ hears: false })
    await pluginsManager.confirm(await held(), {})
    expect(await picked()).toBe(school)
    expect((await save('typed in School')).ok).toBe(true)
    expect(await note(school)).toBe('typed in School')
  })

  it('tells nobody of the folder already picked or of the first pick, which leave no folder', async () => {
    const same = await made()
    await same.pluginsManager.confirm(await same.held(same.work), {})
    expect(same.said()).toEqual([])
    const first = await made({ picked: null })
    await first.pluginsManager.confirm(await first.held(), {})
    expect([first.said(), await first.picked()]).toEqual([[], first.school])
  })

  it('waits as long as a quit does unless a test says otherwise', () => {
    expect(DRAFT_GRACE_CAP_MS).toBe(5000)
  })

  it('waits the same with Confirms off', async () => {
    const { pluginsManager, work, school, said, pickOf, closed, picked } = await made({ switches: { confirmOff: true } })
    const done = pluginsManager.request(pickOf(school), picker)
    await until(() => said().length > 0)
    await quiet()
    expect(await picked()).toBe(work)
    await closed(1)
    expect(await done).toEqual({ applied: true })
    expect([await picked(), said()]).toEqual([school, ['1 leaving', '1 swapped']])
  })
})

describe('while a pick waits for the editor window', () => {
  it('a revoke goes through, and the pick applies after it', async () => {
    const item = { type: 'luoshu.read' as const, paths: ['**'] }
    const { pluginsManager, runtime, work, school, confirming, closed, picked } = await made({ plugins: { reader: [item] } })
    const { done } = await confirming()
    const reader = runtime.half('reader')
    expect(code((await reader.ask('luoshu.read', { path: 'todo.md' }))!)).toBeNull()
    expect(await pluginsManager.request({ kind: 'item.off', plugin: 'reader', capability: item }, picker)).toEqual({ applied: true })
    expect(await picked()).toBe(work)
    expect(code((await reader.ask('luoshu.read', { path: 'todo.md' }))!)).toBe('switched-off')
    await closed(1)
    expect([await done, await picked()]).toEqual([null, school])
  })

  it('a Cancel drops it, with the end the window hears', async () => {
    const { pluginsManager, work, said, confirming, closed, picked, save } = await made()
    const { id, done } = await confirming()
    await pluginsManager.cancel(id)
    await closed(1)
    expect(await done).toBe('not-found')
    expect([await picked(), said()]).toEqual([work, ['1 leaving', '1 stays']])
    expect((await save('typed in Work')).ok).toBe(true)
  })

  it('a change of the state it read stales it', async () => {
    const { pluginsManager, work, said, confirming, closed, picked } = await made({ switches: { skipVerification: true } })
    const { done } = await confirming()
    await pluginsManager.request({ kind: 'skipVerification', on: false }, picker)
    await closed(1)
    expect(await done).toBe('stale')
    expect([await picked(), said()]).toEqual([work, ['1 leaving', '1 stays']])
  })

  it('Confirms switched on again stale the one that would have applied without one', async () => {
    const { pluginsManager, work, school, said, pickOf, closed, picked } = await made({ switches: { confirmOff: true } })
    const done = refusal(pluginsManager.request(pickOf(school), picker))
    await until(() => said().length > 0)
    await pluginsManager.request({ kind: 'confirmOff', on: false }, picker)
    await closed(1)
    expect(await done).toBe('stale')
    expect([await picked(), said()]).toEqual([work, ['1 leaving', '1 stays']])
  })

  // The second is asked for while Confirms are off and its turn to wait comes once they are on
  it('Confirms switched on again stale a second pick that stood behind the first, which closes no note', async () => {
    const { pluginsManager, recording, dataDir, base, work, said, pickOf, closed, picked } = await made({ switches: { confirmOff: true } })
    const first = refusal(pluginsManager.request(pickOf(path.join(base, 'School')), picker))
    const second = refusal(pluginsManager.request(pickOf(path.join(base, 'Third')), picker))
    await until(() => said().length > 0)
    await pluginsManager.request({ kind: 'confirmOff', on: false }, picker)
    await closed(1)
    expect(await first).toBe('stale')
    // Answered for a second one that waited for the window all the same
    await quiet()
    await closed(2)
    expect(await second).toBe('stale')
    expect([await picked(), said()]).toEqual([work, ['1 leaving', '1 stays']])
    await recording.flush()
    const log = await readFile(path.join(dataDir, 'events', 'events-1.jsonl'), 'utf8')
    expect(log.split('"security.stale"')).toHaveLength(3)
  })

  it('Confirms switched on again right before it stale a pick no window waits for', async () => {
    const { pluginsManager, work, school, pickOf, picked } = await made({ hears: false, switches: { confirmOff: true } })
    const on = pluginsManager.request({ kind: 'confirmOff', on: false }, picker)
    const pick = refusal(pluginsManager.request(pickOf(school), picker))
    expect([await on, await pick, await picked()]).toEqual([{ applied: true }, 'stale', work])
  })

  it('a second pick waits its turn and for an answer of its own, never ending on the first\'s', async () => {
    const { pluginsManager, base, school, said, pickOf, closed, picked } = await made({ switches: { confirmOff: true } })
    const third = path.join(base, 'Third')
    await mkdir(third)
    const first = pluginsManager.request(pickOf(school), picker)
    const second = pluginsManager.request(pickOf(third), picker)
    await until(() => said().length > 0)
    await quiet()
    expect(said()).toEqual(['1 leaving'])
    await closed(1)
    await first
    await until(() => said().includes('2 leaving'))
    await closed(1)
    await quiet()
    expect(await picked()).toBe(school)
    await closed(2)
    await second
    expect([await picked(), said()]).toEqual([third, ['1 leaving', '1 swapped', '2 leaving', '2 swapped']])
  })

  it('a second Confirm of the same pick tells the window nothing more', async () => {
    const { pluginsManager, said, confirming, closed } = await made()
    const { id, done } = await confirming()
    const again = refusal(pluginsManager.confirm(id, {}))
    await closed(1)
    expect([await done, await again]).toEqual([null, 'not-found'])
    expect(said()).toEqual(['1 leaving', '1 swapped'])
  })

  it('a quit drops it and every pick after it, though the window answers', async () => {
    const { pluginsManager, router, work, school, said, pickOf, confirming, closed, picked, save, note } = await made()
    const { done } = await confirming()
    router.quitting()
    expect(await done).toBe('stopped')
    await closed(1)
    expect([await picked(), said()]).toEqual([work, ['1 leaving', '1 stays']])
    expect(await refusal(pluginsManager.apply(pickOf(school)))).toBe('stopped')
    // The quit's own saves still land where the notes are
    expect((await save('typed in Work')).ok).toBe(true)
    expect(await note(work)).toBe('typed in Work')
  })
})

describe('a pick that comes to nothing', () => {
  it('ends for the window too when it can\'t be written, and refuses it nothing', async () => {
    const { booted, work, said, confirming, closed, picked, save, note } = await made()
    booted.store.writeLuoshu = async () => { throw new Error('the disk is full') }
    const { done } = await confirming()
    await closed(1)
    expect(await done).toBe('failed')
    expect([await picked(), said()]).toEqual([work, ['1 leaving', '1 stays']])
    expect((await save('typed in Work')).ok).toBe(true)
    expect(await note(work)).toBe('typed in Work')
  })

  it('closes no note for a Confirm that counts nothing', async () => {
    const { pluginsManager, said, held } = await made({ switches: { skipVerification: true } })
    // Not first in line
    await pluginsManager.request({ kind: 'devMode', plugin: 'alpha', on: true }, picker)
    expect(await refusal(pluginsManager.confirm(await held(), {}))).toBe('throttled')
    expect(said()).toEqual([])
    // Stale before it is confirmed
    const { pluginsManager: other, said: heard, held: hold } = await made({ switches: { skipVerification: true } })
    const id = await hold()
    await other.request({ kind: 'skipVerification', on: false }, picker)
    expect(await refusal(other.confirm(id, {}))).toBe('stale')
    expect(heard()).toEqual([])
  })

  // The record could still land here, so only the stop itself refuses the pick
  it.each([['its Confirm given', false, 'not-found'], ['Confirms off', true, 'not-granted']])('is dropped when the log fails and hetu stops during the wait, %s', async (_name, confirmOff, answer) => {
    const { pluginsManager, work, school, said, confirming, pickOf, closed, picked, store } = await made({ failedBefore: true, switches: { confirmOff } })
    const done = confirmOff ? refusal(pluginsManager.request(pickOf(school), picker)) : (await confirming()).done
    await until(() => said().length > 0)
    pluginsManager.controlFailed('log', 'log-failing')
    await until(() => pluginsManager.stopped() !== null)
    await closed(1)
    expect(await done).toBe(answer)
    expect([await picked(), said()]).toEqual([work, ['1 leaving', '1 stays']])
    expect((await store.load()).state.luoshu).toEqual({ folder: work })
  })

  it.each([['its Confirm given', false], ['Confirms off', true]])('is dropped when the log fails and hetu stops as its record lands, %s', async (_name, confirmOff) => {
    const { pluginsManager, recording, work, school, said, confirming, pickOf, closed, picked, store } = await made({ failedBefore: true, switches: { confirmOff } })
    const record = recording.record.bind(recording)
    recording.record = async (event, fields, signal) => {
      const landing = await record(event, fields, signal)
      if (event === 'security.confirm') {
        pluginsManager.controlFailed('log', 'log-failing')
        await until(() => pluginsManager.stopped() !== null)
      }
      return landing
    }
    const done = confirmOff ? refusal(pluginsManager.request(pickOf(school), picker)) : (await confirming()).done
    await until(() => said().length > 0)
    await closed(1)
    expect(await done).toBe('not-found')
    expect([await picked(), said()]).toEqual([work, ['1 leaving', '1 stays']])
    expect((await store.load()).state.luoshu).toEqual({ folder: work })
  })

  it('is dropped by a quit that begins once the wait is over, while its Confirm is recorded', async () => {
    const { recording, router, work, said, confirming, closed, picked } = await made()
    const record = recording.record.bind(recording)
    recording.record = async (event, fields, signal) => {
      if (event === 'security.confirm') router.quitting()
      return record(event, fields, signal)
    }
    const { done } = await confirming()
    await closed(1)
    expect(await done).toBe('failed')
    expect([await picked(), said()]).toEqual([work, ['1 leaving', '1 stays']])
  })
})

describe('the id of the notes folder', () => {
  it('is answered to the editor window alone, one for each folder, and none with no folder picked or none there', async () => {
    const { runtime, pluginsManager, base, work, school, pickOf, folderId, way } = await made({ hears: false, plugins: { reader: [{ type: 'luoshu.read', paths: ['**'] }] } })
    const { id } = await folderId()
    expect(id).toMatch(/^[0-9a-f]{64}$/)
    expect(code(await way.ask('trusted', 'core.folderId'))).toBe('not-granted')
    const refused = await runtime.half('reader').ask('core.folderId', undefined)
    expect(code(refused!)).toBe('not-granted')
    expect(JSON.stringify(refused)).not.toContain(id)
    await pluginsManager.apply(pickOf(school))
    expect((await folderId()).id).not.toBe(id)
    await pluginsManager.apply(pickOf(work))
    expect(await folderId()).toEqual({ id })
    await pluginsManager.apply(pickOf(path.join(base, 'gone')))
    expect(await folderId()).toEqual({ id: null })
    expect(await (await made({ picked: null })).folderId()).toEqual({ id: null })
  })

  it('is stale when another folder was picked while it was looked up', async () => {
    const { pluginsManager, school, pickOf, way } = await made({ hears: false })
    const asked = way.ask('one', 'core.folderId')
    // Held in the change's own step, the picks counted before the look at the disk answers
    const ids = (pluginsManager as unknown as { folderIds: { of(folder: string): Promise<string | null> } }).folderIds
    const of = ids.of.bind(ids)
    expect((await asked).ok).toBe(true)
    ids.of = async folder => {
      const id = await of(folder)
      await pluginsManager.apply(pickOf(school))
      return id
    }
    expect(code(await way.ask('one', 'core.folderId'))).toBe('stale')
  })

  it('is none with a fault when no key can be kept, and the window is let in all the same', async () => {
    const { dataDir, confirming, closed, folderId, save, recording } = await made()
    await mkdir(path.join(dataDir, 'folder-key'))
    const { done } = await confirming()
    await closed(1)
    await done
    expect(await folderId()).toEqual({ id: null })
    expect((await save('typed in School')).ok).toBe(true)
    await recording.flush()
    expect(await readFile(path.join(dataDir, 'events', 'events-1.jsonl'), 'utf8')).toContain('"step":"folderId"')
  })

  it('is under a new key once the one kept is broken, with a record that names the check alone', async () => {
    const { dataDir, folderId, recording } = await made({ hears: false })
    await writeFile(path.join(dataDir, 'folder-key'), 'broken')
    const { id } = await folderId()
    expect(id).toMatch(/^[0-9a-f]{64}$/)
    await recording.flush()
    const lines = (await readFile(path.join(dataDir, 'events', 'events-1.jsonl'), 'utf8')).split('\n').filter(line => line.includes('folder-key'))
    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0])).toMatchObject({ event: 'folder-key.replaced', result: 'hash-missing' })
    const key = (await readFile(path.join(dataDir, 'folder-key'), 'latin1')).split('\n')[0]
    for (const secret of [id!, key, dataDir]) expect(lines[0]).not.toContain(secret)
  })

  it('and its key are in no record of the log, after asks, refusals and a pick', async () => {
    const { runtime, dataDir, recording, confirming, closed, folderId, way } = await made({ plugins: { reader: [{ type: 'luoshu.read', paths: ['**'] }] } })
    const before = (await folderId()).id!
    await way.ask('trusted', 'core.folderId')
    await runtime.half('reader').ask('core.folderId', undefined)
    const { done } = await confirming()
    await closed(1)
    await done
    const after = (await folderId()).id!
    await recording.flush()
    const log = await readFile(path.join(dataDir, 'events', 'events-1.jsonl'), 'utf8')
    const key = (await readFile(path.join(dataDir, 'folder-key'), 'latin1')).split('\n')[0]
    expect(existsSync(path.join(dataDir, 'folder-key'))).toBe(true)
    expect(log).toContain('core.folderId')
    for (const secret of [before, after, key]) expect(log).not.toContain(secret)
  })
})
