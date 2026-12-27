// The plugins of a state, on the editor window's page. hidden-marks runs its own built worker (hetu-plugins, `dist/worker.js`) in
// a Web Worker, on the port the worker host page would give it, answered by the fake core, and its drawer port goes to the
// real page by window.postMessage as the preload does. Every other plugin is a stand-in: no worker, the
// bench opens the port, draws a pane saying so and nothing more, or leaves it to a frame where the state asks for one (pane.html). The bench's hand is a plugin with no view that opens
// notes in the background, as any plugin's `editor.open` does
import { defaultLimits } from '../../core/api/limits.ts'
import { RELAY_LIMITS } from '../../core/api/rate.ts'
import type { FakeCore } from './fake-core.ts'
import { HAND, loaded, params, REAL, sink, state, tell } from './bridge.ts'

const limits = Object.fromEntries(RELAY_LIMITS.map(name => [name, defaultLimits[name]]))

type Wire = Record<string, unknown>

function dropDrawer(plugin: string, port: MessagePort): void {
  // As the preload hands main's port to the page
  window.postMessage({ hetu: 'drawer', plugin, incarnation: 1 }, location.origin, [port])
}

class WorkerPlugin {
  private readonly id: string
  private readonly core: FakeCore
  private readonly worker: Worker
  private readonly port: MessagePort
  private connected = false
  // Settles once the worker has started and its drawer is with the page, before the worker draws
  readonly handed: Promise<void>
  private hand: () => void = () => {}
  private fail: (error: Error) => void = () => {}

  constructor(core: FakeCore, id: string) {
    this.handed = new Promise((resolve, reject) => { this.hand = resolve; this.fail = reject })
    this.core = core
    this.id = id
    this.worker = new Worker(`/plugins/${id}/worker.js`)
    this.worker.addEventListener('error', event => {
      console.error(`bench: the ${id} worker failed`, event.message)
      // Rejects the start, so the bench's end marker carries the plugin and the look run names it and not a 60 s timeout
      this.fail(new Error(`the ${id} worker failed: ${event.message}`))
    })
    const { port1, port2 } = new MessageChannel()
    this.worker.postMessage({ v: 1, kind: 'port', limits }, [port2])
    this.port = port1
    port1.onmessage = event => this.heard(event.data)
    sink(id, message => this.post(message))
    const requires = core.plugins.get(id)?.manifest.requires ?? []
    this.post({ v: 1, kind: 'init', id, incarnation: 1, deps: Object.fromEntries(requires.map(dep => [dep, 'ready'])) })
  }

  private post(message: Wire): void {
    this.port.postMessage(JSON.stringify(message))
  }

  private heard(data: unknown): void {
    if (typeof data !== 'string') return
    const message = JSON.parse(data) as Wire
    if (message.kind === 'ready') return this.ready()
    if (message.kind !== 'call' || typeof message.id !== 'number' || typeof message.action !== 'string') return
    const id = message.id
    void this.core.call(this.id, message.action, message.args).then(({ events, reply }) => {
      tell(this.core, events)
      this.post({ v: 1, kind: 'reply', id, callId: `bench-${this.id}-${id}`, ...reply })
    })
  }

  // The plugins manager hands the page a port for a worker holding a ui item once it runs
  private ready(): void {
    if (this.connected) return
    this.connected = true
    const { port1, port2 } = new MessageChannel()
    this.worker.postMessage({ v: 1, kind: 'drawer' }, [port1])
    dropDrawer(this.id, port2)
    this.hand()
  }
}

// A port to the drawer with no worker behind it
class Port {
  readonly id: string
  private readonly port: MessagePort
  private n = 0

  constructor(id: string, heard: (message: Wire, port: Port) => void) {
    this.id = id
    const { port1, port2 } = new MessageChannel()
    this.port = port1
    port1.onmessage = event => {
      if (typeof event.data !== 'string') return
      heard(JSON.parse(event.data) as Wire, this)
    }
    dropDrawer(id, port2)
  }

  call(verb: string, args: Wire): void {
    this.port.postMessage(JSON.stringify({ v: 1, kind: 'call', id: ++this.n, verb, args }))
  }
}

// What a stand-in's pane shows: a few plain lines that look like what the plugin would put there, so a note can be judged beside a
// pane that isn't empty. They are invented and labelled as the bench's, one line at the top says so
const PANES: Record<string, string[]> = {
  'file-explorer': ['Home.md', 'Projects/', 'Alpha/', 'Plan.md', 'Spec.md', 'Beta/', 'Reference/', 'Journal/', 'Reading list/', 'Inbox/'],
  search: ['3 hits for "plan"', 'Home.md', '  the plan', 'Plan.md', '  # Alpha plan', '2026-12-01.md', '  See the plan'],
  links: ['Linked from 2', 'Home.md', 'Links to 2', 'Plan.md'],
  footnotes: ['2 footnotes', '1  The first note', '2  A second note, with a longer line that wraps'],
  images: ['1 image', 'assets/diagram.png'],
  'note-history': ['Today', '  10:42  saved', '  09:15  saved', 'Yesterday', '  17:03  saved', '  11:20  restored a draft'],
}

// A stand-in's pane: that it is one, then lines like what the plugin would put there
function drawnPane(instance: string, id: string, lines: string[], input?: string): Wire {
  const text = (nodeId: string, content: string, style: Record<string, string> = {}) => ({ id: nodeId, kind: 'text', text: content, style })
  return {
    instance,
    ops: [{
      op: 'tree',
      root: {
        id: 'root',
        kind: 'box',
        style: { padding: '12px 2ch', color: 'var(--hetu-color-fg)' },
        children: [
          { id: 'l', kind: 'box', style: { padding: '0 0 8px 0' }, children: [text('label', `bench stand-in: ${id} frame`, { color: 'var(--hetu-color-muted)' })] },
          // What a view with a shortcut is typed in
          ...(input === undefined ? [] : [{ id: input, kind: 'input', value: '', style: { width: '100%', height: '24px' } }]),
          ...lines.map((line, at) => ({ id: `line${at}`, kind: 'box', children: [text(`t${at}`, line)] })),
        ],
      },
    }],
  }
}

// The page opens each view a plugin declares once its port is there (views.ts openFirst) and the stand-in draws each. `drawn`
// settles once the page has answered every one of those draws
const ports = new Map<string, Port>()
// A call a stand-in makes of its own, for a test
Object.assign(window, { benchCall: (id: string, verb: string, args: Wire) => ports.get(id)?.call(verb, args) })

// What the page told each stand-in of its views, in order, for a test
const heard: string[] = []
Object.assign(window, { benchHeard: heard })

function standIn(core: FakeCore, id: string, title: string): Promise<void> {
  const manifest = core.plugins.get(id)?.manifest
  const framed = state.frames?.includes(id) === true
  let waiting = !framed && manifest?.capabilities?.some(each => each.type === 'ui.view') === true ? Object.keys({ ...manifest.views, ...state.adds?.[id] }).length : 0
  let answered: () => void = () => {}
  const drawn = new Promise<void>(resolve => { answered = resolve })
  if (waiting === 0) answered()
  const port = new Port(id, (message, port) => {
    if (message.kind === 'reply' && --waiting === 0) answered()
    if (typeof message.topic === 'string') heard.push([id, message.topic, message.width, message.height].filter(each => each !== undefined).join(' '))
    if (!framed && message.topic === 'view.opened' && typeof message.instance === 'string') {
      const opens = state.declares?.[`${id}/${String(message.view)}`]?.opens as { focus: string } | undefined
      port.call('view.draw', drawnPane(message.instance, id, PANES[id] ?? [title], opens?.focus))
    }
  })
  ports.set(id, port)
  return drawn
}

// The bench's hand: notes opened in the background in the order given, as a plugin's editor.open does
export async function openNotes(paths: string[]): Promise<void> {
  const hand = new Port(HAND, () => {})
  await new Promise(resolve => setTimeout(resolve, 300))
  for (const path of paths) {
    hand.call('editor.open', { path })
    await new Promise(resolve => setTimeout(resolve, 250))
  }
}

// Starts the state's plugins. Settles once each worker has started with its drawer handed to the page and each stand-in's views
// are drawn, the plugins' start and their first draw, so a run waiting on it reads the page after them and not before
export async function startPlugins(): Promise<void> {
  const core = await loaded
  // ?start=ms holds the plugins back that long, a slow start for a test to make
  const delay = Number(params.get('start') ?? 0)
  if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay))
  const drawn: Promise<void>[] = []
  for (const id of state.plugins) {
    if (REAL.includes(id)) drawn.push(new WorkerPlugin(core, id).handed)
    else drawn.push(standIn(core, id, 'The pane is a bench stand-in'))
  }
  await Promise.all(drawn)
}
