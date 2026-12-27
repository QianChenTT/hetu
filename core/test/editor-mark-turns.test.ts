// @vitest-environment happy-dom
import { ChangeSet, Transaction } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { undo } from '@codemirror/commands'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type Mark, MAX_MARKS } from '../api/editor.ts'
import { Drawer, type PortLike } from '../frontend/editor/bridge.ts'
import { EditorViews, linkClickAt, pluginMarks, revealClick } from '../frontend/editor/editor.ts'
import { CoreLink } from '../frontend/editor/link.ts'
import { MarkTurns, type NextFrame } from '../frontend/editor/mark-turns.ts'
import { drawMarks } from '../frontend/editor/marks.ts'
import { EditorStore } from '../frontend/editor/store.ts'
import { fakeCore, settle } from './editor-fakes.ts'
import { pluginShaped, quietSelection } from './hidden-view.ts'

// Counts every time the marks are worked out anew, by an edit as by a call for marks
vi.mock('../frontend/editor/marks.ts', async original => {
  const real = await original<typeof import('../frontend/editor/marks.ts')>()
  return { ...real, drawMarks: vi.fn(real.drawMarks) }
})

// A plugin's marks are drawn at most once a frame (EP-19.59). A call is charged for the marks it carries while drawing it
// draws all the note holds, so small calls as fast as a port allows kept the page busy the whole second. Between a call's
// answer and its draw every rule goes by the marks drawn, those the human sees

const open: EditorViews[] = []
afterEach(() => {
  for (const views of open.splice(0)) for (const id of views.ids()) views.destroy(id)
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const hide = (from: number, to: number): Mark => ({ kind: 'hide', from, to })
const NOTE = 'one two three four'

// The editor window's drawer over real editors, its frames and its clock run by the test, the clock standing still without one. reach is what each plugin holds, which a test
// changes and then tells the window core.security
async function windowOf(notes: Record<string, string> = { n1: NOTE }, frames: 'held' | 'own' = 'held', clock: () => number = () => 0) {
  const due: (() => void)[] = []
  const nextFrame: NextFrame = run => void due.push(run)
  const reach: Record<string, boolean> = { alpha: true, beta: true }
  const core = fakeCore({
    'events.subscribe': () => ({ ok: true, result: { standing: [] } }),
    'gate.reach': args => {
      const held = reach[(args as { plugin: string }).plugin] === true
      return { ok: true, result: { read: held, edit: held, uiRead: false, list: false, verbs: held ? ['ui.decoration', 'ui.command'] : [] } }
    },
  })
  const link = new CoreLink(core.bridge)
  link.start()
  const host = document.createElement('div')
  document.body.append(host)
  // The plugins each change of the human's removed hidden text of, which its save names
  const hid: string[][] = []
  const views: EditorViews = new EditorViews(host, new EditorStore(() => null), {
    created() {}, key: () => false, link() {}, viewport() {}, releaseHeld() {},
    changed: (instance, changes, by, named) => {
      drawer.changed(instance, changes)
      if (by === 'human') hid.push(named)
    },
  }, '', true, ...frames === 'held' ? [nextFrame] : [])
  open.push(views)
  const drawer = new Drawer(link, () => views.instances(), () => {}, { clock })
  drawer.start()
  for (const [id, text] of Object.entries(notes)) views.create(id, text, `${id}.md`)
  const viewOf = (id: string) => EditorView.findFromDOM(host.querySelector<HTMLElement>(`[data-hetu-editor="${id}"]`)!)!
  // How many times each note's marks were drawn
  const draws: Record<string, number> = {}
  for (const id of Object.keys(notes)) {
    const view = viewOf(id)
    const dispatch = view.dispatch.bind(view) as (...specs: unknown[]) => void
    draws[id] = 0
    vi.spyOn(view, 'dispatch').mockImplementation((...specs: unknown[]) => {
      const before = view.state.field(pluginMarks).owned
      dispatch(...specs)
      if (view.state.field(pluginMarks).owned !== before && !specs.some(spec => spec instanceof Transaction ? spec.docChanged : 'changes' in (spec as object))) draws[id]!++
    })
  }
  const plugin = (name: string) => {
    const sent: Record<string, unknown>[] = []
    const port: PortLike = { onmessage: null, postMessage: message => void sent.push(JSON.parse(message as string)), close() {} }
    drawer.connect(name, 1, port)
    let id = 0
    // Sent as one task, with no answer waited for
    const send = (verb: string, args: unknown) => {
      port.onmessage?.({ data: JSON.stringify({ v: 1, kind: 'call', id: ++id, verb, args }) })
      return id
    }
    const answer = (n: number) => sent.find(message => message.kind === 'reply' && message.id === n) as { ok: boolean, refusal?: { code: string } } | undefined
    const call = async (verb: string, args: unknown) => {
      const n = send(verb, args)
      await settle()
      return answer(n)
    }
    const version = (note: string) => views.instance(note)!.versions.version
    return {
      send, answer, call,
      marks: (marks: Mark[], set = 's', note = 'n1') => call('editor.decorate', { instance: note, version: version(note), set, marks }),
      events: (topic: string) => sent.filter(message => message.topic === topic),
    }
  }
  const frame = async () => {
    for (const run of due.splice(0)) run()
    await settle()
  }
  const held = (note = 'n1') => [...viewOf(note).state.field(pluginMarks).owned].flatMap(([owner, sets]) => [...sets.values()].flat().map(mark => `${owner} ${mark.kind} ${mark.from}-${'to' in mark ? mark.to : ''}`))
  await settle()
  return { drawer, views, core, reach, view: viewOf(Object.keys(notes)[0]!), viewOf, draws, plugin, frame, held, hid, due }
}

// A plugin with one set drawn and another waiting for the next frame
async function waitingFor(first: Mark[], second: Mark[], set = 'late') {
  const made = await windowOf()
  const alpha = made.plugin('alpha')
  expect(await alpha.marks(first)).toMatchObject({ ok: true })
  expect(await alpha.marks(second, set)).toMatchObject({ ok: true })
  return { ...made, alpha }
}

describe('marks sent faster than frames come', () => {
  it('are drawn once a frame with every call answered, however many calls come beside 5,000 held', async () => {
    const { plugin, draws, frame, held } = await windowOf({ n1: 'word '.repeat(4000) })
    const alpha = plugin('alpha')
    await alpha.marks(Array.from({ length: MAX_MARKS - 1 }, (_, i) => hide(i * 3, i * 3 + 1)), 'big')
    await frame()
    await frame()
    draws.n1 = 0
    const calls: number[] = []
    for (let turn = 1; turn <= 5; turn++) {
      for (let i = 0; i < 40; i++) {
        calls.push(alpha.send('editor.decorate', { instance: 'n1', version: 0, set: 'small', marks: i % 2 === 0 ? [] : [{ kind: 'mark', from: 1, to: 2 + i, style: 'em' }] }))
      }
      await settle()
      await frame()
    }
    expect(calls.map(alpha.answer).filter(answer => answer?.ok !== true)).toEqual([])
    // The first is drawn as it comes
    expect(draws.n1).toBeLessThanOrEqual(6)
    expect(held()).toHaveLength(MAX_MARKS)
    expect(held().at(-1)).toBe('alpha mark 1-41')
  })

  it('are drawn once a frame over all the notes, each note in the same turn', async () => {
    const { plugin, draws, frame, held } = await windowOf({ n1: NOTE, n2: NOTE, n3: NOTE })
    const alpha = plugin('alpha')
    for (let i = 0; i < 10; i++) for (const note of ['n1', 'n2', 'n3']) await alpha.marks([hide(i, i + 1)], 's', note)
    expect(draws).toEqual({ n1: 1, n2: 0, n3: 0 })
    await frame()
    expect(draws).toEqual({ n1: 2, n2: 1, n3: 1 })
    for (const note of ['n1', 'n2', 'n3']) expect(held(note)).toEqual(['alpha hide 9-10'])
  })

  it('draw the last of each set, the plugins apart', async () => {
    const { plugin, frame, held } = await windowOf()
    const [alpha, beta] = [plugin('alpha'), plugin('beta')]
    await alpha.marks([hide(0, 1)], 'x')
    await alpha.marks([hide(1, 2)], 'y')
    await beta.marks([hide(2, 3)], 'x')
    await alpha.marks([], 'x')
    await alpha.marks([hide(3, 4)], 'y')
    expect(held()).toEqual(['alpha hide 0-1'])
    await frame()
    expect(held()).toEqual(['alpha hide 3-4', 'beta hide 2-3'])
  })

  // An empty set costs its plugin nothing, so a new name each time would grow what every key and draw goes through
  it('leave nothing behind of sets sent empty or emptied again, however many names they come under', async () => {
    const { plugin, view, frame } = await windowOf()
    const alpha = plugin('alpha')
    const names = () => view.state.field(pluginMarks).owned.get('alpha')?.size ?? 0
    await alpha.marks([hide(0, 1)], 'kept')
    const calls: number[] = []
    const send = (set: string, marks: Mark[]) => calls.push(alpha.send('editor.decorate', { instance: 'n1', version: 0, set, marks }))
    for (let i = 0; i < 100; i++) send(`empty${i}`, [])
    for (let i = 0; i < 100; i++) {
      send(`emptied${i}`, [hide(1, 2)])
      send(`emptied${i}`, [])
    }
    send('last', [hide(2, 3)])
    await settle()
    await frame()
    expect(calls.map(alpha.answer).filter(answer => answer?.ok !== true)).toEqual([])
    // Nor did they wait for the frame
    expect(vi.mocked(view.dispatch).mock.calls.at(-1)).toMatchObject([{ effects: [{ value: { set: 'last' } }] }])
    expect(names()).toBe(2)
    // One drawn and then emptied goes too
    await alpha.marks([], 'last')
    await frame()
    expect(names()).toBe(1)
    await alpha.marks([], 'kept')
    await frame()
    expect(names()).toBe(0)
  })
})

describe('marks with no draw since the last frame', () => {
  it('are drawn as they come, the first and any after a frame with nothing to draw', async () => {
    const { plugin, frame, held, due } = await windowOf()
    const alpha = plugin('alpha')
    await alpha.marks([hide(0, 1)])
    expect(held()).toEqual(['alpha hide 0-1'])
    await frame()
    expect(due).toEqual([])
    await alpha.marks([hide(1, 2)])
    expect(held()).toEqual(['alpha hide 1-2'])
  })
})

describe('while marks wait for a frame', () => {
  it('the caret and the keys that delete go by the marks drawn, then the caret settles by the new ones', async () => {
    const { view, frame } = await waitingFor([hide(4, 5)], [hide(8, 13)])
    view.dispatch({ selection: { anchor: 10 } })
    await settle()
    expect(view.state.selection.main.head).toBe(10)
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }))
    // The h of three alone, not what the waiting marks would hide
    expect(view.state.doc.toString()).toBe('one two tree four')
    await settle()
    await frame()
    expect(view.state.selection.main.head).toBe(8)
  })

  it('a change maps them as it does those drawn, and drops one whose text it deletes', async () => {
    const { view, frame, held } = await waitingFor([hide(4, 5)], [hide(8, 10), hide(14, 18)])
    view.dispatch({ changes: { from: 0, insert: 'xx' }, userEvent: 'input.type' })
    view.dispatch({ changes: { from: 16, to: 20 }, userEvent: 'delete' })
    await frame()
    expect(held()).toEqual(['alpha hide 6-7', 'alpha hide 10-12'])
  })

  it('links and groups answer a click by those drawn', async () => {
    const link = (id: string): Mark => ({ kind: 'link', from: 0, to: 3, id })
    const { view, alpha, frame } = await waitingFor([link('old')], [link('new')], 's')
    expect(linkClickAt(view.state, 1)?.hit).toEqual({ owner: 'alpha', id: 'old' })
    await frame()
    expect(linkClickAt(view.state, 1)?.hit).toEqual({ owner: 'alpha', id: 'new' })
    await alpha.marks([{ kind: 'hide', from: 4, to: 5, group: 'g' }], 'g')
    expect(revealClick(view.state, 4)).toBe(null)
    await frame()
    expect(revealClick(view.state, 4)).not.toBe(null)
  })

  it('a save names the plugin whose hidden text the human removed as it was drawn, and none for text still seen', async () => {
    const { view, hid } = await waitingFor([hide(0, 3)], [], 's')
    view.dispatch({ changes: { from: 0, to: 4 }, userEvent: 'delete' })
    expect(hid).toEqual([['alpha']])
    const other = await waitingFor([hide(0, 3)], [hide(8, 13)])
    other.view.dispatch({ changes: { from: 8, to: 13 }, userEvent: 'delete' })
    expect(other.hid).toEqual([[]])
  })

  it('an edit of the plugin lands on them drawn, so the caret it places settles by the new ones', async () => {
    const { view, drawer, alpha, held } = await waitingFor([hide(4, 8)], [hide(0, 1)], 's')
    await alpha.call('editor.bind', { bindings: [{ key: 'Mod-b', command: 'bold' }] })
    drawer.key('n1', 'Mod-b')
    await settle()
    expect(alpha.events('editor.command')).toMatchObject([{ instance: 'n1', version: 0 }])
    const changes = ChangeSet.of({ from: 6, insert: '!' }, NOTE.length).toJSON() as unknown
    expect(await alpha.call('editor.edit', { instance: 'n1', version: 0, changes, selection: { anchor: 7, head: 7 } })).toMatchObject({ ok: true })
    expect(view.state.doc.toString()).toBe('one tw!o three four')
    expect(held()).toEqual(['alpha hide 0-1'])
    expect(view.state.selection.main.head).toBe(7)
  })

  it('those of a plugin that ends or no longer reads the note are never drawn, another\'s are', async () => {
    for (const how of ['ends', 'loses its reach']) {
      const { drawer, core, reach, plugin, frame, held } = await waitingFor([hide(4, 5)], [hide(8, 13)])
      await plugin('beta').marks([hide(0, 1)])
      if (how === 'ends') drawer.end('alpha', 1)
      else {
        reach.alpha = false
        core.event('core.security')
        await settle()
        await settle()
      }
      expect(held(), how).toEqual([])
      await frame()
      expect(held(), how).toEqual(['beta hide 0-1'])
    }
  })

  it('a note that closes takes its own along and the others draw', async () => {
    const { plugin, views, draws, frame, held, due } = await windowOf({ n1: NOTE, n2: NOTE })
    const alpha = plugin('alpha')
    await alpha.marks([hide(0, 1)])
    await alpha.marks([hide(1, 2)])
    await alpha.marks([hide(1, 2)], 's', 'n2')
    views.destroy('n1')
    await frame()
    expect(held('n2')).toEqual(['alpha hide 1-2'])
    expect(draws.n1).toBe(1)
    await frame()
    expect(due).toEqual([])
  })
})

// An edit drew every mark the note holds, so small edits over many marks kept the page busy (EP-19.68)
describe('edits sent faster than frames come', () => {
  // n edits of the plugin sent without waiting, each made for the version the one before it leaves
  const sendEdits = (alpha: { send: (verb: string, args: unknown) => number }, text: string, n: number, from = 0, note = 'n1') => Array.from({ length: n }, (_, i) =>
    alpha.send('editor.edit', { instance: note, version: from + i, changes: ChangeSet.of({ from: 0, insert: 'x' }, text.length + from + i).toJSON() }))

  // What CodeMirror draws and the rules read, less the names of the groups
  const drawnOn = (view: EditorView) => {
    const { marks, hidden, shown, tables, images } = view.state.field(pluginMarks).drawn
    return [marks, hidden, shown, tables, images].map(set => {
      const out: string[] = []
      set.between(0, view.state.doc.length, (from, to, { spec }) => void out.push(`${from}-${to} ${spec.class ?? spec.widget?.constructor.name ?? 'replaced'}`))
      return out
    })
  }

  it('put their text in at once and draw the marks once a frame, however many come over 5,000 held', async () => {
    const text = 'word '.repeat(4000)
    const { plugin, view, frame, held } = await windowOf({ n1: text })
    const alpha = plugin('alpha')
    await alpha.marks(Array.from({ length: MAX_MARKS }, (_, i) => hide(i * 3, i * 3 + 1)))
    await frame()
    await frame()
    vi.mocked(drawMarks).mockClear()
    const calls = sendEdits(alpha, text, 100)
    await settle()
    expect(calls.map(alpha.answer).filter(answer => answer?.ok !== true)).toEqual([])
    expect(view.state.doc.toString()).toBe('x'.repeat(100) + text)
    // They only move with the text until the frame
    expect(drawMarks).toHaveBeenCalledTimes(0)
    expect(drawnOn(view)[2]!.slice(0, 2)).toEqual(['100-101 cm-hetu-hidden', '103-104 cm-hetu-hidden'])
    await frame()
    expect(drawMarks).toHaveBeenCalledTimes(1)
    expect(held().slice(0, 2)).toEqual(['alpha hide 100-101', 'alpha hide 103-104'])
    await frame()
    expect(drawMarks).toHaveBeenCalledTimes(1)
  })

  it('pay for their text alone, so ten a second pass where one draw takes 30 ms', async () => {
    let now = 0
    const { plugin, view, frame } = await windowOf({ n1: NOTE }, 'held', () => now)
    const [alpha, beta] = [plugin('alpha'), plugin('beta')]
    await beta.marks([hide(4, 7)])
    const real = vi.mocked(drawMarks).getMockImplementation()!
    vi.mocked(drawMarks).mockImplementation((...given) => {
      now += 30
      return real(...given)
    })
    const calls: number[] = []
    for (let i = 0; i < 10; i++) {
      await frame()
      await frame()
      now = i * 90
      calls.push(...sendEdits(alpha, NOTE, 1, i))
      await settle()
    }
    vi.mocked(drawMarks).mockImplementation(real)
    expect(calls.map(alpha.answer).filter(answer => answer?.ok !== true)).toEqual([])
    expect(view.state.doc.toString()).toBe('x'.repeat(10) + NOTE)
  })

  it('with marks sent between them are drawn once a frame too, the newest marks on the newest text', async () => {
    const { plugin, view, frame, held } = await windowOf()
    const [alpha, beta] = [plugin('alpha'), plugin('beta')]
    await beta.marks([hide(4, 7)])
    vi.mocked(drawMarks).mockClear()
    for (let i = 0; i < 10; i++) {
      sendEdits(alpha, NOTE, 1, i)
      await settle()
      await alpha.marks([hide(i, i + 1)])
    }
    expect(view.state.doc.toString()).toBe('x'.repeat(10) + NOTE)
    expect(drawMarks).toHaveBeenCalledTimes(0)
    await frame()
    expect(drawMarks).toHaveBeenCalledTimes(1)
    expect(held()).toEqual(['beta hide 14-17', 'alpha hide 9-10'])
  })

  it('end up drawn as with a frame after each, whatever they change', async () => {
    const text = '- [ ] do *it*\n\n## Hi **yo**\n\n> qu\n> `c`\n\n| a | b |\n|---|---|\n| c | d |\n\n---\n\nsee ![a](x.png) on\n\nTi\n==='
    const picture = text.indexOf('![a]')
    const marks: Mark[] = [...pluginShaped(text).filter(mark => mark.from < picture || mark.from > picture + 11), { kind: 'image', from: picture, to: picture + 11 }, { kind: 'task', from: 2, to: 5 }, { kind: 'table', from: text.indexOf('| a'), to: text.indexOf('\n\n---') }]
    let seed = 7
    const random = (below: number) => (seed = seed * 48271 % 2147483647) % below
    for (let round = 0; round < 60; round++) {
      const { plugin, view, viewOf, views, frame } = await windowOf({ n1: text, n2: text })
      const alpha = plugin('alpha')
      for (const note of ['n1', 'n2']) await alpha.marks(marks, 's', note)
      await frame()
      await frame()
      for (let i = 0; i < 6; i++) {
        const { length } = view.state.doc
        const from = 1 + random(length)
        const at = Math.min(from, length)
        const edit = { from: at, to: Math.min(length, at + (random(3) === 0 ? random(9) : 0)), insert: ['', 'x', '\n', '\n\n', '**', '> ', '# '][random(7)]! }
        const send = (note: string) => alpha.call('editor.edit', { instance: note, version: i, changes: ChangeSet.of(edit, length).toJSON() })
        await send('n1')
        await send('n2')
        // The second note alone, which this draws as a frame would
        views.instance('n2')!.clearMarks('nobody')
      }
      await frame()
      expect(view.state.doc.toString()).toBe(viewOf('n2').state.doc.toString())
      expect(drawnOn(view), `round ${round}`).toEqual(drawnOn(viewOf('n2')))
      for (const id of views.ids()) views.destroy(id)
    }
  })

  it('move a drawn picture with its text, and a key takes it whole where it stands by then', async () => {
    const text = 'ab ![a](x.png) cd'
    const { plugin, view } = await windowOf({ n1: text })
    const alpha = plugin('alpha')
    await alpha.marks([{ kind: 'image', from: 3, to: 14 }])
    view.dispatch({ selection: { anchor: 15 } })
    await settle()
    sendEdits(alpha, text, 3)
    await settle()
    const { owed, drawnImages } = view.state.field(pluginMarks)
    expect([owed, drawnImages.map(({ from, to }) => [from, to]), drawnOn(view)[4]]).toEqual([true, [[6, 17]], ['6-17 ImageWidget']])
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', ctrlKey: true, bubbles: true, cancelable: true }))
    expect(view.state.doc.toString()).toBe('xxxab cd')
  })

  // A note with the caret at a place and marks drawn, then two edits before the next frame
  async function editedNote(marks: Mark[], caret = 0) {
    const made = await windowOf()
    const alpha = made.plugin('alpha')
    await alpha.marks(marks)
    made.view.dispatch({ selection: { anchor: caret } })
    await settle()
    sendEdits(alpha, NOTE, 2)
    await settle()
    expect(made.view.state.doc.toString()).toBe(`xx${NOTE}`)
    vi.mocked(drawMarks).mockClear()
    return { ...made, alpha }
  }
  const press = (view: EditorView, key: string) => view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))

  it('are drawn before a key or a click goes by the marks', async () => {
    const { view } = await editedNote([hide(4, 7)], 4)
    press(view, 'Delete')
    // The space the human sees next to the caret and nothing of the hidden word before it
    expect(view.state.doc.toString()).toBe('xxone twothree four')
    const clicked = await editedNote([hide(4, 7)])
    clicked.view.contentDOM.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    expect(drawnOn(clicked.view)[1]).toEqual(['6-9 cm-hetu-hidden'])
  })

  // Every way the human acts that a rule may answer by the hidden text drawn, the menu's among them, which press no key
  it.each(['beforeinput', 'compositionstart', 'selectstart', 'pointerdown', 'mousedown', 'mouseup', 'click', 'contextmenu', 'copy', 'cut', 'paste', 'dragstart', 'drop'])('are drawn before the editor hears a %s', async type => {
    const { view } = await editedNote([hide(4, 7)])
    let owed: boolean | null = null
    view.contentDOM.addEventListener(type, () => {
      owed ??= view.state.field(pluginMarks).owed
    }, true)
    view.contentDOM.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }))
    expect(owed).toBe(false)
  })

  it("are drawn before what the Edit menu's item does, which the page hears nothing of", async () => {
    window.addEventListener('selectionchange', quietSelection, true)
    const { view, views } = await editedNote([hide(4, 7)])
    view.contentDOM.focus()
    expect(view.state.field(pluginMarks).owed).toBe(true)
    const dispatch = view.dispatch.bind(view) as (...specs: object[]) => void
    // As the item acts, since this page says a selection starts when one is set, which a browser doesn't
    let owed: boolean | null = null
    view.dispatch = (...specs: object[]) => {
      if ('selection' in specs[0]!) owed ??= view.state.field(pluginMarks).owed
      dispatch(...specs)
    }
    expect(views.edit('selectAll')).toBe(true)
    expect(owed).toBe(false)
    window.removeEventListener('selectionchange', quietSelection, true)
  })

  // Each hundred lines hidden in a row are drawn in an element of their own (EP-19.63), taken apart and made again else
  it('move the long runs of hidden lines with the text until the next frame', async () => {
    const line = 'xy\n'
    const { view, plugin, frame } = await windowOf({ n1: `ab\n${line.repeat(150)}end` })
    const alpha = plugin('alpha')
    await alpha.marks(Array.from({ length: 150 }, (_, i) => hide(3 + 3 * i, 5 + 3 * i)))
    const runs = () => {
      const found: [number, number][] = []
      view.state.field(pluginMarks).drawn.runs.between(0, view.state.doc.length, (from, to) => void found.push([from, to]))
      return found
    }
    expect(runs()).toEqual([[3, 302]])
    sendEdits(alpha, view.state.doc.toString(), 2)
    await settle()
    expect(view.state.field(pluginMarks).owed).toBe(true)
    expect(runs()).toEqual([[5, 304]])
    await frame()
    expect(view.state.field(pluginMarks).owed).toBe(false)
    expect(runs()).toEqual([[5, 304]])
  })

  it('leave an element the human showed shown, and hidden again once the caret left it', async () => {
    const { view, alpha, frame } = await editedNote([{ kind: 'hide', from: 4, to: 7, group: 'g' }])
    view.dispatch(revealClick(view.state, 7)!)
    expect(drawnOn(view)[1]).toEqual([])
    for (let i = 2; i < 4; i++) alpha.send('editor.edit', { instance: 'n1', version: i, changes: ChangeSet.of({ from: 0, insert: 'x' }, NOTE.length + i).toJSON() })
    await settle()
    expect(view.state.field(pluginMarks).owed).toBe(true)
    await frame()
    expect(drawnOn(view).slice(1, 3)).toEqual([[], []])
    view.dispatch({ selection: { anchor: 0 } })
    expect(drawnOn(view)[1]).toEqual(['8-11 cm-hetu-hidden'])
  })

  it('leave a hidden line the human typed on in sight while its caret stays, and hide it once a plugin breaks the line before the caret', async () => {
    const { plugin, view, frame } = await windowOf()
    const alpha = plugin('alpha')
    await alpha.marks([hide(0, NOTE.length)])
    view.dispatch({ changes: { from: 3, insert: 'k' }, selection: { anchor: 4 }, userEvent: 'input.type' })
    await alpha.marks([hide(0, NOTE.length + 1)])
    await frame()
    expect(drawnOn(view)[1]).toEqual([])
    const put = async (from: number, insert: string) => {
      const { length } = view.state.doc
      alpha.send('editor.edit', { instance: 'n1', version: length - NOTE.length, changes: ChangeSet.of({ from, insert }, length).toJSON() })
      await settle()
      expect(view.state.field(pluginMarks).owed).toBe(true)
      await frame()
    }
    await put(9, 'x')
    expect(drawnOn(view)[1]).toEqual([])
    await put(2, '\n')
    expect(drawnOn(view)[1]).not.toEqual([])
  })

  it('leave marks sent since waiting at that key', async () => {
    const { view, alpha, frame, held } = await editedNote([hide(4, 7)])
    await alpha.marks([hide(0, 1)], 'late')
    press(view, 'Shift')
    expect(drawMarks).toHaveBeenCalledTimes(1)
    expect(held()).toEqual(['alpha hide 6-9'])
    await frame()
    expect(held()).toEqual(['alpha hide 6-9', 'alpha hide 0-1'])
  })

  it('leave the caret out of hidden text by the next frame', async () => {
    const { view, alpha, frame } = await editedNote([hide(0, 3), hide(4, 7)], 4)
    // The space before the caret, so both hidden words are one stretch from the line's start
    alpha.send('editor.edit', { instance: 'n1', version: 2, changes: ChangeSet.of({ from: 0, to: 2 }, NOTE.length + 2).toJSON() })
    alpha.send('editor.edit', { instance: 'n1', version: 3, changes: ChangeSet.of({ from: 3, to: 4 }, NOTE.length).toJSON() })
    await settle()
    expect(view.state.selection.main.head).toBe(3)
    await frame()
    expect(view.state.selection.main.head).toBe(6)
  })

  it('are each undone alone and name their plugin when the human removes its hidden text', async () => {
    const { view, hid } = await editedNote([hide(4, 7)])
    view.dispatch({ changes: { from: 6, to: 7 }, userEvent: 'delete' })
    expect(hid).toEqual([['alpha']])
    const steps = [view.state.doc.toString()]
    while (undo(view)) steps.push(view.state.doc.toString())
    expect(steps).toEqual(['xxone wo three four', `xx${NOTE}`, `x${NOTE}`, NOTE])
  })

  it('of a note that closes are never drawn, another\'s are', async () => {
    const { plugin, views, frame, due } = await windowOf({ n1: NOTE, n2: NOTE })
    const alpha = plugin('alpha')
    for (const note of ['n1', 'n2']) await alpha.marks([hide(4, 7)], 's', note)
    await frame()
    sendEdits(alpha, NOTE, 2, 0, 'n1')
    sendEdits(alpha, NOTE, 2, 0, 'n2')
    await settle()
    views.destroy('n1')
    vi.mocked(drawMarks).mockClear()
    await frame()
    expect(drawMarks).toHaveBeenCalledTimes(1)
    await frame()
    expect(due).toEqual([])
  })
})

describe('the page\'s own frames', () => {
  // The page's frames and timers run by the test alone, with one mark drawn and another waiting
  async function waitingPage() {
    const made = await windowOf({ n1: NOTE }, 'own')
    const alpha = made.plugin('alpha')
    const frames = new Map<number, () => void>()
    let asked = 0
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => {
      frames.set(++asked, run)
      return asked
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => void frames.delete(id))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
    const send = async (from: number) => {
      alpha.send('editor.decorate', { instance: 'n1', version: 0, set: 's', marks: [hide(from, from + 1)] })
      await pass(0)
    }
    // Runs the frames asked for by now
    const paint = () => {
      const due = [...frames.values()]
      frames.clear()
      for (const run of due) run()
    }
    await send(0)
    await send(1)
    expect(made.held()).toEqual(['alpha hide 0-1'])
    return { ...made, pass, send, paint }
  }

  it('draw the marks that wait soon after by a timer when no frame comes', async () => {
    const { pass, held } = await waitingPage()
    await pass(99)
    expect(held()).toEqual(['alpha hide 0-1'])
    await pass(1)
    expect(held()).toEqual(['alpha hide 1-2'])
  })

  it('and its timer never both draw, whichever comes first', async () => {
    const { pass, send, paint, held } = await waitingPage()
    await pass(50)
    paint()
    expect(held()).toEqual(['alpha hide 1-2'])
    await send(2)
    // The first timer's time
    await pass(50)
    expect(held()).toEqual(['alpha hide 1-2'])
    // The second's, which leaves a turn of its own and nothing of the frame it stood in for
    await pass(50)
    expect(held()).toEqual(['alpha hide 2-3'])
    await send(3)
    expect(held()).toEqual(['alpha hide 2-3'])
    expect(vi.getTimerCount()).toBe(1)
    paint()
    expect(held()).toEqual(['alpha hide 3-4'])
    // Nor has that frame another turn, after which this one would be drawn in it too
    await send(4)
    expect(held()).toEqual(['alpha hide 3-4'])
  })
})

describe('a draw that throws', () => {
  it('reaches the call it is drawn for and stops no other note\'s marks nor a later turn', () => {
    const due: (() => void)[] = []
    const drawn: string[] = []
    const turns = new MarkTurns<string>(note => {
      if (note === 'bad') throw new Error('broken')
      drawn.push(note)
    }, () => false, run => void due.push(run))
    const put = (note: string) => turns.put(note, { owner: 'a', set: 's', marks: [hide(0, 1)] })
    const frame = () => {
      for (const run of due.splice(0)) run()
    }
    expect(() => put('bad')).toThrow('broken')
    put('bad')
    put('good')
    expect(frame).toThrow('broken')
    frame()
    expect(drawn).toEqual(['good'])
    frame()
    put('later')
    expect(drawn).toEqual(['good', 'later'])
  })
})
