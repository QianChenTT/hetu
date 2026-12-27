import type { BridgeEvent, BridgeResults, ChangeJson, EditorVerb, Mark } from '../api/editor.ts'
import type { UiVerb } from '../api/ui.ts'
import type { RefusalCode } from '../api/envelope.ts'
import { VERSION } from '../api/version.ts'
import { Refused } from './refused.ts'
import type { Transport } from './transport.ts'

// A worker's side of its port to the editor page's drawer: the editor bridge, shaped like CodeMirror, and the ui verbs
// ctx.ui sends on the same port. The runtime hands a new port for each editor page load and none while no editor page is
// open or the plugin holds no ui item, so every call answers unavailable then, but a bind, which is kept and resolves.
// The drawer checks every call against what the gate gives the plugin
export type EditorTopic = 'opened' | 'closed' | 'changed' | 'command' | 'key' | 'viewport' | 'link'

export type EditorClient = {
  // The open notes the plugin reads
  instances(): Promise<BridgeResults['editor.instances']['instances']>
  read(instance: string): Promise<BridgeResults['editor.read']>
  // Replaces the plugin's set of marks of that name, made for version and mapped to the text as it is now. A task mark,
  // { kind: 'task', from, to } over a task's '- [ ] ', has hetu draw its box and turn it on the human's click, told as a
  // change. It draws only where hetu's own parse finds that task at exactly that range, and a hetu older than it refuses
  // the whole call invalid. A table mark, { kind: 'table', from, to } from a GFM table's first row to its last, has hetu
  // draw the table from the text under the same rules, its Markdown shown while the caret is in it. An
  // image mark, { kind: 'image', from, to } over a picture's '![](x.png)', names no file: hetu reads it from the text and
  // draws the picture when the plugin's luoshu.read reaches it, the text otherwise, its Markdown shown while the caret is
  // in it or at its edges
  decorate(instance: string, version: number, set: string, marks: Mark[]): Promise<void>
  // A change list as CodeMirror's ChangeSet.toJSON writes it, made for version and rebased over what changed since. A
  // selection places the cursor after it, taken only in answer to the command the human just invoked on that note at
  // its version and inside the range the edit changed. Refused throttled once the plugin's edits took 100 ms of
  // the page's time in a second, with the note left as it was and nothing tried again by itself: the same edit made a second
  // later is taken, or refused stale when the text it touches changed meanwhile. One edit in answer to each key's command
  // and each change of the human's, made for the version it came with, is never refused for this, for their newest two
  edit(instance: string, version: number, changes: ChangeJson, selection?: { anchor: number, head: number }): Promise<{ version: number }>
  // Starts or stops key events, each key pressed in a note the plugin reads. Needs ui.keystream
  keystream(on: boolean): Promise<void>
  // Asks for the range each open note's editor draws as viewport events, of the notes the plugin reads, or stops them
  viewports(on: boolean): Promise<void>
  // Replaces every binding. The command named comes back as a command event. With no editor page it resolves, the
  // bindings kept and sent once one connects, so resolving doesn't say a page took them. A plugin that holds no ui item
  // never gets a page, so its bindings are never sent. A connected page that refuses them rejects. A page that refuses
  // them on connect says nothing. Asked as a page goes, it waits for the next one
  bind(bindings: { key: string, command: string }[]): Promise<void>
  // Opens a note in the editor in the background: it takes no focus and shows only when no note is shown, and the open
  // never counts as the human's, so a plugin reading notes through ui.read alone never hears of it. Needs ui.view and
  // luoshu.read on the path and on the note it resolves to, a list or ui.read grant isn't enough. For the human's own
  // open, draw the node the human clicks with drag: { type: 'note', value: path }. A click on it, or Enter on it, opens
  // the note and shows it, and it counts as the human's when the plugin reads or lists the path. The first open asked
  // within 500 ms of the human's Ctrl+click, Cmd+click on macOS, on a link mark inside a Markdown link, [text](target),
  // holding no other plugin's link mark brings the note to the front with the caret in it. ui.read still never hears of
  // it. Used up refused or not, ended by a press elsewhere
  open(path: string): Promise<void>
  on(topic: EditorTopic, handler: (event: BridgeEvent) => void): void
}

type Verb = EditorVerb | UiVerb
// Events held before start ran. Past it the rest are dropped, as a start that hangs would otherwise hold them all
const MAX_HELD_EVENTS = 1000
// Kept and sent on each new port, so with no page to answer they resolve
const BINDS: ReadonlySet<Verb> = new Set<Verb>(['editor.bind', 'view.bind'])
type Waiting = { verb: Verb, resolve: (value: unknown) => void, reject: (error: Refused) => void }

export class Editor implements EditorClient {
  private transport: Transport | null = null
  private id = 0
  private readonly pending = new Map<number, Waiting>()
  private readonly handlers = new Map<string, ((event: never) => void)[]>()
  private readonly connected: (() => void)[] = []
  // Events that came before the plugin's start ran, which registers its handlers. Null once released
  private held: unknown[] | null = null
  // What a new port is told again: the last bindings, the key stream and the ask for ranges
  private bindings: { key: string, command: string }[] | null = null
  private keystreamOn = false
  private ranges = false

  // A port to a new editor page load. A bind in flight on the last one resolves, every other call fails unavailable
  connect(transport: Transport): void {
    this.transport = transport
    const waiting = [...this.pending.values()]
    this.pending.clear()
    for (const call of waiting) {
      if (BINDS.has(call.verb)) call.resolve(undefined)
      else call.reject(new Refused('unavailable', call.verb))
    }
    transport.listen(message => {
      if (this.transport === transport) this.heard(message)
    })
    // Rejected when this page refuses them, so it runs without the bindings until the next connect sends them again
    if (this.bindings !== null) this.send('editor.bind', { bindings: this.bindings }).catch(() => {})
    // Rejected when this page goes too or refuses it, so it sends no keys until the next connect asks again
    if (this.keystreamOn) this.send('editor.keystream', { on: true }).catch(() => {})
    // Rejected when this page goes too or refuses it, so it sends no viewport ranges until the next connect asks again
    if (this.ranges) this.send('editor.viewports', { on: true }).catch(() => {})
    for (const hook of this.connected) hook()
  }

  // Holds events until release, so the first view.opened reaches the handlers start registers. The port
  // comes with the worker's start, often before start runs
  hold(): void {
    this.held ??= []
  }

  release(): void {
    const waiting = this.held ?? []
    this.held = null
    for (const message of waiting) this.dispatch(message as { topic: string })
  }

  // Told on each new port, after the bindings went again
  onConnect(hook: () => void): void {
    this.connected.push(hook)
  }

  async open(path: string): Promise<void> {
    await this.send('editor.open', { path })
  }

  // Any verb on the port, for ctx.ui
  call(verb: Verb, args: unknown): Promise<unknown> {
    return this.send(verb, args)
  }

  // A handler for any topic, the ui's among them
  listen<E>(topic: string, handler: (event: E) => void): void {
    const list = this.handlers.get(topic) ?? []
    list.push(handler as (event: never) => void)
    this.handlers.set(topic, list)
  }

  instances(): Promise<BridgeResults['editor.instances']['instances']> {
    return this.send('editor.instances', undefined).then(result => (result as BridgeResults['editor.instances']).instances)
  }

  read(instance: string): Promise<BridgeResults['editor.read']> {
    return this.send('editor.read', { instance }) as Promise<BridgeResults['editor.read']>
  }

  async decorate(instance: string, version: number, set: string, marks: Mark[]): Promise<void> {
    await this.send('editor.decorate', { instance, version, set, marks })
  }

  edit(instance: string, version: number, changes: ChangeJson, selection?: { anchor: number, head: number }): Promise<{ version: number }> {
    const args = selection === undefined ? { instance, version, changes } : { instance, version, changes, selection: { anchor: selection.anchor, head: selection.head } }
    return this.send('editor.edit', args) as Promise<{ version: number }>
  }

  async bind(bindings: Parameters<EditorClient['bind']>[0]): Promise<void> {
    this.bindings = bindings.map(binding => ({ key: binding.key, command: binding.command }))
    await this.send('editor.bind', { bindings: this.bindings })
  }

  async keystream(on: boolean): Promise<void> {
    this.keystreamOn = on
    await this.send('editor.keystream', { on })
  }

  async viewports(on: boolean): Promise<void> {
    this.ranges = on
    await this.send('editor.viewports', { on })
  }

  on(topic: EditorTopic, handler: (event: BridgeEvent) => void): void {
    this.listen(`editor.${topic}`, handler)
  }

  private send(verb: Verb, args: unknown): Promise<unknown> {
    const transport = this.transport
    if (transport === null) return BINDS.has(verb) ? Promise.resolve(undefined) : Promise.reject(new Refused('unavailable', verb))
    const id = ++this.id
    return new Promise((resolve, reject) => {
      this.pending.set(id, { verb, resolve, reject })
      try {
        transport.post({ v: VERSION, kind: 'call', id, verb, args })
      } catch {
        this.pending.delete(id)
        reject(new Refused('invalid', verb))
      }
    })
  }

  private heard(message: unknown): void {
    if (typeof message !== 'object' || message === null) return
    const got = message as { kind?: unknown, id?: unknown, ok?: unknown, result?: unknown, refusal?: { code?: unknown }, topic?: unknown }
    if (got.kind === 'reply' && typeof got.id === 'number') {
      const waiting = this.pending.get(got.id)
      if (waiting === undefined) return
      this.pending.delete(got.id)
      if (got.ok === true) waiting.resolve(got.result)
      else waiting.reject(new Refused((typeof got.refusal?.code === 'string' ? got.refusal.code : 'failed') as RefusalCode, waiting.verb))
      return
    }
    if (got.kind !== 'event' || typeof got.topic !== 'string') return
    if (this.held !== null) {
      if (this.held.length < MAX_HELD_EVENTS) this.held.push(message)
      return
    }
    this.dispatch(got as { topic: string })
  }

  private dispatch(got: { topic: string }): void {
    for (const handler of this.handlers.get(got.topic) ?? []) {
      try {
        handler(got as never)
      } catch (err) {
        console.error(`hetu: a handler for ${got.topic} threw`, err)
      }
    }
  }
}
