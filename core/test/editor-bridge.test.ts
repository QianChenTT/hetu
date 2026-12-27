import { ChangeSet, Text } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import type { Mark } from '../api/editor.ts'
import { CORE_KEYS, RESERVED_KEYS } from '../api/keys.ts'
import { Drawer, type Instance, type PortLike } from '../frontend/editor/bridge.ts'
import { EDIT_MS_PER_SECOND, MARKS_PER_SECOND, MAX_MARK_SETS, MAX_MARKS, READ_CHARS_PER_SECOND } from '../api/editor.ts'
import { HELD_MS, MAX_HELD_EDITS } from '../frontend/editor/compose-hold.ts'
import type { Later } from '../api/ui-limits.ts'
import { CoreLink } from '../frontend/editor/link.ts'
import { Versions } from '../frontend/editor/versions.ts'
import { fakeCore, settle } from './editor-fakes.ts'

// write is what the core no longer answers, kept so a test shows the drawer never edits on it
type Reach = { read?: string[], write?: string[], edit?: string[], uiRead?: string[], list?: string[], verbs?: string[] }

// An open note as the drawer sees it, on a real text and real versions
function note(id: string, path: string, text: string, selection = [{ anchor: 1, head: 2 }]) {
  let doc = Text.of(text.split('\n'))
  const versions = new Versions(doc.length)
  const marks = new Map<string, Map<string, Mark[]>>()
  const applied: { changes: ChangeSet, plugin: string }[] = []
  // Whether the human composes in the note with an input method, set by the test
  let composing = false
  const instance: Instance = {
    id,
    path,
    versions,
    text: () => doc.toString(),
    selection: () => selection.map(range => ({ ...range })),
    composing: () => composing,
    apply(changes, plugin) {
      doc = changes.apply(doc)
      versions.push(changes)
      applied.push({ changes, plugin })
    },
    setMarks(owner, set, given) {
      const sets = marks.get(owner) ?? new Map<string, Mark[]>()
      sets.set(set, given)
      marks.set(owner, sets)
    },
    clearMarks(owner) {
      marks.delete(owner)
    },
  }
  // The human types: a change the editor applies and the drawer hears
  const type = (from: number, insert: string) => {
    const changes = ChangeSet.of({ from, insert }, doc.length)
    doc = changes.apply(doc)
    versions.push(changes)
    return changes
  }
  const compose = (on: boolean) => {
    composing = on
  }
  return { instance, marks, applied, type, compose, text: () => doc.toString() }
}

function port() {
  const sent: Record<string, unknown>[] = []
  const made: PortLike & { closed: boolean } = {
    closed: false,
    onmessage: null,
    postMessage(message: unknown) {
      sent.push(JSON.parse(message as string) as Record<string, unknown>)
    },
    close() {
      made.closed = true
    },
  }
  let id = 0
  const call = async (verb: string, args?: unknown) => {
    const n = ++id
    made.onmessage?.({ data: JSON.stringify({ v: 1, kind: 'call', id: n, verb, args }) })
    await settle()
    await settle()
    return sent.find(message => message.kind === 'reply' && message.id === n)
  }
  return { port: made, sent, call, events: () => sent.filter(message => message.kind === 'event') }
}

// The gate's answers for each plugin, which gate.reach gives back. explorer lists every note, the plugin whose node a
// test's human opens a note from
// later runs the drawer's timers, on clock's time
function started(reach: Record<string, Reach>, notes = [note('n1', 'a.md', 'hello world')], clock?: () => number, later?: Later, mac = false) {
  // Added to the object a test holds, which some tests change as the grants move
  reach.explorer ??= { list: notes.map(made => made.instance.path) }
  const core = fakeCore({
    'events.subscribe': () => ({ ok: true, result: { standing: [] } }),
    'gate.reach': args => {
      const { plugin, path } = args as { plugin: string, path?: string }
      const held = reach[plugin]
      if (held === undefined) return { ok: false, refusal: { code: 'policy-down' } }
      return {
        ok: true,
        result: {
          read: path !== undefined && (held.read ?? []).includes(path),
          write: path !== undefined && (held.write ?? []).includes(path),
          edit: path !== undefined && (held.edit ?? []).includes(path),
          uiRead: path !== undefined && (held.uiRead ?? []).includes(path),
          list: path !== undefined && (held.list ?? []).includes(path),
          verbs: held.verbs ?? [],
        },
      }
    },
  })
  const link = new CoreLink(core.bridge)
  link.start()
  const edited: { instance: string, plugin: string }[] = []
  const ticks = timers()
  const drawer = new Drawer(link, () => notes.map(made => made.instance), (instance, plugin) => edited.push({ instance, plugin }), { mac, clock, later, timer: ticks.timer })
  drawer.start()
  return { core, drawer, notes, edited, timers: ticks }
}

// The drawer's timer, held until a test runs what is due
function timers() {
  const due: { ms: number, run: () => void }[] = []
  return {
    due,
    timer: (ms: number, run: () => void) => void due.push({ ms, run }),
    run: () => {
      for (const each of due.splice(0)) each.run()
    },
  }
}

const reader: Reach = { read: ['a.md'], verbs: ['ui.decoration'] }

// The read twin of ui.edit: a note the human opened, through the bridge alone. A note a plugin opened isn't counted,
// and neither is one opened from a plugin's node naming a note that plugin can't reach itself
describe('ui.read', () => {
  const shown: Reach = { uiRead: ['a.md'], verbs: ['ui.decoration'] }

  it('reaches a note the human opened through the bridge alone, with its events', async () => {
    const { drawer, notes } = started({ alpha: shown })
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    await drawer.humanOpened(notes[0].instance, 'explorer')
    await settle()
    expect(alpha.events()).toEqual([{ v: 1, kind: 'event', topic: 'editor.opened', instance: 'n1' }])
    expect(await alpha.call('editor.instances')).toMatchObject({ ok: true, result: { instances: [{ instance: 'n1', path: 'a.md' }] } })
    expect(await alpha.call('editor.read', { instance: 'n1' })).toMatchObject({ ok: true, result: { text: 'hello world' } })
    expect(await alpha.call('editor.decorate', { instance: 'n1', version: 0, set: 's', marks: [] })).toMatchObject({ ok: true })
  })

  it('reaches no note the human didn\'t open, one a plugin opened included', async () => {
    const { drawer } = started({ alpha: shown })
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    await settle()
    expect(alpha.events()).toEqual([])
    expect(await alpha.call('editor.instances')).toMatchObject({ ok: true, result: { instances: [] } })
    expect(await alpha.call('editor.read', { instance: 'n1' })).toMatchObject({ ok: false, refusal: { code: 'not-granted' } })
  })

  it('counts a note opened from a plugin\'s node as the human\'s only when that plugin reads or lists it itself', async () => {
    const { drawer, notes } = started({ alpha: shown, lure: { uiRead: ['a.md'] }, explorer: { list: ['a.md'] } })
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    await drawer.humanOpened(notes[0].instance, 'lure')
    expect(await alpha.call('editor.read', { instance: 'n1' })).toMatchObject({ ok: false, refusal: { code: 'not-granted' } })
    await drawer.humanOpened(notes[0].instance, 'explorer')
    expect(await alpha.call('editor.read', { instance: 'n1' })).toMatchObject({ ok: true })
  })

  // Every human open comes through a plugin's node. One with no plugin behind it, as the core palette's was, counts for
  // nothing
  it('counts no open with no plugin behind it as the human’s', async () => {
    const { drawer, notes } = started({ alpha: shown })
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    await drawer.humanOpened(notes[0].instance, undefined as unknown as string)
    await settle()
    expect(alpha.events()).toEqual([])
    expect(await alpha.call('editor.read', { instance: 'n1' })).toMatchObject({ ok: false, refusal: { code: 'not-granted' } })
  })

  it('edits a note the human opened on ui.read and ui.edit, holding no luoshu grant', async () => {
    const { drawer, notes } = started({ alpha: { uiRead: ['a.md'], edit: ['a.md'] } })
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    expect(await alpha.call('editor.edit', { instance: 'n1', version: 0, changes: [11, [0, '!']] })).toMatchObject({ ok: false, refusal: { code: 'not-granted' } })
    await drawer.humanOpened(notes[0].instance, 'explorer')
    expect(await alpha.call('editor.edit', { instance: 'n1', version: 0, changes: [11, [0, '!']] })).toMatchObject({ ok: true })
    expect(notes[0].text()).toBe('hello world!')
  })
})

// Where the human is in a note: the selection on a command and the range the editor draws, each only to a plugin that
// reads the note, as every other event about it. The range goes only to a plugin that asked for it
describe('the selection and the viewport', () => {
  const twoNotes = () => [note('n1', 'a.md', 'one two three', [{ anchor: 3, head: 7 }]), note('n2', 'b.md', 'secret text', [{ anchor: 0, head: 6 }])]
  const viewports = (made: ReturnType<typeof port>) => made.events().filter(event => event.topic === 'editor.viewport')
  const range = (instance: string, version: number, from: number, to: number) => ({ v: 1, kind: 'event', topic: 'editor.viewport', instance, version, from, to })
  // Connected plugins, each asking for the range when asks says so
  const connected = async (drawer: Drawer, ids: string[], asks: string[] = ids) => {
    const made = Object.fromEntries(ids.map(id => [id, port()]))
    for (const id of ids) drawer.connect(id, 1, made[id].port)
    for (const id of asks) expect(await made[id].call('editor.viewports', { on: true })).toMatchObject({ ok: true, result: null })
    await settle()
    return made
  }

  it('sends no range to a plugin that reads the note and never asked, as the editor opens, moves and changes', async () => {
    const notes = twoNotes()
    const { drawer } = started({ alpha: { read: ['a.md', 'b.md'], verbs: ['ui.decoration'] } }, notes)
    const { alpha } = await connected(drawer, ['alpha'], [])
    drawer.viewport(notes[0].instance, 0, 9)
    notes[0].type(0, 'x')
    drawer.viewport(notes[0].instance, 1, 12)
    drawer.viewport(notes[1].instance, 0, 11)
    await settle()
    expect(viewports(alpha)).toEqual([])
    expect(alpha.events().map(event => event.topic)).toEqual(['editor.opened', 'editor.opened'])
  })

  it('sends a plugin that asked the range drawn at its ask, then each one after with its version', async () => {
    const notes = twoNotes()
    const { drawer } = started({ alpha: { read: ['a.md'] } }, notes)
    drawer.viewport(notes[0].instance, 0, 9)
    const { alpha } = await connected(drawer, ['alpha'])
    expect(viewports(alpha)).toEqual([range('n1', 0, 0, 9)])
    notes[0].type(0, 'x')
    drawer.viewport(notes[0].instance, 1, 12)
    drawer.viewport(notes[0].instance, 4, 14)
    await settle()
    expect(viewports(alpha)).toEqual([range('n1', 0, 0, 9), range('n1', 1, 1, 12), range('n1', 1, 4, 14)])
  })

  it('sends a plugin that asked no range of a note it can\'t read, on ui.read none until the human opened it', async () => {
    const notes = twoNotes()
    const { drawer } = started({ alpha: { read: ['b.md'] }, shown: { uiRead: ['a.md'] }, other: { verbs: ['ui.decoration'] } }, notes)
    drawer.viewport(notes[0].instance, 0, 9)
    const plugins = await connected(drawer, ['alpha', 'shown', 'other'])
    drawer.viewport(notes[0].instance, 2, 9)
    await settle()
    expect(viewports(plugins.alpha)).toEqual([])
    expect(viewports(plugins.shown)).toEqual([])
    expect(plugins.other.events()).toEqual([])
    await drawer.humanOpened(notes[0].instance, 'explorer')
    drawer.viewport(notes[0].instance, 3, 9)
    await settle()
    expect(viewports(plugins.shown)).toEqual([range('n1', 0, 2, 9), range('n1', 0, 3, 9)])
    expect(viewports(plugins.alpha)).toEqual([])
  })

  it('sends each range once to a plugin that asked twice', async () => {
    const notes = twoNotes()
    const { drawer } = started({ alpha: { read: ['a.md'] } }, notes)
    drawer.viewport(notes[0].instance, 0, 9)
    const { alpha } = await connected(drawer, ['alpha'])
    expect(await alpha.call('editor.viewports', { on: true })).toMatchObject({ ok: true })
    drawer.viewport(notes[0].instance, 2, 9)
    await settle()
    expect(viewports(alpha)).toEqual([range('n1', 0, 0, 9), range('n1', 0, 2, 9)])
  })

  it('sends no range after the plugin stopped them and the range drawn then once it asks again', async () => {
    const notes = twoNotes()
    const { drawer } = started({ alpha: { read: ['a.md'] } }, notes)
    drawer.viewport(notes[0].instance, 0, 9)
    const { alpha } = await connected(drawer, ['alpha'])
    expect(await alpha.call('editor.viewports', { on: false })).toMatchObject({ ok: true, result: null })
    // Asked again with nothing moved, it hears where the editor is again
    await alpha.call('editor.viewports', { on: true })
    await alpha.call('editor.viewports', { on: false })
    await settle()
    expect(viewports(alpha)).toEqual([range('n1', 0, 0, 9), range('n1', 0, 0, 9)])
    drawer.viewport(notes[0].instance, 2, 9)
    drawer.viewport(notes[0].instance, 3, 9)
    await settle()
    expect(viewports(alpha)).toEqual([range('n1', 0, 0, 9), range('n1', 0, 0, 9)])
    await alpha.call('editor.viewports', { on: true })
    await settle()
    expect(viewports(alpha)).toEqual([range('n1', 0, 0, 9), range('n1', 0, 0, 9), range('n1', 0, 3, 9)])
  })

  it('sends no range of a note that closed while its read was being checked', async () => {
    const notes = twoNotes()
    const { drawer } = started({ alpha: { read: ['a.md'] } }, notes)
    const { alpha } = await connected(drawer, ['alpha'])
    drawer.viewport(notes[0].instance, 0, 9)
    drawer.closed('n1')
    await settle()
    expect(viewports(alpha)).toEqual([])
  })

  it('tells a plugin that asked before the note opened that it opened, then its range once', async () => {
    const notes: ReturnType<typeof note>[] = []
    const { drawer } = started({ alpha: { read: ['a.md'] } }, notes)
    const { alpha } = await connected(drawer, ['alpha'])
    expect(alpha.events()).toEqual([])
    // As the page tells it: the note opened, then the range its editor drew
    notes.push(note('n1', 'a.md', 'one two three'))
    drawer.opened(notes[0].instance)
    drawer.viewport(notes[0].instance, 0, 13)
    await settle()
    expect(alpha.events()).toEqual([{ v: 1, kind: 'event', topic: 'editor.opened', instance: 'n1' }, range('n1', 0, 0, 13)])
  })

  it('sends no range while a plugin has lost its read of the note, then tells it the note opened with the range drawn then once it reads again', async () => {
    const notes = twoNotes()
    const reach: Record<string, Reach> = { alpha: { read: ['a.md'] }, beta: { read: ['a.md'] } }
    const { drawer, core } = started(reach, notes)
    drawer.viewport(notes[0].instance, 0, 9)
    const { alpha, beta } = await connected(drawer, ['alpha', 'beta'], ['alpha'])
    reach.alpha = { read: [] }
    reach.beta = { read: [] }
    core.event('core.security')
    await settle()
    drawer.viewport(notes[0].instance, 2, 9)
    await settle()
    expect(viewports(alpha)).toEqual([range('n1', 0, 0, 9)])
    // Back with no move of the view: the note opened again, so the plugin reads it afresh and hears where the editor is now
    reach.alpha = { read: ['a.md'] }
    reach.beta = { read: ['a.md'] }
    core.event('core.security')
    await settle()
    await settle()
    const opened = { v: 1, kind: 'event', topic: 'editor.opened', instance: 'n1' }
    const closed = { ...opened, topic: 'editor.closed' }
    expect(alpha.events()).toEqual([opened, range('n1', 0, 0, 9), closed, opened, range('n1', 0, 2, 9)])
    expect(beta.events()).toEqual([opened, closed, opened])
    drawer.viewport(notes[0].instance, 3, 9)
    await settle()
    expect(viewports(alpha)).toEqual([range('n1', 0, 0, 9), range('n1', 0, 2, 9), range('n1', 0, 3, 9)])
  })

  it('tells a plugin that lost its read and got it back before the drawer checked again that the note opened, a change missed between', async () => {
    const notes = twoNotes()
    const reach: Record<string, Reach> = { alpha: { read: ['a.md'] } }
    const { drawer, core } = started(reach, notes)
    drawer.viewport(notes[0].instance, 0, 9)
    const { alpha } = await connected(drawer, ['alpha'])
    reach.alpha = { read: [] }
    core.event('core.security')
    drawer.changed(notes[0].instance, notes[0].type(12, 'x'))
    reach.alpha = { read: ['a.md'] }
    core.event('core.security')
    await settle()
    await settle()
    const opened = { v: 1, kind: 'event', topic: 'editor.opened', instance: 'n1' }
    const closed = { ...opened, topic: 'editor.closed' }
    expect(alpha.events()).toEqual([opened, range('n1', 0, 0, 9), closed, opened, range('n1', 1, 0, 9)])
  })

  // The core's answers to gate.reach held while hold says so, each given as the gate stood when asked
  const holding = (core: ReturnType<typeof started>['core'], hold: (args: { path?: string }) => boolean) => {
    const answer = core.answers['gate.reach']
    const held: (() => void)[] = []
    let on = true
    core.answers['gate.reach'] = (args, sent) => {
      const got = answer(args, sent)
      if (!on || !hold(args as { path?: string })) return got
      return new Promise(resolve => held.push(() => resolve(got)))
    }
    return { stop: () => { on = false }, release: () => { for (const each of held.splice(0)) each() } }
  }

  it('tells a plugin the note opened again when a change held back from it was checked against a read given back since', async () => {
    const notes = twoNotes()
    const reach: Record<string, Reach> = { alpha: { read: ['a.md'] } }
    const { drawer, core } = started(reach, notes)
    drawer.viewport(notes[0].instance, 0, 9)
    const { alpha } = await connected(drawer, ['alpha'])
    const gate = holding(core, () => true)
    reach.alpha = { read: [] }
    core.event('core.security')
    drawer.changed(notes[0].instance, notes[0].type(12, 'x'))
    gate.stop()
    reach.alpha = { read: ['a.md'] }
    core.event('core.security')
    await settle()
    await settle()
    gate.release()
    await settle()
    await settle()
    const opened = { v: 1, kind: 'event', topic: 'editor.opened', instance: 'n1' }
    const closed = { ...opened, topic: 'editor.closed' }
    expect(alpha.events()).toEqual([opened, range('n1', 0, 0, 9), closed, opened, range('n1', 1, 0, 9)])
  })

  it('keeps sending ranges to a plugin whose read went and came back while the drawer still checked the note against the first', async () => {
    const notes = twoNotes()
    const reach: Record<string, Reach> = { alpha: { read: ['a.md'] } }
    const { drawer, core } = started(reach, notes)
    const { alpha } = await connected(drawer, ['alpha'])
    const gate = holding(core, args => args.path !== undefined)
    reach.alpha = { read: [] }
    core.event('core.security')
    await settle()
    gate.stop()
    reach.alpha = { read: ['a.md'] }
    core.event('core.security')
    await settle()
    await settle()
    gate.release()
    await settle()
    drawer.viewport(notes[0].instance, 0, 9)
    await settle()
    expect(alpha.events()).toEqual([{ v: 1, kind: 'event', topic: 'editor.opened', instance: 'n1' }, range('n1', 0, 0, 9)])
  })

  it('tells a plugin given a read after the note opened that it opened, with the range drawn then', async () => {
    const notes = twoNotes()
    const reach: Record<string, Reach> = { alpha: { read: [] } }
    const { drawer, core } = started(reach, notes)
    const { alpha } = await connected(drawer, ['alpha'])
    drawer.viewport(notes[1].instance, 0, 11)
    await settle()
    expect(alpha.events()).toEqual([])
    reach.alpha = { read: ['b.md'] }
    core.event('core.security')
    await settle()
    await settle()
    expect(alpha.events()).toEqual([{ v: 1, kind: 'event', topic: 'editor.opened', instance: 'n2' }, range('n2', 0, 0, 11)])
  })

  it('sends a range the editor still draws with the version of the note then, at a late ask, at an open on ui.read and when a read comes back', async () => {
    const notes = twoNotes()
    const reach: Record<string, Reach> = { alpha: { read: ['a.md'] }, shown: { uiRead: ['a.md'] } }
    const { drawer, core } = started(reach, notes)
    drawer.viewport(notes[0].instance, 0, 5)
    // Changes past the drawn range leave it where it is, so the editor tells no new one
    for (const at of [9, 10, 11]) drawer.changed(notes[0].instance, notes[0].type(at, 'x'))
    const { alpha, shown } = await connected(drawer, ['alpha', 'shown'])
    expect(viewports(alpha)).toEqual([range('n1', 3, 0, 5)])
    drawer.changed(notes[0].instance, notes[0].type(12, 'x'))
    await drawer.humanOpened(notes[0].instance, 'explorer')
    await settle()
    expect(viewports(shown)).toEqual([range('n1', 4, 0, 5)])
    reach.alpha = { read: [] }
    core.event('core.security')
    await settle()
    drawer.changed(notes[0].instance, notes[0].type(13, 'x'))
    reach.alpha = { read: ['a.md'] }
    core.event('core.security')
    await settle()
    await settle()
    expect(viewports(alpha)).toEqual([range('n1', 3, 0, 5), range('n1', 5, 0, 5)])
  })

  it('sends a range the editor drew before a newer one with the version it was drawn at', async () => {
    const notes = twoNotes()
    const { drawer } = started({ alpha: { read: ['a.md'] } }, notes)
    const { alpha } = await connected(drawer, ['alpha'])
    drawer.viewport(notes[0].instance, 0, 9)
    notes[0].type(0, 'x')
    drawer.viewport(notes[0].instance, 1, 10)
    notes[0].type(12, 'x')
    await settle()
    expect(viewports(alpha)).toEqual([range('n1', 0, 0, 9), range('n1', 2, 1, 10)])
  })

  it('sends a restarted plugin no range until its new run asks and its stopped run none', async () => {
    const notes = twoNotes()
    const { drawer } = started({ alpha: { read: ['a.md'] } }, notes)
    drawer.viewport(notes[0].instance, 0, 9)
    const { alpha } = await connected(drawer, ['alpha'])
    drawer.end('alpha', 1)
    const again = port()
    drawer.connect('alpha', 2, again.port)
    drawer.viewport(notes[0].instance, 2, 9)
    await settle()
    expect(viewports(again)).toEqual([])
    expect(viewports(alpha)).toEqual([range('n1', 0, 0, 9)])
    // A newer run that replaces a live one starts with no ask either
    await again.call('editor.viewports', { on: true })
    const third = port()
    drawer.connect('alpha', 3, third.port)
    drawer.viewport(notes[0].instance, 3, 9)
    await settle()
    expect(viewports(third)).toEqual([])
    expect(viewports(again)).toEqual([range('n1', 0, 2, 9)])
  })

  it("sends a command the selection and the version at the key, of that key's note and only to a plugin that reads it", async () => {
    const notes = twoNotes()
    const { drawer } = started({ alpha: { read: ['a.md'], verbs: ['ui.command'] } }, notes)
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    await alpha.call('editor.bind', { bindings: [{ key: 'Mod-k', command: 'kill' }] })
    notes[0].type(0, '> ')
    drawer.key('n1', 'Mod-k')
    drawer.key('n2', 'Mod-k')
    drawer.key(null, 'Mod-k')
    await settle()
    expect(alpha.events().filter(event => event.topic === 'editor.command')).toEqual([
      { v: 1, kind: 'event', topic: 'editor.command', command: 'kill', instance: 'n1', version: 1, selection: [{ anchor: 3, head: 7 }] },
      { v: 1, kind: 'event', topic: 'editor.command', command: 'kill', instance: null },
      { v: 1, kind: 'event', topic: 'editor.command', command: 'kill', instance: null },
    ])
  })

  it('sends a command no selection on ui.read until the human opened the note', async () => {
    const notes = twoNotes()
    const { drawer } = started({ alpha: { uiRead: ['a.md'], verbs: ['ui.command'] } }, notes)
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    await alpha.call('editor.bind', { bindings: [{ key: 'Mod-k', command: 'kill' }] })
    drawer.key('n1', 'Mod-k')
    await settle()
    await drawer.humanOpened(notes[0].instance, 'explorer')
    drawer.key('n1', 'Mod-k')
    await settle()
    expect(alpha.events().filter(event => event.topic === 'editor.command')).toEqual([
      { v: 1, kind: 'event', topic: 'editor.command', command: 'kill', instance: null },
      { v: 1, kind: 'event', topic: 'editor.command', command: 'kill', instance: 'n1', version: 0, selection: [{ anchor: 3, head: 7 }] },
    ])
  })

  it("sends each note's viewport with its own instance and version to its readers and to no other plugin", async () => {
    const notes = twoNotes()
    const { drawer } = started({
      alpha: { read: ['a.md'] }, beta: { read: ['b.md'], verbs: ['ui.decoration'] }, shown: { uiRead: ['a.md'] }, other: { verbs: ['ui.decoration'] },
    }, notes)
    const plugins = await connected(drawer, ['alpha', 'beta', 'shown', 'other'])
    drawer.viewport(notes[0].instance, 0, 9)
    drawer.viewport(notes[1].instance, 2, 11)
    notes[0].type(0, 'x')
    drawer.viewport(notes[0].instance, 1, 12)
    await settle()
    expect(viewports(plugins.alpha)).toEqual([
      { v: 1, kind: 'event', topic: 'editor.viewport', instance: 'n1', version: 0, from: 0, to: 9 },
      { v: 1, kind: 'event', topic: 'editor.viewport', instance: 'n1', version: 1, from: 1, to: 12 },
    ])
    expect(viewports(plugins.beta)).toEqual([{ v: 1, kind: 'event', topic: 'editor.viewport', instance: 'n2', version: 0, from: 2, to: 11 }])
    expect(plugins.shown.events()).toEqual([])
    expect(plugins.other.events()).toEqual([])
  })

  it('tells a plugin the last viewport with editor.opened, on ui.read once the human opened the note', async () => {
    const notes = twoNotes()
    const { drawer } = started({ alpha: { read: ['a.md'] }, shown: { uiRead: ['a.md'] } }, notes)
    drawer.viewport(notes[0].instance, 0, 9)
    const { alpha, shown } = await connected(drawer, ['alpha', 'shown'])
    expect(alpha.events()).toEqual([
      { v: 1, kind: 'event', topic: 'editor.opened', instance: 'n1' },
      { v: 1, kind: 'event', topic: 'editor.viewport', instance: 'n1', version: 0, from: 0, to: 9 },
    ])
    expect(shown.events()).toEqual([])
    await drawer.humanOpened(notes[0].instance, 'explorer')
    await settle()
    expect(shown.events()).toEqual([
      { v: 1, kind: 'event', topic: 'editor.opened', instance: 'n1' },
      { v: 1, kind: 'event', topic: 'editor.viewport', instance: 'n1', version: 0, from: 0, to: 9 },
    ])
  })

  it('stops sending the viewport and the selection once core.security narrowed the grant', async () => {
    const notes = twoNotes()
    const reach: Record<string, Reach> = { alpha: { read: ['a.md'], verbs: ['ui.command'] } }
    const { drawer, core } = started(reach, notes)
    const { alpha } = await connected(drawer, ['alpha'])
    await alpha.call('editor.bind', { bindings: [{ key: 'Mod-k', command: 'kill' }] })
    drawer.viewport(notes[0].instance, 0, 9)
    await settle()
    expect(viewports(alpha)).toHaveLength(1)
    reach.alpha = { read: [], verbs: ['ui.command'] }
    core.event('core.security')
    await settle()
    drawer.viewport(notes[0].instance, 3, 9)
    drawer.key('n1', 'Mod-k')
    await settle()
    expect(viewports(alpha)).toHaveLength(1)
    expect(alpha.events().filter(event => event.topic === 'editor.command')).toEqual([
      { v: 1, kind: 'event', topic: 'editor.command', command: 'kill', instance: null },
    ])
  })

  it('forgets the viewport of a closed note, so an instance opened under its id starts with none', async () => {
    const notes = twoNotes()
    const { drawer } = started({ alpha: { read: ['a.md'] } }, notes)
    drawer.viewport(notes[0].instance, 0, 9)
    drawer.closed('n1')
    notes[0] = note('n1', 'a.md', 'again')
    const { alpha } = await connected(drawer, ['alpha'])
    expect(alpha.events()).toEqual([{ v: 1, kind: 'event', topic: 'editor.opened', instance: 'n1' }])
  })
})

describe("the bridge's drawer end", () => {
  it('answers a call on the plugin\'s own port only', async () => {
    const { drawer } = started({ alpha: reader, beta: reader })
    const alpha = port()
    const beta = port()
    drawer.connect('alpha', 1, alpha.port)
    drawer.connect('beta', 1, beta.port)
    const answered = await alpha.call('editor.read', { instance: 'n1' })
    expect(answered).toEqual({ v: 1, kind: 'reply', id: 1, ok: true, result: { text: 'hello world', version: 0, selection: [{ anchor: 1, head: 2 }] } })
    expect(beta.sent.filter(message => message.kind === 'reply')).toEqual([])
  })

  it('drops a port from an older incarnation and replaces one from a newer', async () => {
    const { drawer } = started({ alpha: reader })
    const newer = port()
    const older = port()
    drawer.connect('alpha', 2, newer.port)
    drawer.connect('alpha', 1, older.port)
    expect(older.port.closed).toBe(true)
    expect(await newer.call('editor.read', { instance: 'n1' })).toMatchObject({ ok: true })
    const next = port()
    drawer.connect('alpha', 3, next.port)
    expect(newer.port.closed).toBe(true)
  })

  it.each([
    ['editor.read', { instance: 'n1' }, { verbs: ['ui.decoration'] }],
    ['editor.decorate', { instance: 'n1', version: 0, set: 's', marks: [] }, { read: ['a.md'] }],
    ['editor.edit', { instance: 'n1', version: 0, changes: [11] }, { read: ['a.md'] }],
    ['editor.edit', { instance: 'n1', version: 0, changes: [11] }, { edit: ['a.md'] }],
    // A plugin that writes the note on disk still edits it in the editor only with ui.edit
    ['editor.edit', { instance: 'n1', version: 0, changes: [11] }, { read: ['a.md'], write: ['a.md'] }],
    ['editor.bind', { bindings: [] }, { read: ['a.md'], verbs: ['ui.decoration'] }],
    ['editor.keystream', { on: true }, { read: ['a.md'], verbs: ['ui.command'] }],
  ])('refuses %s %j without what it needs', async (verb, args, held) => {
    const { drawer } = started({ alpha: held })
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    expect(await alpha.call(verb, args)).toMatchObject({ ok: false, refusal: { code: 'not-granted' } })
  })

  it.each([
    ['editor.decorate', { instance: 'n1', version: 0, set: 's', marks: [] }, { read: ['a.md'], verbs: ['ui.decoration'] }],
    ['editor.edit', { instance: 'n1', version: 0, changes: [11] }, { read: ['a.md'], edit: ['a.md'] }],
    ['editor.bind', { bindings: [] }, { verbs: ['ui.command'] }],
    ['editor.keystream', { on: true }, { verbs: ['ui.keystream'] }],
  ])('answers %s with what it needs', async (verb, args, held) => {
    const { drawer } = started({ alpha: held })
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    expect(await alpha.call(verb, args)).toMatchObject({ ok: true })
  })

  it('reads policy-down as no reach', async () => {
    const { drawer } = started({})
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    expect(await alpha.call('editor.read', { instance: 'n1' })).toMatchObject({ ok: false, refusal: { code: 'not-granted' } })
  })

  it('answers not-found for an instance that is not open', async () => {
    const { drawer } = started({ alpha: reader })
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    expect(await alpha.call('editor.read', { instance: 'n9' })).toMatchObject({ ok: false, refusal: { code: 'not-found' } })
  })

  it('lists only the instances whose notes the plugin reads', async () => {
    const notes = [note('n1', 'a.md', 'a'), note('n2', 'secret.md', 's')]
    const { drawer } = started({ alpha: reader }, notes)
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    expect(await alpha.call('editor.instances')).toMatchObject({ ok: true, result: { instances: [{ instance: 'n1', path: 'a.md', version: 0 }] } })
  })

  it('tells only readers that a note opened and changed, with the change set and the version', async () => {
    const notes = [note('n1', 'a.md', 'abc'), note('n2', 'secret.md', 's')]
    const { drawer } = started({ alpha: reader }, notes)
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    await settle()
    expect(alpha.events()).toEqual([{ v: 1, kind: 'event', topic: 'editor.opened', instance: 'n1' }])
    const changes = notes[0].type(3, '!')
    drawer.changed(notes[0].instance, changes)
    drawer.changed(notes[1].instance, notes[1].type(0, 'x'))
    await settle()
    expect(alpha.events().slice(1)).toEqual([{ v: 1, kind: 'event', topic: 'editor.changed', instance: 'n1', version: 1, changes: [3, [0, '!']] }])
  })

  it('maps a decoration made for an old version and refuses one too old with stale', async () => {
    const made = note('n1', 'a.md', 'hello world')
    const { drawer } = started({ alpha: reader }, [made])
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    made.type(0, '>> ')
    expect(await alpha.call('editor.decorate', { instance: 'n1', version: 0, set: 'words', marks: [{ kind: 'mark', from: 6, to: 11, style: 'strong' }] }))
      .toMatchObject({ ok: true, result: { version: 1 } })
    expect(made.marks.get('alpha')?.get('words')).toEqual([{ kind: 'mark', from: 9, to: 14, style: 'strong' }])
    for (let i = 0; i < 501; i++) made.type(0, 'x')
    expect(await alpha.call('editor.decorate', { instance: 'n1', version: 0, set: 'words', marks: [] }))
      .toMatchObject({ ok: false, refusal: { code: 'stale' } })
  })

  // The page never names two instances alike, so a count kept past the close shows only here
  it('forgets how many marks a plugin held on a note once it closes', async () => {
    const { drawer, notes } = started({ alpha: reader }, undefined, () => 0)
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    const fill = (set: string) => alpha.call('editor.decorate', { instance: 'n1', version: 0, set, marks: Array.from({ length: MAX_MARKS }, () => ({ kind: 'mark', from: 0, to: 1, style: 'em' })) })
    expect(await fill('one')).toMatchObject({ ok: true })
    notes.splice(0, 1)
    drawer.closed('n1')
    notes.push(note('n1', 'a.md', 'hello world'))
    expect(await fill('two')).toMatchObject({ ok: true })
  })

  it('rebases an edit, refuses one touching changed text as stale and names the plugin as its author', async () => {
    const made = note('n1', 'a.md', 'first line')
    const { drawer, edited } = started({ alpha: { read: ['a.md'], edit: ['a.md'] } }, [made])
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    made.type(10, '!')
    // Made against version 0: "first" to "First"
    expect(await alpha.call('editor.edit', { instance: 'n1', version: 0, changes: [[5, 'First'], 5] }))
      .toMatchObject({ ok: true, result: { version: 2 } })
    expect(made.text()).toBe('First line!')
    expect(made.applied.map(each => each.plugin)).toEqual(['alpha'])
    expect(edited).toEqual([{ instance: 'n1', plugin: 'alpha' }])
    // The human types inside "First", then the plugin's edit made for version 2 replaces it
    made.type(2, 'x')
    expect(await alpha.call('editor.edit', { instance: 'n1', version: 2, changes: [[5, 'FIRST'], 6] }))
      .toMatchObject({ ok: false, refusal: { code: 'stale' } })
  })

  it(`throttles a plugin whose edits took ${EDIT_MS_PER_SECOND} ms of the page's second, and no other, until the next`, async () => {
    let now = 0
    const made = note('n1', 'a.md', 'abc')
    const { apply } = made.instance
    made.instance.apply = (...edit) => {
      now += EDIT_MS_PER_SECOND / 4
      apply(...edit)
    }
    const { drawer } = started({ alpha: { read: ['a.md'], edit: ['a.md'] }, beta: { read: ['a.md'], edit: ['a.md'] } }, [made], () => now)
    const [alpha, beta] = [port(), port()]
    drawer.connect('alpha', 1, alpha.port)
    drawer.connect('beta', 1, beta.port)
    const edit = (from: typeof alpha) => from.call('editor.edit', { instance: 'n1', version: made.instance.versions.version, changes: [[0, 'x'], made.text().length] })
    for (let i = 0; i < 4; i++) expect(await edit(alpha)).toMatchObject({ ok: true })
    expect(await edit(alpha)).toMatchObject({ ok: false, refusal: { code: 'throttled' } })
    expect(made.text()).toBe('xxxxabc')
    expect(await alpha.call('editor.read', { instance: 'n1' })).toMatchObject({ ok: true })
    expect(await edit(beta)).toMatchObject({ ok: true })
    now = 1000
    expect(await edit(alpha)).toMatchObject({ ok: true })
  })

  it('charges an edit it refuses for the time that took', async () => {
    let now = 0
    const made = note('n1', 'a.md', 'abc')
    const { versions } = made.instance
    const rebase = versions.rebase.bind(versions)
    versions.rebase = (...given) => {
      now += EDIT_MS_PER_SECOND
      return rebase(...given)
    }
    const { drawer } = started({ alpha: { read: ['a.md'], edit: ['a.md'] } }, [made], () => now)
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    for (const code of ['stale', 'throttled']) {
      expect(await alpha.call('editor.edit', { instance: 'n1', version: 0, changes: [[0, 'x'], 999] })).toMatchObject({ ok: false, refusal: { code } })
    }
  })

  it('never throttles the edit that answers the human\'s key', async () => {
    let now = 0
    const made = note('n1', 'a.md', 'abc')
    const { apply } = made.instance
    made.instance.apply = (...edit) => {
      now += EDIT_MS_PER_SECOND
      apply(...edit)
    }
    const { drawer } = started({ alpha: { read: ['a.md'], edit: ['a.md'], verbs: ['ui.command'] } }, [made], () => now)
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    await alpha.call('editor.bind', { bindings: [{ key: 'Mod-b', command: 'bold' }] })
    const edit = (selection?: { anchor: number, head: number }) => {
      const { version } = made.instance.versions
      return alpha.call('editor.edit', { instance: 'n1', version, changes: [[0, '*'], made.text().length], ...selection === undefined ? {} : { selection } })
    }
    expect(await edit()).toMatchObject({ ok: true })
    for (let i = 0; i < 3; i++) {
      drawer.key('n1', 'Mod-b')
      await settle()
      expect(await edit({ anchor: 1, head: 1 })).toMatchObject({ ok: true })
    }
    expect(await edit()).toMatchObject({ ok: false, refusal: { code: 'throttled' } })
  })

  // An editor whose plugin's edits take the whole of its second each
  async function costly() {
    let now = 0
    const made = note('n1', 'a.md', 'abc')
    const { apply } = made.instance
    made.instance.apply = (...edit) => {
      now += EDIT_MS_PER_SECOND
      apply(...edit)
    }
    const { drawer } = started({ alpha: { read: ['a.md'], edit: ['a.md'], verbs: ['ui.command'] } }, [made], () => now)
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    await alpha.call('editor.bind', { bindings: [{ key: 'Mod-b', command: 'bold' }] })
    const { versions } = made.instance
    // Each version is one character longer than the last
    const edit = (version = versions.version, selection?: { anchor: number, head: number }) =>
      alpha.call('editor.edit', { instance: 'n1', version, changes: [[0, '*'], 'abc'.length + version], ...selection === undefined ? {} : { selection } })
    // One made for an older text, inside the word nothing else touches
    const late = (version: number) => alpha.call('editor.edit', { instance: 'n1', version, changes: [version + 1, [0, '*'], 2] })
    const key = async () => {
      drawer.key('n1', 'Mod-b')
      await settle()
    }
    // A change of the human's or of someone else's, as the page tells it
    const change = (human: boolean) => {
      const changes = ChangeSet.of({ from: 0, insert: 'h' }, made.text().length)
      apply(changes, 'nobody')
      drawer.changed(made.instance, changes, human)
    }
    return { edit, late, key, change, versions, pass: (ms: number) => void (now += ms) }
  }
  const taken = { ok: true }
  const throttled = { ok: false, refusal: { code: 'throttled' } }

  it("never throttles an answer to the human's key that places no cursor, one for each key", async () => {
    const { edit, key } = await costly()
    expect(await edit()).toMatchObject(taken)
    for (let i = 0; i < 3; i++) {
      await key()
      expect(await edit()).toMatchObject(taken)
      expect(await edit()).toMatchObject(throttled)
    }
  })

  it("never throttles the first edit made for the text a change of the human's left, and no other", async () => {
    const { edit, late, change, versions, pass } = await costly()
    expect(await edit()).toMatchObject(taken)
    change(false)
    expect(await edit()).toMatchObject(throttled)
    change(true)
    // One made for an older text answers nothing
    expect(await late(versions.version - 1)).toMatchObject(throttled)
    const left = versions.version
    expect(await edit()).toMatchObject(taken)
    expect(await edit()).toMatchObject(throttled)
    expect(await late(left)).toMatchObject(throttled)
    // Nor does one that comes long after, here in a second that another edit spent
    change(true)
    const { version } = versions
    pass(1001)
    expect(await late(version - 1)).toMatchObject(taken)
    expect(await late(version)).toMatchObject(throttled)
  })

  it('charges an answer for its time, so the edits after it wait', async () => {
    const { edit, key } = await costly()
    await key()
    expect(await edit(0, { anchor: 1, head: 1 })).toMatchObject(taken)
    expect(await edit()).toMatchObject(throttled)
  })

  it('takes an edit it throttled a second later, whenever in the second it came', async () => {
    for (const passed of [0, 450, 899]) {
      const { edit, late, pass } = await costly()
      expect(await edit()).toMatchObject(taken)
      pass(passed)
      expect(await edit()).toMatchObject(throttled)
      pass(1000)
      expect(await late(0)).toMatchObject(taken)
    }
  })

  it('refuses an edit made against another length as stale', async () => {
    const { drawer } = started({ alpha: { read: ['a.md'], edit: ['a.md'] } })
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    expect(await alpha.call('editor.edit', { instance: 'n1', version: 0, changes: [[0, 'a', 'b'], 999] }))
      .toMatchObject({ ok: false, refusal: { code: 'stale' } })
  })

  it('answers failed when the editor throws applying an edit, and goes on serving', async () => {
    const made = note('n1', 'a.md', 'abc')
    made.instance.apply = () => {
      throw new Error('broken')
    }
    const { drawer } = started({ alpha: { read: ['a.md'], edit: ['a.md'] } }, [made])
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    expect(await alpha.call('editor.edit', { instance: 'n1', version: 0, changes: [3, [0, '!']] }))
      .toMatchObject({ ok: false, refusal: { code: 'failed' } })
    expect(await alpha.call('editor.read', { instance: 'n1' })).toMatchObject({ ok: true })
  })

  it('answers invalid for a call it can read the id of and nothing for text that is no JSON, never throwing', async () => {
    const { drawer } = started({ alpha: reader })
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    const marks = Array.from({ length: 5001 }, () => ({ kind: 'hide', from: 0, to: 1 }))
    expect(await alpha.call('editor.decorate', { instance: 'n1', version: 0, set: 's', marks })).toMatchObject({ ok: false, refusal: { code: 'invalid' } })
    alpha.port.onmessage?.({ data: '{' })
    alpha.port.onmessage?.({ data: { not: 'text' } })
    alpha.port.onmessage?.({ data: JSON.stringify({ v: 1, kind: 'call', id: 'x', verb: 'editor.read' }) })
    await settle()
    expect(alpha.sent.filter(message => message.kind === 'reply')).toHaveLength(1)
  })

  it('calls the owner of a binding with its command, naming the note only when the plugin reads it', async () => {
    const notes = [note('n1', 'a.md', 'a'), note('n2', 'secret.md', 's')]
    const { drawer } = started({ alpha: { read: ['a.md'], verbs: ['ui.command'] }, beta: { verbs: ['ui.command'] } }, notes)
    const alpha = port()
    const beta = port()
    drawer.connect('alpha', 1, alpha.port)
    drawer.connect('beta', 1, beta.port)
    expect(await alpha.call('editor.bind', { bindings: [{ key: 'Mod-k', command: 'kill' }] })).toMatchObject({ ok: true })
    expect(drawer.key('n1', 'Mod-k')).toBe(true)
    expect(drawer.key('n2', 'Mod-k')).toBe(true)
    expect(drawer.key('n1', 'Mod-j')).toBe(false)
    await settle()
    const commands = alpha.events().filter(event => event.topic === 'editor.command')
    expect(commands).toEqual([
      { v: 1, kind: 'event', topic: 'editor.command', command: 'kill', instance: 'n1', version: 0, selection: [{ anchor: 1, head: 2 }] },
      { v: 1, kind: 'event', topic: 'editor.command', command: 'kill', instance: null },
    ])
    expect(beta.events()).toEqual([])
    expect(CORE_KEYS).toEqual(['Mod-/', 'Mod-s', 'Mod-q', 'Mod-\\'])
  })

  // Quick open is a plugin's, so its key is too
  it('takes a binding on Mod-p and fires it', async () => {
    const { drawer } = started({ alpha: { verbs: ['ui.command'] } })
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    expect(await alpha.call('editor.bind', { bindings: [{ key: 'Mod-p', command: 'open' }] })).toMatchObject({ ok: true })
    expect(drawer.key(null, 'Mod-p')).toBe(true)
  })

  it.each(['k', '4', 'Shift-k', 'Enter'])('refuses a binding on %s, a key with no modifier, so typing in a note never reaches one', async key => {
    const { drawer } = started({ alpha: { verbs: ['ui.command'] } })
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    expect(await alpha.call('editor.bind', { bindings: [{ key, command: 'grab' }] })).toMatchObject({ ok: false, refusal: { code: 'invalid' } })
  })

  it.each(['Mod-/', 'Mod-Shift-/', 'Ctrl-/', 'Mod-s', 'Mod-q', 'Mod-\\', 'Ctrl-\\', 'Mod-c', 'Mod-x', 'Mod-v', 'Mod-z', 'Mod-y', 'Mod-Shift-z', 'Mod-a', 'Mod-1',
    'Mod-w', 'Ctrl-w', 'Ctrl-Tab', 'Ctrl-Shift-Tab', 'Mod-Shift-t'])(
    'refuses a binding on %s, a core key, one the editor or the tabs keep or one kept for hetu, and never fires one',
    async key => {
      const { drawer } = started({ alpha: { verbs: ['ui.command'] } })
      const alpha = port()
      drawer.connect('alpha', 1, alpha.port)
      expect(await alpha.call('editor.bind', { bindings: [{ key: 'Mod-k', command: 'ok' }, { key, command: 'grab' }] }))
        .toMatchObject({ ok: false, refusal: { code: 'invalid' } })
      expect(drawer.key('n1', key)).toBe(false)
      expect(RESERVED_KEYS).toContain(key.replace('Ctrl', 'Mod'))
    },
  )

  it.each(['Mod-\\', 'Cmd-\\', 'Mod-w', 'Cmd-w', 'Ctrl-Tab', 'Ctrl-Shift-Tab', 'Mod-Shift-t'])('refuses a binding on %s on macOS too, where Ctrl is its own key', async key => {
    const { drawer } = started({ alpha: { verbs: ['ui.command'] } }, [], undefined, undefined, true)
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    expect(await alpha.call('editor.bind', { bindings: [{ key, command: 'grab' }] })).toMatchObject({ ok: false, refusal: { code: 'invalid' } })
  })

  it('takes back marks from a plugin that keeps ui.decoration but loses read of the note', async () => {
    const made = note('n1', 'a.md', 'hello')
    const reach: Record<string, Reach> = { alpha: { read: ['a.md'], verbs: ['ui.decoration'] } }
    const { drawer, core } = started(reach, [made])
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    await alpha.call('editor.decorate', { instance: 'n1', version: 0, set: 's', marks: [{ kind: 'hide', from: 0, to: 1 }] })
    reach.alpha = { read: [], verbs: ['ui.decoration'] }
    core.event('core.security')
    await settle()
    await settle()
    expect(made.marks.has('alpha')).toBe(false)
  })

  it('asks the core again after core.status as after core.security', async () => {
    const reach: Record<string, Reach> = { alpha: { read: ['a.md'] } }
    const { drawer, core } = started(reach)
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    expect(await alpha.call('editor.read', { instance: 'n1' })).toMatchObject({ ok: true })
    reach.alpha = { read: [] }
    core.event('core.status')
    expect(await alpha.call('editor.read', { instance: 'n1' })).toMatchObject({ ok: false, refusal: { code: 'not-granted' } })
  })

  it('sends keys only to a plugin that turned its key stream on', async () => {
    const { drawer } = started({ alpha: { read: ['a.md'], verbs: ['ui.keystream'] } })
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    drawer.key('n1', 'a')
    await settle()
    expect(alpha.events().filter(event => event.topic === 'editor.key')).toEqual([])
  })

  it('sends nothing to a plugin once it ended', async () => {
    const made = note('n1', 'a.md', 'abc')
    const { drawer } = started({ alpha: reader }, [made])
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    await settle()
    const before = alpha.sent.length
    drawer.end('alpha', 1)
    drawer.changed(made.instance, made.type(0, 'x'))
    drawer.opened(made.instance)
    await settle()
    expect(alpha.sent.length).toBe(before)
  })

  it(`holds a plugin to ${MAX_MARK_SETS} sets and ${MAX_MARKS} marks on one note, across its sets, and counts each plugin apart`, async () => {
    const { drawer } = started({ alpha: reader, beta: reader })
    const alpha = port()
    const beta = port()
    drawer.connect('alpha', 1, alpha.port)
    drawer.connect('beta', 1, beta.port)
    const one = [{ kind: 'hide', from: 0, to: 1 }]
    for (let i = 0; i < MAX_MARK_SETS; i++) {
      expect(await alpha.call('editor.decorate', { instance: 'n1', version: 0, set: `s${i}`, marks: one })).toMatchObject({ ok: true })
    }
    expect(await alpha.call('editor.decorate', { instance: 'n1', version: 0, set: 'more', marks: one })).toMatchObject({ ok: false, refusal: { code: 'invalid' } })
    const many = Array.from({ length: MAX_MARKS - MAX_MARK_SETS + 2 }, () => ({ kind: 'hide', from: 0, to: 1 }))
    expect(await alpha.call('editor.decorate', { instance: 'n1', version: 0, set: 's0', marks: many })).toMatchObject({ ok: false, refusal: { code: 'invalid' } })
    expect(await alpha.call('editor.decorate', { instance: 'n1', version: 0, set: 's0', marks: many.slice(2) })).toMatchObject({ ok: true })
    expect(await alpha.call('editor.decorate', { instance: 'n1', version: 0, set: 's1', marks: [] })).toMatchObject({ ok: true })
    expect(await alpha.call('editor.decorate', { instance: 'n1', version: 0, set: 'more', marks: one })).toMatchObject({ ok: true })
    expect(await beta.call('editor.decorate', { instance: 'n1', version: 0, set: 'b', marks: one })).toMatchObject({ ok: true })
  })

  it('counts no marks of a closed note, so an instance opened under its id starts with none', async () => {
    const { drawer } = started({ alpha: reader })
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    const mark = (set: string) => alpha.call('editor.decorate', { instance: 'n1', version: 0, set, marks: [{ kind: 'hide', from: 0, to: 1 }] })
    for (let i = 0; i < MAX_MARK_SETS; i++) expect(await mark(`s${i}`)).toMatchObject({ ok: true })
    expect(await mark('more')).toMatchObject({ ok: false })
    drawer.closed('n1')
    expect(await mark('more')).toMatchObject({ ok: true })
  })

  it(`throttles a plugin past ${MARKS_PER_SECOND} marks a second and lets it on in the next second`, async () => {
    const time = { now: 0 }
    const { drawer } = started({ alpha: reader }, undefined, () => time.now)
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    const full = Array.from({ length: MAX_MARKS }, () => ({ kind: 'hide', from: 0, to: 1 }))
    for (let i = 0; i < MARKS_PER_SECOND / MAX_MARKS; i++) {
      expect(await alpha.call('editor.decorate', { instance: 'n1', version: 0, set: 's', marks: full })).toMatchObject({ ok: true })
    }
    expect(await alpha.call('editor.decorate', { instance: 'n1', version: 0, set: 's', marks: [] })).toMatchObject({ ok: true })
    expect(await alpha.call('editor.decorate', { instance: 'n1', version: 0, set: 's', marks: full })).toMatchObject({ ok: false, refusal: { code: 'throttled' } })
    time.now = 1000
    expect(await alpha.call('editor.decorate', { instance: 'n1', version: 0, set: 's', marks: full })).toMatchObject({ ok: true })
  })

  it('throttles reads past their budget of text a second', async () => {
    const time = { now: 0 }
    const big = note('n1', 'a.md', 'x'.repeat(READ_CHARS_PER_SECOND / 4))
    const { drawer } = started({ alpha: reader }, [big], () => time.now)
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    for (let i = 0; i < 4; i++) expect(await alpha.call('editor.read', { instance: 'n1' })).toMatchObject({ ok: true })
    expect(await alpha.call('editor.read', { instance: 'n1' })).toMatchObject({ ok: false, refusal: { code: 'throttled' } })
    time.now = 1000
    expect(await alpha.call('editor.read', { instance: 'n1' })).toMatchObject({ ok: true })
  })

  it("matches a binding however the plugin spelled the key, as the page names keys", async () => {
    const { drawer } = started({ alpha: { verbs: ['ui.command'] } })
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    expect(await alpha.call('editor.bind', { bindings: [{ key: 'Shift-Ctrl-K', command: 'kill' }] })).toMatchObject({ ok: true })
    expect(drawer.key('n1', 'Mod-Shift-k')).toBe(true)
  })

  it('streams keys only for instances whose notes the plugin reads', async () => {
    const notes = [note('n1', 'a.md', 'a'), note('n2', 'secret.md', 's')]
    const { drawer } = started({ alpha: { read: ['a.md'], verbs: ['ui.keystream'] } }, notes)
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    await alpha.call('editor.keystream', { on: true })
    drawer.key('n1', 'a')
    drawer.key('n2', 'b')
    drawer.key(null, 'c')
    await settle()
    expect(alpha.events().filter(event => event.topic === 'editor.key')).toEqual([{ v: 1, kind: 'event', topic: 'editor.key', instance: 'n1', key: 'a' }])
  })

  it('keeps a key stream across core.security while the plugin still holds ui.keystream and ends it once it does not', async () => {
    const reach: Record<string, Reach> = { alpha: { read: ['a.md'], verbs: ['ui.keystream'] } }
    const { drawer, core } = started(reach)
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    await alpha.call('editor.keystream', { on: true })
    const heard = () => alpha.events().filter(event => event.topic === 'editor.key').map(event => event.key)
    core.event('core.security')
    await settle()
    await settle()
    drawer.key('n1', 'a')
    await settle()
    expect(heard()).toEqual(['a'])
    reach.alpha = { read: ['a.md'], verbs: [] }
    core.event('core.security')
    await settle()
    await settle()
    // Given back, the grant restarts nothing: the plugin asks for the stream again
    reach.alpha = { read: ['a.md'], verbs: ['ui.keystream'] }
    core.event('core.security')
    await settle()
    await settle()
    drawer.key('n1', 'b')
    await settle()
    expect(heard()).toEqual(['a'])
  })

  // EP-19.69: one kept for each path a plugin names grew without end
  it('keeps the answer for an open note alone, never one for a path a plugin only named', async () => {
    const { drawer, core } = started({ alpha: { read: ['a.md'], verbs: ['ui.view'] } })
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    await settle()
    const asked = (path: string) => core.calls('gate.reach').filter(call => (call.args as { path?: string }).path === path).length
    expect(asked('a.md')).toBe(1)
    for (let n = 0; n < 2; n++) expect(await alpha.call('editor.open', { path: 'far.md' })).toMatchObject({ ok: false, refusal: { code: 'not-granted' } })
    expect(asked('far.md')).toBe(2)
    expect(await alpha.call('editor.read', { instance: 'n1' })).toMatchObject({ ok: true })
    expect(await alpha.call('editor.open', { path: 'a.md' })).toBeDefined()
    expect(asked('a.md')).toBe(1)
    // The plugin's own reach, asked for by each of its calls
    expect(core.calls('gate.reach').filter(call => (call.args as { path?: string }).path === undefined)).toHaveLength(1)
  })

  it('asks the core again after core.security and drops what a narrowed plugin no longer reaches', async () => {
    const made = note('n1', 'a.md', 'hello')
    const reach: Record<string, Reach> = { alpha: { read: ['a.md'], verbs: ['ui.decoration', 'ui.command'] } }
    const { drawer, core } = started(reach, [made])
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    await alpha.call('editor.decorate', { instance: 'n1', version: 0, set: 's', marks: [{ kind: 'hide', from: 0, to: 1 }] })
    await alpha.call('editor.bind', { bindings: [{ key: 'Mod-k', command: 'kill' }] })
    const asked = core.calls('gate.reach').length
    reach.alpha = { read: [], verbs: [] }
    core.event('core.security')
    await settle()
    await settle()
    expect(core.calls('gate.reach').length).toBeGreaterThan(asked)
    expect(made.marks.has('alpha')).toBe(false)
    expect(drawer.key('n1', 'Mod-k')).toBe(false)
    expect(await alpha.call('editor.read', { instance: 'n1' })).toMatchObject({ ok: false, refusal: { code: 'not-granted' } })
  })

  it('asks the core again when core.security reached the window only folded into events.dropped', async () => {
    const reach: Record<string, Reach> = { alpha: { read: ['a.md'] } }
    const { drawer, core } = started(reach)
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    expect(await alpha.call('editor.read', { instance: 'n1' })).toMatchObject({ ok: true })
    reach.alpha = { read: [] }
    core.hears({ v: 1, kind: 'event', topic: 'events.dropped', topics: ['luoshu.changed', 'core.security'] })
    expect(await alpha.call('editor.read', { instance: 'n1' })).toMatchObject({ ok: false, refusal: { code: 'not-granted' } })
  })

  it("drops a plugin's marks, bindings and port when it ends", async () => {
    const made = note('n1', 'a.md', 'hello')
    const { drawer } = started({ alpha: { read: ['a.md'], verbs: ['ui.decoration', 'ui.command'] } }, [made])
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    await alpha.call('editor.decorate', { instance: 'n1', version: 0, set: 's', marks: [{ kind: 'hide', from: 0, to: 1 }] })
    await alpha.call('editor.bind', { bindings: [{ key: 'Mod-k', command: 'kill' }] })
    drawer.end('alpha', 1)
    expect(made.marks.has('alpha')).toBe(false)
    expect(drawer.key('n1', 'Mod-k')).toBe(false)
    expect(alpha.port.closed).toBe(true)
  })

  it('ignores an end for an incarnation it no longer holds', async () => {
    const { drawer } = started({ alpha: reader })
    const alpha = port()
    drawer.connect('alpha', 2, alpha.port)
    drawer.end('alpha', 1)
    expect(alpha.port.closed).toBe(false)
  })
})

// Every plugin told a note opened hears it closed exactly once, when the note closes or the plugin stops reading it. A
// closed names the instance its opened named and nothing else
describe('editor.closed', () => {
  const opened = { v: 1, kind: 'event', topic: 'editor.opened', instance: 'n1' }
  const closed = { v: 1, kind: 'event', topic: 'editor.closed', instance: 'n1' }
  const settled = async () => {
    for (let i = 0; i < 4; i++) await settle()
  }
  // The note closes in the editor, as the page tells the drawer
  const close = ({ drawer, notes }: ReturnType<typeof started>) => {
    const [gone] = notes.splice(0, 1)
    drawer.closed(gone.instance.id)
  }
  const connected = async (made: ReturnType<typeof started>, plugin = 'alpha') => {
    const at = port()
    made.drawer.connect(plugin, 1, at.port)
    await settled()
    return at
  }

  it('goes to every plugin told the note opened when it closes, marks or none, and to no plugin never told', async () => {
    const made = started({ alpha: { read: ['a.md'] }, marker: reader, other: { read: ['b.md'], verbs: ['ui.decoration'] } })
    const [alpha, marker, other] = [await connected(made), await connected(made, 'marker'), await connected(made, 'other')]
    expect(await marker.call('editor.decorate', { instance: 'n1', version: 0, set: 's', marks: [{ kind: 'hide', from: 0, to: 1 }] })).toMatchObject({ ok: true })
    close(made)
    await settled()
    expect(alpha.events()).toEqual([opened, closed])
    expect(marker.events()).toEqual([opened, closed])
    expect(other.events()).toEqual([])
  })

  it('goes to a plugin that read the note through ui.read once the human opened it', async () => {
    const made = started({ alpha: { uiRead: ['a.md'] } })
    const alpha = await connected(made)
    await made.drawer.humanOpened(made.notes[0].instance, 'explorer')
    await settled()
    close(made)
    await settled()
    expect(alpha.events()).toEqual([opened, closed])
  })

  it('goes to a plugin whose read is taken back, at the check, with nothing more of the note after', async () => {
    const reach: Record<string, Reach> = { alpha: { read: ['a.md'] }, beta: { read: ['a.md'] } }
    const made = started(reach)
    const [alpha, beta] = [await connected(made), await connected(made, 'beta')]
    reach.alpha = { read: [] }
    made.core.event('core.security')
    await settled()
    expect(alpha.events()).toEqual([opened, closed])
    expect(beta.events()).toEqual([opened])
    made.drawer.changed(made.notes[0].instance, made.notes[0].type(0, 'x'))
    made.core.event('core.security')
    await settled()
    close(made)
    await settled()
    expect(alpha.events()).toEqual([opened, closed])
    expect(beta.events().map(event => event.topic)).toEqual(['editor.opened', 'editor.changed', 'editor.closed'])
  })

  it('goes to a plugin once the note moved to a path it does not read, naming no path', async () => {
    const made = started({ alpha: { read: ['a.md'] } })
    const alpha = await connected(made)
    made.notes[0].instance.path = 'secret/a.md'
    made.drawer.changed(made.notes[0].instance, made.notes[0].type(0, 'x'))
    await settled()
    expect(alpha.events()).toEqual([opened, closed])
    close(made)
    await settled()
    expect(alpha.events()).toEqual([opened, closed])
  })

  it('goes to no plugin whose reach is answered after the note closed, nor does an opened or a change', async () => {
    const made = started({ alpha: { read: ['a.md'] }, beta: { read: ['a.md'] } })
    const beta = await connected(made, 'beta')
    const answer = made.core.answers['gate.reach']
    const held: (() => void)[] = []
    made.core.answers['gate.reach'] = (args, sent) => {
      const got = answer(args, sent)
      return new Promise(resolve => held.push(() => resolve(got)))
    }
    const alpha = await connected(made)
    made.drawer.forget()
    made.drawer.changed(made.notes[0].instance, made.notes[0].type(0, 'x'))
    await settled()
    expect(held.length).toBeGreaterThan(0)
    close(made)
    while (held.length > 0) {
      for (const each of held.splice(0)) each()
      await settled()
    }
    expect(alpha.events()).toEqual([])
    expect(beta.events()).toEqual([opened, closed])
  })

  it('goes once per opened, as the note closes and opens again and as a read goes and comes back', async () => {
    const reach: Record<string, Reach> = { alpha: { read: ['a.md'] } }
    const made = started(reach)
    const alpha = await connected(made)
    close(made)
    made.notes.push(note('n1', 'a.md', 'again'))
    made.drawer.opened(made.notes[0].instance)
    await settled()
    expect(alpha.events()).toEqual([opened, closed, opened])
    reach.alpha = { read: [] }
    made.core.event('core.security')
    await settled()
    reach.alpha = { read: ['a.md'] }
    made.core.event('core.security')
    await settled()
    expect(alpha.events()).toEqual([opened, closed, opened, closed, opened])
    close(made)
    made.drawer.closed('n1')
    await settled()
    expect(alpha.events()).toEqual([opened, closed, opened, closed, opened, closed])
  })

  it('goes to no plugin that marked the note and was never told it opened', async () => {
    const made = started({ alpha: reader })
    const answer = made.core.answers['gate.reach']
    let asked = 0
    made.core.answers['gate.reach'] = (args, sent) =>
      (args as { path?: string }).path !== undefined && asked++ === 0 ? { ok: false, refusal: { code: 'throttled' } } : answer(args, sent)
    const alpha = await connected(made)
    expect(await alpha.call('editor.decorate', { instance: 'n1', version: 0, set: 's', marks: [] })).toMatchObject({ ok: true })
    close(made)
    await settled()
    expect(alpha.events()).toEqual([])
  })
})

// A reach the core refused or failed to answer says nothing about what the plugin may do, so it is asked again
describe('a reach the core did not answer', () => {
  // The first gate.reach about a note answers throttled, the rest as the table does
  function throttledOnce(verbs = ['ui.decoration']) {
    const made = note('n1', 'a.md', 'hello')
    const wrapped = started({ alpha: { read: ['a.md'], verbs } }, [made])
    const answer = wrapped.core.answers['gate.reach']
    let throttled = 0
    wrapped.core.answers['gate.reach'] = (args, sent) => {
      if ((args as { path?: string }).path !== undefined && throttled++ === 0) return { ok: false, refusal: { code: 'throttled' } }
      return answer(args, sent)
    }
    return { ...wrapped, made }
  }

  it('asks the core again for the same plugin and note', async () => {
    const { core, drawer } = throttledOnce()
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    await settle()
    await settle()
    expect(alpha.events()).toEqual([])
    expect(await alpha.call('editor.read', { instance: 'n1' })).toMatchObject({ ok: true, result: { text: 'hello' } })
    expect(core.calls('gate.reach').filter(call => (call.args as { path?: string }).path === 'a.md')).toHaveLength(2)
  })

  it('tells editor.opened before the first event once the plugin reads the note', async () => {
    const { drawer, notes, made } = throttledOnce()
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    await settle()
    await settle()
    drawer.changed(notes[0].instance, made.type(5, '!'))
    await settle()
    await settle()
    expect(alpha.events().map(message => message.topic)).toEqual(['editor.opened', 'editor.changed'])
  })

  // EP-55.1: a key or command naming the note is an event about it, so editor.opened goes first as for any other
  it('tells editor.opened before a command naming the note to a plugin never told it opened', async () => {
    const { drawer } = throttledOnce(['ui.command'])
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    expect(await alpha.call('editor.bind', { bindings: [{ key: 'Mod-k', command: 'kill' }] })).toMatchObject({ ok: true })
    expect(alpha.events()).toEqual([])
    expect(drawer.key('n1', 'Mod-k')).toBe(true)
    await settle()
    await settle()
    expect(alpha.events()).toEqual([
      { v: 1, kind: 'event', topic: 'editor.opened', instance: 'n1' },
      { v: 1, kind: 'event', topic: 'editor.command', command: 'kill', instance: 'n1', version: 0, selection: [{ anchor: 1, head: 2 }] },
    ])
    drawer.key('n1', 'Mod-k')
    await settle()
    expect(alpha.events().map(message => message.topic)).toEqual(['editor.opened', 'editor.command', 'editor.command'])
    expect(alpha.events()[2]).toEqual({ v: 1, kind: 'event', topic: 'editor.command', command: 'kill', instance: 'n1', version: 0, selection: [{ anchor: 1, head: 2 }] })
  })

  it('tells editor.opened before a streamed key to a plugin never told the note opened', async () => {
    const { drawer } = throttledOnce(['ui.keystream'])
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    expect(await alpha.call('editor.keystream', { on: true })).toMatchObject({ ok: true })
    expect(alpha.events()).toEqual([])
    drawer.key('n1', 'a')
    await settle()
    await settle()
    expect(alpha.events()).toEqual([
      { v: 1, kind: 'event', topic: 'editor.opened', instance: 'n1' },
      { v: 1, kind: 'event', topic: 'editor.key', instance: 'n1', key: 'a' },
    ])
  })

  it('sends a command no note and no editor.opened for a note that closed while the core answered', async () => {
    const { drawer, notes } = throttledOnce(['ui.command'])
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    expect(await alpha.call('editor.bind', { bindings: [{ key: 'Mod-k', command: 'kill' }] })).toMatchObject({ ok: true })
    drawer.key('n1', 'Mod-k')
    notes.splice(0, 1)
    drawer.closed('n1')
    await settle()
    await settle()
    expect(alpha.events()).toEqual([{ v: 1, kind: 'event', topic: 'editor.command', command: 'kill', instance: null }])
  })

  it('tells editor.opened for no note that closed while its retried reach was pending', async () => {
    const { drawer, notes, made } = throttledOnce()
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    await settle()
    await settle()
    drawer.changed(notes[0].instance, made.type(5, '!'))
    notes.splice(0, 1)
    drawer.closed('n1')
    await settle()
    await settle()
    expect(alpha.events()).toEqual([])
  })

  it('still tells editor.closed to a plugin told opened late that marked the note', async () => {
    const { drawer, notes, made } = throttledOnce()
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    await settle()
    await settle()
    drawer.changed(notes[0].instance, made.type(5, '!'))
    await settle()
    await settle()
    expect(await alpha.call('editor.decorate', { instance: 'n1', version: made.instance.versions.version, set: 's', marks: [{ kind: 'hide', from: 0, to: 1 }] })).toMatchObject({ ok: true })
    notes.splice(0, 1)
    drawer.closed('n1')
    expect(alpha.events().map(message => message.topic)).toEqual(['editor.opened', 'editor.changed', 'editor.closed'])
  })

  it('tells a plugin that reads nothing of the note nothing, however often it asks', async () => {
    const made = note('n1', 'a.md', 'hello')
    const { core, drawer } = started({ alpha: { read: [], verbs: ['ui.decoration'] } }, [made])
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    await settle()
    drawer.changed(made.instance, made.type(5, '!'))
    await settle()
    drawer.changed(made.instance, made.type(6, '?'))
    await settle()
    expect(alpha.events()).toEqual([])
    expect(core.calls('gate.reach').filter(call => (call.args as { plugin: string, path?: string }).plugin === 'alpha' && (call.args as { path?: string }).path === 'a.md')).toHaveLength(1)
  })

  it('tells editor.opened then the range to a plugin that reads the note and hears only a viewport', async () => {
    const { drawer, notes } = throttledOnce()
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    await settle()
    await settle()
    expect(await alpha.call('editor.viewports', { on: true })).toMatchObject({ ok: true })
    drawer.viewport(notes[0].instance, 0, 5)
    await settle()
    await settle()
    expect(alpha.events().map(message => message.topic)).toEqual(['editor.opened', 'editor.viewport'])
  })

  it('tells no editor.opened for a viewport of a note that closed while its retried reach was pending', async () => {
    const { drawer, notes } = throttledOnce()
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    await settle()
    await settle()
    expect(await alpha.call('editor.viewports', { on: true })).toMatchObject({ ok: true })
    drawer.viewport(notes[0].instance, 0, 5)
    notes.splice(0, 1)
    drawer.closed('n1')
    await settle()
    await settle()
    expect(alpha.events()).toEqual([])
  })

  // The next gate.reach about a note answers throttled once the flag is set
  function throttledWhile() {
    const made = note('n1', 'a.md', 'hello')
    const wrapped = started({ alpha: { read: ['a.md'], verbs: ['ui.decoration'] } }, [made])
    const answer = wrapped.core.answers['gate.reach']
    const flag = { up: false, once: false }
    wrapped.core.answers['gate.reach'] = (args, sent) => {
      if ((flag.up || flag.once) && (args as { path?: string }).path !== undefined) {
        flag.once = false
        return { ok: false, refusal: { code: 'throttled' } }
      }
      return answer(args, sent)
    }
    return { ...wrapped, made, flag }
  }

  it('keeps the marks and the told state of a plugin whose recheck reach was throttled', async () => {
    const { drawer, notes, made, flag } = throttledWhile()
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    await settle()
    expect(await alpha.call('editor.decorate', { instance: 'n1', version: made.instance.versions.version, set: 's', marks: [{ kind: 'hide', from: 0, to: 1 }] })).toMatchObject({ ok: true })
    flag.up = true
    drawer.forget()
    await settle()
    await settle()
    flag.up = false
    expect(made.marks.get('alpha')?.get('s')).toHaveLength(1)
    drawer.changed(notes[0].instance, made.type(5, '!'))
    await settle()
    await settle()
    notes.splice(0, 1)
    drawer.closed('n1')
    expect(alpha.events().map(message => message.topic)).toEqual(['editor.opened', 'editor.changed', 'editor.closed'])
  })

  it('tells no second editor.opened when an event finds its reach unanswered', async () => {
    const { drawer, notes, made, flag } = throttledWhile()
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    await settle()
    // A forget empties the reaches, so the event's ask is the first the core answers throttled
    flag.once = true
    drawer.forget()
    drawer.changed(notes[0].instance, made.type(5, '!'))
    await settle()
    await settle()
    drawer.changed(notes[0].instance, made.type(6, '?'))
    await settle()
    await settle()
    expect(alpha.events().map(message => message.topic)).toEqual(['editor.opened', 'editor.changed'])
  })

  it('sends nothing for a grant revoked while the core answered', async () => {
    const reach: Record<string, Reach> = { alpha: { read: ['a.md'], verbs: ['ui.decoration'] } }
    const made = note('n1', 'a.md', 'hello')
    const { core, drawer } = started(reach, [made])
    const answer = core.answers['gate.reach']
    let release = () => {}
    let held = false
    core.answers['gate.reach'] = (args, sent) => {
      const given = answer(args, sent)
      if ((args as { path?: string }).path === undefined || held) return given
      held = true
      return new Promise(resolve => {
        release = () => resolve(given)
      })
    }
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    await settle()
    reach.alpha.read = []
    drawer.forget()
    await settle()
    release()
    await settle()
    await settle()
    expect(alpha.events()).toEqual([])
  })

  // The first gate.reach about the note is held until released, its answer the one the table gave when it was asked
  function heldOnce(verbs: string[]) {
    const reach: Record<string, Reach> = { alpha: { read: ['a.md'], verbs } }
    const wrapped = started(reach, [note('n1', 'a.md', 'hello')])
    const answer = wrapped.core.answers['gate.reach']
    let release = () => {}
    let held = false
    wrapped.core.answers['gate.reach'] = (args, sent) => {
      const given = answer(args, sent)
      if ((args as { path?: string }).path === undefined || held) return given
      held = true
      return new Promise(resolve => {
        release = () => resolve(given)
      })
    }
    return { ...wrapped, reach, release: () => release() }
  }

  // EP-55.1: an answer older than the latest core.security says nothing about the note, so the key asks again
  it('sends a command no note for a grant revoked while the core answered', async () => {
    const { drawer, reach, release } = heldOnce(['ui.command'])
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    expect(await alpha.call('editor.bind', { bindings: [{ key: 'Mod-k', command: 'kill' }] })).toMatchObject({ ok: true })
    expect(drawer.key('n1', 'Mod-k')).toBe(true)
    reach.alpha.read = []
    drawer.forget()
    await settle()
    release()
    await settle()
    await settle()
    expect(alpha.events()).toEqual([{ v: 1, kind: 'event', topic: 'editor.command', command: 'kill', instance: null }])
  })

  it('sends no streamed key for a grant revoked while the core answered', async () => {
    const { drawer, reach, release } = heldOnce(['ui.keystream'])
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    expect(await alpha.call('editor.keystream', { on: true })).toMatchObject({ ok: true })
    drawer.key('n1', 'a')
    reach.alpha.read = []
    drawer.forget()
    await settle()
    release()
    await settle()
    await settle()
    expect(alpha.events()).toEqual([])
  })

  it('sends the command once with the note when core.security came but the grant stands', async () => {
    const { drawer, release } = heldOnce(['ui.command'])
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    expect(await alpha.call('editor.bind', { bindings: [{ key: 'Mod-k', command: 'kill' }] })).toMatchObject({ ok: true })
    drawer.key('n1', 'Mod-k')
    drawer.forget()
    await settle()
    release()
    await settle()
    await settle()
    expect(alpha.events()).toEqual([
      { v: 1, kind: 'event', topic: 'editor.opened', instance: 'n1' },
      { v: 1, kind: 'event', topic: 'editor.command', command: 'kill', instance: 'n1', version: 0, selection: [{ anchor: 1, head: 2 }] },
    ])
  })

  it('asks again when the core answered with the wrong shape, as for an answer it failed to give', async () => {
    const made = note('n1', 'a.md', 'hello')
    const { core, drawer, notes } = started({ alpha: { read: ['a.md'], verbs: ['ui.decoration'] } }, [made])
    const answer = core.answers['gate.reach']
    let shaped = 0
    core.answers['gate.reach'] = (args, sent) => {
      if ((args as { path?: string }).path !== undefined && shaped++ === 0) return { ok: true, result: null }
      return answer(args, sent)
    }
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    await settle()
    await settle()
    drawer.changed(notes[0].instance, made.type(5, '!'))
    await settle()
    await settle()
    expect(alpha.events().map(message => message.topic)).toEqual(['editor.opened', 'editor.changed'])
  })
})

// EP-55.2: a busy refusal of the plugin's own reach is asked again with backoff, never kept as a revoke, and a bound
// key goes only while the reach at its send holds ui.command
describe("a plugin's own reach the core did not answer", () => {
  // gate.reach about the plugin with no path answers throttled while plugin is up, every gate.reach while all is up
  function throttledPlugin(verbs: string[]) {
    const reach: Record<string, Reach> = { alpha: { read: ['a.md'], verbs } }
    const made = note('n1', 'a.md', 'hello')
    const wrapped = started(reach, [made])
    const answer = wrapped.core.answers['gate.reach']
    const flag = { plugin: false, all: false }
    wrapped.core.answers['gate.reach'] = (args, sent) => {
      if (flag.all || (flag.plugin && (args as { path?: string }).path === undefined)) return { ok: false, refusal: { code: 'throttled' } }
      return answer(args, sent)
    }
    const asksAboutPlugin = () => wrapped.core.calls('gate.reach').filter(call => (call.args as { path?: string }).path === undefined).length
    return { ...wrapped, reach, made, flag, asksAboutPlugin }
  }

  async function bound(drawer: Drawer) {
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    await settle()
    expect(await alpha.call('editor.bind', { bindings: [{ key: 'Mod-k', command: 'kill' }] })).toMatchObject({ ok: true })
    return alpha
  }

  const commands = (alpha: ReturnType<typeof port>) => alpha.events().filter(event => event.topic === 'editor.command')

  it('keeps the bindings and the key stream when the recheck finds it throttled, then asks again', async () => {
    const { drawer, flag, timers, asksAboutPlugin } = throttledPlugin(['ui.command', 'ui.keystream'])
    const alpha = await bound(drawer)
    expect(await alpha.call('editor.keystream', { on: true })).toMatchObject({ ok: true })
    flag.plugin = true
    drawer.forget()
    await settle()
    await settle()
    flag.plugin = false
    expect(drawer.key('n1', 'Mod-k')).toBe(true)
    drawer.key('n1', 'a')
    await settle()
    await settle()
    expect(alpha.events().map(event => event.topic)).toEqual(['editor.opened', 'editor.command', 'editor.key'])
    expect(timers.due.map(each => each.ms)).toEqual([250])
    const asked = asksAboutPlugin()
    timers.run()
    await settle()
    await settle()
    expect(asksAboutPlugin()).toBe(asked + 1)
    expect(timers.due).toEqual([])
    expect(drawer.key('n1', 'Mod-k')).toBe(true)
  })

  it('asks again with a longer wait each time the core stays busy, up to a cap', async () => {
    const { drawer, flag, timers } = throttledPlugin(['ui.command'])
    await bound(drawer)
    flag.plugin = true
    drawer.forget()
    const waits: number[] = []
    for (let i = 0; i < 7; i++) {
      await settle()
      await settle()
      waits.push(...timers.due.map(each => each.ms))
      timers.run()
    }
    expect(waits).toEqual([250, 500, 1000, 2000, 4000, 4000, 4000])
  })

  it('takes the bindings back once the retry answers with ui.command revoked, and the key sends nothing', async () => {
    const { drawer, flag, reach, timers } = throttledPlugin(['ui.command'])
    const alpha = await bound(drawer)
    reach.alpha.verbs = []
    flag.plugin = true
    drawer.forget()
    await settle()
    await settle()
    flag.plugin = false
    // Kept while in doubt, but the reach at the send lacks ui.command
    expect(drawer.key('n1', 'Mod-k')).toBe(true)
    await settle()
    await settle()
    expect(commands(alpha)).toEqual([])
    timers.run()
    await settle()
    await settle()
    expect(drawer.key('n1', 'Mod-k')).toBe(false)
    expect(drawer.key(null, 'Mod-k')).toBe(false)
    await settle()
    await settle()
    expect(commands(alpha)).toEqual([])
  })

  it('sends no command for a key that came as ui.command was taken back, with a note and with none', async () => {
    const { drawer, reach } = throttledPlugin(['ui.command'])
    const alpha = await bound(drawer)
    reach.alpha.verbs = []
    drawer.forget()
    expect(drawer.key('n1', 'Mod-k')).toBe(true)
    expect(drawer.key(null, 'Mod-k')).toBe(true)
    await settle()
    await settle()
    expect(commands(alpha)).toEqual([])
  })

  it('sends no command while the reach at the send is unanswered, with a note and with none', async () => {
    const { drawer, flag } = throttledPlugin(['ui.command'])
    const alpha = await bound(drawer)
    flag.all = true
    drawer.forget()
    expect(drawer.key('n1', 'Mod-k')).toBe(true)
    expect(drawer.key(null, 'Mod-k')).toBe(true)
    await settle()
    await settle()
    expect(commands(alpha)).toEqual([])
  })

  it('sends the command with no note once the reach holds ui.command', async () => {
    const { drawer } = throttledPlugin(['ui.command'])
    const alpha = await bound(drawer)
    expect(drawer.key(null, 'Mod-k')).toBe(true)
    await settle()
    await settle()
    expect(commands(alpha)).toEqual([{ v: 1, kind: 'event', topic: 'editor.command', command: 'kill', instance: null }])
  })

  it('lets no edit place the cursor in answer to a command that did not go', async () => {
    const { drawer, flag, reach, made } = throttledPlugin(['ui.command', 'ui.edit'])
    reach.alpha.edit = ['a.md']
    const alpha = await bound(drawer)
    reach.alpha.verbs = ['ui.edit']
    flag.plugin = true
    drawer.forget()
    await settle()
    await settle()
    flag.plugin = false
    expect(drawer.key('n1', 'Mod-k')).toBe(true)
    await settle()
    await settle()
    expect(commands(alpha)).toEqual([])
    const changes = ChangeSet.of({ from: 1, insert: 'x' }, made.instance.text().length).toJSON()
    expect(await alpha.call('editor.edit', { instance: 'n1', version: 0, changes, selection: { anchor: 2, head: 2 } }))
      .toMatchObject({ ok: false, refusal: { code: 'not-granted' } })
    expect(await alpha.call('editor.edit', { instance: 'n1', version: 0, changes })).toMatchObject({ ok: true })
  })

  it('stops asking again once the plugin ended', async () => {
    const { drawer, flag, timers, asksAboutPlugin } = throttledPlugin(['ui.command'])
    await bound(drawer)
    flag.plugin = true
    drawer.forget()
    await settle()
    await settle()
    expect(timers.due).toHaveLength(1)
    drawer.end('alpha', 1)
    const asked = asksAboutPlugin()
    timers.run()
    await settle()
    expect(asksAboutPlugin()).toBe(asked)
    expect(timers.due).toEqual([])
  })

  it('leaves the asking again to the check a newer core.security started, one chain at a time', async () => {
    const { drawer, flag, timers, asksAboutPlugin } = throttledPlugin(['ui.command'])
    await bound(drawer)
    flag.plugin = true
    // Two at once: the older check's busy answer lands after the newer started, so only the newer waits to ask
    drawer.forget()
    drawer.forget()
    await settle()
    await settle()
    expect(timers.due).toHaveLength(1)
    // A newer one while a wait is due: the older wait asks nothing when it ends
    drawer.forget()
    await settle()
    await settle()
    expect(timers.due).toHaveLength(2)
    const asked = asksAboutPlugin()
    timers.run()
    await settle()
    await settle()
    expect(asksAboutPlugin()).toBe(asked + 1)
    expect(timers.due).toHaveLength(1)
  })

  // The edit's ask about the note and the key's send wait on the same answer, which says no ui.command
  it('lets no edit place the cursor in answer to a command still waiting on its reach that then does not go', async () => {
    const reach: Record<string, Reach> = { alpha: { read: ['a.md'], edit: ['a.md'], verbs: ['ui.command', 'ui.edit'] } }
    const made = note('n1', 'a.md', 'hello')
    const { core, drawer } = started(reach, [made])
    const answer = core.answers['gate.reach']
    let release = () => {}
    let held = false
    core.answers['gate.reach'] = (args, sent) => {
      if ((args as { path?: string }).path === undefined || held) return answer(args, sent)
      held = true
      return new Promise(resolve => {
        release = () => resolve(answer(args, sent))
      })
    }
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    expect(await alpha.call('editor.bind', { bindings: [{ key: 'Mod-k', command: 'kill' }] })).toMatchObject({ ok: true })
    expect(drawer.key('n1', 'Mod-k')).toBe(true)
    const changes = ChangeSet.of({ from: 1, insert: 'x' }, 5).toJSON()
    alpha.port.onmessage?.({ data: JSON.stringify({ v: 1, kind: 'call', id: 99, verb: 'editor.edit', args: { instance: 'n1', version: 0, changes, selection: { anchor: 2, head: 2 } } }) })
    await settle()
    reach.alpha.verbs = ['ui.edit']
    release()
    await settle()
    await settle()
    expect(alpha.events().filter(event => event.topic === 'editor.command')).toEqual([])
    expect(alpha.sent.find(message => message.kind === 'reply' && message.id === 99)).toMatchObject({ ok: false, refusal: { code: 'not-granted' } })
  })

  it('asks again when the first reach at connect was throttled, and holds nothing back meanwhile', async () => {
    const { drawer, flag, timers, asksAboutPlugin } = throttledPlugin(['ui.command'])
    flag.plugin = true
    const alpha = port()
    drawer.connect('alpha', 1, alpha.port)
    await settle()
    await settle()
    flag.plugin = false
    expect(timers.due.map(each => each.ms)).toEqual([250])
    const asked = asksAboutPlugin()
    timers.run()
    await settle()
    expect(asksAboutPlugin()).toBe(asked + 1)
    expect(timers.due).toEqual([])
  })
})

// EP-19.14 (C11): a plugin's edit to a note the human composes in with an input method waits for the composition to end,
// so no plugin's change lands inside a word the IME is still building
describe('an edit while the human composes', () => {
  const editor: Reach = { read: ['a.md', 'b.md'], edit: ['a.md', 'b.md'] }

  // A port whose calls are sent and not waited for, so a test sees which are answered and when
  const sending = () => {
    const made = port()
    let id = 0
    const send = (verb: string, args: unknown) => {
      const n = ++id
      made.port.onmessage?.({ data: JSON.stringify({ v: 1, kind: 'call', id: n, verb, args }) })
      return n
    }
    const answered = (n: number) => made.sent.find(message => message.kind === 'reply' && message.id === n)
    return { ...made, send, answered }
  }

  // The drawer's clock and timers, the test's own. at(ms) runs every timer due by then, late(ms) moves the clock past
  // them with none run, as on a page busy that long
  const timed = () => {
    let now = 0
    let timers: { at: number, run: () => void }[] = []
    const later: Later = (run, ms) => {
      const timer = { at: now + ms, run }
      timers.push(timer)
      return () => {
        timers = timers.filter(each => each !== timer)
      }
    }
    const at = (ms: number) => {
      for (const timer of timers.filter(each => each.at <= ms)) {
        if (!timers.includes(timer)) continue
        now = Math.max(now, timer.at)
        timers = timers.filter(each => each !== timer)
        timer.run()
      }
      now = ms
    }
    const late = (ms: number) => {
      now = ms
    }
    return { clock: () => now, later, at, late }
  }

  // The core's answers to gate.reach held until released, each given as the gate stood when asked
  const holding = (core: ReturnType<typeof started>['core']) => {
    const answer = core.answers['gate.reach']
    const held: (() => void)[] = []
    let on = true
    core.answers['gate.reach'] = (args, sent) => {
      const got = answer(args, sent)
      if (!on) return got
      return new Promise(resolve => held.push(() => resolve(got)))
    }
    return {
      stop: () => {
        on = false
      },
      release: () => {
        for (const each of held.splice(0)) each()
      },
    }
  }

  const edit = { instance: 'n1', version: 0, changes: [11, [0, '!']] }

  it('holds the edit until the composition ends, then applies it rebased over the composed text', async () => {
    const made = note('n1', 'a.md', 'hello world')
    made.compose(true)
    const { drawer, edited } = started({ alpha: editor }, [made])
    const alpha = sending()
    drawer.connect('alpha', 1, alpha.port)
    const n = alpha.send('editor.edit', edit)
    await settle()
    await settle()
    expect(alpha.answered(n)).toBeUndefined()
    expect(made.text()).toBe('hello world')
    // The IME builds the word and commits it
    made.type(0, 'ni')
    made.type(0, '你好')
    made.compose(false)
    drawer.releaseHeld('n1')
    await settle()
    expect(alpha.answered(n)).toMatchObject({ ok: true, result: { version: 3 } })
    expect(made.text()).toBe('你好nihello world!')
    expect(edited).toEqual([{ instance: 'n1', plugin: 'alpha' }])
  })

  it('refuses a held edit touching the composed text as stale, applying nothing', async () => {
    const made = note('n1', 'a.md', 'hello world')
    made.compose(true)
    const { drawer } = started({ alpha: editor }, [made])
    const alpha = sending()
    drawer.connect('alpha', 1, alpha.port)
    // "o w" to "O W", across where the human composes
    const n = alpha.send('editor.edit', { instance: 'n1', version: 0, changes: [4, [3, 'O W'], 4] })
    await settle()
    await settle()
    made.type(5, '你')
    made.compose(false)
    drawer.releaseHeld('n1')
    await settle()
    expect(alpha.answered(n)).toMatchObject({ ok: false, refusal: { code: 'stale' } })
    expect(made.text()).toBe('hello你 world')
    expect(made.applied).toEqual([])
  })

  it(`refuses the plugin's edit past ${MAX_HELD_EDITS} held at once as throttled, holding another plugin's`, async () => {
    const made = note('n1', 'a.md', 'hello world')
    made.compose(true)
    const { drawer } = started({ alpha: editor, beta: editor }, [made])
    const alpha = sending()
    const beta = sending()
    drawer.connect('alpha', 1, alpha.port)
    drawer.connect('beta', 1, beta.port)
    const sent = Array.from({ length: MAX_HELD_EDITS }, () => alpha.send('editor.edit', edit))
    await settle()
    await settle()
    expect(sent.map(alpha.answered)).toEqual(sent.map(() => undefined))
    const past = alpha.send('editor.edit', edit)
    const other = beta.send('editor.edit', { ...edit, changes: [11, [0, '?']] })
    await settle()
    await settle()
    expect(alpha.answered(past)).toMatchObject({ ok: false, refusal: { code: 'throttled' } })
    expect(beta.answered(other)).toBeUndefined()
    expect(made.applied).toEqual([])
  })

  it(`refuses an edit held ${HELD_MS} ms as throttled on the drawer's clock, applying nothing`, async () => {
    const time = timed()
    const made = note('n1', 'a.md', 'hello world')
    made.compose(true)
    const { drawer } = started({ alpha: editor }, [made], time.clock, time.later)
    const alpha = sending()
    drawer.connect('alpha', 1, alpha.port)
    const n = alpha.send('editor.edit', edit)
    await settle()
    await settle()
    time.at(HELD_MS - 1)
    await settle()
    expect(alpha.answered(n)).toBeUndefined()
    time.at(HELD_MS)
    await settle()
    expect(alpha.answered(n)).toMatchObject({ ok: false, refusal: { code: 'throttled' } })
    // The composition ending later applies nothing
    made.compose(false)
    drawer.releaseHeld('n1')
    await settle()
    expect(made.applied).toEqual([])
    expect(made.text()).toBe('hello world')
  })

  it(`refuses an edit released once ${HELD_MS} ms passed on a page too busy to run its timer`, async () => {
    const time = timed()
    const made = note('n1', 'a.md', 'hello world')
    made.compose(true)
    const { drawer } = started({ alpha: editor }, [made], time.clock, time.later)
    const alpha = sending()
    drawer.connect('alpha', 1, alpha.port)
    const n = alpha.send('editor.edit', edit)
    await settle()
    await settle()
    time.late(HELD_MS)
    made.compose(false)
    drawer.releaseHeld('n1')
    await settle()
    expect(alpha.answered(n)).toMatchObject({ ok: false, refusal: { code: 'throttled' } })
    expect(made.applied).toEqual([])
  })

  it('applies an edit to another note at once', async () => {
    const first = note('n1', 'a.md', 'hello world')
    const second = note('n2', 'b.md', 'other')
    first.compose(true)
    const { drawer } = started({ alpha: editor }, [first, second])
    const alpha = sending()
    drawer.connect('alpha', 1, alpha.port)
    const n = alpha.send('editor.edit', { instance: 'n2', version: 0, changes: [5, [0, '!']] })
    await settle()
    await settle()
    expect(alpha.answered(n)).toMatchObject({ ok: true, result: { version: 1 } })
    expect(second.text()).toBe('other!')
    expect(first.applied).toEqual([])
  })

  it('applies held edits in the order they came, one after the composition ended behind them', async () => {
    const made = note('n1', 'a.md', 'hello world')
    made.compose(true)
    const { drawer } = started({ alpha: editor }, [made])
    const alpha = sending()
    drawer.connect('alpha', 1, alpha.port)
    // Each made for the version the one before it leaves, so any other order is stale
    const first = alpha.send('editor.edit', { instance: 'n1', version: 0, changes: [11, [0, '1']] })
    const second = alpha.send('editor.edit', { instance: 'n1', version: 1, changes: [12, [0, '2']] })
    await settle()
    await settle()
    // Ended, and the drawer not yet told: a third waits behind the two
    made.compose(false)
    const third = alpha.send('editor.edit', { instance: 'n1', version: 2, changes: [13, [0, '3']] })
    await settle()
    await settle()
    expect([first, second, third].map(alpha.answered)).toEqual([undefined, undefined, undefined])
    drawer.releaseHeld('n1')
    await settle()
    await settle()
    expect([first, second, third].map(alpha.answered)).toMatchObject([1, 2, 3].map(version => ({ ok: true, result: { version } })))
    expect(made.text()).toBe('hello world123')
  })

  it('refuses a held edit as not-found once the note closed', async () => {
    const notes = [note('n1', 'a.md', 'hello world')]
    notes[0]!.compose(true)
    const { drawer } = started({ alpha: editor }, notes)
    const alpha = sending()
    drawer.connect('alpha', 1, alpha.port)
    const gone = alpha.send('editor.edit', edit)
    await settle()
    await settle()
    const [closed] = notes.splice(0)
    drawer.releaseHeld('n1')
    await settle()
    await settle()
    expect(alpha.answered(gone)).toMatchObject({ ok: false, refusal: { code: 'not-found' } })
    expect(closed!.applied).toEqual([])
  })

  // Trust path: a held edit lands up to HELD_MS after it came, so it is judged again on what the gate gives at release
  it('refuses a held edit whose ui.edit was revoked during the hold, as not-granted', async () => {
    const made = note('n1', 'a.md', 'hello world')
    made.compose(true)
    const reach: Record<string, Reach> = { alpha: editor }
    const { drawer, core } = started(reach, [made])
    const alpha = sending()
    drawer.connect('alpha', 1, alpha.port)
    const n = alpha.send('editor.edit', edit)
    await settle()
    await settle()
    reach.alpha = { read: ['a.md'], edit: [] }
    core.event('core.security')
    made.compose(false)
    drawer.releaseHeld('n1')
    await settle()
    await settle()
    expect(alpha.answered(n)).toMatchObject({ ok: false, refusal: { code: 'not-granted' } })
    expect(made.applied).toEqual([])
  })

  it("applies a held edit through a core.status about another plugin, the plugin's reach unchanged", async () => {
    const made = note('n1', 'a.md', 'hello world')
    made.compose(true)
    const { drawer, core } = started({ alpha: editor, beta: editor }, [made])
    const alpha = sending()
    drawer.connect('alpha', 1, alpha.port)
    const n = alpha.send('editor.edit', edit)
    await settle()
    await settle()
    // beta crashed and restarted
    core.event('core.status')
    made.compose(false)
    drawer.releaseHeld('n1')
    await settle()
    await settle()
    expect(alpha.answered(n)).toMatchObject({ ok: true, result: { version: 1 } })
    expect(made.text()).toBe('hello world!')
  })

  it('refuses a held edit as not-granted when a core.security revoking it landed while its first reach was in flight', async () => {
    const made = note('n1', 'a.md', 'hello world')
    made.compose(true)
    const reach: Record<string, Reach> = { alpha: editor }
    const { drawer, core } = started(reach, [made])
    const alpha = sending()
    drawer.connect('alpha', 1, alpha.port)
    // The edit's reach is asked afresh and held at the gate
    drawer.forget()
    const gate = holding(core)
    const n = alpha.send('editor.edit', edit)
    await settle()
    // The gate answered as it stood when asked, granted, after the grant went
    reach.alpha = { read: ['a.md'], edit: [] }
    core.event('core.security')
    gate.stop()
    gate.release()
    await settle()
    await settle()
    expect(alpha.answered(n)).toBeUndefined()
    made.compose(false)
    drawer.releaseHeld('n1')
    await settle()
    await settle()
    expect(alpha.answered(n)).toMatchObject({ ok: false, refusal: { code: 'not-granted' } })
    expect(made.applied).toEqual([])
  })

  it('waits again when a new composition began while the gate judged the edit at release', async () => {
    const made = note('n1', 'a.md', 'hello world')
    made.compose(true)
    const { drawer, core } = started({ alpha: editor }, [made])
    const alpha = sending()
    drawer.connect('alpha', 1, alpha.port)
    const n = alpha.send('editor.edit', edit)
    await settle()
    await settle()
    // The judging at release waits on the gate, which is asked afresh
    drawer.forget()
    const gate = holding(core)
    made.compose(false)
    drawer.releaseHeld('n1')
    await settle()
    made.compose(true)
    gate.stop()
    gate.release()
    await settle()
    await settle()
    expect(alpha.answered(n)).toBeUndefined()
    expect(made.applied).toEqual([])
    made.compose(false)
    drawer.releaseHeld('n1')
    await settle()
    await settle()
    expect(alpha.answered(n)).toMatchObject({ ok: true, result: { version: 1 } })
  })
})
