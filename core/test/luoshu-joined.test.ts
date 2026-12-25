import { createHash } from 'node:crypto'
import { Text } from '@codemirror/state'
import { cp, mkdir, readdir, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Capability } from '../api/capabilities.ts'
import type { MovedFields } from '../api/envelope.ts'
import type { Gate, GuardCall } from '../api/policy-jobs.ts'
import type { WireOptions } from '../backend/wire.ts'
import { createGate } from '../backend/policy/gate/gate.ts'
import { createLuoshu } from '../backend/providers/luoshu/luoshu.ts'
import { DragTokens } from '../backend/runtime/drag-tokens.ts'
import { Drawer, type Instance, type PortLike } from '../frontend/editor/bridge.ts'
import { CoreLink } from '../frontend/editor/link.ts'
import type { Editors } from '../frontend/editor/note-types.ts'
import { Notes } from '../frontend/editor/notes.ts'
import type { SettingsValue } from '../frontend/editor/settings.ts'
import type { UiHooks } from '../frontend/editor/ui-port.ts'
import { Versions } from '../frontend/editor/versions.ts'
import { withDiskTime } from './file-time.ts'
import { joinedCore, editorWindow, type Reply } from './joined-core.ts'
import { cleanup, FakeGuard, harness, windowWay } from './router-fakes.ts'
import { filesFor, tempBase, tick, workerManifest } from './plugins-manager-fakes.ts'
import { CORE_ANSWER, LONG_TEST_BODY } from './waits.ts'
import { pollUntil } from './poll-until.ts'

const open: (() => Promise<void>)[] = []
const versionOf = (text: string) => createHash('sha256').update(text).digest('hex')
// A well formed version for a call refused before the luoshu compares it
const VERSION = '0'.repeat(64)

afterEach(async () => {
  for (const close of open.splice(0)) await close()
})

// The joined core over a real boot, with the gate and the luoshu modules as they ship and the folder picked. Calls come
// from the editor window, each reply handed back the moment the router sends it, or from a plugin-folder plugin
// approved at class 4 with the grants and the API range given
type Folder = Record<string, { granted: Capability[], api?: string, actions?: Record<string, object> }>
async function joined(folder: string, options: { gate?: 'off', holder?: Gate, wire?: Pick<WireOptions, 'trash' | 'folderLeft'>, plugins?: Folder } = {}) {
  // Publishing through the router once it is made, as the wiring does
  let published: ((topic: string, at: string, fields?: MovedFields) => void) | null = null
  const luoshu = createLuoshu({ publish: (topic, at, fields) => published?.(topic, at, fields) })
  // The gate the core modules hold, the shipping one unless holder is given
  const gate = options.holder ?? createGate()
  const { recording, pluginsManager, router, runtime, dataDir, base } = await joinedCore({
    // The gate switched off by the human, as the trusted window does
    switches: options.gate === 'off' ? { off: ['gate'] } : {},
    picked: folder,
    plugins: Object.fromEntries(Object.entries(options.plugins ?? {}).map(([id, { granted, api, actions }]) =>
      [id, { files: filesFor(workerManifest(id, { capabilities: granted, ...(api === undefined ? {} : { api }), ...(actions === undefined ? {} : { provides: { actions } }) })), entry: { granted, class: 4 } }])),
    wire: { modules: { gate, luoshu }, ...options.wire },
    close: () => luoshu.close(),
  })
  published = (topic, at, fields) => router.publishCore('luoshu', topic, at, fields)
  return { pluginsManager, router, recording, runtime, dataDir, base, ...editorWindow(router) }
}

// A plugin's port to the editor window's drawer, each reply read once the drawer answered
function bridgePort() {
  const sent: Record<string, unknown>[] = []
  const port: PortLike = {
    onmessage: null,
    postMessage(message: unknown) {
      sent.push(JSON.parse(message as string) as Record<string, unknown>)
    },
    close() {},
  }
  let id = 0
  const call = async (verb: string, args?: unknown) => {
    const n = ++id
    port.onmessage?.({ data: JSON.stringify({ v: 1, kind: 'call', id: n, verb, args }) })
    for (let waited = 0; !sent.some(message => message.kind === 'reply' && message.id === n); waited += 5) {
      if (waited > 3000) throw new Error(`no reply to ${verb}`)
      await tick(5)
    }
    return sent.find(message => message.kind === 'reply' && message.id === n)
  }
  return { port, call, events: () => sent.filter(message => message.kind === 'event') }
}

async function events(dataDir: string): Promise<Record<string, unknown>[]> {
  const text = await readFile(path.join(dataDir, 'events', 'events-1.jsonl'), 'utf8')
  return text.split('\n').slice(0, -1).map(line => JSON.parse(line) as Record<string, unknown>)
}

async function notes(): Promise<string> {
  const folder = path.join(await tempBase(), 'notes')
  await mkdir(folder, { recursive: true })
  open.push(() => rm(path.dirname(folder), { recursive: true, force: true }))
  return folder
}

// No core plugin holds a guard once host halves went, so the router's harness holds one before the real luoshu, the
// editor window asking
async function guarded(folder: string, check: (call: GuardCall) => 'allow' | 'deny') {
  const base = path.dirname(folder)
  for (const dir of ['data', 'install']) await mkdir(path.join(base, dir), { recursive: true })
  const luoshu = createLuoshu()
  luoshu.role.open({ folder, dataDir: path.join(base, 'data'), installDir: path.join(base, 'install') })
  const parts = harness({ guardsFor: () => ['leases'] })
  parts.pluginsManager.policyJobs.leases = 'on'
  parts.guards.leases = new FakeGuard()
  parts.guards.leases.answer = check
  parts.providers.luoshu = luoshu.provider
  open.push(async () => {
    luoshu.close()
    cleanup()
  })
  const way = windowWay(parts.router, { editor: { kind: 'window', role: 'editor', n: 1 } }, CORE_ANSWER)
  return { ask: (action: string, args?: unknown) => way.ask('editor', action, args) as Promise<Reply> }
}

describe('the guard step', () => {
  it('refuses a write a guard denies, leaving the note as it was and the latch free', async () => {
    const folder = await notes()
    await writeFile(path.join(folder, 'a.md'), 'as it was')
    const { ask } = await guarded(folder, () => 'deny')
    const read = await ask('luoshu.read', { path: 'a.md' })
    const { version } = read.result as { version: string }
    expect((await ask('luoshu.write', { path: 'a.md', text: 'changed', baseVersion: version })).refusal?.code).toBe('guard-refused')
    expect(await readFile(path.join(folder, 'a.md'), 'utf8')).toBe('as it was')
    expect((await ask('luoshu.read', { path: 'a.md' })).result).toEqual({ text: 'as it was', version, path: 'a.md' })
  })

  it('refuses a move a guard denies on either end and the remove of a guarded note, leaving every note, then moves past it', async () => {
    const folder = await notes()
    await writeFile(path.join(folder, 'held.md'), 'held')
    await writeFile(path.join(folder, 'free.md'), 'free')
    const asked: string[][] = []
    const { ask } = await guarded(folder, call => {
      const paths = call.scope.paths ?? []
      asked.push([...paths])
      return paths.includes('held.md') ? 'deny' : 'allow'
    })
    expect((await ask('luoshu.move', { from: 'held.md', to: 'moved.md' })).refusal?.code).toBe('guard-refused')
    expect((await ask('luoshu.move', { from: 'free.md', to: 'held.md' })).refusal?.code).toBe('guard-refused')
    expect((await ask('luoshu.remove', { path: 'held.md', baseVersion: VERSION })).refusal?.code).toBe('guard-refused')
    expect(await readFile(path.join(folder, 'held.md'), 'utf8')).toBe('held')
    expect(await readFile(path.join(folder, 'free.md'), 'utf8')).toBe('free')
    expect((await ask('luoshu.move', { from: 'free.md', to: 'kept.md' })).ok).toBe(true)
    expect(await readFile(path.join(folder, 'kept.md'), 'utf8')).toBe('free')
    expect(asked).toEqual([['held.md', 'moved.md'], ['free.md', 'held.md'], ['held.md'], ['free.md', 'kept.md']])
  })
})

// main hands the bin it builds on shell.trashItem through the wiring, and the luoshu removes nothing itself
describe('a move from the editor window', () => {
  it('renames only the case of a note in place, and never onto a note that exists', async () => {
    const folder = await notes()
    await writeFile(path.join(folder, 'a.md'), 'note a')
    await writeFile(path.join(folder, 'b.md'), 'note b')
    const { ask } = await joined(folder)
    expect((await ask('luoshu.move', { from: 'a.md', to: 'b.md' })).refusal?.code).toBe('stale')
    expect((await ask('luoshu.move', { from: 'a.md', to: 'A.md' })).ok).toBe(true)
    expect((await readdir(folder)).filter(name => /^[ab]\.md$/i.test(name)).sort()).toEqual(['A.md', 'b.md'])
    expect(await readFile(path.join(folder, 'A.md'), 'utf8')).toBe('note a')
    expect(await readFile(path.join(folder, 'b.md'), 'utf8')).toBe('note b')
  })
})

describe('a remove through the bin main hands the core', () => {
  it('hands the bin the absolute path of the note and answers null', async () => {
    const folder = await notes()
    await writeFile(path.join(folder, 'a.md'), 'to the bin')
    const binned: string[] = []
    const bin = path.join(path.dirname(folder), 'bin')
    await mkdir(bin)
    const { ask } = await joined(folder, { wire: { trash: async absolute => {
      binned.push(absolute)
      await rename(absolute, path.join(bin, path.basename(absolute)))
    } } })
    expect(await ask('luoshu.remove', { path: 'a.md', baseVersion: versionOf('to the bin') })).toMatchObject({ ok: true, result: null })
    expect(binned).toEqual([path.join(await realpath(folder), 'a.md')])
    expect(await readFile(path.join(bin, 'a.md'), 'utf8')).toBe('to the bin')
  })

  it('fails the remove when the bin refuses and leaves the note', async () => {
    const folder = await notes()
    await writeFile(path.join(folder, 'a.md'), 'stays')
    const { ask } = await joined(folder, { wire: { trash: async () => { throw new Error('the bin refused') } } })
    expect((await ask('luoshu.remove', { path: 'a.md', baseVersion: versionOf('stays') })).refusal?.code).toBe('failed')
    expect(await readFile(path.join(folder, 'a.md'), 'utf8')).toBe('stays')
  })
})

// A write over a note that exists needs the version the writer read. A remove needs it too, or a plugin that writes a
// note and can't read it could bin the note and write its own text under the name
describe('a remove at the version the remover read', () => {
  it('refuses a plugin holding write and no read every remove of a note it never read, then every write over it', async () => {
    const folder = await notes()
    await mkdir(path.join(folder, 'inbox'))
    await writeFile(path.join(folder, 'inbox', 'kept.md'), 'the human wrote this')
    const binned: string[] = []
    const { runtime } = await joined(folder, {
      plugins: { writer: { granted: [{ type: 'luoshu.write', paths: ['inbox/**'] }], api: '^2' } },
      wire: { trash: async absolute => { binned.push(absolute) } },
    })
    await tick(30)
    const writer = runtime.half('writer')
    const codeOf = async (action: string, args: unknown) => ((await writer.ask(action, args)) as Reply).refusal?.code
    expect(await codeOf('luoshu.remove', { path: 'inbox/kept.md' })).toBe('invalid')
    expect(await codeOf('luoshu.remove', { path: 'inbox/kept.md', baseVersion: '0'.repeat(64) })).toBe('stale')
    expect(await codeOf('luoshu.write', { path: 'inbox/kept.md', text: 'replaced' })).toBe('stale')
    expect(await readFile(path.join(folder, 'inbox', 'kept.md'), 'utf8')).toBe('the human wrote this')
    expect(binned).toEqual([])
  })

  it('removes at the version read and refuses that version once the note was saved since', async () => {
    const folder = await notes()
    await writeFile(path.join(folder, 'a.md'), 'first')
    await writeFile(path.join(folder, 'b.md'), 'second')
    const { ask } = await joined(folder, { wire: { trash: async absolute => { await rm(absolute) } } })
    const read = (await ask('luoshu.read', { path: 'a.md' })).result as { version: string }
    await writeFile(path.join(folder, 'a.md'), 'saved since')
    expect((await ask('luoshu.remove', { path: 'a.md', baseVersion: read.version })).refusal?.code).toBe('stale')
    expect(await readFile(path.join(folder, 'a.md'), 'utf8')).toBe('saved since')
    const { version } = (await ask('luoshu.read', { path: 'b.md' })).result as { version: string }
    expect(await ask('luoshu.remove', { path: 'b.md', baseVersion: version })).toMatchObject({ ok: true, result: null })
    expect((await readdir(folder)).sort()).toEqual(['a.md'])
  })
})

// The editor window names an open note by the path the luoshu resolved when it read it, so a plugin's reach to it is
// judged on where the note is. public/link is a junction to private inside the notes folder
describe('an open note judged on where it is, never on the spelling it was opened under', () => {
  const scoped = (scope: string, types: ('luoshu.read' | 'ui.read' | 'ui.edit')[]): Capability[] => types.map(type => ({ type, paths: [scope] }))

  async function windowed() {
    const folder = await notes()
    await mkdir(path.join(folder, 'public'))
    await mkdir(path.join(folder, 'private'))
    await writeFile(path.join(folder, 'public', 'a.md'), 'public text')
    await writeFile(path.join(folder, 'private', 'x.md'), 'SECRET')
    await symlink(path.join(folder, 'private'), path.join(folder, 'public', 'link'), 'junction')
    const made = await joined(folder, { plugins: {
      pub: { granted: [...scoped('public/**', ['luoshu.read', 'ui.read', 'ui.edit']), { type: 'ui.view' }] },
      uionly: { granted: scoped('public/**', ['ui.read', 'ui.edit']) },
      priv: { granted: [...scoped('private/**', ['luoshu.read']), { type: 'ui.view' }] },
      privui: { granted: scoped('private/**', ['ui.read', 'ui.edit']) },
      // The plugin whose row the human opens a note from, listing every note
      lister: { granted: [{ type: 'luoshu.list', paths: ['**'] }] },
    } })
    await tick(30)
    // The editor window's own core link, notes and drawer over the joined router
    let listener: ((message: unknown) => void) | null = null
    const link = new CoreLink({
      send: message => made.receive('editor', message, out => listener?.(out)),
      listen: next => { listener = next },
    })
    link.start()
    const texts = new Map<string, Instance>()
    const editors: Editors = {
      create(instance, text, at) {
        let doc = Text.of(text.split('\n'))
        const versions = new Versions(doc.length)
        texts.set(instance, {
          id: instance, path: at, versions, text: () => doc.toString(), selection: () => [], composing: () => false,
          apply(changes) {
            doc = changes.apply(doc)
            versions.push(changes)
          },
          setMarks() {},
          clearMarks() {},
        })
      },
      text: instance => texts.get(instance)?.text() ?? '',
      composing: instance => texts.get(instance)?.composing() ?? null,
      replace() {},
      destroy: instance => void texts.delete(instance),
      // As the page does: the instance named by the new path and every plugin's reach judged again
      moved(instance, at) {
        const held = texts.get(instance)
        if (held !== undefined) held.path = at
        drawer.forget()
      },
    }
    const opened = new Notes(link, editors, () => {})
    opened.start()
    const hooks: UiHooks = {
      drawn() {},
      changed() {},
      arranged() {},
      showNote() {},
      post: () => 'unavailable',
      open: (at, reads) => opened.open(at, reads).then(() => {}, () => {}),
    }
    const settings = (): SettingsValue => ({ theme: null, favorites: [], keyOwners: {} })
    const drawer = new Drawer(link, () => texts.values(), () => {}, { ui: { settings, hooks } })
    drawer.start()
    const ports = new Map<string, ReturnType<typeof bridgePort>>()
    for (const plugin of ['pub', 'uionly', 'priv', 'privui']) {
      const one = bridgePort()
      drawer.connect(plugin, 1, one.port)
      ports.set(plugin, one)
    }
    await tick(30)
    // The human opens a note under the spelling given, from the lister's row
    const human = async (spelled: string) => {
      const id = await opened.open(spelled)
      await drawer.humanOpened(texts.get(id)!, 'lister')
      return id
    }
    return { made, link, opened, texts, human, port: (plugin: string) => ports.get(plugin)! }
  }

  // hetu's luoshu publishes the move, the end it left first, and the tab follows the new end. pub reads public/** and
  // priv private/**, so the note leaves pub's reach for priv's
  it('moves the tab of a note hetu moved to the new path, each plugin reaching it as it reaches the new path', async () => {
    const { link, opened, texts, human, port } = await windowed()
    const id = await human('public/a.md')
    expect(await port('pub').call('editor.read', { instance: id })).toMatchObject({ ok: true, result: { text: 'public text' } })
    expect(await link.call('luoshu.move', { from: 'public/a.md', to: 'private/a.md' })).toMatchObject({ ok: true })
    await pollUntil(() => opened.opened.get(id)?.path === 'private/a.md', { timeout: CORE_ANSWER, interval: 10, what: 'the note open at private/a.md' })
    await tick(30)
    expect(opened.opened.get(id)).toMatchObject({ path: 'private/a.md', gone: false })
    expect(texts.get(id)?.path).toBe('private/a.md')
    expect(await port('pub').call('editor.read', { instance: id })).toMatchObject({ ok: false, refusal: { code: 'not-granted' } })
    expect(await port('pub').call('editor.instances')).toMatchObject({ ok: true, result: { instances: [] } })
    expect(await port('priv').call('editor.instances')).toMatchObject({ ok: true, result: { instances: [{ instance: id, path: 'private/a.md' }] } })
  })

  it('opens a note through a junction under the path the luoshu resolved', async () => {
    const { opened, human, texts } = await windowed()
    const id = await human('public/link/x.md')
    expect(texts.get(id)?.path).toBe('private/x.md')
    expect([...opened.opened.values()].map(note => note.path)).toEqual(['private/x.md'])
  })

  it('gives a plugin reading public/** nothing of a note the human opened through public/link, by luoshu.read, ui.read or ui.edit', async () => {
    const { human, port } = await windowed()
    const id = await human('public/link/x.md')
    for (const plugin of ['pub', 'uionly']) {
      const { call, events } = port(plugin)
      expect(await call('editor.instances'), plugin).toMatchObject({ ok: true, result: { instances: [] } })
      expect(await call('editor.read', { instance: id }), plugin).toMatchObject({ ok: false, refusal: { code: 'not-granted' } })
      expect(await call('editor.edit', { instance: id, version: 0, changes: [6, [0, '!']] }), plugin).toMatchObject({ ok: false, refusal: { code: 'not-granted' } })
      expect(events().filter(event => event.instance === id), plugin).toEqual([])
    }
  })

  it('gives a plugin granted private/** the note the human opened through public/link, by luoshu.read and by ui.read and ui.edit', async () => {
    const { human, port, texts } = await windowed()
    const id = await human('public/link/x.md')
    for (const plugin of ['priv', 'privui']) {
      const { call } = port(plugin)
      expect(await call('editor.instances'), plugin).toMatchObject({ ok: true, result: { instances: [{ instance: id, path: 'private/x.md' }] } })
      expect(await call('editor.read', { instance: id }), plugin).toMatchObject({ ok: true, result: { text: 'SECRET' } })
    }
    expect(await port('privui').call('editor.edit', { instance: id, version: 0, changes: [6, [0, '!']] })).toMatchObject({ ok: true })
    expect(texts.get(id)?.text()).toBe('SECRET!')
  })

  it('opens nothing for a plugin whose editor.open names a spelling the luoshu resolves outside its read', async () => {
    const { opened, port } = await windowed()
    const { call } = port('pub')
    await call('editor.open', { path: 'public/link/x.md' })
    expect(opened.opened.size).toBe(0)
    expect(await call('editor.instances')).toMatchObject({ ok: true, result: { instances: [] } })
    // Inside its read the open goes through
    await call('editor.open', { path: 'public/a.md' })
    expect([...opened.opened.values()].map(note => note.path)).toEqual(['public/a.md'])
  })

  it('keeps one note for two spellings of it, the human\'s open counting under either', async () => {
    const { opened, human, port } = await windowed()
    await port('priv').call('editor.open', { path: 'private/x.md' })
    const [first] = opened.opened.keys()
    expect(await human('public/link/x.md')).toBe(first)
    expect(opened.opened.size).toBe(1)
    // The human opened it, so ui.read on private/** reaches it
    expect(await port('privui').call('editor.read', { instance: first })).toMatchObject({ ok: true, result: { text: 'SECRET' } })
  })
})

// With the gate off by the human the router asks no one about a path, so the luoshu's canonical is the one check left
describe('the dot rule with the gate off by the human', () => {
  // A gate that throws at every question, so a call it would have to answer fails if the router asks it
  const asked = () => {
    throw new Error('the gate was asked')
  }
  const unasked: Gate = { decide: asked, canRead: asked, canList: asked, verbs: asked, stateChanged: asked }

  async function dotted() {
    const folder = await notes()
    await mkdir(path.join(folder, '.obsidian', 'plugins', 'x'), { recursive: true })
    await mkdir(path.join(folder, 'journal'))
    await writeFile(path.join(folder, '.obsidian', 'plugins', 'x', 'main.js'), 'plugin code')
    await writeFile(path.join(folder, 'journal', '.hidden.md'), 'hidden')
    await writeFile(path.join(folder, 'a.md'), 'note a')
    await symlink(path.join(folder, '.obsidian'), path.join(folder, 'cfg'), 'junction')
    // A remove past canonical would answer failed here, so not-granted shows canonical refused it
    const { ask } = await joined(folder, { gate: 'off', holder: unasked, wire: { trash: async () => { throw new Error('nothing goes to the bin') } } })
    return { folder, ask }
  }

  // A dot name as spelled answers invalid at shape, a junction into a dot folder not-granted from canonical's real path
  it('refuses either end of a move and a remove that names a dot folder or a dot file, a junction into one too', async () => {
    const { folder, ask } = await dotted()
    const expected = (spelled: string) => spelled.startsWith('cfg/') ? 'not-granted' : 'invalid'
    for (const to of ['.obsidian/a.md', '.obsidian/plugins/x/a.js', '.github/workflows/x.yml', 'journal/.config/a.md', 'journal/.a.md', '.a.md', 'cfg/a.md']) {
      expect((await ask('luoshu.move', { from: 'a.md', to })).refusal?.code, to).toBe(expected(to))
    }
    for (const from of ['.obsidian/plugins/x/main.js', 'journal/.hidden.md', 'cfg/plugins/x/main.js']) {
      expect((await ask('luoshu.move', { from, to: 'stolen.md' })).refusal?.code, from).toBe(expected(from))
      expect((await ask('luoshu.remove', { path: from, baseVersion: VERSION })).refusal?.code, from).toBe(expected(from))
    }
    expect(await readFile(path.join(folder, '.obsidian', 'plugins', 'x', 'main.js'), 'utf8')).toBe('plugin code')
    expect(await readFile(path.join(folder, 'journal', '.hidden.md'), 'utf8')).toBe('hidden')
    expect(await readdir(path.join(folder, '.obsidian'))).toEqual(['plugins'])
    expect(await readdir(path.join(folder, 'journal'))).toEqual(['.hidden.md'])
    expect((await readdir(folder)).sort()).toEqual(['.obsidian', 'a.md', 'cfg', 'journal'])
    // A plain move goes through with the gate never asked
    expect((await ask('luoshu.move', { from: 'a.md', to: 'journal/a.md' })).ok).toBe(true)
    expect(await readFile(path.join(folder, 'journal', 'a.md'), 'utf8')).toBe('note a')
  })

  it('lists no dot file and nothing under a dot folder at any depth, refuses listing a dot folder and lists a junction into one as a missing folder', async () => {
    const { folder, ask } = await dotted()
    await mkdir(path.join(folder, 'journal', 'deep', '.config'), { recursive: true })
    await writeFile(path.join(folder, 'journal', 'deep', '.config', 'x.md'), 'x')
    await writeFile(path.join(folder, 'journal', 'deep', 'b.md'), 'note b')
    await writeFile(path.join(folder, '.hidden.md'), 'hidden')
    // Every name passes canList with the gate off, so these are what the luoshu's walk found
    expect(await ask('luoshu.list', {})).toMatchObject({ ok: true, result: { paths: ['a.md', 'journal/deep/b.md'], next: null } })
    expect(await ask('luoshu.list', { folder: 'journal' })).toMatchObject({ ok: true, result: { paths: ['journal/deep/b.md'], next: null } })
    for (const at of ['.obsidian', 'journal/deep/.config']) {
      expect((await ask('luoshu.list', { folder: at })).refusal?.code, at).toBe('invalid')
    }
    // Spelled with no dot, so it answers as nothing-here does
    for (const at of ['cfg', 'cfg/plugins', 'nothing-here']) {
      expect(await ask('luoshu.list', { folder: at }), at).toMatchObject({ ok: true, result: { paths: [], next: null } })
    }
  })
})

describe('another folder picked', () => {
  // The bus over the real pick: a subscriber lists again on its one events.dropped and finds the other folder's notes
  it('tells a plugin and the editor window once to read again when another folder is picked, which then list that folder', async () => {
    const [work, school] = [await notes(), await notes()]
    await writeFile(path.join(work, 'work.md'), 'of the folder before')
    await writeFile(path.join(school, 'school.md'), 'of the folder picked')
    const { pluginsManager, router, runtime } = await joined(work, { plugins: { reader: { granted: [
      { type: 'events.subscribe', topics: ['luoshu.changed'] }, { type: 'luoshu.read', paths: ['**'] },
    ] } } })
    await pollUntil(() => pluginsManager.plugin('reader')?.state === 'ready', { timeout: CORE_ANSWER, interval: 5, what: 'the plugin ready' })
    const reader = runtime.half('reader')
    const way = windowWay(router, { editor: { kind: 'window', role: 'editor', n: 2 } }, CORE_ANSWER)
    const listed = async () => ((await reader.ask('luoshu.list', {})) as Reply).result
    expect(await reader.ask('events.subscribe', { topics: ['luoshu.changed'] })).toMatchObject({ ok: true, result: { standing: [] } })
    expect(await way.ask('editor', 'events.subscribe', { topics: ['luoshu.changed'] })).toMatchObject({ ok: true, result: { standing: [] } })
    expect(await listed()).toEqual({ paths: ['work.md'], next: null })
    await pluginsManager.apply({ kind: 'luoshu.pick', folder: school })
    await pollUntil(() => reader.got('event').length > 0, { timeout: CORE_ANSWER, interval: 5, what: 'the plugin told to read again' })
    expect(await listed()).toEqual({ paths: ['school.md'], next: null })
    await pluginsManager.apply({ kind: 'luoshu.pick', folder: school })
    expect(await listed()).toEqual({ paths: ['school.md'], next: null })
    const dropped = { v: 1, kind: 'event', topic: 'events.dropped', topics: ['luoshu.changed'] }
    expect([reader.got('event'), way.events()]).toEqual([[dropped], [dropped]])
  })

  // Over the real pick: a plugin holds an open call, a drag token names a note of the folder before, and both folders hold the
  // note, so whatever went on would act on the folder picked
  it('ends a call open in a plugin with the write it would make next, and a row dragged before it opens nothing', async () => {
    const [work, school] = [await notes(), await notes()]
    for (const folder of [work, school]) await writeFile(path.join(folder, 'todo.md'), 'the same in both')
    const parts: { router: Awaited<ReturnType<typeof joined>>['router'] | null } = { router: null }
    const dragTokens = new DragTokens({ running: () => 1, reads: (caller, at) => parts.router?.readsNote(caller, at) ?? false })
    const { pluginsManager, router, runtime } = await joined(work, {
      plugins: {
        caller: { granted: [{ type: 'plugin.call', targets: ['tool'] }] },
        tool: { granted: [{ type: 'luoshu.read', paths: ['**'] }, { type: 'luoshu.write', paths: ['**'] }], actions: { edit: {} } },
      },
      wire: { folderLeft: () => dragTokens.endAll() },
    })
    parts.router = router
    for (const id of ['caller', 'tool']) await pollUntil(() => pluginsManager.plugin(id)?.state === 'ready', { timeout: CORE_ANSWER, interval: 5, what: `${id} ready` })
    const tool = runtime.half('tool')
    const editor = { kind: 'window', role: 'editor', n: 1 } as const
    // A pick made while the tool holds the call and a token
    let calls = 0
    const pickDuring = async (folder: string) => {
      const asked = runtime.half('caller').ask('tool.edit', {}) as Promise<Reply>
      calls++
      await pollUntil(() => tool.got('call').length === calls, { timeout: CORE_ANSWER, interval: 5, what: 'the call delivered' })
      const token = dragTokens.mint(editor, 'tool', 'todo.md')!
      await pluginsManager.apply({ kind: 'luoshu.pick', folder })
      return { asked, callId: tool.got('call').at(-1)!.callId, dropped: dragTokens.redeem(editor, token) }
    }
    const other = await pickDuring(school)
    expect(await other.asked).toMatchObject({ ok: false, refusal: { code: 'stale' } })
    expect(other.dropped).toBeNull()
    expect(await tool.ask('luoshu.write', { path: 'new.md', text: 'x' }, CORE_ANSWER, { parent: other.callId })).toMatchObject({ ok: false, refusal: { code: 'invalid' } })
    expect(await readdir(school)).toEqual(['todo.md'])
    // The folder already picked ends neither
    const same = await pickDuring(school)
    expect(same.dropped).toEqual({ plugin: 'tool', path: 'todo.md' })
    expect(await tool.ask('luoshu.read', { path: 'todo.md' }, CORE_ANSWER, { parent: same.callId })).toMatchObject({ ok: true })
  })
})

// The audit trail near 250 calls a second. The vault is a real one's size, 469 notes
// and about 4.2 MB, or a copy of a real one where HETU_BUDGET_LUOSHU names it
describe('indexing a vault through the router with the log on', () => {
  it('reads every note within its budget, and a save made halfway doesn\'t wait behind the reads', async () => {
    const folder = await notes()
    const real = process.env.HETU_BUDGET_LUOSHU
    if (real !== undefined) await cp(real, folder, { recursive: true, filter: source => !source.split(/[\\/]/).includes('.git') })
    else {
      const line = 'A line of a note about something worth keeping, with a [[link]] and some **bold** words in it.\n'
      for (let i = 0; i < 469; i++) {
        const dir = path.join(folder, `folder ${i % 23}`)
        await mkdir(dir, { recursive: true })
        await writeFile(path.join(dir, `note ${i}.md`), line.repeat(93))
      }
    }
    const { recording, ask, router, dataDir } = await joined(folder)

    const started = performance.now()
    const listed: string[] = []
    for (let after: string | undefined; ;) {
      const page = (await ask('luoshu.list', after === undefined ? {} : { after })).result as { paths: string[], next: string | null }
      listed.push(...page.paths)
      if (page.next === null) break
      after = page.next
    }
    const md = listed.filter(name => name.endsWith('.md'))
    expect(md.length).toBeGreaterThanOrEqual(real === undefined ? 469 : 1)
    let saveMs = 0
    let diskMs = 0
    let at = 0
    const reader = async () => {
      while (at < md.length) {
        const mine = at++
        if (mine === Math.floor(md.length / 2)) {
          const saved = await withDiskTime(() => ask('luoshu.write', { path: 'hetu budget probe.md', text: 'saved halfway' }))
          saveMs = saved.ms
          diskMs = saved.diskMs
          expect(saved.result.ok).toBe(true)
        }
        const reply = await ask('luoshu.read', { path: md[mine] })
        expect(reply.ok).toBe(true)
      }
    }
    await Promise.all(Array.from({ length: 16 }, reader))
    const totalMs = performance.now() - started
    console.log(`budget: ${md.length} notes read in ${Math.round(totalMs)} ms, the save answered in ${Math.round(saveMs)} ms, ${Math.round(diskMs)} ms of it one file operation on the disk`)

    router.close()
    await recording.flush()
    const written = await events(dataDir)
    expect(written.some(record => record.event === 'audit.call' && record.action === 'luoshu.write' && record.code === null)).toBe(true)
    expect(written.filter(record => record.event === 'audit.call' && record.action === 'luoshu.read').length).toBeGreaterThan(0)
    expect(totalMs).toBeLessThan(BUDGET_TOTAL_MS)
    expect(saveMs - diskMs).toBeLessThan(BUDGET_SAVE_MS)
  }, LONG_TEST_BODY)
})

// About 205 ms and 13 ms on the PC this was built on, alone. Under the full suite's load the run took 2.35 s there, so
// the whole run gets 3 s, still past the 250 calls a second the case against feared. A save within half a second while
// an index reads stays unnoticed. What the disk alone held the save's slowest file operation for is left out: a busy
// disk holds one for a second with no read under way
const BUDGET_TOTAL_MS = 3_000
const BUDGET_SAVE_MS = 500
