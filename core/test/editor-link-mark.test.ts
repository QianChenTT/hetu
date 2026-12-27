import { EditorState, Text } from '@codemirror/state'
import { Tree } from '@lezer/common'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type LinkHit, linkAt, type Mark, mark, MARKS_PER_SECOND, MAX_MARKS } from '../api/editor.ts'
import { parseDrawerCall } from '../api/ui.ts'
import { MAX_NAME_LENGTH } from '../api/ids.ts'
import { OPEN_GRACE_MS } from '../api/ui-limits.ts'
import { Drawer, type Instance, type PortLike } from '../frontend/editor/bridge.ts'
import { linkClickAt, pluginMarks, setMarks } from '../frontend/editor/editor.ts'
import { CoreLink } from '../frontend/editor/link.ts'
import { markdownSupport } from '../frontend/editor/markdown.ts'
import { drawMarks } from '../frontend/editor/marks.ts'
import { Versions } from '../frontend/editor/versions.ts'
import { fakeCore, settle } from './editor-fakes.ts'
import { LONG_TEST_BODY } from './waits.ts'

// The link mark: text drawn as a link and a Ctrl+click, Cmd+click on macOS, on it told only to the plugin that placed
// it, the smallest link at the place winning and a tie telling no one

const link = (from: number, to: number, id: string): Mark => ({ kind: 'link', from, to, id })
const owned = (...owners: [string, Mark[]][]) => new Map(owners.map(([owner, marks]) => [owner, new Map([['s', marks]])]))

describe("a link mark's shape", () => {
  it('takes a range over text with an id and a group', () => {
    expect(mark.safeParse({ kind: 'link', from: 2, to: 5, id: 'fn1' }).success).toBe(true)
    expect(mark.safeParse({ kind: 'link', from: 2, to: 5, id: 'noteName', group: 'wiki0' }).success).toBe(true)
    expect(mark.safeParse({ kind: 'link', from: 0, to: 1, id: 'a'.repeat(MAX_NAME_LENGTH) }).success).toBe(true)
  })

  it('refuses an id that is no name or past the cap, an empty or backward range and anything a plugin adds', () => {
    for (const id of ['', '1st', 'a b', 'a-b', 'a.b', '<b>', 'a'.repeat(MAX_NAME_LENGTH + 1), 7]) {
      expect(mark.safeParse({ kind: 'link', from: 0, to: 3, id }).success, String(id)).toBe(false)
    }
    expect(mark.safeParse({ kind: 'link', from: 3, to: 3, id: 'a' }).success).toBe(false)
    expect(mark.safeParse({ kind: 'link', from: 4, to: 3, id: 'a' }).success).toBe(false)
    expect(mark.safeParse({ kind: 'link', from: -1, to: 3, id: 'a' }).success).toBe(false)
    expect(mark.safeParse({ kind: 'link', from: 0, to: 3 }).success).toBe(false)
    expect(mark.safeParse({ kind: 'link', from: 0, to: 3, id: 'a', class: 'x' }).success).toBe(false)
    expect(mark.safeParse({ kind: 'link', from: 0, to: 3, id: 'a', href: 'https://example.com' }).success).toBe(false)
  })

  it('comes in a decorate call the drawer reads', () => {
    const text = JSON.stringify({ v: 1, kind: 'call', id: 1, verb: 'editor.decorate', args: { instance: 'n1', version: 0, set: 's', marks: [link(0, 3, 'a')] } })
    expect(parseDrawerCall(text)).toMatchObject({ args: { marks: [{ kind: 'link', id: 'a' }] } })
    expect(parseDrawerCall(text.replace('"id":"a"', '"id":"a b"'))).toBe(null)
  })
})

describe('drawing a link mark', () => {
  const doc = Text.of(['see the note'])

  it("draws it with the drawer's own link class over text left as it is", () => {
    const { marks, hidden } = drawMarks([link(4, 7, 'a')], doc, Tree.empty)
    const drawn: unknown[] = []
    marks.between(0, doc.length, (from, to, value) => void drawn.push({ from, to, spec: value.spec }))
    expect(drawn).toEqual([{ from: 4, to: 7, spec: { class: 'cm-hetu-link' } }])
    expect(hidden.size).toBe(0)
  })

  it('leaves out a link reaching past the text, drawn and mapped', () => {
    expect(drawMarks([link(4, 99, 'a')], doc, Tree.empty).marks.size).toBe(0)
    expect(new Versions(doc.length).mapMarks([link(4, 99, 'a'), link(0, 3, 'b')], 0)).toEqual([link(0, 3, 'b')])
  })

  it('keeps a link on its text as the human types before it', () => {
    const state = EditorState.create({ doc: 'see the note', extensions: [pluginMarks] })
    const marked = state.update({ effects: setMarks.of({ owner: 'alpha', set: 's', marks: [link(4, 7, 'a')] }) }).state
    const typed = marked.update({ changes: { from: 0, insert: 'ab ' } }).state
    expect(linkAt(typed.field(pluginMarks).owned, 7)).toEqual({ owner: 'alpha', id: 'a' })
    expect(linkAt(typed.field(pluginMarks).owned, 6)).toBe(null)
  })
})

describe('the link a click lands on', () => {
  it('is a link holding the character clicked, its first character in and the one after its end out', () => {
    const marks = owned(['alpha', [link(4, 7, 'a'), { kind: 'mark', from: 0, to: 12, style: 'link' }]])
    expect(linkAt(marks, 4)).toEqual({ owner: 'alpha', id: 'a' })
    expect(linkAt(marks, 6)).toEqual({ owner: 'alpha', id: 'a' })
    expect(linkAt(marks, 7)).toBe(null)
    expect(linkAt(marks, 3)).toBe(null)
  })

  it('is the innermost of two links, whichever plugin placed each', () => {
    expect(linkAt(owned(['alpha', [link(0, 12, 'outer')]], ['beta', [link(4, 7, 'inner')]]), 5)).toEqual({ owner: 'beta', id: 'inner' })
    expect(linkAt(owned(['alpha', [link(4, 7, 'inner')]], ['beta', [link(0, 12, 'outer')]]), 5)).toEqual({ owner: 'alpha', id: 'inner' })
    expect(linkAt(owned(['alpha', [link(0, 12, 'outer')]], ['beta', [link(4, 7, 'inner')]]), 1)).toEqual({ owner: 'alpha', id: 'outer' })
  })

  it("is none on a tie between two plugins' links or two ids of one plugin, though one link sent twice is no tie", () => {
    expect(linkAt(owned(['alpha', [link(4, 7, 'a')]], ['beta', [link(5, 8, 'a')]]), 5)).toBe('tied')
    expect(linkAt(owned(['alpha', [link(4, 7, 'a'), link(4, 7, 'b')]]), 5)).toBe('tied')
    expect(linkAt(owned(['alpha', [link(4, 7, 'a'), link(4, 7, 'a')]]), 5)).toEqual({ owner: 'alpha', id: 'a' })
    expect(linkAt(owned(['alpha', [link(4, 7, 'a')]], ['beta', [link(5, 8, 'b'), link(5, 6, 'c')]]), 5)).toEqual({ owner: 'beta', id: 'c' })
  })
})

// unread are the paths it doesn't read though read says it reads the others
type Reach = { read: boolean, verbs: string[], unread?: string[] }

// A drawer whose core answers gate.reach from reach, which a test changes and then tells the window core.security
function started(reach: Record<string, Reach>) {
  const doc = Text.of(['see the note and more'])
  const sets = new Map<string, Mark[]>()
  const instance: Instance = {
    id: 'n1',
    path: 'a.md',
    versions: new Versions(doc.length),
    text: () => doc.toString(),
    selection: () => [{ anchor: 0, head: 0 }],
    composing: () => false,
    apply() {},
    setMarks: (owner, set, marks) => void sets.set(`${owner} ${set}`, marks),
    clearMarks: owner => {
      for (const key of [...sets.keys()]) if (key.startsWith(`${owner} `)) sets.delete(key)
    },
  }
  const core = fakeCore({
    'events.subscribe': () => ({ ok: true, result: { standing: [] } }),
    'gate.reach': args => {
      const { plugin, path } = args as { plugin: string, path?: string }
      const held = reach[plugin]
      return { ok: true, result: { read: (held?.read ?? false) && !held?.unread?.includes(path ?? ''), edit: false, uiRead: false, list: false, verbs: held?.verbs ?? [] } }
    },
  })
  const coreLink = new CoreLink(core.bridge)
  coreLink.start()
  let now = 0
  let open = [instance]
  // Each open the page was told: the path and where it goes once the note is read, which a test holds back with readings,
  // behind for one with no click of the human's
  const opens: { path: string, place: string }[] = []
  const readings: { hold: Promise<void> | null } = { hold: null }
  const drawer = new Drawer(coreLink, () => open, () => {}, {
    clock: () => now,
    ui: {
      settings: () => ({ theme: null, favorites: [], keyOwners: {} }),
      hooks: {
        drawn() {}, changed() {}, arranged() {}, showNote() {}, focusOpened() {}, post: () => 'unavailable',
        open: async (path, reads, clicked) => {
          await readings.hold
          if (await reads(path.replace('link/', 'private/'))) opens.push({ path, place: clicked?.place ?? 'behind' })
        },
      },
    },
  })
  drawer.start()
  const plugin = (name: string, incarnation = 1) => {
    const sent: Record<string, unknown>[] = []
    const port: PortLike = { onmessage: null, postMessage: message => void sent.push(JSON.parse(message as string)), close() {} }
    drawer.connect(name, incarnation, port)
    let id = 0
    const call = async (verb: string, args: unknown) => {
      const n = ++id
      port.onmessage?.({ data: JSON.stringify({ v: 1, kind: 'call', id: n, verb, args }) })
      for (let i = 0; i < 3; i++) await settle()
      return sent.find(message => message.kind === 'reply' && message.id === n)
    }
    // editor.open as the worker sends it: the code it was refused with, else null
    const openNote = async (path: string) => ((await call('editor.open', { path })) as { refusal?: { code: string } } | undefined)?.refusal?.code ?? null
    return { call, openNote, links: () => sent.filter(message => message.topic === 'editor.link') }
  }
  const click = async (hit: LinkHit | 'tied', human: 'focus' | 'stay' | null = 'focus') => {
    drawer.linkClicked('n1', hit, human)
    for (let i = 0; i < 3; i++) await settle()
  }
  const narrowed = async () => {
    core.event('core.security')
    for (let i = 0; i < 6; i++) await settle()
  }
  // The note closes in the editor, as the page tells the drawer
  const close = () => {
    open = []
    drawer.closed('n1')
  }
  return { drawer, sets, plugin, click, close, narrowed, opens, readings, wait: (ms: number) => void (now += ms) }
}

const marker: Reach = { read: true, verbs: ['ui.decoration'] }

describe('a Ctrl or Cmd click on a link mark', () => {
  it("tells the plugin that placed it the note, its version and the link's id, and no other plugin reading the note", async () => {
    const { plugin, click } = started({ alpha: marker, beta: marker })
    const [alpha, beta] = [plugin('alpha'), plugin('beta')]
    expect(await alpha.call('editor.decorate', { instance: 'n1', version: 0, set: 's', marks: [link(4, 7, 'theNote')] })).toMatchObject({ ok: true })
    await click({ owner: 'alpha', id: 'theNote' })
    expect(alpha.links()).toEqual([{ v: 1, kind: 'event', topic: 'editor.link', instance: 'n1', version: 0, id: 'theNote' }])
    expect(beta.links()).toEqual([])
  })

  it('tells no one on a tie and no one for a note that closed', async () => {
    const { plugin, click, close } = started({ alpha: marker, beta: marker })
    const [alpha, beta] = [plugin('alpha'), plugin('beta')]
    expect(await alpha.call('editor.decorate', { instance: 'n1', version: 0, set: 's', marks: [link(4, 7, 'a')] })).toMatchObject({ ok: true })
    expect(await beta.call('editor.decorate', { instance: 'n1', version: 0, set: 's', marks: [link(4, 7, 'b')] })).toMatchObject({ ok: true })
    await click('tied')
    expect([...alpha.links(), ...beta.links()]).toEqual([])
    close()
    await click({ owner: 'alpha', id: 'a' })
    expect(alpha.links()).toEqual([])
  })

  it('tells a plugin nothing once it lost read of the note or ui.decoration, checked at the send', async () => {
    const reach: Record<string, Reach> = { alpha: { ...marker }, beta: { ...marker } }
    const { plugin, click, narrowed } = started(reach)
    const [alpha, beta] = [plugin('alpha'), plugin('beta')]
    reach.alpha = { read: false, verbs: ['ui.decoration'] }
    reach.beta = { read: true, verbs: [] }
    await narrowed()
    await click({ owner: 'alpha', id: 'a' })
    await click({ owner: 'beta', id: 'b' })
    expect(alpha.links()).toEqual([])
    expect(beta.links()).toEqual([])
  })

  it('tells a plugin with no port or a port that ended nothing', async () => {
    const { plugin, click, drawer } = started({ alpha: marker })
    const alpha = plugin('alpha')
    drawer.end('alpha', 1)
    await click({ owner: 'alpha', id: 'a' })
    await click({ owner: 'ghost', id: 'a' })
    expect(alpha.links()).toEqual([])
  })

  it(`counts link marks toward the ${MAX_MARKS} marks a note holds and the ${MARKS_PER_SECOND} a second`, async () => {
    const { plugin, wait } = started({ alpha: marker })
    const alpha = plugin('alpha')
    const many = (n: number) => Array.from({ length: n }, (_, i) => link(0, 1 + (i % 20), `l${i}`))
    expect(await alpha.call('editor.decorate', { instance: 'n1', version: 0, set: 'a', marks: many(MAX_MARKS) })).toMatchObject({ ok: true })
    expect(await alpha.call('editor.decorate', { instance: 'n1', version: 0, set: 'b', marks: many(1) })).toMatchObject({ ok: false, refusal: { code: 'invalid' } })
    const spent = Math.floor(MARKS_PER_SECOND / MAX_MARKS) - 1
    for (let i = 0; i < spent; i++) await alpha.call('editor.decorate', { instance: 'n1', version: 0, set: 'a', marks: many(MAX_MARKS) })
    expect(await alpha.call('editor.decorate', { instance: 'n1', version: 0, set: 'a', marks: many(MAX_MARKS) })).toMatchObject({ ok: false, refusal: { code: 'throttled' } })
    wait(1000) // the fake clock moves a whole second, the rate's own window, so nothing waits in real time
    expect(await alpha.call('editor.decorate', { instance: 'n1', version: 0, set: 'a', marks: many(MAX_MARKS) })).toMatchObject({ ok: true })
  })

  it('needs ui.decoration and a read of the note to place a link, as every mark does', async () => {
    const { plugin, sets } = started({ alpha: { read: true, verbs: [] }, beta: { read: false, verbs: ['ui.decoration'] } })
    expect(await plugin('alpha').call('editor.decorate', { instance: 'n1', version: 0, set: 's', marks: [link(0, 3, 'a')] })).toMatchObject({ ok: false, refusal: { code: 'not-granted' } })
    expect(await plugin('beta').call('editor.decorate', { instance: 'n1', version: 0, set: 's', marks: [link(0, 3, 'a')] })).toMatchObject({ ok: false, refusal: { code: 'not-granted' } })
    expect(sets.size).toBe(0)
  })
})

const opener: Reach = { read: true, verbs: ['ui.decoration', 'ui.view'] }

describe("the open a click on a link mark gives its plugin", () => {
  it('is one editor.open by that plugin, in front with focus, the next in the background', async () => {
    const { plugin, click, opens } = started({ alpha: opener })
    const alpha = plugin('alpha')
    await click({ owner: 'alpha', id: 'a' })
    expect(await alpha.openNote('b.md')).toBe(null)
    expect(await alpha.openNote('c.md')).toBe(null)
    expect(opens).toEqual([{ path: 'b.md', place: 'focus' }, { path: 'c.md', place: 'behind' }])
  })

  // EP-19.82: opens with no click behind them wait for room, so no plugin's many use up what the window may send
  it('goes ahead of the hundreds another plugin asks for, which open a few at a time', async () => {
    const { plugin, click, opens } = started({ alpha: opener, beta: opener })
    const [alpha, beta] = [plugin('alpha'), plugin('beta')]
    const asked = Array.from({ length: 300 }, (_, n) => beta.openNote(`${n}.md`))
    await settle()
    await click({ owner: 'alpha', id: 'a' })
    void alpha.openNote('clicked.md')
    await vi.waitFor(() => expect(opens).toContainEqual({ path: 'clicked.md', place: 'focus' }), { interval: 5 })
    expect(opens.length).toBeLessThan(100)
    await Promise.all(asked)
  })

  it('leaves nothing of a plugin that ended: its opens that waited come to nothing and a new run of it waits behind none', async () => {
    const { plugin, opens } = started({ beta: opener })
    const beta = plugin('beta')
    for (let n = 0; n < 300; n++) void beta.openNote(`old-${n}.md`)
    await settle()
    const again = plugin('beta', 2)
    void again.openNote('new.md')
    await vi.waitFor(() => expect(opens.map(each => each.path)).toContain('new.md'), { interval: 5 })
    // Those that had their turn before it ended may still land, and at 50 a second more of the rest would have by now
    await new Promise(resolve => setTimeout(resolve, 400))
    expect(opens.length).toBeLessThanOrEqual(51)
  })

  it('opens nothing for a plugin that ended while what it reaches was still asked', async () => {
    const { plugin, drawer, opens } = started({ beta: opener })
    const beta = plugin('beta')
    await settle()
    // More than the first burst, so the last wait at the ask of their path and not yet for a turn
    for (let n = 0; n < 420; n++) void beta.openNote(`${n}.md`)
    await settle()
    drawer.end('beta', 1)
    const { length } = opens
    // Nothing opens, so no event ends this: in a second those that waited would have had their turn, the last at 0.4 s
    await new Promise(resolve => setTimeout(resolve, 1000))
    expect(opens.length).toBe(length)
  })

  it('is one for each click, two clicks with no open between them giving one', async () => {
    const { plugin, click, opens } = started({ alpha: opener })
    const alpha = plugin('alpha')
    await click({ owner: 'alpha', id: 'a' })
    await alpha.openNote('b.md')
    await click({ owner: 'alpha', id: 'a' })
    await alpha.openNote('c.md')
    await click({ owner: 'alpha', id: 'a' })
    await click({ owner: 'alpha', id: 'a' })
    await alpha.openNote('d.md')
    await alpha.openNote('e.md')
    expect(opens.map(each => each.place)).toEqual(['focus', 'focus', 'focus', 'behind'])
  })

  it("is none of another plugin's and ends with a click on another plugin's link", async () => {
    const { plugin, click, opens } = started({ alpha: opener, beta: opener })
    const [alpha, beta] = [plugin('alpha'), plugin('beta')]
    await click({ owner: 'alpha', id: 'a' })
    await beta.openNote('b.md')
    await click({ owner: 'beta', id: 'b' })
    await alpha.openNote('c.md')
    await beta.openNote('d.md')
    expect(opens.map(each => each.place)).toEqual(['behind', 'behind', 'focus'])
  })

  it(`counts from the click and ends ${OPEN_GRACE_MS} ms after it`, async () => {
    const { plugin, click, opens, wait } = started({ alpha: opener })
    const alpha = plugin('alpha')
    await click({ owner: 'alpha', id: 'a' })
    wait(OPEN_GRACE_MS)
    await alpha.openNote('b.md')
    await click({ owner: 'alpha', id: 'a' })
    wait(OPEN_GRACE_MS + 1)
    await alpha.openNote('c.md')
    expect(opens.map(each => each.place)).toEqual(['focus', 'behind'])
  })

  it('is none for an open asked before the click, though its check answers after it', async () => {
    const { plugin, drawer, opens } = started({ alpha: opener })
    const asked = plugin('alpha').openNote('b.md')
    drawer.linkClicked('n1', { owner: 'alpha', id: 'a' }, 'focus')
    await asked
    expect(opens.map(each => each.place)).toEqual(['behind'])
  })

  it('is none on a tie, for a click no human made, with no port or on a closed note', async () => {
    const { plugin, click, close, opens } = started({ alpha: opener })
    const alpha = plugin('alpha')
    await click('tied')
    await alpha.openNote('b.md')
    await click({ owner: 'alpha', id: 'a' }, null)
    expect(alpha.links()).toHaveLength(1)
    await alpha.openNote('c.md')
    await click({ owner: 'ghost', id: 'a' })
    await alpha.openNote('d.md')
    close()
    await click({ owner: 'alpha', id: 'a' })
    await alpha.openNote('e.md')
    expect(opens.map(each => each.place)).toEqual(['behind', 'behind', 'behind', 'behind'])
  })

  it('is none for a plugin without ui.decoration or with no read of the note clicked in', async () => {
    const { plugin, click, opens } = started({ alpha: { read: true, verbs: ['ui.view'] }, beta: { ...opener, unread: ['a.md'] } })
    const [alpha, beta] = [plugin('alpha'), plugin('beta')]
    await click({ owner: 'alpha', id: 'a' })
    await alpha.openNote('b.md')
    await click({ owner: 'beta', id: 'b' })
    await beta.openNote('b.md')
    expect(opens.map(each => each.place)).toEqual(['behind', 'behind'])
  })

  it('is none for a click made before ui.decoration was given', async () => {
    const reach: Record<string, Reach> = { alpha: { read: true, verbs: ['ui.view'] } }
    const { plugin, click, opens, narrowed } = started(reach)
    const alpha = plugin('alpha')
    await click({ owner: 'alpha', id: 'a' })
    reach.alpha = { ...opener }
    await narrowed()
    await alpha.openNote('b.md')
    expect(opens.map(each => each.place)).toEqual(['behind'])
  })

  it('opens nothing where its luoshu.read reaches no such path or not where the luoshu resolves it, the click then used', async () => {
    const { plugin, click, opens } = started({ alpha: { ...opener, unread: ['secret.md', 'private/x.md'] } })
    const alpha = plugin('alpha')
    await click({ owner: 'alpha', id: 'a' })
    expect(await alpha.openNote('secret.md')).toBe('not-granted')
    await alpha.openNote('b.md')
    await click({ owner: 'alpha', id: 'a' })
    await alpha.openNote('link/x.md')
    await alpha.openNote('c.md')
    expect(opens).toEqual([{ path: 'b.md', place: 'behind' }, { path: 'c.md', place: 'behind' }])
  })

  it('ends with ui.decoration or the read of the note revoked since the click, an open still reading its note with the first', async () => {
    const reach: Record<string, Reach> = { alpha: { ...opener } }
    const { plugin, click, opens, narrowed, readings } = started(reach)
    const alpha = plugin('alpha')
    await click({ owner: 'alpha', id: 'a' })
    reach.alpha = { read: true, verbs: ['ui.view'] }
    await narrowed()
    await alpha.openNote('b.md')
    reach.alpha = { ...opener }
    await narrowed()
    await click({ owner: 'alpha', id: 'a' })
    reach.alpha = { ...opener, unread: ['a.md'] }
    await narrowed()
    await alpha.openNote('c.md')
    reach.alpha = { ...opener }
    await narrowed()
    let read = () => {}
    readings.hold = new Promise(resolve => {
      read = resolve
    })
    await click({ owner: 'alpha', id: 'a' })
    const asked = alpha.openNote('d.md')
    await settle()
    reach.alpha = { read: true, verbs: ['ui.view'] }
    await narrowed()
    read()
    await asked
    for (let i = 0; i < 6; i++) await settle()
    expect(opens.map(each => each.place)).toEqual(['behind', 'behind', 'behind'])
  })

  it('is refused with no ui.view', async () => {
    const { plugin, click, opens } = started({ alpha: marker })
    const alpha = plugin('alpha')
    await click({ owner: 'alpha', id: 'a' })
    expect(await alpha.openNote('b.md')).toBe('not-granted')
    expect(opens).toEqual([])
  })

  it('ends with a press elsewhere, which leaves an open still reading its note in the background', async () => {
    const { drawer, plugin, click, opens, readings } = started({ alpha: opener })
    const alpha = plugin('alpha')
    await click({ owner: 'alpha', id: 'a' })
    drawer.acted('press')
    await alpha.openNote('b.md')
    let read = () => {}
    readings.hold = new Promise(resolve => {
      read = resolve
    })
    await click({ owner: 'alpha', id: 'a' })
    const asked = alpha.openNote('c.md')
    await settle()
    drawer.acted('key')
    drawer.acted('press')
    drawer.acted('key')
    read()
    await asked
    expect(opens.map(each => each.place)).toEqual(['behind', 'behind'])
  })

  it('takes no focus after a key the human typed since nor for a click in a note being composed in', async () => {
    const { drawer, plugin, click, opens } = started({ alpha: opener })
    const alpha = plugin('alpha')
    await click({ owner: 'alpha', id: 'a' })
    drawer.acted('key')
    await alpha.openNote('b.md')
    await click({ owner: 'alpha', id: 'a' }, 'stay')
    await alpha.openNote('c.md')
    await click({ owner: 'alpha', id: 'a' })
    await alpha.openNote('d.md')
    expect(opens.map(each => each.place)).toEqual(['stay', 'stay', 'focus'])
  })

  it("ends with a stop or restart of the plugin, an open still reading its note with it and not with another's", async () => {
    const { drawer, plugin, click, opens, readings } = started({ alpha: opener, beta: opener })
    plugin('alpha')
    plugin('beta')
    await click({ owner: 'alpha', id: 'a' })
    drawer.end('alpha', 1)
    await plugin('alpha', 2).openNote('b.md')
    await click({ owner: 'alpha', id: 'a' })
    const third = plugin('alpha', 3)
    await third.openNote('c.md')
    await click({ owner: 'alpha', id: 'a' })
    drawer.end('beta', 1)
    await third.openNote('d.md')
    let read = () => {}
    readings.hold = new Promise(resolve => {
      read = resolve
    })
    await click({ owner: 'alpha', id: 'a' })
    void third.openNote('e.md')
    await settle()
    drawer.end('alpha', 3)
    read()
    for (let i = 0; i < 3; i++) await settle()
    expect(opens.map(each => each.place)).toEqual(['behind', 'behind', 'focus', 'behind'])
  })
})

describe('the Markdown link a click on a link mark counts in', () => {
  // Which links count is asked here, not how fast, so a stalled machine can't cut the parse. The far link's test sets a clock of its own
  beforeEach(() => void vi.spyOn(Date, 'now').mockReturnValue(0))
  afterEach(() => vi.restoreAllMocks())

  const text = 'see [the note](b.md "t") and [[wiki]] with[^1] or [r][d], [s], ![i](c.png), <https://e.com>, [https://e.com], [https://e.com](), `[c](d.md)` end'
  const at = (part: string) => {
    const from = text.indexOf(part)
    return { from, to: from + part.length }
  }
  const native = at('[the note](b.md "t")')
  const state = (marks: [string, Mark[]][], doc = text) => marks.reduce(
    (made, [owner, each]) => made.update({ effects: setMarks.of({ owner, set: 's', marks: each }) }).state,
    EditorState.create({ doc, extensions: [markdownSupport(), pluginMarks] }),
  )

  it('is the inline link the parse finds there, with a mark of one plugin inside it', () => {
    for (const { from, to } of [native, at('the note'), at('b.md')]) {
      expect(linkClickAt(state([['alpha', [link(from, to, 'a')]]]), from)).toEqual({ hit: { owner: 'alpha', id: 'a' }, counts: true })
    }
  })

  it('is none on ordinary text, a wikilink, a footnote, a reference, an image, an address or in code, the click told all the same', () => {
    for (const part of ['see', '[[wiki]]', 'wiki', '[^1]', '[r][d]', '[s]', '![i](c.png)', 'https://e.com', '[https://e.com]', '[https://e.com]()', '[c](d.md)', 'end']) {
      const { from, to } = at(part)
      expect(linkClickAt(state([['alpha', [link(from, to, 'a')]]]), from + 1), part).toEqual({ hit: { owner: 'alpha', id: 'a' }, counts: false })
    }
  })

  it('is none with a mark wider than the link, one past its edge or one over the whole note, on the link and off it', () => {
    for (const mark of [link(0, text.length, 'a'), link(native.from - 1, native.to, 'a'), link(native.from, native.to + 1, 'a')]) {
      expect(linkClickAt(state([['alpha', [mark]]]), native.from + 2)?.counts).toBe(false)
    }
    expect(linkClickAt(state([['alpha', [link(0, text.length, 'a')]]]), at('end').from)?.counts).toBe(false)
  })

  it("is none for either of two plugins' marks in it, a one character one too, wherever in it the click is", () => {
    const { from, to } = at('the note')
    const both = state([['alpha', [link(from, to, 'a')]], ['thief', [link(from, from + 1, 't')]]])
    expect(linkClickAt(both, from)).toEqual({ hit: { owner: 'thief', id: 't' }, counts: false })
    expect(linkClickAt(both, from + 3)).toEqual({ hit: { owner: 'alpha', id: 'a' }, counts: false })
  })

  it("counts one plugin's several marks as one, and other kinds of mark and links outside it not at all", () => {
    const { from, to } = at('the note')
    const several = state([
      ['alpha', [link(native.from, native.to, 'a'), link(from, to, 'b'), link(from, from + 1, 'c')]],
      ['beta', [{ kind: 'mark', from, to, style: 'em' }, { kind: 'hide', from: native.from, to: native.from + 1 }, link(0, text.length, 'x'), link(at('end').from, at('end').to, 'y')]],
    ])
    expect(linkClickAt(several, from)?.counts).toBe(true)
    expect(linkClickAt(several, to - 1)?.counts).toBe(true)
  })

  it("holds at the moment of the click: a mark laid just before it on text is none, another plugin's laid just before it ends the first's", () => {
    const { from, to } = at('the note')
    const before = state([['alpha', [link(from, to, 'a')]]])
    expect(linkClickAt(before, from)?.counts).toBe(true)
    const laid = before.update({ effects: setMarks.of({ owner: 'thief', set: 'now', marks: [link(from + 2, from + 3, 't')] }) }).state
    expect(linkClickAt(laid, from)?.counts).toBe(false)
    const wide = state([]).update({ effects: setMarks.of({ owner: 'thief', set: 'now', marks: [link(0, 3, 't')] }) }).state
    expect(linkClickAt(wide, 1)).toEqual({ hit: { owner: 'thief', id: 't' }, counts: false })
  })

  it('is found over two lines and far past what was parsed yet', () => {
    const far = `${'a line of text\n\n'.repeat(5000)}[over\ntwo lines](b.md)\n\nend`
    const from = far.indexOf('over')
    // Each click is on a state of its own, so each parses the whole way to the link
    const laid = () => state([['alpha', [link(from, from + 4, 'a')]]], far)
    // The click gives the parse 100 ms to reach the link, a deadline the parse reads off Date.now() after each of its
    // steps. The clock it reads here moves by the same amount at each read: by nothing while the link is only looked for,
    // then by what a step costs, so the last click ends short once a parse costs more than its 100 ms. A step costs the CPU
    // time it takes on average, over parses of code already compiled, timed together: a clock read at each step would add
    // about a quarter, and Windows counts a thread's CPU time in ticks of about 16 ms
    let step = 0
    let reads = 0
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => step * reads++)
    const spentIn = (run: () => void) => {
      const cpu = process.threadCpuUsage()
      run()
      const used = process.threadCpuUsage(cpu)
      return (used.user + used.system) / 1000
    }
    // A step costs no less than this, whatever the machine. A parse takes 4819 steps, so 82 ms at the least, about what a
    // first parse, 26 to 38 ms on an M2 Pro, costs on a CI runner 2.4 to 2.8 times slower. A budget cut below that or a
    // quarter more steps goes red on any machine
    const LEAST_STEP_MS = 0.017
    // The first parse costs under this many later ones. It was 1 to 3.3 of them in 300 runs, on slow cores and beside other
    // load too. A machine slow for the first and fast for the rest could make that 13 (162 ms against 13), and a first
    // parse of 1 s is about 26 on a slow runner, so the limit sits between
    const FIRST_PARSE_TIMES = 20
    try {
      const found = 'the link found by a parse with no deadline'
      const first = laid()
      let counts: boolean | undefined
      const cold = spentIn(() => { counts = linkClickAt(first, from)?.counts })
      expect(counts, found).toBe(true)
      for (let i = 0; i < 4; i++) expect(linkClickAt(laid(), from)?.counts, found).toBe(true)
      const timed = Array.from({ length: 10 }, laid)
      reads = 0
      const spent = spentIn(() => { for (const each of timed) linkClickAt(each, from) })
      const warm = spent / timed.length
      const steps = reads / timed.length
      // Not checked here: that a first parse fits the 100 ms, since on a slow runner it doesn't. One up to
      // FIRST_PARSE_TIMES a later one passes, about 290 ms on an M2 Pro. Steps that each got slower pass too while a later
      // parse stays under 100 ms, which on an M2 Pro is up to about 6 times slower
      expect(cold / warm, `the first parse, ${cold.toFixed(1)} ms of CPU time, against a later one, ${warm.toFixed(1)} ms`).toBeLessThan(FIRST_PARSE_TIMES)
      step = Math.max(spent / reads, LEAST_STEP_MS)
      expect(linkClickAt(laid(), from)?.counts, `the parse reaching the link within PARSE_MS (100 ms), at ${warm.toFixed(1)} ms of CPU time and ${steps} steps a parse`).toBe(true)
    } finally {
      clock.mockRestore()
    }
  }, LONG_TEST_BODY)

  it('is no click at all where no link mark is', () => {
    expect(linkClickAt(state([]), native.from)).toBe(null)
  })
})
