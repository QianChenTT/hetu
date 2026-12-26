import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { ChangeSet, Text } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import type { Caller } from '../api/envelope.ts'
import { Drawer, type Instance, type PortLike } from '../frontend/editor/bridge.ts'
import { draftKey } from '../frontend/editor/drafts.ts'
import { servedInstances } from '../frontend/editor/folder-page.ts'
import { CoreLink } from '../frontend/editor/link.ts'
import type { Editors } from '../frontend/editor/note-types.ts'
import { Notes } from '../frontend/editor/notes.ts'
import { NotesFolder } from '../frontend/editor/notes-folder.ts'
import { Versions } from '../frontend/editor/versions.ts'
import { atClass4, joinedCore, type Reply } from './joined-core.ts'
import { tick } from './plugins-manager-fakes.ts'
import { untilWithin } from './until.ts'
import { CORE_ANSWER } from './waits.ts'

// The editor's notes and its drawer over the joined core, as a human picks another notes folder. Work is picked and
// School is not, each with a todo.md of the same bytes, as a copied folder has, so the version a late save names fits
// the wrong one too

const until = untilWithin(CORE_ANSWER)
const SAME = 'the same bytes in both'
const picker: Caller = { kind: 'window', role: 'trusted', n: 1 }
const SHORT = 60
const LONG = 60_000

async function made(options: { capMs?: number, off?: string[] } = {}) {
  const core = await joinedCore({
    wire: { leaveCapMs: options.capMs ?? LONG },
    switches: { off: options.off ?? [] },
    plugins: atClass4({ mover: [{ type: 'luoshu.read', paths: ['**'] }, { type: 'ui.edit', paths: ['**'] }, { type: 'ui.view' }] }),
    ready: true,
  })
  const work = core.folder
  const school = path.join(core.base, 'School')
  for (const folder of [work, school]) {
    await mkdir(folder, { recursive: true })
    await writeFile(path.join(folder, 'todo.md'), SAME)
  }
  const { router, pluginsManager } = core
  const loads = new Map<string, Caller>()
  const receive = router.window<string>(sender => loads.get(sender) ?? null)

  // A load of the editor's page. hold keeps its calls of an action in the page's own process until the release
  const load = async (n: number) => {
    const name = `load ${n}`
    const caller: Caller = { kind: 'window', role: 'editor', n }
    loads.set(name, caller)
    let listener: ((message: unknown) => void) | null = null
    let held: { action: string, going: (() => void)[] } | null = null
    const link = new CoreLink({
      send: message => {
        const go = () => receive(name, message, out => listener?.(out))
        if (held !== null && (message as { action?: string }).action === held.action) held.going.push(go)
        else go()
      },
      listen: next => { listener = next },
    })
    link.start()
    const open = new Map<string, Instance & { type(text: string): void }>()
    const editors: Editors = {
      create(id, text, at) {
        let doc = Text.of(text.split('\n'))
        const versions = new Versions(doc.length)
        const apply = (changes: ChangeSet) => {
          doc = changes.apply(doc)
          versions.push(changes)
          notes.changed(id)
        }
        open.set(id, {
          id, path: at, versions, text: () => doc.toString(), selection: () => [], composing: () => false, apply, setMarks() {}, clearMarks() {},
          type: text => apply(ChangeSet.of({ from: 0, to: doc.length, insert: text }, doc.length)),
        })
        drawer.opened(open.get(id)!)
      },
      text: id => open.get(id)?.text() ?? '',
      composing: id => (open.has(id) ? false : null),
      replace() {},
      destroy: id => void open.delete(id),
      moved() {},
    }
    const notes = new Notes(link, editors, () => {})
    const drawer = new Drawer(link, () => servedInstances({ instances: () => [...open.values()] }, notes), (id, plugin) => notes.edited(id, plugin), { ui: {
      settings: () => ({ theme: null, favorites: [], keyOwners: {} }),
      hooks: { drawn() {}, changed() {}, arranged() {}, showNote() {}, post: () => 'unavailable', open: (at, reads) => notes.open(at, reads).then(() => {}, () => {}) },
    } })
    let arrived = 0
    const folder = new NotesFolder(link, notes, {
      current: () => null,
      closed: tabs => { for (const { instance } of tabs) drawer.closed(instance) },
      arrived: () => { arrived++ },
      reopen: async tabs => {
        await notes.openAgain(tabs)
        await notes.reopen(() => {})
      },
    })
    void folder.start()
    notes.start()
    drawer.start()
    // The plugin's port to the drawer
    const heard: Record<string, unknown>[] = []
    const port: PortLike = { onmessage: null, postMessage: message => void heard.push(JSON.parse(message as string) as Record<string, unknown>), close() {} }
    drawer.connect('mover', 1, port)
    let calls = 0
    const plugin = async (verb: string, args: unknown): Promise<Reply> => {
      const id = ++calls
      port.onmessage?.({ data: JSON.stringify({ v: 1, kind: 'call', id, verb, args }) })
      const reply = () => heard.find(message => message.kind === 'reply' && message.id === id)
      await until(() => reply() !== undefined)
      return reply() as Reply
    }
    await until(() => folder.id !== null)
    return {
      notes, folder, link, open, heard, plugin, caller, arrived: () => arrived,
      hold: (action: string) => { held = { action, going: [] } },
      held: () => held?.going.length ?? 0,
      release: () => {
        const going = held?.going ?? []
        held = null
        for (const go of going) go()
      },
      paths: () => [...notes.opened.values()].map(note => note.path),
      draft: async (at: string, id: string | null) => (await link.call('storage.get', { key: await draftKey({ folder: id, path: at }) })).result as { text: string, edits: string[] } | null,
    }
  }
  const pick = async (folder: string) => {
    const answer = await pluginsManager.request({ kind: 'luoshu.pick', folder }, picker)
    if (!('held' in answer)) throw new Error('applied, not held')
    return answer.held
  }
  const confirm = (id: string) => pluginsManager.confirm(id, {}).then(() => null, (err: { code?: string }) => err.code ?? String(err))
  const texts = () => Promise.all([work, school].map(folder => readFile(path.join(folder, 'todo.md'), 'utf8')))
  return { ...core, work, school, load, pick, confirm, texts }
}

describe('the editor as another notes folder is picked', () => {
  it('saves in the folder before and opens the same path in the one picked as a note of its own', async () => {
    const { school, load, pick, confirm, texts } = await made()
    const page = await load(1)
    const before = page.folder.id
    page.open.get(await page.notes.open('todo.md'))!.type('typed in Work')
    expect(await confirm(await pick(school))).toBeNull()
    await until(() => page.folder.id !== before)
    expect([await texts(), page.paths(), await page.draft('todo.md', before)]).toEqual([['typed in Work', SAME], [], null])
    const again = await page.notes.open('todo.md')
    expect(page.open.get(again)!.text()).toBe(SAME)
    page.open.get(again)!.type('typed in School')
    expect(await page.notes.save(again)).toBe('saved')
    expect(await texts()).toEqual(['typed in Work', 'typed in School'])
  })

  it('keeps a save slower than the wait as a draft, made in neither folder, and is let in after', async () => {
    const { school, load, pick, confirm, texts } = await made({ capMs: SHORT })
    const page = await load(1)
    const before = page.folder.id
    const todo = await page.notes.open('todo.md')
    page.open.get(todo)!.type('typed in Work')
    page.hold('luoshu.write')
    void page.notes.save(todo)
    void page.notes.save(todo)
    expect(await confirm(await pick(school))).toBeNull()
    // Nothing marks a page that still waits, so as long again as the cap is given for one that wouldn't
    await tick(SHORT)
    expect([page.folder.id, page.paths()]).toEqual([before, ['todo.md']])
    page.release()
    await until(() => page.folder.id !== before)
    expect(await texts()).toEqual([SAME, SAME])
    expect([page.paths(), await page.draft('todo.md', before)]).toMatchObject([[], { text: 'typed in Work' }])
    expect(await page.notes.open('todo.md')).toBe('n2')
  })

  it('gives a plugin no note, no edit and no id on the way, and keeps its edit made before as a draft', async () => {
    const { school, load, pick, confirm, texts } = await made()
    const page = await load(1)
    const before = page.folder.id!
    const todo = await page.notes.open('todo.md')
    const edit = (at: number, version: number) => page.plugin('editor.edit', { instance: todo, version, changes: [[0, `edit ${at} `], SAME.length] })
    const first = await edit(1, 0)
    expect(first.ok).toBe(true)
    page.hold('storage.set')
    const done = confirm(await pick(school))
    await until(() => page.held() > 0)
    expect((await edit(2, 0)).refusal?.code).toBe('not-found')
    // Answered as any open is, whether a note came of it or not
    expect((await page.plugin('editor.open', { path: 'todo.md' })).ok).toBe(true)
    page.release()
    expect(await done).toBeNull()
    await until(() => page.folder.id !== before)
    await page.plugin('editor.instances', undefined)
    expect([page.paths(), await texts()]).toEqual([[], [SAME, SAME]])
    expect(await page.draft('todo.md', before)).toMatchObject({ text: `edit 1 ${SAME}`, edits: ['mover'] })
    expect(page.heard.filter(message => message.topic === 'editor.closed')).toHaveLength(1)
    for (const id of [before, page.folder.id!]) expect(JSON.stringify(page.heard)).not.toContain(id)
    expect((await page.plugin('editor.open', { path: 'todo.md' })).ok).toBe(true)
    expect(page.paths()).toEqual(['todo.md'])
  })

  it('opens its tabs again when the pick is cancelled while they are saved', async () => {
    const { pluginsManager, school, load, pick, confirm, texts } = await made()
    const page = await load(1)
    page.open.get(await page.notes.open('todo.md'))!.type('typed in Work')
    page.hold('core.notesClosed')
    const id = await pick(school)
    const done = confirm(id)
    await until(() => page.held() > 0)
    expect(page.paths()).toEqual([])
    await pluginsManager.cancel(id)
    page.release()
    expect(await done).toBe('not-found')
    await until(() => page.paths().length === 1)
    expect([page.paths(), await texts()]).toEqual([['todo.md'], ['typed in Work', SAME]])
  })

  it('Work to School and back offers each its own draft of the path, and the id is in no file but the drafts\' own', async () => {
    const { base, work, school, load, pick, confirm, texts } = await made()
    const page = await load(1)
    const id = page.folder.id!
    // A plugin's edit is never saved by a leave, so the text is a draft
    const draftOf = async (text: string) => {
      const instance = await page.notes.open('todo.md')
      page.notes.edited(instance, 'mover')
      page.open.get(instance)!.type(text)
    }
    const offered = () => [...page.notes.opened.values()].map(note => note.draft?.text)
    await draftOf('typed in Work')
    expect(await confirm(await pick(school))).toBeNull()
    await until(() => page.folder.id !== id)
    const other = page.folder.id!
    await page.notes.open('todo.md')
    expect(offered()).toEqual([undefined])
    await draftOf('typed in School')
    expect(await confirm(await pick(work))).toBeNull()
    await until(() => page.folder.id === id && page.paths().length === 1)
    await until(() => offered()[0] !== undefined)
    expect(offered()).toEqual(['typed in Work'])
    expect(await texts()).toEqual([SAME, SAME])
    expect([await page.draft('todo.md', id), await page.draft('todo.md', other)]).toMatchObject([{ text: 'typed in Work' }, { text: 'typed in School' }])
    const files = (await readdir(base, { recursive: true, withFileTypes: true })).filter(file => file.isFile())
    const holding: string[] = []
    for (const file of files) {
      const text = await readFile(path.join(file.parentPath, file.name), 'utf8')
      if (text.includes(id) || text.includes(other)) holding.push(path.basename(file.parentPath))
    }
    expect([...new Set(holding)]).toEqual(['window.editor'])
  })

  it('closes its tabs with notes access switched off, and is let in once it is on again', async () => {
    const { pluginsManager, school, load, pick, confirm, texts } = await made()
    const page = await load(1)
    const before = page.folder.id
    page.open.get(await page.notes.open('todo.md'))!.type('typed in Work')
    await pluginsManager.apply({ kind: 'plugin.off', plugin: 'luoshu' })
    expect(await confirm(await pick(school))).toBeNull()
    await until(() => page.folder.id !== before)
    expect([page.paths(), await texts()]).toEqual([[], [SAME, SAME]])
    expect(await page.draft('todo.md', before)).toMatchObject({ text: 'typed in Work' })
    await pluginsManager.apply({ kind: 'plugin.on', plugin: 'luoshu' })
    const again = await page.notes.open('todo.md')
    expect(page.open.get(again)!.text()).toBe(SAME)
  })

  it('reloaded in the middle of the wait holds the pick for its answer alone and opens nothing of the folder before', async () => {
    const { router, school, load, pick, confirm, texts } = await made()
    const first = await load(1)
    const before = first.folder.id
    first.open.get(await first.notes.open('todo.md'))!.type('typed in Work')
    await first.notes.keepAll()
    first.hold('luoshu.write')
    const done = confirm(await pick(school))
    await until(() => first.held() > 0)
    // The crash: what the page held is gone with it
    router.end(first.caller)
    const second = await load(2)
    expect(await done).toBeNull()
    await until(() => second.folder.id !== before)
    expect([second.paths(), await texts()]).toEqual([[], [SAME, SAME]])
    expect(await second.draft('todo.md', before)).toMatchObject({ text: 'typed in Work' })
    await second.notes.open('todo.md')
    expect(second.paths()).toEqual(['todo.md'])
  })

  // The old load's end ends the wait and the pick applies before the next load subscribes, so nobody tells it
  it('loaded again just after the pick applied opens nothing of the folder before', async () => {
    const { router, school, load, pick, confirm, texts } = await made()
    const first = await load(1)
    const before = first.folder.id
    first.open.get(await first.notes.open('todo.md'))!.type('typed in Work')
    await first.notes.keepAll()
    first.hold('luoshu.write')
    const done = confirm(await pick(school))
    await until(() => first.held() > 0)
    router.end(first.caller)
    expect(await done).toBeNull()
    const second = await load(2)
    await until(() => second.arrived() > 0 && second.folder.id !== before)
    // Ten notes read one after another, by when one opened with its draft would have been read too
    for (let read = 0; read < 10; read++) await second.link.call('luoshu.read', { path: 'todo.md' })
    expect([second.paths(), await texts()]).toEqual([[], [SAME, SAME]])
    expect(await second.draft('todo.md', before)).toMatchObject({ text: 'typed in Work' })
  })
})
