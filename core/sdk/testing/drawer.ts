import { ChangeSet, type ChangeSpec, EditorSelection, Text } from '@codemirror/state'
import type { Capability } from '../../api/capabilities.ts'
import { type BridgeEvent, linkAt, type Mark, ownsLink } from '../../api/editor.ts'
import type { ViewSpec } from '../../api/manifest.ts'
import { shortcutOf } from '../../api/keys.ts'
import { applyOps, nodeIn, noteOn, parseDrawerCall, type UiEvent, type UiNode } from '../../api/ui.ts'
import { DRAG_TOKEN_MS, DRAG_TOKENS_PER_PLUGIN, dragTokenOf, FrameInbox, frameAsks, OpenCredit, OpenHold } from '../../api/ui-limits.ts'
import { type Image, imagesOf } from '../../frontend/editor/image.ts'
import { markdownLinkAt, noteParser, type Task, taskAt } from '../../frontend/editor/markdown.ts'
import { rowsOf, showsMarkdown, type Table, tablesOf } from '../../frontend/editor/table.ts'
import { Editor } from '../editor.ts'
import type { EnterKey } from '../../frontend/editor/row-enter.ts'
import type { Theme } from '../frame.ts'
import type { Transport } from '../transport.ts'
import { holds } from './gate.ts'
import { FakeInputs } from './inputs.ts'

// An editor page's drawer in memory, for a plugin's tests: the plugin's views and skeleton applied as the drawer would,
// notes the test opens served through the editor bridge, and events the test sends. A note is the human's when the
// test opens it as the human or presses a node carrying it, never when a plugin opened it with editor.open, which
// opens it in the background, or in front right after a click on the plugin's mark in a Markdown link. A plugin reading notes through ui.read alone hears only of the human's. It holds the plugin to its
// manifest's ui items and scopes. Edits are taken only at the note's current version with no rebase and told back as
// the note's next change. Marks are kept as sent. Where the human is goes as hetu's drawer sends it: the range a note's
// editor draws only after the plugin asked with editor.viewports and only of a note it reads, each range once. A
// command goes only when the plugin bound a key to it, with the note, its version and the selection only when it reads
// the note. A change the test types goes to a plugin that reads the note as CodeMirror's change list and moves its link,
// task, table and image marks as hetu's drawer does. A task mark draws a box where the same parse finds a task's, which the test
// clicks, and a table mark a table where it finds one the human's caret is not in, which the test places, clicks and types.
// A link click goes as hetu's drawer sends it, to the plugin while it reads the note and
// holds ui.decoration. A view the manifest draws in a frame takes the worker's posts once the test mounts its frame,
// which posts to the worker as the frame's script would and keeps what the worker posted. Its open is the human's only
// right after the test says the human pressed in the frame, one open each press, as hetu's drawer counts the presses
// main pushes, one asked with no press waiting OPEN_HOLD_MS for it. A note dragged out of it opens as the human's on a
// drop of the token it was given, once. The shortcut a view declares opens it as hetu does, focus in its input or on the
// view until that is drawn, and Escape in it closes it back to the note. Whether the input can really be seen isn't
// modelled: hetu's drawer gives one too small, see-through or covered no focus
// Text typed in an input and Enter in it, which opens the row its enter names, go as in hetu's drawer

type Body = UiEvent extends infer E ? E extends UiEvent ? Omit<E, 'v' | 'kind'> : never : never
type EditorBody = BridgeEvent extends infer E ? E extends BridgeEvent ? Omit<E, 'v' | 'kind'> : never : never
type Selection = { anchor: number, head: number }[]
// The range the note's editor draws, stamped in the order the test moved it. It goes in the note's version when sent,
// as hetu's drawer sends the range the editor still draws
type Drawn = { from: number, to: number, stamp: number }
// human: the human opened it, so ui.read reaches it. caret: where the human's is, which hetu's drawer starts at the note's
type Note = { path: string, text: Text, version: number, drawn: Drawn, human: boolean, caret: number, selection?: { anchor: number, head: number } }

// A view's frame as a test plays it. post sends data as @hetu/sdk/frame does, false when hetu's drawer would drop it.
// received is what the worker posted, oldest first, as the frame reads it. theme and onTheme are the theme as the
// frame's SDK reads it, the one changeTheme last set
export type FakeFrame = {
  post(data: unknown): boolean
  readonly received: readonly unknown[]
  theme(): Theme
  onTheme(handler: (theme: Theme) => void): void
  // The human pressed in the frame, or pressed Enter in it, so one open from the plugin's frames within
  // OPEN_GRACE_MS is theirs. The frame holds focus from then until a press anywhere else
  pressed(): void
  // Enter went down with focus where it is: a press as pressed is when this frame holds focus from a press, else
  // nothing, as hetu's drawer counts Enter only in the frame it let focus into. False when it counted nothing
  keyed(): boolean
  // The human let go of the press, which counts it from then, as for a long press
  released(): void
  // The frame's open as @hetu/sdk/frame's: the human's after pressed, or on a pressed, keyed or released within
  // OPEN_HOLD_MS after it, else the plugin's own in the background once that ran out. The wait runs on setTimeout, and a
  // Date moved past it ends it at the next press, release or open. Answers the note's instance, null while the open
  // waits or when nothing opened
  open(path: string): string | null
  // A token for dragging the note out of the frame as @hetu/sdk/frame's dragToken, null when the plugin's luoshu.read
  // doesn't reach it
  dragToken(path: string): string | null
}

// The one plugin the fake drawer serves, as the press credit names it
const SELF = 'plugin'
const openHold = () => new OpenHold(() => Date.now(), (run, ms) => {
  const timer = setTimeout(run, ms)
  return () => clearTimeout(timer)
})

class Refusal {
  readonly code: string

  constructor(code: string) {
    this.code = code
  }
}

export class FakeDrawer {
  // The client the plugin's ctx.editor and ctx.ui use, which the fake core hands to each run of the plugin anew, so a
  // stopped run's handlers hear nothing
  editor = new Editor()
  // Notes the plugin opened itself in the background, with editor.open and no link click behind it or from a frame with no
  // press, never as the human's
  readonly opened: string[] = []
  readonly marks = new Map<string, Mark[]>()
  // The version each set of marks was sent for, by instance and set
  readonly versions = new Map<string, number>()
  // The verb of each call the plugin made, oldest first
  readonly calls: string[] = []
  private granted: readonly Capability[] = []
  private views: Record<string, ViewSpec> = {}
  // A note's text in the fake core's luoshu, which a note the plugin or a pressed node opens is read from
  private luoshuText: (path: string) => string | undefined = () => undefined
  // Whether the plugin still runs, which the fake core answers
  private running: () => boolean = () => true
  private readonly trees = new Map<string, UiNode>()
  private readonly instancesOf = new Map<string, string>()
  // What the worker posted to each mounted frame
  private readonly frames = new Map<string, unknown[]>()
  // The theme the frames are offered, {} until the test changes it, and each mounted frame's way to hear a change
  private frameTheme: Theme = Object.freeze({})
  private readonly themeHeard = new Set<(theme: Theme) => void>()
  // Whether the human just pressed in one of the plugin's frames, and the drag tokens its frames were given
  private credit = openHold()
  // Whether the human just clicked a link mark of the plugin's
  private linkCredit = new OpenCredit(() => Date.now())
  // The mounted frame holding focus from the human's press in it, null for none
  private focused: string | null = null
  // The view hetu gave focus to by its shortcut, null for none
  private inView: string | null = null
  private readonly shownByShortcut = new Set<string>()
  // The text in the inputs of its views
  private readonly inputs = new FakeInputs()
  private readonly dragTokens = new Map<string, { path: string, until: number }>()
  private readonly notes = new Map<string, Note>()
  // The note in front, undefined once it closed
  private shown: string | null | undefined = null
  private toPlugin: ((message: unknown) => void) | null = null
  private n = 0
  // What the plugin's port asked for: ranges, with the stamp of the last range sent by instance. The commands it bound
  // a key to. A new port starts with none, as each run's does in hetu
  private asked = false
  private readonly sent = new Map<string, number>()
  private commands = new Set<string>()
  // The note and version of the last command sent with its note, which one edit may place the cursor in answer to
  private answering: { instance: string, version: number } | null = null
  private stamped = 0
  // Answers held back by verb and the code the next call of a verb is refused with
  private readonly held = new Map<string, (() => void)[]>()
  private readonly refusals = new Map<string, string>()
  // Notes this run of the plugin was told opened, each told closed once, as hetu's drawer does
  private readonly toldOpened = new Set<string>()

  // A client for the next run of the plugin
  fresh(): Editor {
    for (const instance of this.frames.keys()) this.credit.drop(instance)
    this.editor = new Editor()
    this.trees.clear()
    this.instancesOf.clear()
    this.frames.clear()
    this.credit = openHold()
    this.linkCredit = new OpenCredit(() => Date.now())
    this.focused = null
    this.inView = null
    this.shownByShortcut.clear()
    this.inputs.clear()
    this.dragTokens.clear()
    return this.editor
  }

  // The fake core connects it once the plugin runs, with what its manifest declares, its luoshu's notes and whether the
  // plugin still runs
  connect(
    granted: readonly Capability[], views: Record<string, ViewSpec>,
    luoshuText: (path: string) => string | undefined = () => undefined, running: () => boolean = () => true,
  ): void {
    this.granted = granted
    this.views = views
    this.luoshuText = luoshuText
    this.running = running
    this.asked = false
    this.sent.clear()
    this.toldOpened.clear()
    this.commands = new Set()
    const transport: Transport = {
      post: message => void this.serve(message),
      listen: next => {
        this.toPlugin = next
      },
    }
    this.editor.connect(transport)
    if (!this.has('ui.view')) return
    for (const view of Object.keys(views)) {
      const instance = `v${++this.n}`
      this.instancesOf.set(instance, view)
      this.emit({ topic: 'view.opened', instance, view })
    }
  }

  // The frame drawing an instance of a frame view loaded and holds its port
  mountFrame(instance: string): FakeFrame {
    const view = this.instancesOf.get(instance)
    if (view === undefined || this.views[view]?.frame === undefined) throw new Error(`no frame draws ${instance}`)
    const received: unknown[] = []
    this.frames.set(instance, received)
    this.credit.drop(instance)
    const inbox = new FrameInbox(Date.now)
    let onTheme: ((theme: Theme) => void) | null = null
    this.themeHeard.add(theme => {
      if (this.frames.get(instance) === received) onTheme?.(theme)
    })
    // Asked as the frame's SDK asks, and taken as hetu's drawer takes it
    const asks = frameAsks(() => Date.now())
    const asked = (ask: object) => asks({ v: 1, ...ask })?.ok === true && this.frames.get(instance) === received
    return {
      received,
      post: data => {
        // JSON text as the frame's SDK sends it, taken as hetu's drawer takes it, and only while the plugin holds ui.view
        const taken = inbox.take(JSON.stringify(data))
        if (!taken.ok || this.frames.get(instance) !== received || !this.has('ui.view')) return false
        this.emit({ topic: 'view.message', instance, data: taken.data })
        return true
      },
      theme: () => this.frameTheme,
      onTheme: handler => {
        onTheme = handler
      },
      pressed: () => {
        this.credit.pressed(SELF)
        this.linkCredit.pressed(null)
        this.inputs.acted()
        this.focused = instance
        this.inView = null
      },
      keyed: () => {
        if (this.focused !== instance || this.frames.get(instance) !== received) return false
        this.credit.keyed(SELF)
        this.linkCredit.pressed(null)
        this.inputs.acted()
        return true
      },
      released: () => this.credit.released(SELF),
      open: path => {
        if (!asked({ kind: 'open', path }) || !this.has('ui.view')) return null
        let opened: string | null = null
        this.credit.open(SELF, instance, (human, waited) => {
          if (waited && (!this.running() || !this.has('ui.view'))) return
          if (human) opened = waited && !this.reaches(path) ? null : this.humanOpen(path)
          else if (this.pluginOpen(path)) opened = [...this.notes].find(([, held]) => held.path === path)?.[0] ?? null
        })
        return opened
      },
      dragToken: path => {
        if (!asked({ kind: 'drag-token', ask: 0, path }) || !this.has('ui.view') || !holds(this.granted, { capability: 'luoshu.read', scope: { paths: [path] } })) return null
        const token = globalThis.crypto.randomUUID().replaceAll('-', '')
        // Its oldest goes first past the cap, as in hetu's main
        if (this.dragTokens.size >= DRAG_TOKENS_PER_PLUGIN) this.dragTokens.delete(this.dragTokens.keys().next().value as string)
        this.dragTokens.set(token, { path, until: Date.now() + DRAG_TOKEN_MS })
        return token
      },
    }
  }

  // The human pressed the shortcut a view of the plugin's declares, Mod-p say, with focus anywhere but in a frame. hetu
  // opens the view and tells the plugin view.shown, never a command. False when no view declares the key or the plugin
  // lacks ui.view or ui.command. The size told is made up
  shortcut(key: string): boolean {
    const opens = shortcutOf(this.views)
    if (opens?.key !== key || !this.has('ui.view') || !this.has('ui.command')) return false
    let instance = [...this.instancesOf].find(([, view]) => view === opens.view)?.[0]
    if (instance === undefined) {
      instance = `v${++this.n}`
      this.instancesOf.set(instance, opens.view)
      this.emit({ topic: 'view.opened', instance, view: opens.view })
    }
    if (!this.shownByShortcut.has(instance)) this.emit({ topic: 'view.shown', instance, width: 320, height: 480 })
    this.shownByShortcut.add(instance)
    this.inputs.acted()
    this.inView = instance
    this.focused = null
    return true
  }

  // Where focus is after a shortcut: in the input the view declares, on the view while its tree draws none that takes
  // text, or null once it left the view
  focusInView(): 'input' | 'view' | null {
    const opens = shortcutOf(this.views)
    if (this.inView === null || opens === null || !this.instancesOf.has(this.inView)) return null
    const node = nodeIn(this.tree(this.inView), opens.focus)
    return node?.kind === 'input' && node.disabled !== true ? 'input' : 'view'
  }

  // The human pressed Escape in the view a shortcut opened, cancelling no input method's candidate: hetu hides it, its
  // tree kept, tells the plugin view.hidden and gives the note its focus. False with focus elsewhere
  escape(): boolean {
    if (this.focusInView() === null) return false
    this.inputs.acted()
    this.emit({ topic: 'view.hidden', instance: this.inView as string })
    this.shownByShortcut.delete(this.inView as string)
    this.inView = null
    return true
  }

  // The human pressed outside the plugin's frames, on the note or in another plugin's frame. An open the plugin's frames
  // ask after it is the plugin's own, as hetu's drawer counts the presses main pushes
  pressedElsewhere(): void {
    this.inputs.acted()
    this.credit.pressed(null)
    this.linkCredit.pressed(null)
    this.focused = null
    this.inView = null
  }

  // The human picked another theme: every frame is told the page's variables as hetu's drawer tells them
  changeTheme(variables: Readonly<Record<string, string>>): void {
    this.frameTheme = Object.freeze({ ...variables })
    for (const heard of this.themeHeard) heard(this.frameTheme)
  }

  // The human dropped a drag carrying this text on the editor. A token one of the plugin's frames was given opens its
  // note as the human's once, within DRAG_TOKEN_MS and while the plugin still reads the note. Answers the note's
  // instance, null when nothing opened
  drop(text: string): string | null {
    const token = dragTokenOf(text)
    const held = token === null ? undefined : this.dragTokens.get(token)
    if (token === null || held === undefined) return null
    this.dragTokens.delete(token)
    // The fake luoshu holds no links, so the path read is the one named
    if (Date.now() > held.until || !this.has('ui.view') || !holds(this.granted, { capability: 'luoshu.read', scope: { paths: [held.path] } })) return null
    return this.humanOpen(held.path)
  }

  // An event from the drawer to the plugin
  emit(body: Body): void {
    const message = { v: 1, kind: 'event', ...body }
    queueMicrotask(() => this.toPlugin?.(message))
  }

  tree(surface: string): UiNode | null {
    return this.trees.get(surface) ?? null
  }

  instances(): { instance: string, view: string }[] {
    return [...this.instancesOf].map(([instance, view]) => ({ instance, view }))
  }

  // A note open in the editor, which the plugin hears of when it reads the note, then the range its editor draws when
  // the plugin asked for ranges: drawn, or the whole text as the editor draws a short note. by is who opened it: the
  // human, or another plugin with editor.open, in the background
  openNote(path: string, text: string, drawn?: { from: number, to: number }, by: 'human' | 'plugin' = 'human'): string {
    const instance = `n${++this.n}`
    const doc = Text.of(text.split('\n'))
    const note: Note = {
      path, text: doc, version: 0, drawn: { from: drawn?.from ?? 0, to: drawn?.to ?? doc.length, stamp: ++this.stamped }, human: by === 'human', caret: 0,
    }
    this.notes.set(instance, note)
    // With no note in front the first one opened is, whoever opened it
    if (by === 'human' || this.shown === null) this.shown = instance
    if (this.reads(note)) this.tellOpened(instance, note)
    return instance
  }

  // Told opened, then the range its editor draws
  private tellOpened(instance: string, note: Note): void {
    this.toldOpened.add(instance)
    this.tell({ topic: 'editor.opened', instance })
    this.sendRange(instance, note)
  }

  // The note in front: the one last opened as the human's or by the plugin's open right after a link click, else the first
  // opened, null before any. What shows once the note in front closed isn't modelled, so it throws
  front(): string | null {
    if (this.shown === undefined) throw new Error('the note in front closed, and what shows then is not modelled')
    return this.shown
  }

  // Whether the human opened the note, so ui.read reaches it
  isHuman(instance: string): boolean {
    return this.notes.get(instance)?.human === true
  }

  // The human clicked a node of the plugin's view, or pressed Enter on it. A node carrying a note opens that note, and
  // it counts as the human's only when the plugin reads or lists it, as hetu's drawer does, so a plugin can't name a
  // note it can't reach and read it through ui.read once clicked. Answers the note's instance, null when nothing opened
  press(instance: string, node: string): string | null {
    this.inputs.acted()
    const note = noteOn(this.tree(instance), node)
    return note === null ? null : this.humanOpen(note)
  }

  // The human typed in an input of the plugin's view, which then holds text. The plugin hears it as an input event.
  // False when the view draws no such input or it is disabled
  typeIn(instance: string, node: string, text: string): boolean {
    if (!this.inputs.typed(instance, node, text)) return false
    this.emit({ topic: 'view.event', instance, node, type: 'input', value: text })
    return true
  }

  // The human pressed Enter in an input of the plugin's view, key saying what else held, a repeat say. The plugin hears
  // submit and the note on the row the input's enter names opens as press opens one, focus going into it. Answers the
  // note's instance, null when nothing opened, as while rows older than the text are waited for: the draw that catches
  // up within 500 ms by Date opens the note then, unless the test had the human do anything since
  enterIn(instance: string, node: string, key: Partial<Omit<EnterKey, 'key' | 'isTrusted'>> = {}): string | null {
    const entered = this.inputs.entered(instance, node, this.tree(instance), key)
    if (entered === null) return null
    this.emit({ topic: 'view.event', instance, node, type: 'submit', value: entered.text })
    return this.openEntered(entered.note)
  }

  private openEntered(note: string | null): string | null {
    const opened = note === null ? null : this.humanOpen(note)
    if (opened !== null) this.inView = null
    return opened
  }

  // A note the plugin opens itself, in the background as hetu's drawer opens a plugin's: by editor.open, or from a frame
  // with no press behind it. A real read only, false when refused. A note the luoshu doesn't hold opens nothing
  private pluginOpen(path: string): boolean {
    if (!holds(this.granted, { capability: 'luoshu.read', scope: { paths: [path] } })) return false
    this.opened.push(path)
    const text = this.luoshuText(path)
    if (text !== undefined && ![...this.notes.values()].some(held => held.path === path)) this.openNote(path, text, undefined, 'plugin')
    return true
  }

  // A note the plugin opens right after the human's click on its link mark, in front but not the human's, where its
  // luoshu.read reaches and nowhere else, false when refused
  private clickedOpen(path: string): boolean {
    if (!holds(this.granted, { capability: 'luoshu.read', scope: { paths: [path] } })) return false
    const open = [...this.notes].find(([, held]) => held.path === path)?.[0]
    const text = this.luoshuText(path)
    if (open !== undefined) this.shown = open
    else if (text !== undefined) this.shown = this.openNote(path, text, undefined, 'plugin')
    return true
  }

  // A note the human opened from the plugin's view, as hetu's drawer opens it, the human's when the plugin reads or
  // lists it
  private humanOpen(path: string): string | null {
    const reaches = this.reaches(path)
    const open = [...this.notes].find(([, held]) => held.path === path)
    if (open === undefined) {
      const text = this.luoshuText(path)
      if (text === undefined) return null
      // In front though it isn't the human's for ui.read, as the row's note is in hetu's drawer
      return this.shown = this.openNote(path, text, undefined, reaches ? 'human' : 'plugin')
    }
    const [id, held] = open
    this.shown = id
    if (held.human || !reaches) return id
    // Told once, as hetu's drawer tells each plugin of a note once
    const told = this.reads(held)
    held.human = true
    if (!told && this.reads(held)) this.tellOpened(id, held)
    return id
  }

  // Whether the plugin reads or lists the path itself
  private reaches(path: string): boolean {
    return (['luoshu.read', 'luoshu.list'] as const).some(capability => holds(this.granted, { capability, scope: { paths: [path] } }))
  }

  // The note's editor draws another range of its text
  viewport(instance: string, from: number, to: number): void {
    const note = this.notes.get(instance)
    if (note === undefined) throw new Error(`no note ${instance} is open`)
    note.drawn = { from, to, stamp: ++this.stamped }
    this.sendRange(instance, note)
  }

  // The human pressed the key the plugin bound to the command, in the note when one is named. False when the plugin
  // bound no key to it, so nothing is sent
  command(command: string, instance?: string, selection: Selection = [{ anchor: 0, head: 0 }]): boolean {
    this.inputs.acted()
    if (!this.commands.has(command)) return false
    const note = instance === undefined ? undefined : this.notes.get(instance)
    this.answering = null
    if (instance !== undefined && note !== undefined && this.reads(note)) {
      this.answering = { instance, version: note.version }
      this.tell({ topic: 'editor.command', command, instance, version: note.version, selection: selection.map(range => ({ ...range })) })
    } else {
      this.tell({ topic: 'editor.command', command, instance: null })
    }
    return true
  }

  // The human Ctrl+clicked, Cmd+clicked on macOS, the character at a place or the first character of the plugin's link of
  // that id. The smallest link holding it is told, none when links of two ids tie for it, as hetu's drawer picks among
  // every plugin's links. A click on no link goes on as a plain one. One told inside a Markdown link brings the plugin's
  // next editor.open within OPEN_GRACE_MS to the front, once, until a press elsewhere, as any click here is for the
  // frames. No other plugin's marks are modelled, which in hetu's drawer end that when they share the Markdown link. False
  // when nothing is sent
  clickLink(instance: string, at: string | number): boolean {
    const note = this.notes.get(instance)
    if (note === undefined) throw new Error(`no note ${instance} is open`)
    this.pressedElsewhere()
    // Kept as sent, so a link past the text is left out here as hetu's drawer never holds one
    const sets = new Map([...this.marks].filter(([key]) => key.startsWith(`${instance} `))
      .map(([key, marks]) => [key, marks.filter(mark => mark.kind !== 'link' || mark.to <= note.text.length)]))
    const pos = typeof at === 'number' ? at : [...sets.values()].flat().find(mark => mark.kind === 'link' && mark.id === at)?.from
    const owned = new Map([[SELF, sets]])
    const hit = pos === undefined ? null : linkAt(owned, pos)
    if (pos === undefined || hit === null) return false
    this.answering = null
    if (hit === 'tied' || !this.has('ui.decoration') || !this.reads(note)) return false
    const link = markdownLinkAt(noteParser.parse(note.text.toString()), pos)
    if (link !== null && ownsLink(owned, SELF, pos, link)) this.linkCredit.pressed(SELF)
    this.tell({ topic: 'editor.link', instance, version: note.version, id: hit.id })
    return true
  }

  // The boxes the plugin's task marks draw, as hetu's drawer draws them: where its parse finds a task's marker at exactly
  // the mark's range in the text as it is now, once each, in the order of the text
  boxes(instance: string): { from: number, to: number, checked: boolean }[] {
    return this.tasks(instance).map(({ from, to, checked }) => ({ from, to, checked }))
  }

  // The human clicked the box starting at from, which turns it as hetu's drawer does: the one character swapped as the
  // human's change, told as one, and a press elsewhere for the frames and links. False when no box is drawn there
  clickBox(instance: string, from: number): boolean {
    const task = this.tasks(instance).find(each => each.from === from)
    if (task === undefined) return false
    this.pressedElsewhere()
    const { note } = this.drawnFrom(instance)
    const { caret } = note
    this.type(instance, { from: task.at, to: task.at + 1, insert: task.checked ? ' ' : 'x' })
    note.caret = caret
    return true
  }

  private tasks(instance: string): Task[] {
    const { note, marks } = this.drawnFrom(instance)
    const tree = noteParser.parse(note.text.toString())
    const drawn = new Map<number, Task>()
    for (const mark of marks) {
      const task = mark.kind === 'task' ? taskAt(tree, note.text, mark.from) : null
      if (task !== null && mark.kind === 'task' && task.to === mark.to) drawn.set(task.from, task)
    }
    return [...drawn.values()].sort((a, b) => a.from - b.from)
  }

  // The note and the marks on it drawn, none of a plugin that no longer reads it or holds ui.decoration
  private drawnFrom(instance: string): { note: Note, marks: Mark[] } {
    const note = this.notes.get(instance)
    if (note === undefined) throw new Error(`no note ${instance} is open`)
    const marks = [...this.marks].flatMap(([key, marks]) => (key.startsWith(`${instance} `) ? marks : []))
    return { note, marks: this.has('ui.decoration') && this.reads(note) ? marks : [] }
  }

  // The tables the plugin's table marks draw, as hetu's drawer draws them: where its parse finds a table at exactly the
  // mark's range in the text as it is now, once each, in the order of the text, with the text of each row's cells. Those
  // the human's caret is in show their Markdown
  tables(instance: string): { from: number, to: number, rows: string[][] }[] {
    return this.grids(instance).map(table => ({ from: table.from, to: table.to, rows: rowsOf(table).map(row => row.map(cell => cell.runs.map(run => run.text).join(''))) }))
  }

  // The human clicked the first cell of the table drawn from there, which puts the caret at its text and is a press
  // elsewhere for the frames and links. False when no table is drawn there
  clickTable(instance: string, from: number): boolean {
    const table = this.grids(instance).find(each => each.from === from)
    if (table === undefined) return false
    this.pressedElsewhere()
    this.placeCaret(instance, from + rowsOf(table)[0][0].from)
    return true
  }

  // The file of each picture the plugin's image marks are over, read from the note's text as hetu reads it, once each in
  // the order of the text: only one its luoshu.read reaches, as hetu asks before it loads one. hetu draws none yet. Whether
  // the file is there or is a picture and where the caret is aren't modelled
  images(instance: string): Image[] {
    const { note, marks } = this.drawnFrom(instance)
    return imagesOf(marks, note.text, noteParser.parse(note.text.toString()), note.path)
      .filter(({ path }) => holds(this.granted, { capability: 'luoshu.read', scope: { paths: [path] } }))
  }

  // The human's caret at a place, by a click or a key. Typing puts it after what was typed
  placeCaret(instance: string, pos: number): void {
    this.drawnFrom(instance).note.caret = pos
  }

  private grids(instance: string): Table[] {
    const { note, marks } = this.drawnFrom(instance)
    return tablesOf(marks, note.text, noteParser.parse(note.text.toString())).filter(table => !showsMarkdown(table, EditorSelection.single(note.caret), note.text.length))
  }

  // The human changed the note, its version on by one. A plugin that reads the note hears the change list unless told
  // is false, as a change lost on the way
  type(instance: string, changes: ChangeSpec, told = true): void {
    const note = this.notes.get(instance)
    if (note === undefined) throw new Error(`no note ${instance} is open`)
    this.answering = null
    this.inputs.acted()
    const set = ChangeSet.of(changes, note.text.length)
    note.text = set.apply(note.text)
    this.moveMarks(instance, set, ['link', 'task', 'table', 'image'])
    set.iterChangedRanges((_fromA, _toA, _fromB, toB) => void (note.caret = toB))
    note.version++
    if (told && this.reads(note)) this.tell({ topic: 'editor.changed', instance, version: note.version, changes: set.toJSON() })
  }

  // Marks of these kinds moved with the text, one whose text went dropped. Other marks stay as sent
  private moveMarks(instance: string, set: ChangeSet, kinds: Mark['kind'][]): void {
    for (const [key, marks] of this.marks) {
      if (!key.startsWith(`${instance} `)) continue
      this.marks.set(key, marks.flatMap((mark): Mark[] => {
        if (mark.kind === 'line' || !kinds.includes(mark.kind)) return [mark]
        const [from, to] = [set.mapPos(mark.from, 1), set.mapPos(mark.to, -1)]
        return to > from ? [{ ...mark, from, to }] : []
      }))
    }
  }

  // The note closed in the editor, told to a plugin that was told it opened, marks or none. hetu's drawer tells closed
  // too when the plugin stops reading a note, which can't happen here: a run's grants and a note's path stay
  closeNote(instance: string): void {
    if (!this.notes.delete(instance)) throw new Error(`no note ${instance} is open`)
    this.sent.delete(instance)
    if (this.shown === instance) this.shown = undefined
    if (this.toldOpened.delete(instance)) this.tell({ topic: 'editor.closed', instance })
  }

  // Holds each answer to verb, made when the call comes, until the function returned lets them go, as a slow drawer
  delay(verb: string): () => void {
    this.held.set(verb, [])
    return () => {
      const waiting = this.held.get(verb) ?? []
      this.held.delete(verb)
      for (const send of waiting) send()
    }
  }

  // Refuses the next call of verb with code
  refuseNext(verb: string, code: string): void {
    this.refusals.set(verb, code)
  }

  // Where the plugin's last edit with a selection put the cursor
  selection(instance: string): { anchor: number, head: number } | undefined {
    return this.notes.get(instance)?.selection
  }

  text(instance: string): string | null {
    return this.notes.get(instance)?.text.toString() ?? null
  }

  private has(item: string): boolean {
    return this.granted.some(granted => granted.type === item)
  }

  private tell(body: EditorBody): void {
    const message = { v: 1, kind: 'event', ...body }
    queueMicrotask(() => this.toPlugin?.(message))
  }

  // The note's range, to a plugin that asked for ranges and reads the note, unless it was sent that range already
  private sendRange(instance: string, note: Note): void {
    if (!this.asked || !this.reads(note) || note.drawn.stamp <= (this.sent.get(instance) ?? 0)) return
    this.sent.set(instance, note.drawn.stamp)
    const { from, to } = note.drawn
    this.tell({ topic: 'editor.viewport', instance, version: note.version, from, to })
  }

  // Whether the plugin reads the note: its luoshu.read on it, or its ui.read on a note the human opened
  private reads(note: Note): boolean {
    return holds(this.granted, { capability: 'luoshu.read', scope: { paths: [note.path] } })
      || (note.human && holds(this.granted, { capability: 'ui.read', scope: { paths: [note.path] } }))
  }

  private async serve(message: unknown): Promise<void> {
    const call = parseDrawerCall(JSON.stringify(message))
    const id = (message as { id?: number } | null)?.id ?? 0
    let reply: unknown
    try {
      if (call === null) throw new Refusal('invalid')
      this.calls.push(call.verb)
      const refusal = this.refusals.get(call.verb)
      if (refusal !== undefined) {
        this.refusals.delete(call.verb)
        throw new Refusal(refusal)
      }
      reply = { v: 1, kind: 'reply', id, ok: true, result: this.answer(call) }
    } catch (err) {
      reply = { v: 1, kind: 'reply', id, ok: false, refusal: { code: err instanceof Refusal ? err.code : 'failed' } }
    }
    const send = () => queueMicrotask(() => this.toPlugin?.(reply))
    const waiting = call === null ? undefined : this.held.get(call.verb)
    if (waiting === undefined) send()
    else waiting.push(send)
  }

  private answer(call: NonNullable<ReturnType<typeof parseDrawerCall>>): unknown {
    const need = (item: string) => {
      if (!this.has(item)) throw new Refusal('not-granted')
    }
    const own = (instance: string) => {
      if (!this.instancesOf.has(instance)) throw new Refusal('not-found')
    }
    const note = (instance: string) => {
      const found = this.notes.get(instance)
      if (found === undefined) throw new Refusal('not-found')
      if (!this.reads(found)) throw new Refusal('not-granted')
      return found
    }
    switch (call.verb) {
      case 'view.open': {
        need('ui.view')
        if (!Object.hasOwn(this.views, call.args.view)) throw new Refusal('not-found')
        const instance = `v${++this.n}`
        this.instancesOf.set(instance, call.args.view)
        return { instance }
      }
      case 'view.close':
        need('ui.view')
        own(call.args.instance)
        this.instancesOf.delete(call.args.instance)
        this.trees.delete(call.args.instance)
        this.frames.delete(call.args.instance)
        this.credit.drop(call.args.instance)
        return null
      case 'view.title':
        need('ui.view')
        own(call.args.instance)
        return null
      case 'view.post': {
        need('ui.view')
        own(call.args.instance)
        const view = this.views[this.instancesOf.get(call.args.instance) as string]
        if (view?.frame === undefined) throw new Refusal('not-found')
        const received = this.frames.get(call.args.instance)
        if (received === undefined) throw new Refusal('unavailable')
        // Taken from JSON text already, as the frame reads it. Nothing reaches a frame as nothing
        if (call.args.data !== undefined) received.push(call.args.data)
        return null
      }
      case 'view.bind':
        need('ui.view')
        return null
      case 'view.draw':
        need('ui.view')
        own(call.args.instance)
        return this.draw(call.args.instance, call.args.ops)
      case 'editor.open': {
        // Used up as it is asked, refused or not, as hetu's drawer counts it
        const clicked = this.linkCredit.use(SELF)
        need('ui.view')
        const { path } = call.args
        if (!(clicked ? this.clickedOpen(path) : this.pluginOpen(path))) throw new Refusal('not-granted')
        return null
      }
      case 'editor.instances':
        return { instances: [...this.notes].filter(([, held]) => this.reads(held)).map(([instance, held]) => ({ instance, path: held.path, version: held.version })) }
      case 'editor.read': {
        const held = note(call.args.instance)
        return { text: held.text.toString(), version: held.version, selection: [{ anchor: 0, head: 0 }] }
      }
      case 'editor.edit': {
        const held = note(call.args.instance)
        if (!holds(this.granted, { capability: 'ui.edit', scope: { paths: [held.path] } })) throw new Refusal('not-granted')
        const { selection } = call.args
        const asked = this.answering
        if (selection !== undefined) this.answering = null
        if (selection !== undefined && (asked?.instance !== call.args.instance || asked.version !== call.args.version)) throw new Refusal('not-granted')
        if (call.args.version !== held.version) throw new Refusal('stale')
        let changes: ChangeSet
        try {
          changes = ChangeSet.fromJSON(call.args.changes)
          if (changes.length !== held.text.length) throw new Error('another length')
        } catch {
          throw new Refusal('invalid')
        }
        // The cursor inside the range the edit changed or at its edges, as hetu's drawer takes it
        const ends: number[] = []
        changes.iterChangedRanges((_fromA, _toA, fromB, toB) => void ends.push(fromB, toB))
        if (selection !== undefined && ![selection.anchor, selection.head].every(pos => pos >= Math.min(...ends) && pos <= Math.max(...ends))) {
          throw new Refusal('invalid')
        }
        held.text = changes.apply(held.text)
        this.moveMarks(call.args.instance, changes, ['task', 'table', 'image'])
        held.caret = selection?.head ?? changes.mapPos(held.caret)
        if (selection !== undefined) held.selection = { anchor: selection.anchor, head: selection.head }
        held.version++
        this.tell({ topic: 'editor.changed', instance: call.args.instance, version: held.version, changes: changes.toJSON() })
        return { version: held.version }
      }
      case 'editor.decorate': {
        need('ui.decoration')
        const held = note(call.args.instance)
        this.marks.set(`${call.args.instance} ${call.args.set}`, call.args.marks)
        this.versions.set(`${call.args.instance} ${call.args.set}`, call.args.version)
        return { version: held.version }
      }
      case 'editor.bind':
        need('ui.command')
        this.commands = new Set(call.args.bindings.map(binding => binding.command))
        return null
      case 'editor.keystream':
        need('ui.keystream')
        return null
      // An ask sends the range of each note the plugin reads, one sent already excepted. A stop forgets what was sent
      case 'editor.viewports':
        this.asked = call.args.on
        if (!call.args.on) this.sent.clear()
        for (const [instance, note] of this.notes) this.sendRange(instance, note)
        return null
    }
  }

  private draw(instance: string, ops: Parameters<typeof applyOps>[1]): null {
    const applied = applyOps(this.trees.get(instance) ?? null, ops, { layout: false })
    if ('problem' in applied) throw new Refusal('invalid')
    this.trees.set(instance, applied.tree)
    this.openEntered(this.inputs.drawn(instance, applied.tree))
    return null
  }
}
