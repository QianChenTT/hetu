import { ChangeSet } from '@codemirror/state'
import {
  type BridgeCall, type BridgeEvent, type BridgeReply, type LinkHit, type Mark, MARKS_PER_SECOND, MAX_MARK_SETS, MAX_MARKS,
  READ_CHARS_PER_SECOND, refused, reply, type VerbNeeds, verbNeeds,
} from '../../api/editor.ts'
import type { RefusalCode } from '../../api/envelope.ts'
import { type DrawerCall, parseDrawerCall, type UiCall, uiNeeds } from '../../api/ui.ts'
import { normalKey, RESERVED_KEYS } from '../../api/keys.ts'
import { type Later, OpenCredit } from '../../api/ui-limits.ts'
import { later } from '../lib/later.ts'
import { ComposeHold } from './compose-hold.ts'
import { type CoreLink, OPEN_CALLS } from './link.ts'
import { Refusal } from './refusal.ts'
import type { SettingsValue } from './settings.ts'
import type { Layout, LayoutOptions } from './layout/layout.ts'
import { type Clicked, type UiHooks, UiPort } from './ui-port.ts'
import type { ViewBody } from './views.ts'
import type { Versions } from './versions.ts'

// The drawer's end of each plugin's port: the editor bridge as the editor window serves it. Main hands the page one
// port per running plugin holding a ui item, named with the plugin and its incarnation, so no plugin sets the owner of
// what arrives. Every message is text the relay in the worker host page already held to the plugin's cap and rate.
// Before serving anything about a note the drawer asks the core what the plugin reaches there, through gate.reach,
// and keeps the answers for the plugin itself and for open notes until core.security or core.status says something
// changed. The drawer holds no power of its own: a plugin reaches through it only what the gate gives that plugin. Views and the layout's skeleton come on the
// same port, served by UiPort

// An open note as the drawer serves it. The page's editor implements it
export type Instance = {
  readonly id: string
  // The note's path, the new one once hetu moved the note
  path: string
  readonly versions: Versions
  text(): string
  selection(): { anchor: number, head: number }[]
  // Whether the human composes with an input method in the note's view, from the composition's start
  composing(): boolean
  // A plugin's edit as one transaction, kept apart in undo, with the cursor it places. The page's update then pushes it
  // to versions. text() has it at once. With no cursor placed, the marks may be drawn on it and the caret settled only by
  // the next frame, as setMarks draws
  apply(changes: ChangeSet, plugin: string, selection?: { anchor: number, head: number }): void
  // Replaces the owner's set of that name, drawn by the next frame, or by a timer when none comes. Until then text() and
  // selection() go by those drawn
  setMarks(owner: string, set: string, marks: Mark[]): void
  clearMarks(owner: string): void
}

export type PortLike = {
  postMessage(message: unknown): void
  close(): void
  onmessage: ((event: { data: unknown }) => void) | null
}

// read is the plugin's luoshu.read and uiRead its ui.read, which counts only for a note the human opened
type Reach = { read: boolean, edit: boolean, uiRead: boolean, list: boolean, verbs: readonly string[] }
const none: Reach = Object.freeze({ read: false, edit: false, uiRead: false, list: false, verbs: Object.freeze([]) })
// What a reach the core refused or failed to answer is: it fails closed like none for every send, but says nothing of what
// the plugin may do, so a check that finds it takes nothing back
const unanswered: Reach = Object.freeze({ read: false, edit: false, uiRead: false, list: false, verbs: Object.freeze([]) })

// A range of a note's text its editor draws, in the version it was drawn at, stamped in the order the page told them
type Drawn = { version: number, from: number, to: number, stamp: number }

// The nodes one plugin's draws may have the drawer look at in a second, past which a draw answers throttled
export const NODES_PER_SECOND = 200_000
// How long after the human's key a plugin's edit may still place the cursor in answer to it
export const ANSWER_MS = 1000
// How long the drawer waits to ask again about a plugin's own reach the core did not answer, doubled at each busy
// answer up to the cap, as a client backs off from HTTP 429 or gRPC RESOURCE_EXHAUSTED
export const RETRY_MS = 250
export const RETRY_CAP_MS = 4000

const noHooks: UiHooks = { drawn() {}, changed() {}, arranged() {}, showNote() {}, focusOpened() {}, post: () => 'unavailable', open: async () => {} }
const noSettings = (): SettingsValue => ({ theme: null, favorites: [], keyOwners: {} })

type Connection = {
  readonly plugin: string
  readonly incarnation: number
  readonly port: PortLike
  bindings: Map<string, string>
  keystream: boolean
  // Whether it asked for the range each editor draws and the stamp of the last range it was sent, by instance
  viewports: boolean
  readonly ranges: Map<string, number>
  // The instances it holds marks on
  readonly marked: Set<string>
  // How many marks each of its sets holds, by instance
  readonly sets: Map<string, Map<string, number>>
  // The instances it was told opened and not yet closed, so one the human opens after it connected is told once and each
  // opened gets one closed
  readonly told: Set<string>
  // What it had the drawer do in the second that started at start
  spent: { start: number, marks: number, chars: number, nodes: number }
  // The last command the human invoked through its binding, which one edit may place the cursor in answer to: its note,
  // version and selection and when the key came. Any other key, a binding changed, a refused edit with a cursor and
  // ANSWER_MS gone close it, as a move of the caret or a change does at the edit. sent says the command went naming the
  // note, which no edit may answer before
  answering: { instance: string, version: number, selection: string, at: number, sent: boolean } | null
}

export class Drawer {
  private readonly link: CoreLink
  private readonly instances: () => Iterable<Instance>
  private readonly edited: (instance: string, plugin: string) => void
  private readonly connections = new Map<string, Connection>()
  private reaches = new Map<string, Promise<Reach>>()
  // The instances the human opened, the only ones ui.read reaches
  private readonly human = new Set<string>()
  // The range each open instance's editor draws as the page last told it, with the version it was measured at and a
  // stamp, so a plugin is sent each range once
  private readonly viewports = new Map<string, Drawn>()
  private stamped = 0
  // The open a click on a link mark gives its plugin, by the rule the frames' presses have, with the last such click.
  // marks answers whether the plugin reads the note clicked in and holds ui.decoration, at the click as the first
  private readonly credit: OpenCredit
  private click: Clicked & { readonly owner: string, readonly marks: () => Promise<boolean>, readonly first: Promise<boolean> } | null = null
  private readonly mac: boolean
  private readonly clock: () => number
  private readonly timer: (ms: number, run: () => void) => void
  private readonly settings: () => SettingsValue
  // The plugins' edits held while the human composes in a note
  private readonly composeHold: ComposeHold
  // The shortcuts main was told last, as JSON
  private toldShortcuts = '[]'
  private tellingShortcuts = false
  readonly ui: UiPort

  // mac says Mod is Cmd, as the page names keys. timer runs a function after a wait. later runs the timers a held edit is refused by, on the clock's time
  constructor(
    link: CoreLink,
    instances: () => Iterable<Instance>,
    edited: (instance: string, plugin: string) => void,
    options: {
      mac?: boolean, clock?: (() => number) | undefined, later?: Later | undefined, timer?: (ms: number, run: () => void) => void, ui?: { settings: () => SettingsValue, hooks: UiHooks, layout?: ((options: LayoutOptions) => Layout) | undefined },
    } = {},
  ) {
    this.link = link
    this.instances = instances
    this.edited = edited
    this.mac = options.mac ?? false
    this.clock = options.clock ?? (() => performance.now())
    this.timer = options.timer ?? ((ms, run) => void setTimeout(run, ms))
    this.credit = new OpenCredit(this.clock)
    this.settings = options.ui?.settings ?? noSettings
    this.composeHold = new ComposeHold(this.clock, options.later ?? later)
    this.ui = new UiPort({
      send: (owner, body) => this.tellOwner(owner, body),
      reach: (owner, path) => path === undefined ? new Promise(resolve => this.withCurrentReach(owner, undefined, resolve)) : this.reachOf(owner, path),
      turn: owner => link.turn(owner, OPEN_CALLS),
      hooks: options.ui?.hooks ?? noHooks,
      layout: options.ui?.layout,
      normal: key => normalKey(key, this.mac),
      reserved: key => RESERVED_KEYS.includes(key),
    })
  }

  // core.status comes on the shell's subscription
  start(): void {
    this.link.on('core.security', () => this.forget())
    this.link.on('core.status', () => this.forget())
    void this.link.subscribe(['core.security'])
  }

  connect(plugin: string, incarnation: number, port: PortLike): void {
    const held = this.connections.get(plugin)
    if (held !== undefined && held.incarnation > incarnation) {
      port.close()
      return
    }
    if (held !== undefined) this.drop(held)
    const conn: Connection = {
      plugin, incarnation, port, bindings: new Map(), answering: null, keystream: false, viewports: false, ranges: new Map(), marked: new Set(), sets: new Map(), told: new Set(),
      spent: { start: this.clock(), marks: 0, chars: 0, nodes: 0 },
    }
    this.connections.set(plugin, conn)
    port.onmessage = event => {
      if (typeof event.data === 'string' && this.connections.get(plugin) === conn) void this.serve(conn, event.data)
    }
    this.hold(conn, this.reaches, RETRY_MS)
    for (const instance of this.instances()) void this.tell(conn, instance, { topic: 'editor.opened', instance: instance.id })
  }

  end(plugin: string, incarnation: number): void {
    const held = this.connections.get(plugin)
    if (held === undefined || held.incarnation !== incarnation) return
    this.drop(held)
    this.connections.delete(plugin)
  }

  opened(instance: Instance): void {
    for (const conn of this.connections.values()) void this.tell(conn, instance, { topic: 'editor.opened', instance: instance.id })
  }

  // The human opened the instance from a node of via naming the note. Every human open comes through a plugin's node,
  // so it counts only when via reads or lists the note itself, or a plugin could draw a button naming any note and read
  // it through ui.read once clicked. A note a plugin opened isn't the human's. Plugins that read it only through ui.read
  // hear of it now
  async humanOpened(instance: Instance, via: string): Promise<void> {
    if (this.human.has(instance.id) || typeof via !== 'string') return
    const named = await this.reachOf(via, instance.path)
    if (!named.read && !named.list) return
    if (this.find(instance.id) !== instance || this.human.has(instance.id)) return
    this.human.add(instance.id)
    for (const conn of this.connections.values()) void this.tell(conn, instance, { topic: 'editor.opened', instance: instance.id })
  }

  // The note closed, told once the instance is no longer among the open ones, so no answer still on its way tells it
  // opened again
  closed(instance: string): void {
    this.human.delete(instance)
    this.viewports.delete(instance)
    for (const conn of this.connections.values()) {
      conn.marked.delete(instance)
      conn.sets.delete(instance)
      this.tellClosed(conn, instance)
    }
  }

  // A note a frame of the plugin's opens with no press of the human's behind it, held to the item and the live port its
  // worker's editor.open is held to, then opened as that one is
  async frameOpen(plugin: string, path: string): Promise<void> {
    const conn = this.connections.get(plugin)
    if (conn === undefined) throw new Refusal('stopped')
    if (!(await this.reachOf(plugin)).verbs.includes(uiNeeds['editor.open'])) throw new Refusal('not-granted')
    if (!this.live(conn)) throw new Refusal('stopped')
    await this.ui.pluginOpen(plugin, path)
  }

  // Whether a note a frame of the plugin's asked for, and waited for the human's press to open, may still open: held to
  // the item and the live port frameOpen is held to, and to reaching the note as humanOpened counts an open
  async frameReaches(plugin: string, path: string): Promise<boolean> {
    const conn = this.connections.get(plugin)
    if (conn === undefined) return false
    const reach = await this.reachOf(plugin, path)
    return this.live(conn) && reach.verbs.includes(uiNeeds['editor.open']) && (reach.read || reach.list)
  }

  // The human's composition in the instance ended, or its view went: the plugins' edits held for it go on in order.
  // Outside saves held for the note share this release through the page's releaseHeld hook, which tells the notes after
  releaseHeld(instance: string): void {
    this.composeHold.release(instance)
  }

  // A change the instance applied, already pushed to its versions
  changed(instance: Instance, changes: ChangeSet): void {
    const version = instance.versions.version
    const json = changes.toJSON()
    for (const conn of this.connections.values()) {
      void this.tell(conn, instance, { topic: 'editor.changed', instance: instance.id, version, changes: json })
    }
  }

  // The editor of the instance draws another range of its text. Each plugin that asked for ranges and reads the note
  // hears it. One told of the note later hears the last range with editor.opened, one that asks later at its ask
  viewport(instance: Instance, from: number, to: number): void {
    const range = { version: instance.versions.version, from, to, stamp: ++this.stamped }
    this.viewports.set(instance.id, range)
    for (const conn of this.connections.values()) {
      if (conn.viewports) void this.tellRange(conn, instance, range)
    }
  }

  // A key in the editor, named as keys.ts names it, after the core keys. The plugin bound to it hears its command while
  // the reach at the send holds ui.command, with the note's instance, the selection at the key and its version only
  // when it reads the note. True says the key was taken. A key two plugins bind goes to the one the human picked in the
  // views menu, else to neither. A shortcut a view declares counts as its plugin's binding, and hetu opens that view
  // itself, telling the plugin no command (D-930).
  // Otherwise each plugin holding the key stream that reads the note hears the key. Either one naming the note is an
  // event about it, so a plugin never told the note opened hears that first. Each is judged on an answer no newer
  // core.security came during
  key(instance: string | null, key: string): boolean {
    if (RESERVED_KEYS.includes(key)) return false
    const open = instance === null ? undefined : this.find(instance)
    this.closeAnswering()
    const owner = this.ownerOf(key)
    if (owner !== undefined && this.ui.shortcut(owner.plugin) === key) return this.ui.openByShortcut(owner.plugin)
    if (owner !== undefined) {
      const conn = owner
      const command = conn.bindings.get(key) as string
      // Where the human was when the key came, sent once the core says the plugin reads the note
      const at = open === undefined ? undefined : { version: open.versions.version, selection: open.selection() }
      const answering = open === undefined || at === undefined ? null : { instance: open.id, version: at.version, selection: JSON.stringify(at.selection), at: this.clock(), sent: false }
      conn.answering = answering
      // Nothing goes and no edit answers the key unless the reach at the send holds ui.command, the note's when a note is
      // open and the plugin's own when none is. A reach the core did not answer holds none
      const send = (reach: Reach): void => {
        if (!this.live(conn)) return
        if (!reach.verbs.includes('ui.command')) {
          if (conn.answering === answering) conn.answering = null
          return
        }
        const body: EventBody = open !== undefined && at !== undefined && this.readsWith(reach, open) && this.tellOpenedFirst(conn, open, reach)
          ? { topic: 'editor.command', command, instance: open.id, ...at }
          : { topic: 'editor.command', command, instance: null }
        conn.port.postMessage(JSON.stringify(event(body)))
        if (answering !== null && body.instance !== null) answering.sent = true
      }
      this.withCurrentReach(conn.plugin, open?.path, send)
      return true
    }
    if (open === undefined) return false
    for (const conn of this.connections.values()) {
      if (!conn.keystream) continue
      this.withCurrentReach(conn.plugin, open.path, reach => {
        if (this.live(conn) && this.readsWith(reach, open) && reach.verbs.includes('ui.keystream') && this.tellOpenedFirst(conn, open, reach)) {
          conn.port.postMessage(JSON.stringify(event({ topic: 'editor.key', instance: open.id, key })))
        }
      })
    }
    return false
  }

  // A Ctrl+click, Cmd+click on macOS, on a link mark the page took, the human's input as a key is. The owner of the link
  // hears it with the note's version at the click only while it reads the note and holds ui.decoration, checked at the
  // send. A tie tells no one. human says the click gives the owner one open in front, never the human's own for ui.read,
  // and whether the note may take focus. null gives none
  linkClicked(instance: string, hit: LinkHit | 'tied', human: 'focus' | 'stay' | null = null): void {
    this.closeAnswering()
    this.acted('press')
    if (hit === 'tied') return
    const open = this.find(instance)
    const conn = this.connections.get(hit.owner)
    if (open === undefined || conn === undefined) return
    const body: EventBody = { topic: 'editor.link', instance, version: open.versions.version, id: hit.id }
    void this.reachOf(conn.plugin, open.path).then(reach => {
      if (reach.verbs.includes('ui.decoration')) void this.tell(conn, open, body)
    })
    if (human === null) return
    const marks = async () => {
      const reach = await this.reachOf(conn.plugin, open.path)
      return reach.verbs.includes('ui.decoration') && this.readsWith(reach, open)
    }
    this.click = { owner: conn.plugin, place: human, marks, first: marks() }
    this.credit.pressed(conn.plugin)
  }

  // The plugin stopped or may mark no more, so a click on its link gives it nothing, an open still reading included
  private endClick(plugin: string): void {
    this.credit.forget(plugin)
    if (this.click?.owner === plugin) this.click.place = 'behind'
  }

  // What the human did after a click on a link mark. A press anywhere ends the open it gave. One still reading its
  // note goes behind the others. With a key typed the note takes no focus, so no typing follows into it
  acted(how: 'press' | 'key'): void {
    if (how === 'press') this.credit.pressed(null)
    if (this.click !== null && this.click.place !== 'behind') this.click.place = how === 'press' ? 'behind' : 'stay'
  }

  // Closes every plugin's window to place the cursor in answer to a command, on the human's key or click or a binding
  // changed
  private closeAnswering(): void {
    for (const conn of this.connections.values()) conn.answering = null
  }

  // A key while focus is in a view instance, after the core keys: the view's own binding, then the global ones
  viewKey(instance: string, key: string): boolean {
    if (RESERVED_KEYS.includes(key)) return false
    return this.ui.viewKey(instance, key) || this.key(null, key)
  }

  // The plugins a key belongs to, by a binding or the shortcut a view of theirs declares
  private boundTo(key: string): Connection[] {
    return [...this.connections.values()].filter(conn => conn.bindings.has(key) || this.ui.shortcut(conn.plugin) === key)
  }

  // The one a key goes to: the only one it belongs to or, among more, the one the human picked
  private ownerOf(key: string): Connection | undefined {
    const bound = this.boundTo(key)
    const picked = this.settings().keyOwners[key]
    return bound.length === 1 ? bound[0] : bound.find(conn => conn.plugin === picked)
  }

  // The shortcuts that open a view now, each its owner's
  private shortcutKeys(): string[] {
    return [...this.connections.values()].flatMap(conn => {
      const key = this.ui.shortcut(conn.plugin)
      return key !== null && this.ownerOf(key) === conn ? [key] : []
    }).sort()
  }

  // Main told the shortcuts it takes out of plugins' frames, whose keys the page never hears, whenever they changed. One
  // at a time, so keys bound again and again are told as they stand once the last was answered
  tellShortcuts(): void {
    if (this.tellingShortcuts) return
    const keys = this.shortcutKeys()
    const text = JSON.stringify(keys)
    if (text === this.toldShortcuts) return
    this.toldShortcuts = text
    this.tellingShortcuts = true
    void this.link.call('editor.shortcuts', { keys }).then(() => (this.tellingShortcuts = false)).then(() => this.tellShortcuts())
  }

  // A shortcut main took out of a plugin's frame. It opens its view or nothing: a key that is only a binding by now fires
  // no command, since none is passed on from another plugin's frame
  shortcutKey(key: string): boolean {
    return this.shortcutKeys().includes(key) && this.key(null, key)
  }

  // The keys two plugins bind or declare, which fire for neither until the human picks an owner
  conflicts(): { key: string, plugins: string[] }[] {
    const keys = new Set([...this.connections.values()].flatMap(conn => [...conn.bindings.keys(), this.ui.shortcut(conn.plugin) ?? []].flat()))
    return [...keys].map(key => ({ key, plugins: this.boundTo(key).map(conn => conn.plugin).sort() })).filter(({ plugins }) => plugins.length > 1)
  }

  // Something changed what plugins may reach: ask again, and take back what a plugin no longer reaches
  forget(): void {
    this.reaches = new Map()
    for (const conn of this.connections.values()) void this.recheck(conn)
  }

  // Gives a plugin that just connected the views its reach holds. A reach the core did not answer holds nothing back and
  // is asked again after a wait. An answer a newer core.security came during is left to that one's check
  private hold(conn: Connection, asked: Map<string, Promise<Reach>>, wait: number): void {
    void this.reachOf(conn.plugin).then(reach => {
      if (!this.live(conn)) return
      if (reach === unanswered) this.retry(conn, asked, wait, next => this.hold(conn, asked, next))
      else if (this.reaches === asked) {
        this.ui.held(conn.plugin, reach.verbs)
        this.tellShortcuts()
      }
    })
  }

  // Runs again after the wait with the next, longer one, while the plugin's port lives and no newer core.security came,
  // whose own check then asks
  private retry(conn: Connection, asked: Map<string, Promise<Reach>>, wait: number, again: (next: number) => void): void {
    if (this.reaches !== asked) return
    this.timer(wait, () => {
      if (this.live(conn) && this.reaches === asked) again(Math.min(wait * 2, RETRY_CAP_MS))
    })
  }

  // A note the plugin no longer reads is told closed, so once it reads the note again it hears editor.opened, reads the
  // text afresh and hears the range drawn then. A check overtaken by a newer core.security leaves told and what the
  // plugin holds to the newer.
  // A reach about the plugin itself the core did not answer takes nothing back and is asked again after a wait: its
  // views stay, every call is still held to the reach at the call and every key to the reach at the send
  private async recheck(conn: Connection, wait = RETRY_MS): Promise<void> {
    const asked = this.reaches
    const held = await this.reachOf(conn.plugin)
    if (!this.live(conn)) return
    if (held === unanswered) this.retry(conn, asked, wait, next => void this.recheck(conn, next))
    else {
      if (this.reaches !== asked) return
      this.ui.held(conn.plugin, held.verbs)
      if (!held.verbs.includes('ui.decoration')) this.endClick(conn.plugin)
      if (!held.verbs.includes('ui.command')) [conn.bindings, conn.answering] = [new Map(), null]
      if (!held.verbs.includes('ui.keystream')) conn.keystream = false
      this.tellShortcuts()
    }
    for (const id of [...conn.marked]) {
      const instance = this.find(id)
      const reach = instance === undefined ? none : await this.reachOf(conn.plugin, instance.path)
      if (!this.live(conn) || reach === unanswered || (instance !== undefined && this.readsWith(reach, instance) && reach.verbs.includes('ui.decoration'))) continue
      instance?.clearMarks(conn.plugin)
      conn.marked.delete(id)
      conn.sets.delete(id)
    }
    for (const instance of [...this.instances()]) {
      const reach = await this.reachOf(conn.plugin, instance.path)
      if (!this.live(conn) || this.reaches !== asked) return
      if (reach === unanswered) continue
      if (this.readsWith(reach, instance)) void this.tell(conn, instance, { topic: 'editor.opened', instance: instance.id })
      else this.tellClosed(conn, instance.id)
    }
  }

  // The one place editor.closed goes from: the note closed or the plugin stopped reading it. Only a plugin told the note
  // opened hears it, once, by the instance alone. It asks for no reach, since a plugin that lost its read is told too and
  // learns no more than that the instance it knew ended for it
  private tellClosed(conn: Connection, instance: string): void {
    conn.ranges.delete(instance)
    if (conn.told.delete(instance)) conn.port.postMessage(JSON.stringify(event({ topic: 'editor.closed', instance })))
  }

  private drop(conn: Connection): void {
    conn.port.onmessage = null
    conn.port.close()
    this.ui.ended(conn.plugin)
    this.link.ended(conn.plugin)
    this.endClick(conn.plugin)
    for (const id of conn.marked) this.find(id)?.clearMarks(conn.plugin)
    conn.marked.clear()
    conn.sets.clear()
    conn.bindings = new Map()
    conn.keystream = false
    conn.viewports = false
    conn.ranges.clear()
    this.tellShortcuts()
  }

  private live(conn: Connection): boolean {
    return this.connections.get(conn.plugin) === conn
  }

  private find(id: string): Instance | undefined {
    for (const instance of this.instances()) if (instance.id === id) return instance
    return undefined
  }

  private reachOf(plugin: string, path?: string): Promise<Reach> {
    const key = path === undefined ? plugin : `${plugin}\u0000${path}`
    let asked = this.reaches.get(key)
    if (asked === undefined) {
      const asking = this.reaches
      // An answer the core refused or failed to give, or gave in a shape that can't be read, isn't kept, so the next ask
      // goes to the core again
      const dropUnanswered = (): Reach => {
        if (asking.get(key) === asked) asking.delete(key)
        return unanswered
      }
      asked = this.link.call('gate.reach', path === undefined ? { plugin } : { plugin, path }).then(got => {
        if (!got.ok) return dropUnanswered()
        const { read, edit, uiRead, list, verbs } = got.result as Reach
        return {
          read: read === true, edit: edit === true, uiRead: uiRead === true, list: list === true, verbs: Array.isArray(verbs) ? verbs : [],
        }
      }).catch(dropUnanswered)
      // Kept for the plugin's own reach and for an open note's, which events ask for over and over. One for a path a plugin
      // only named would stay until the next core.security, however many it names
      if (path === undefined || [...this.instances()].some(instance => instance.path === path)) this.reaches.set(key, asked)
    }
    return asked
  }

  // Gives use the reach as the latest core.security has it, on the note at path or, with none, the plugin's own: an
  // answer a newer core.security came during is asked again, so a grant taken back while the core answered never lets
  // anything go
  private withCurrentReach(plugin: string, path: string | undefined, use: (reach: Reach) => void): void {
    const asked = this.reaches
    void this.reachOf(plugin, path).then(reach => {
      if (this.reaches !== asked) this.withCurrentReach(plugin, path, use)
      else use(reach)
    })
  }

  // Whether a plugin with this reach reads the instance: its luoshu.read on the note, or its ui.read on a note the human
  // opened
  private readsWith(reach: Reach, instance: Instance): boolean {
    return reach.read || (reach.uiRead && this.human.has(instance.id))
  }

  // An event about an instance, to the plugin only when it reads the note. editor.opened goes once and brings the last
  // range the editor drew to a plugin that asked for ranges. Any event to a plugin not yet told the note opened brings
  // editor.opened first. An event held back for a reach that says no tells the plugin the note closed, and it hears
  // editor.opened again once it reads the note: at the next check, or now when a newer core.security came while the core
  // answered. A reach the core did not answer holds the event back and tells nothing closed. A newer core.security while the
  // core answered asks again before anything goes
  private async tell(conn: Connection, instance: Instance, body: EventBody): Promise<void> {
    const asked = this.reaches
    const reach = await this.reachOf(conn.plugin, instance.path)
    if (!this.live(conn) || reach === unanswered) return
    if (this.reaches !== asked && this.readsWith(reach, instance)) {
      void this.tell(conn, instance, body)
      return
    }
    if (!this.readsWith(reach, instance)) {
      this.tellClosed(conn, instance.id)
      if (this.reaches !== asked && this.find(instance.id) === instance) void this.tell(conn, instance, { topic: 'editor.opened', instance: instance.id })
      return
    }
    const opening = body.topic === 'editor.opened'
    if (opening && conn.told.has(instance.id)) return
    if (!this.tellOpenedFirst(conn, instance, reach)) return
    if (!opening) conn.port.postMessage(JSON.stringify(event(body)))
  }

  // A plugin that reads the note with this reach and was never told it opened hears that now, with the last range drawn,
  // before any event about the note. False when the note closed while the core was answering: no opened goes for it,
  // which no closed would pair, and nothing else naming it goes either
  private tellOpenedFirst(conn: Connection, instance: Instance, reach: Reach): boolean {
    if (conn.told.has(instance.id)) return true
    if (this.find(instance.id) !== instance) return false
    conn.told.add(instance.id)
    conn.port.postMessage(JSON.stringify(event({ topic: 'editor.opened', instance: instance.id })))
    this.sendRange(conn, instance, reach, this.viewports.get(instance.id))
    return true
  }

  private async tellRange(conn: Connection, instance: Instance, range: Drawn | undefined): Promise<void> {
    if (range === undefined) return
    const reach = await this.reachOf(conn.plugin, instance.path)
    // A plugin that reads the note and was never told it opened hears that first, as any event about the note brings it
    if (this.live(conn) && !conn.told.has(instance.id) && this.readsWith(reach, instance)) {
      void this.tell(conn, instance, { topic: 'editor.opened', instance: instance.id })
      return
    }
    this.sendRange(conn, instance, reach, range)
  }

  // A range the instance's editor drew, to a plugin that asked for ranges, was told the note opened and reads it with
  // this reach. A range no newer than the last it was sent doesn't go, so none goes twice or out of order. The range
  // the editor still draws goes with the note's version now: the page tells each change of its ends, a change that
  // shifts them included, so changes since left it where it was. An older one goes with the version it was drawn at
  private sendRange(conn: Connection, instance: Instance, reach: Reach, range: Drawn | undefined): void {
    if (range === undefined || !this.live(conn) || !conn.viewports || !conn.told.has(instance.id)) return
    if (!this.readsWith(reach, instance) || range.stamp <= (conn.ranges.get(instance.id) ?? 0)) return
    conn.ranges.set(instance.id, range.stamp)
    const { from, to } = range
    const version = this.viewports.get(instance.id) === range ? instance.versions.version : range.version
    conn.port.postMessage(JSON.stringify(event({ topic: 'editor.viewport', instance: instance.id, version, from, to })))
  }

  // A ui event to an owner's live port
  private tellOwner(owner: string, body: ViewBody): void {
    const conn = this.connections.get(owner)
    if (conn !== undefined) conn.port.postMessage(JSON.stringify({ v: 1, kind: 'event', ...body }))
  }

  private async serve(conn: Connection, text: string): Promise<void> {
    const call = parseDrawerCall(text)
    if (call === null) {
      conn.answering = null
      const id = idOf(text)
      if (id !== null) this.send(conn, refused(id, 'invalid'))
      return
    }
    let answer: BridgeReply
    try {
      answer = reply(call.id, await this.answer(conn, call))
    } catch (err) {
      answer = refused(call.id, err instanceof Refusal ? err.code : 'failed')
    }
    this.send(conn, answer)
  }

  private send(conn: Connection, message: BridgeReply): void {
    if (this.live(conn)) conn.port.postMessage(JSON.stringify(message))
  }

  // What a call answers. Throws a Refusal with its code
  private async answer(conn: Connection, call: DrawerCall): Promise<unknown> {
    const { plugin } = conn
    if (Object.hasOwn(uiNeeds, call.verb)) {
      const item = uiNeeds[call.verb as UiCall['verb']]
      // Counted as it is asked and used up by it, refused or not, so one asked before the click never follows it
      const click = call.verb === 'editor.open' && this.credit.use(plugin) ? this.click : null
      if (!(await this.reachOf(plugin)).verbs.includes(item)) throw new Refusal('not-granted')
      const clicked = click !== null && await click.first && await click.marks() ? click : null
      if (!this.live(conn)) throw new Refusal('stopped')
      // A draw is refused before it applies once the second's nodes are spent or its operations could spend the rest:
      // each may walk the whole tree. It is charged for what it looked at after
      if (call.verb === 'view.draw') {
        this.spend(conn, 0, 0)
        const others = call.args.ops.filter(each => each.op !== 'tree').length
        if (conn.spent.nodes + others * this.ui.surfaces.size(plugin, call.args.instance) > NODES_PER_SECOND) throw new Refusal('throttled')
      }
      return this.ui.answer(plugin, call as UiCall, nodes => {
        conn.spent.nodes += nodes
      }, clicked)
    }
    return this.answerEditor(conn, call as BridgeCall)
  }

  private async answerEditor(conn: Connection, call: BridgeCall): Promise<unknown> {
    const needs = verbNeeds[call.verb]
    const { plugin } = conn
    if (needs.ui !== null && !(await this.reachOf(plugin)).verbs.includes(needs.ui)) throw new Refusal('not-granted')
    switch (call.verb) {
      case 'editor.instances': {
        const listed: { instance: string, path: string, version: number }[] = []
        for (const instance of this.instances()) {
          if (this.readsWith(await this.reachOf(plugin, instance.path), instance)) listed.push({ instance: instance.id, path: instance.path, version: instance.versions.version })
        }
        return { instances: listed }
      }
      case 'editor.read': {
        const instance = await this.reached(plugin, call.args.instance, needs)
        const text = instance.text()
        this.spend(conn, 0, text.length)
        return { text, version: instance.versions.version, selection: instance.selection() }
      }
      case 'editor.decorate': {
        const instance = await this.reached(plugin, call.args.instance, needs)
        const { set, marks } = call.args
        // The plugin's sets on this note with this one replaced, held to the caps across sets
        const sets = new Map(conn.sets.get(instance.id) ?? [])
        sets.delete(set)
        if (marks.length > 0) sets.set(set, marks.length)
        const total = [...sets.values()].reduce((sum, count) => sum + count, 0)
        if (sets.size > MAX_MARK_SETS || total > MAX_MARKS) throw new Refusal('invalid')
        const mapped = instance.versions.mapMarks(marks, call.args.version)
        if (mapped === null) throw new Refusal('stale')
        if (!this.live(conn)) throw new Refusal('stopped')
        this.spend(conn, marks.length, 0)
        instance.setMarks(plugin, set, mapped)
        conn.sets.set(instance.id, sets)
        conn.marked.add(instance.id)
        return { version: instance.versions.version }
      }
      case 'editor.edit': {
        const { selection } = call.args
        const asked = selection === undefined ? null : conn.answering
        if (selection !== undefined) conn.answering = null
        const instance = await this.reached(plugin, call.args.instance, needs)
        let changes: ChangeSet
        try {
          changes = ChangeSet.fromJSON(call.args.changes)
        } catch {
          throw new Refusal('invalid')
        }
        await this.waitOutComposition(plugin, instance, needs)
        if (selection !== undefined) {
          const late = asked === null || this.clock() - asked.at > ANSWER_MS
          if (late || !asked.sent || asked.instance !== instance.id || asked.version !== call.args.version) throw new Refusal('not-granted')
          if (instance.versions.version !== call.args.version) throw new Refusal('stale')
          if (JSON.stringify(instance.selection()) !== asked.selection) throw new Refusal('not-granted')
        }
        const rebased = instance.versions.rebase(changes, call.args.version)
        if (rebased === 'stale') throw new Refusal('stale')
        if (selection !== undefined && !within(rebased, selection)) throw new Refusal('invalid')
        if (!this.live(conn)) throw new Refusal('stopped')
        instance.apply(rebased, plugin, selection)
        this.edited(instance.id, plugin)
        return { version: instance.versions.version }
      }
      case 'editor.bind': {
        const bindings = call.args.bindings.map(binding => [normalKey(binding.key, this.mac), binding.command] as const)
        if (bindings.some(([key]) => RESERVED_KEYS.includes(key))) throw new Refusal('invalid')
        this.closeAnswering()
        conn.bindings = new Map(bindings)
        this.tellShortcuts()
        return null
      }
      case 'editor.keystream':
        conn.keystream = call.args.on
        return null
      // An ask sends the range each note it reads is drawn at now, one it was sent already excepted. A stop forgets what
      // was sent, so the next ask sends the ranges of then
      case 'editor.viewports':
        conn.viewports = call.args.on
        if (!call.args.on) conn.ranges.clear()
        if (call.args.on) for (const instance of this.instances()) void this.tellRange(conn, instance, this.viewports.get(instance.id))
        return null
    }
  }

  // Charges the plugin's second for marks drawn and text read, throttled past either budget or once the nodes its draws
  // looked at passed theirs. A new second starts afresh
  private spend(conn: Connection, marks: number, chars: number): void {
    const now = this.clock()
    if (now - conn.spent.start >= 1000) conn.spent = { start: now, marks: 0, chars: 0, nodes: 0 }
    const over = conn.spent.marks + marks > MARKS_PER_SECOND || conn.spent.chars + chars > READ_CHARS_PER_SECOND
    if (over || conn.spent.nodes > NODES_PER_SECOND) throw new Refusal('throttled')
    conn.spent.marks += marks
    conn.spent.chars += chars
  }

  // An edit to a note the human composes in, or one behind an edit held there, waits until the composition ended. It is
  // refused throttled past the cap or once held HELD_MS in all. After each wait it is judged again on what the gate gives
  // now, the ui verb and the note's reach as the edit's first checks, and refused with what they answer. One that finds a
  // new composition begun while the gate answered waits again. The rest of the edit's checks run after, on the text as
  // the composition left it
  private async waitOutComposition(plugin: string, instance: Instance, needs: VerbNeeds): Promise<void> {
    const since = this.clock()
    while (instance.composing() || this.composeHold.holds(instance.id)) {
      if (await this.composeHold.wait(plugin, instance.id, since) === 'throttled') throw new Refusal('throttled')
      if (needs.ui !== null && !(await this.reachOf(plugin)).verbs.includes(needs.ui)) throw new Refusal('not-granted')
      if (await this.reached(plugin, instance.id, needs) !== instance) throw new Refusal('not-found')
    }
  }

  // The open instance, once the plugin reads its note, for an edit holds ui.edit on it and still holds the verb's ui item:
  // its own reach goes ahead of this check, so the recheck after a take-back may be done, with nothing left to clear it
  private async reached(plugin: string, id: string, { edit, ui }: VerbNeeds): Promise<Instance> {
    const instance = this.find(id)
    if (instance === undefined) throw new Refusal('not-found')
    const reach = await this.reachOf(plugin, instance.path)
    if (!this.readsWith(reach, instance) || (edit && !reach.edit) || (ui !== null && !reach.verbs.includes(ui))) throw new Refusal('not-granted')
    // The note may have closed while the core answered
    if (this.find(id) !== instance) throw new Refusal('not-found')
    return instance
  }
}

// Whether a selection lies inside the range an edit changed or at its edges, in the text after the edit
function within(changes: ChangeSet, selection: { anchor: number, head: number }): boolean {
  let [from, to] = [Infinity, -Infinity]
  changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
    ;[from, to] = [Math.min(from, fromB), Math.max(to, toB)]
  })
  return [selection.anchor, selection.head].every(pos => pos >= from && pos <= to)
}

type EventBody = BridgeEvent extends infer E ? E extends BridgeEvent ? Omit<E, 'v' | 'kind'> : never : never

function event(body: EventBody): BridgeEvent {
  return { v: 1, kind: 'event', ...body } as BridgeEvent
}

// The id of a call the drawer couldn't read, so its caller hears invalid rather than waiting
function idOf(text: string): number | null {
  try {
    const value = JSON.parse(text) as { id?: unknown } | null
    const id = value?.id
    return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : null
  } catch {
    return null
  }
}
