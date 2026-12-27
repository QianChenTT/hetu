// The preload's bridge with the fake core behind it, the one seam between the editor page and main (window-bridge.ts). It
// hands each call to the fake core, which keeps the notes folder in memory from the state named in ?state=, then sends the events
// the call raised and its reply in that order. The same fake core answers each plugin worker's port (plugins.ts), and a
// change one makes is told to the window and to the other plugins that subscribed. A reload starts the state again.
// Imported before page.ts, which reads window.hetu as it loads
import type { WindowBridge } from '../../core/frontend/preload/window-bridge.ts'
import { FakeCore, type CoreEvent, type Manifest, type PluginInfo } from './fake-core.ts'
import { states } from './states.ts'
import { startMaximized, tellWindow, windowAction } from './window.ts'

export const params = new URLSearchParams(location.search)
export const stateName = params.get('state') ?? 'fresh'
export const state = states[stateName]
if (state === undefined) throw new Error(`no bench state ${stateName}`)

// What each plugin is: its manifest as built (read only from hetu-plugins), and whether its own worker runs here or the bench
// stands in. Only hidden-marks runs for real, since it draws marks in the note and no pane. Every pane is a stand-in
export const REAL = ['hidden-marks']
export const HAND = 'bench'
const handManifest: Manifest = {
  id: HAND,
  name: 'Bench hand',
  version: '0.0.0',
  entries: {},
  capabilities: [{ type: 'luoshu.read', paths: ['**'] }, { type: 'ui.view' }],
}

type Manifests = Record<string, Manifest>
export const loaded: Promise<FakeCore> = fetch('/plugins/manifests.json').then(async got => {
  const manifests = await got.json() as Manifests
  const infos: PluginInfo[] = [
    ...state.plugins.map(id => {
      const manifest = manifests[id]
      if (manifest === undefined) throw new Error(`no manifest for ${id}`)
      return { manifest, real: REAL.includes(id) }
    }),
    { manifest: handManifest, real: false },
  ]
  const core = new FakeCore(state, infos)
  // Another site than the page's, so the browser gives it a process of its own
  core.frameUrl = plugin => `http://localhost:${location.port}/pane.html?plugin=${plugin}`
  core.onUnmodelled = (caller, action) => unmodelled(`${caller}: ${action}`)
  return core
})

// Each place a message to a caller goes: the window's bridge, each plugin's port
const sinks = new Map<string, (message: Record<string, unknown>) => void>()
export const sink = (caller: string, send: (message: Record<string, unknown>) => void) => void sinks.set(caller, send)
const sequence = new Map<string, number>()

export function tell(core: FakeCore, events: CoreEvent[]): void {
  for (const event of events) {
    for (const caller of core.subscribers(event)) {
      const send = sinks.get(caller)
      if (send === undefined) continue
      const next = (sequence.get(caller) ?? 0) + 1
      sequence.set(caller, next)
      // Each message on a turn of its own, as IPC delivers them
      setTimeout(() => send({ v: 1, kind: 'event', seq: next, ...event }), 0)
    }
  }
}

// What main sends this window alone, outside any subscription: the window's own state after a window action
export function toWindow(topic: string, fields: Record<string, unknown> = {}): void {
  const send = sinks.get('window')
  if (send === undefined) return
  const next = (sequence.get('window') ?? 0) + 1
  sequence.set('window', next)
  setTimeout(() => send({ v: 1, kind: 'event', seq: next, topic, ...fields }), 0)
}

// A line the bench draws for each action it refuses, so a gap shows on screen, and the list a look run fails on
const lines = new Set<string>()
function unmodelled(what: string): void {
  console.warn(`bench: not modelled: ${what}`)
  if (lines.has(what)) return
  lines.add(what)
  Object.assign(window, { benchUnmodelled: [...lines] })
  const draw = () => {
    let box = document.getElementById('bench-unmodelled')
    if (box === null) {
      box = document.createElement('div')
      box.id = 'bench-unmodelled'
      Object.assign(box.style, {
        position: 'fixed', left: '4px', bottom: '4px', zIndex: '99', font: '11px ui-monospace, monospace', background: '#ffe9a8', color: '#222',
        padding: '2px 6px', border: '1px solid #b8860b', pointerEvents: 'none', maxWidth: '60vw',
      })
      document.body.append(box)
    }
    box.textContent = `bench: not modelled: ${[...lines].join(', ')}`
  }
  if (document.body === null) document.addEventListener('DOMContentLoaded', draw)
  else draw()
}

// Each call the window made, by its action and its key, which a test counts
const calls: string[] = []
Object.assign(window, { benchCalls: calls })

// The calls the window sends wait on the manifests, then are answered one at a time in the order sent
let queue: Promise<void> = Promise.resolve()

type Call = { kind?: unknown, id?: unknown, action?: unknown, args?: unknown }

export const bridge: WindowBridge = {
  send(message) {
    const call = message as Call
    if (call.kind !== 'call' || typeof call.id !== 'number' || typeof call.action !== 'string') return
    const { id, action, args } = call as { id: number, action: string, args: unknown }
    calls.push(`${action} ${(args as { key?: unknown } | undefined)?.key ?? ''}`.trim())
    queue = queue.then(async () => {
      // Main's own, taken before the router as the window way's actions are (window.ts)
      if (windowAction(action, toWindow)) {
        deliver({ v: 1, kind: 'reply', id, callId: `bench-${id}`, ok: true, result: null })
        return
      }
      const core = await loaded
      const { events, reply } = await core.call('window', action, args)
      tell(core, events)
      deliver({ v: 1, kind: 'reply', id, callId: `bench-${id}`, ...reply })
      if (action === 'events.subscribe') tellWindow((args as { topics: string[] }).topics, toWindow)
    })
  },
  listen(listener) {
    listeners.push(listener)
  },
}

const listeners: ((message: unknown) => void)[] = []
const deliver = (message: unknown) => setTimeout(() => listeners.forEach(listener => listener(message)), 0)
sink('window', message => deliver(message))
if (state.maximized === true) startMaximized()

// The page starts itself on the bridge it finds, with the columns. A state in the grid leaves it none and starts it by hand
// (frame.ts)
if (state.grid !== true) (window as unknown as { hetu: WindowBridge }).hetu = bridge
