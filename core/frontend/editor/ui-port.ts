import type { RefusalCode } from '../../api/envelope.ts'
import { shortcutOf } from '../../api/keys.ts'
import type { LayoutState, NodeEventType, Payload, UiCall, UiNode } from '../../api/ui.ts'
import type { Arrangement } from './layout/arrange.ts'
import { type Layout, type LayoutOptions, startLayout } from './layout/layout.ts'
import { Refusal } from './refusal.ts'
import { Surfaces } from './surfaces.ts'
import { type ViewBody, ViewList } from './views.ts'

// The ui half of each plugin's port to the drawer: views drawn by their owners, placed by the drawer's own layout. The
// Drawer reads every message, checks the plugin holds the item the verb needs and hands the call here with the owner
// main named. Every event the human makes goes to the owner of the surface it happened in and no other, the
// skeleton's to the layout

// What the page does with what plugins send
export type UiHooks = {
  // A surface changed: draw it again
  drawn(owner: string, surface: string): void
  // Views came or went, or the layout drawing the window changed
  changed(): void
  // The layout's arrangement changed, to keep in the window's settings
  arranged(arrangement: Arrangement): void
  // The human clicked the tab of an open note
  showNote(instance: string): void
  // hetu opened a view by its shortcut: focus goes to the input its manifest names, or to the view or the page's title
  // without it, never staying in the note
  focusOpened(instance: string, node: string): void
  // A frame view's message from its owner's worker
  post(owner: string, instance: string, data: unknown): RefusalCode | null
  // Opens a note in the editor with the window's own read, once the plugin's reach was checked on the path it named.
  // reads says whether the plugin reads the path the luoshu resolved. A no opens nothing. With clicked the note goes
  // where it says, else in the background. Neither is the human's open
  open(path: string, reads: (resolved: string) => Promise<boolean>, clicked: Clicked | null): Promise<void>
}

// Where a note goes that a plugin opens right after the human's click on its link mark: to the front with focus, to the
// front without it or behind the others. It is read once the note is, since what the human did since moves it
export type Clicked = { place: 'focus' | 'stay' | 'behind' }

export type UiReach = { read: boolean, list: boolean, verbs: readonly string[] }

// The surface a layout draws its skeleton on
export const SKELETON = 'layout'
// The owner the drawer's own layout draws its skeleton under: hetu, which no plugin id can be
export const LAYOUT_OWNER = 'hetu'

type Options = {
  send(owner: string, body: ViewBody): void
  // The owner's reach on a path, or with none its own as the latest change of grants has it
  reach(owner: string, path?: string): Promise<UiReach>
  // Room for the calls an open makes, waited for. False when too much of the owner's waits already
  turn(owner: string): Promise<boolean>
  hooks: UiHooks
  // What lays out the windows in place of hetu's columns
  layout?: ((options: LayoutOptions) => Layout) | undefined
  // A binding's key as the page names keys, and whether the drawer keeps it for itself
  normal(key: string): string
  reserved(key: string): boolean
}

export class UiPort {
  readonly surfaces = new Surfaces()
  readonly views: ViewList
  private readonly options: Options
  private readonly layout: Layout
  // Owners connected holding ui.view
  private readonly viewers = new Set<string>()
  // Owners among them holding ui.command too, whose view hetu opens by its shortcut
  private readonly shortcuts = new Set<string>()
  private readonly bindings = new Map<string, Map<string, string>>()
  // What the human did in each owner's views, still waiting on its reach, and how many times each owner's port ended
  private readonly pending = new Map<string, Promise<void>>()
  private readonly ends = new Map<string, number>()
  private lastState = ''
  // The window, its views and its notes as the last state said, without the sizes of what the layout drew. refusedFor is
  // what they were as the layers refused the layout's places
  private lastAsked = ''
  private refusedFor: string | null = null
  // Told the keys an owner's views bound, named the page's way, each time they change
  onBindings: ((owner: string, keys: string[]) => void) | null = null

  constructor(options: Options) {
    this.options = options
    this.views = new ViewList((owner, body) => options.send(owner, body))
    this.layout = (options.layout ?? startLayout)({
      draw: tree => this.drawSkeleton(tree),
      save: arrangement => options.hooks.arranged(arrangement),
      showNote: instance => options.hooks.showNote(instance),
    })
  }

  // The owner of the skeleton drawing the window, once the layout drew one. Until then, and when it can't, the drawer
  // draws its plain layout, so a layout that throws or whose skeleton is refused never leaves a blank window
  drawing(): string | null {
    return this.surfaces.tree(LAYOUT_OWNER, SKELETON) !== null ? LAYOUT_OWNER : null
  }

  // The arrangement the window's settings held, which the layout draws from
  arrangementLoaded(saved: unknown): void {
    this.arrange(layout => layout.loaded(saved))
  }

  // The owner's port came, or what it holds changed. What it no longer holds is taken back
  held(owner: string, verbs: readonly string[]): void {
    const view = verbs.includes('ui.view')
    if (view && !this.viewers.has(owner)) {
      this.viewers.add(owner)
      this.views.connected(owner, true)
      this.options.hooks.changed()
    } else if (!view && this.viewers.has(owner)) {
      this.viewers.delete(owner)
      this.dropViews(owner)
    }
    if (view && verbs.includes('ui.command')) this.shortcuts.add(owner)
    else this.shortcuts.delete(owner)
  }

  ended(owner: string): void {
    this.ends.set(owner, (this.ends.get(owner) ?? 0) + 1)
    this.viewers.delete(owner)
    this.shortcuts.delete(owner)
    this.dropViews(owner)
    this.surfaces.drop(owner)
  }

  // What the layout plans from. Handed on only when it changed since the last, and after its places were refused only once
  // more than the plain layout's own sizes did, or the two would draw in turn for good. Places that were laid since end that
  state(state: LayoutState): void {
    this.lastAsked = JSON.stringify({ ...state, slots: null })
    if (this.lastAsked === this.refusedFor && this.drawing() === null) return
    this.refusedFor = null
    const text = JSON.stringify(state)
    if (text === this.lastState) return
    this.lastState = text
    this.arrange(layout => layout.state(state))
  }

  // A call the Drawer read and checked the item of. spend charges the nodes a draw looked at to the plugin's second.
  // clicked is the human's click an editor.open follows
  async answer(owner: string, call: UiCall, spend: (nodes: number) => void, clicked: Clicked | null = null): Promise<unknown> {
    switch (call.verb) {
      case 'view.open': {
        const opened = this.views.open(owner, call.args.view)
        if (!opened.startsWith('v')) throw new Refusal(opened as RefusalCode)
        this.options.hooks.changed()
        // An owner asking for a view is the layout's to place
        this.openView(opened, 'plugin')
        return { instance: opened }
      }
      case 'view.close': {
        this.own(owner, call.args.instance)
        this.views.close(owner, call.args.instance)
        this.surfaces.dropSurface(owner, call.args.instance)
        this.options.hooks.changed()
        return null
      }
      case 'view.title': {
        this.own(owner, call.args.instance)
        this.views.title(owner, call.args.instance, call.args.title)
        this.options.hooks.drawn(owner, call.args.instance)
        return null
      }
      case 'view.draw': {
        this.own(owner, call.args.instance)
        const applied = this.surfaces.apply(owner, call.args.instance, call.args.ops, false)
        if ('refusal' in applied) throw new Refusal(applied.refusal)
        spend(applied.visited)
        this.options.hooks.drawn(owner, call.args.instance)
        return null
      }
      case 'view.post': {
        this.own(owner, call.args.instance)
        const refusal = this.options.hooks.post(owner, call.args.instance, call.args.data)
        if (refusal !== null) throw new Refusal(refusal)
        return null
      }
      case 'view.bind': {
        const bound = call.args.bindings.map(binding => [this.options.normal(binding.key), binding.command] as const)
        if (bound.some(([key]) => this.options.reserved(key))) throw new Refusal('invalid')
        this.bindings.set(owner, new Map(bound))
        this.onBindings?.(owner, bound.map(([key]) => key))
        return null
      }
      case 'editor.open':
        await this.pluginOpen(owner, call.args.path, clicked)
        return null
    }
  }

  // A note the plugin opens itself, never as the human's: by its worker's editor.open or from one of its frames with no
  // press. It goes in the background, or to the front with the human's click on the plugin's mark in a Markdown link
  async pluginOpen(owner: string, path: string, clicked: Clicked | null = null): Promise<void> {
    // An owner that ended meanwhile, its worker started again too, opens nothing with what it asked before
    const ends = this.ends.get(owner)
    const live = () => {
      if (this.ends.get(owner) !== ends) throw new Refusal('stopped')
    }
    // Asked before anything is read, so opening never tells a plugin whether a note it can't name exists
    const reach = await this.options.reach(owner, path)
    live()
    // A real read only, so a note a plugin opens is never one ui.read reaches through a list grant or its own
    if (!reach.read) throw new Refusal('not-granted')
    // One behind the human's click goes as the human's own do
    if (clicked === null && !(await this.options.turn(owner))) throw new Refusal('throttled')
    live()
    // And on where the note is, so a spelling through a link into a folder the plugin can't read opens nothing. It
    // answers as an open whose read failed does, so the plugin can't tell whether a note is there
    await this.options.hooks.open(path, this.resolvedReads(owner), clicked)
  }

  // Whether the plugin's own read reaches the path the luoshu resolved a note it named to
  resolvedReads(owner: string): (resolved: string) => Promise<boolean> {
    return async resolved => (await this.options.reach(owner, resolved)).read
  }

  // A key while focus is in a view instance: its owner's own binding, true when one took it
  viewKey(instance: string, key: string): boolean {
    const owner = this.views.owner(instance)
    const command = owner === null ? undefined : this.bindings.get(owner)?.get(key)
    if (owner === null || command === undefined || !this.viewers.has(owner)) return false
    this.human(owner, { topic: 'view.command', instance, command }, () => this.views.owner(instance) === owner)
    return true
  }

  // What the human did to a node, to the owner of the surface it is in
  nodeEvent(owner: string, surface: string, node: string, type: NodeEventType, value?: string | boolean, payload?: Payload): void {
    const extra = { ...(value === undefined ? {} : { value }), ...(payload === undefined ? {} : { payload }) }
    if (surface === SKELETON) {
      if (owner === LAYOUT_OWNER) this.arrange(layout => layout.event(node, type))
      return
    }
    if (this.views.owner(surface) === owner) this.human(owner, { topic: 'view.event', instance: surface, node, type, ...extra }, () => this.views.owner(surface) === owner)
  }

  // A split the human resized, to its owner
  resized(owner: string, surface: string, node: string, sizes: number[]): void {
    if (surface === SKELETON) {
      if (owner === LAYOUT_OWNER) this.arrange(layout => layout.resized(node, sizes))
      return
    }
    if (this.views.owner(surface) === owner) this.human(owner, { topic: 'view.resized', instance: surface, node, sizes }, () => this.views.owner(surface) === owner)
  }

  // What a view's frame sent, to the frame's owner's worker
  frameMessage(owner: string, instance: string, data: unknown): void {
    if (this.views.owner(instance) === owner) this.human(owner, { topic: 'view.message', instance, data }, () => this.views.owner(instance) === owner)
  }

  // What the human did in a view goes to its owner only while the reach at the send holds ui.view, so none goes while
  // the core is too busy to say. Each owner's go in the order they came, none to a port that ended since
  private human(owner: string, body: ViewBody, still: () => boolean): void {
    if (!this.viewers.has(owner)) return
    const ends = this.ends.get(owner)
    const next = (this.pending.get(owner) ?? Promise.resolve()).then(async () => {
      const reach = await this.options.reach(owner).catch(() => null)
      if (reach?.verbs.includes('ui.view') !== true || this.ends.get(owner) !== ends || !this.viewers.has(owner) || !still()) return
      this.options.send(owner, body)
    })
    this.pending.set(owner, next)
    void next.then(() => {
      if (this.pending.get(owner) === next) this.pending.delete(owner)
    })
  }

  // A view the human dragged onto one of the layout's zones, x and y where in the zone from 0 to 1
  viewDropped(instance: string, zone: string, x: number, y: number): void {
    if (this.views.get(instance) !== null) this.arrange(layout => layout.drop(instance, zone, x, y))
  }

  // The human opened a note, which main shows in place of any view
  noteOpened(): void {
    this.arrange(layout => layout.noteOpened())
  }

  // Whether a view is in front in main as the window is drawn. The plain layout shows none there
  viewInMain(): string | null {
    return this.drawing() === null ? null : this.layout.viewInMain()
  }

  // The shortcut a view of the owner's declares, named the page's way, null for none or while the owner may not use one
  shortcut(owner: string): string | null {
    const opens = this.opens(owner)
    return opens === null ? null : this.options.normal(opens.key)
  }

  // The view the owner's shortcut opens, null for none or while the owner may not use one
  private opens(owner: string): ReturnType<typeof shortcutOf> {
    return this.shortcuts.has(owner) ? shortcutOf(this.views.declaredViews(owner)) : null
  }

  // The human pressed the owner's shortcut: hetu shows its view and moves focus there itself, so no plugin ever asks for
  // focus. False when there is no view to open. The reach is the last one the core gave, since a key typed while the core
  // answers would land in the note. What is typed in the view still goes to its owner only on the reach at the send
  openByShortcut(owner: string): boolean {
    const opens = this.opens(owner)
    const instance = opens === null ? null : this.views.toOpen(owner, opens.view)
    if (opens === null || instance === null) return false
    this.options.hooks.changed()
    this.openView(instance)
    this.options.hooks.focusOpened(instance, opens.focus)
    return true
  }

  // The human asked from the views menu for a view to show, or to go
  openView(instance: string, asked?: 'plugin'): void {
    if (this.views.get(instance) !== null) this.arrange(layout => layout.open(instance, asked))
  }

  closeView(instance: string): void {
    if (this.views.get(instance) !== null) this.arrange(layout => layout.close(instance))
  }

  // A call into the layout. One that throws, or draws a skeleton the tree's check refuses, is logged as the page logs a
  // failed handler and leaves the plain layout drawing until the layout draws again
  private arrange(act: (layout: Layout) => void): void {
    try {
      act(this.layout)
    } catch (err) {
      this.layoutFailed(err)
    }
  }

  // The layout answered places the layers can't lay anything over
  placesRefused(err: unknown): void {
    this.refusedFor = this.lastAsked
    this.layoutFailed(err)
  }

  private layoutFailed(err: unknown): void {
    console.error('the layout failed, the plain layout draws until it draws again', err)
    this.surfaces.dropSurface(LAYOUT_OWNER, SKELETON)
    this.options.hooks.changed()
  }

  // The skeleton under the drawer's own owner, checked as a layout's tree is
  private drawSkeleton(tree: UiNode): void {
    const applied = this.surfaces.apply(LAYOUT_OWNER, SKELETON, [{ op: 'tree', root: tree }], true)
    if ('refusal' in applied) throw new Error(applied.problem)
    this.options.hooks.drawn(LAYOUT_OWNER, SKELETON)
  }

  private own(owner: string, instance: string): void {
    const found = this.views.owner(instance)
    if (found === null) throw new Refusal('not-found')
    if (found !== owner) throw new Refusal('not-granted')
  }

  private dropViews(owner: string): void {
    for (const held of this.views.all()) if (held.owner === owner) this.surfaces.dropSurface(owner, held.instance)
    if (this.bindings.delete(owner)) this.onBindings?.(owner, [])
    this.views.ended(owner)
    this.options.hooks.changed()
  }
}
