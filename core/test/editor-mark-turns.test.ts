// @vitest-environment happy-dom
import { ChangeSet, Transaction } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type Mark, MAX_MARKS } from '../api/editor.ts'
import { Drawer, type PortLike } from '../frontend/editor/bridge.ts'
import { EditorViews, linkClickAt, pluginMarks, revealClick } from '../frontend/editor/editor.ts'
import { CoreLink } from '../frontend/editor/link.ts'
import { MarkTurns, type NextFrame } from '../frontend/editor/mark-turns.ts'
import { EditorStore } from '../frontend/editor/store.ts'
import { fakeCore, settle } from './editor-fakes.ts'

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

// The editor window's drawer over real editors, its frames run by the test and its clock standing still. reach is what each plugin holds, which a test
// changes and then tells the window core.security
async function windowOf(notes: Record<string, string> = { n1: NOTE }, frames: 'held' | 'own' = 'held') {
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
  const drawer = new Drawer(link, () => views.instances(), () => {}, { clock: () => 0 })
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
