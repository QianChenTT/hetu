import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Capability } from '../api/capabilities.ts'
import type { MovedFields } from '../api/envelope.ts'
import { doorId } from '../api/ids.ts'
import { createLuoshu } from '../backend/providers/luoshu/luoshu.ts'
import { atClass4, editorWindow, joinedCore, type Reply } from './joined-core.ts'
import { DOOR_CODE, tempBase, tick } from './plugins-manager-fakes.ts'
import { pollUntil } from './poll-until.ts'
import { LONG_TEST_BODY, SETTLED } from './waits.ts'

// Who hears that another program saved a note when hetu moved the note before the save was told, through the real router
// and gate over the real luoshu. The note goes from old/ to new/

// Long enough that the move is done before the watcher tells the save
const SETTLE_MS = 500
const TOPICS = ['luoshu.changed', 'luoshu.outside']
const hears: Capability = { type: 'events.subscribe', topics: TOPICS }
const plugins: Record<string, Capability[]> = {
  oldreader: [hears, { type: 'luoshu.read', paths: ['old/**'] }],
  newreader: [hears, { type: 'luoshu.read', paths: ['new/**'] }],
  bothreader: [hears, { type: 'luoshu.read', paths: ['old/**', 'new/**'] }],
  noreader: [hears],
  oldlister: [hears, { type: 'luoshu.list', paths: ['old/**'] }],
  newlister: [hears, { type: 'luoshu.list', paths: ['new/**'] }],
}

async function joined() {
  const folder = path.join(await tempBase(), 'notes')
  for (const dir of ['old', 'new', 'nobody']) await mkdir(path.join(folder, dir), { recursive: true })
  for (const name of ['saved', 'still']) await writeFile(path.join(folder, 'old', `${name}.md`), 'as it was')
  let published: ((topic: string, at: string, fields?: MovedFields) => void) | null = null
  const told: string[] = []
  const luoshu = createLuoshu({ settleMs: SETTLE_MS, publish: (topic, at, fields) => {
    if (topic === 'outside') told.push(at)
    published?.(topic, at, fields)
  } })
  const { router, runtime } = await joinedCore({
    picked: folder, plugins: atClass4(plugins), ready: true, door: DOOR_CODE, wire: { modules: { luoshu } }, close: () => luoshu.close(),
  })
  published = (topic, at, fields) => router.publishCore('luoshu', topic, at, fields)
  const { ask } = editorWindow(router)
  for (const id of Object.keys(plugins)) expect(await runtime.half(id).ask('events.subscribe', { topics: TOPICS })).toMatchObject({ ok: true })
  // The watch has begun once a save no plugin may hear of is told
  let text = ''
  await pollUntil(async () => {
    await writeFile(path.join(folder, 'nobody', 'started.md'), text += 'x')
    await tick(3 * SETTLE_MS)
    return told.includes('nobody/started.md')
  }, { timeout: SETTLED, interval: 2, what: 'the watch telling an outside save' })
  await tick(2 * SETTLE_MS)
  // The events each plugin heard since the last look, seq left in so one kept from it silently would show
  const looked = new Map<string, number>()
  const heard = (id: string) => {
    const events = runtime.half(id).got('event')
    const since = events.slice(looked.get(id) ?? 0)
    looked.set(id, events.length)
    return since.map(({ v: _, kind: __, ...event }) => event)
  }
  const all = () => Object.fromEntries(Object.keys(plugins).map(id => [id, heard(id)]))
  const save = (at: string, saved: string) => writeFile(path.join(folder, at), saved)
  const move = async (from: string, to: string) => {
    expect(await ask('luoshu.move', { from, to })).toMatchObject({ ok: true })
    await tick(4 * SETTLE_MS)
  }
  return { all, save, move, runtime }
}

describe('an outside save told at the new path of a note hetu moved', () => {
  it('reaches those who may list the new path, as any outside change there, and tells the others no more than the move does', async () => {
    const { all, save, move } = await joined()
    // Control: a move with no save before it
    await move('old/still.md', 'new/still.md')
    const at = (name: string) => ({ left: { topic: 'luoshu.changed', path: `old/${name}` }, came: { topic: 'luoshu.changed', path: `new/${name}` }, outside: { topic: 'luoshu.outside', path: `new/${name}` } })
    const still = at('still.md')
    const byMove = all()
    expect(byMove).toEqual({
      oldreader: [{ seq: 1, ...still.left }],
      newreader: [{ seq: 1, ...still.came }],
      bothreader: [{ seq: 1, ...still.left }, { seq: 2, ...still.came, from: 'old/still.md' }],
      noreader: [],
      oldlister: [{ seq: 1, ...still.left }],
      newlister: [{ seq: 1, ...still.came }],
    })

    await save('old/saved.md', 'by another program')
    await move('old/saved.md', 'new/saved.md')
    const saved = at('saved.md')
    const told = all()
    expect(told).toEqual({
      oldreader: [{ seq: 2, ...saved.left }],
      newreader: [{ seq: 2, ...saved.came }, { seq: 3, ...saved.outside }],
      bothreader: [{ seq: 3, ...saved.left }, { seq: 4, ...saved.came, from: 'old/saved.md' }, { seq: 5, ...saved.outside }],
      noreader: [],
      oldlister: [{ seq: 2, ...saved.left }],
      newlister: [{ seq: 2, ...saved.came }, { seq: 3, ...saved.outside }],
    })
    // Nothing of the new path for who may only know the old one, nor of the old path for who may only know the new one
    for (const id of ['oldreader', 'oldlister', 'noreader']) expect(JSON.stringify(told[id])).not.toContain('new/')
    for (const id of ['newreader', 'newlister']) expect(JSON.stringify(told[id])).not.toContain('old/')

    // A save there later is told in the same words
    await save('new/saved.md', 'by another program again')
    await tick(4 * SETTLE_MS)
    expect(all()).toEqual({
      oldreader: [], noreader: [], oldlister: [],
      newreader: [{ seq: 4, ...saved.outside }],
      bothreader: [{ seq: 6, ...saved.outside }],
      newlister: [{ seq: 4, ...saved.outside }],
    })
  }, LONG_TEST_BODY)

  it('never reaches the door the clients come in through, which may not subscribe to it', async () => {
    const { save, move, runtime } = await joined()
    const door = runtime.half(doorId, 1, 'utility')
    expect((await door.ask('events.subscribe', { topics: TOPICS }) as Reply).refusal?.code).toBe('not-granted')
    await save('old/saved.md', 'by another program')
    await move('old/saved.md', 'new/saved.md')
    expect(door.got('event')).toEqual([])
  }, LONG_TEST_BODY)
})
