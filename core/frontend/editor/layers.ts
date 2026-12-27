import type { LayoutState, UiNode } from '../../api/ui.ts'
import type { OpenLayers } from '../ui/open-layers.ts'
import { keepHeldKey } from './acts.ts'
import { type DrawHooks, TreeView } from './draw.ts'
import type { Rect } from './drag.ts'
import { closesFocusedTab, picksTab, tabTarget } from './keys.ts'
import { type Laid, laidSize, lay, showWaiting, type Size } from './lay.ts'
import { STRIP_IDS } from './layout/arrange.ts'
import { columnsSource, type Placeholder, placeholdersOf, type Stood, type WindowSource } from './layout/window-source.ts'
import type { TabLabel } from './tab-name.ts'
import { drawTitle, type Tab, TabStrips, type TitleText } from './tab-strips.ts'
import { LAYOUT_OWNER, SKELETON, type UiPort } from './ui-port.ts'

// The editor window's layers below the core layer. The base layer holds the layout's skeleton, or the drawer's plain
// layout until the layout has drawn one and while it can't. The lifted layer above it holds every view, the editors,
// the titles and the frames, each laid over its placeholder and clipped to it, so no node of the layout's covers them or
// hears what happens in them, whatever its CSS does. No node of a plugin's draws above the lifted layer. A select's
// native list and a tip are drawn by the system and can leave their box. Theme variables reach the base and lifted
// layers only. Each owner's redraws are held to a budget of writes to the page a second, past which the rest wait for
// the next second, so a busy view can't take the page from typing

export type EditorsLike = {
  // The instance the human works in, null with none open
  current(): string | null
  ids(): string[]
  // Each editor's element placed over its box, or hidden for null
  place(id: string, box: Rect | null): void
}

export type FramesLike = {
  // The frame drawing a view instance, laid over its slot or hidden for null
  place(owner: string, instance: string, frame: string, box: Laid | null): void
  // A waiting view's frame shown scaled in a box, inert. It mounts none, so it is false for a view never shown
  showWaiting(instance: string, box: Rect, show: number): boolean
  laidSize(instance: string): Size | 'removed' | null
  forget(keep: ReadonlySet<string>, inGrid: boolean): void
  // Everything placed, so main hears where the frames sit and what is drawn over them
  placed(): void
}

export type TitleSource = {
  // A view's title as its owner's id and the view's own name
  view(instance: string): { owner: string, name: string, down: boolean } | null
  note(instance: string): TabLabel | null
}

// What each strip of tabs is called to a screen reader, by the layout's box that holds it
const STRIP_NAMES: Readonly<Record<typeof STRIP_IDS[number], string>> = { 'tabs-main': 'Notes', 'tabs-left': 'Left views', 'tabs-right': 'Right views', 'tabs-bottom': 'Bottom views' }

export type LayersParts = { stage: HTMLElement, base: HTMLElement, lifted: HTMLElement, empty: HTMLElement }

// Writes to the page one owner's redraws may make in a second
export const DRAW_WRITES_PER_SECOND = 20_000

type Hooks = {
  // Draw hooks for the tree of one owner's surface
  drawHooks(owner: string, surface: string): DrawHooks
  // A title's view was pressed, which may become a drag
  titlePressed(instance: string, event: PointerEvent): void
  // A title the layout placed was clicked
  titleClicked(owner: string, node: string): void
  // The close of a note's tab was clicked, or Delete pressed on the tab
  closeNote(instance: string): void
  // Placing changed what the layout plans from
  state(state: Omit<LayoutState, 'views' | 'editors' | 'current'>): void
  // The layout answered places nothing can be laid over, so the plain layout draws, placed by the time this is over
  placesRefused(err: unknown): void
  // Placing showed a view or took one away, which the views menu says
  viewsShownChanged(): void
  // The tab or +n that held focus went: focus to the tab given, else, with none left, to the note, as the page's own move
  restFocus(tab: HTMLElement | null): void
}

export class Layers {
  private readonly parts: LayersParts
  private readonly ui: UiPort
  private readonly editors: EditorsLike
  private readonly frames: FramesLike | null
  private readonly titles: TitleSource
  private readonly hooks: Hooks
  private readonly mac: boolean
  // What lays out the windows in the columns' place, null for the columns
  private readonly windows: WindowSource | null
  private skeleton: TreeView | null = null
  private readonly views = new Map<string, TreeView>()
  private readonly lifted = new Map<string, HTMLElement>()
  private readonly downs = new Map<string, HTMLElement>()
  private readonly itemBoxes = new Map<string, HTMLElement>()
  private readonly spent = new Map<string, { start: number, writes: number }>()
  private readonly waiting = new Set<string>()
  private readonly plain: HTMLElement
  // The plain arrangement's placeholders and the views they were made for
  private plainHeld: Placeholder[] = []
  private plainKey = ''
  private queued = false
  // Over everything in the lifted layer but the views that stand scaled, made as the first is seen
  private veil: HTMLElement | null = null
  // Each strip's title elements in the order drawn, which the arrow keys move along
  private readonly strips = new Map<string, HTMLElement[]>()
  private readonly tabStrips: TabStrips

  constructor(parts: LayersParts, deps: { ui: UiPort, editors: EditorsLike, frames: FramesLike | null, titles: TitleSource, openLayers: OpenLayers, hooks: Hooks, mac: boolean, windows?: WindowSource | undefined }) {
    this.parts = parts
    this.ui = deps.ui
    this.editors = deps.editors
    this.frames = deps.frames
    this.titles = deps.titles
    this.hooks = deps.hooks
    this.mac = deps.mac
    this.windows = deps.windows ?? null
    this.plain = document.createElement('div')
    this.plain.className = 'hetu-plain'
    this.tabStrips = new TabStrips(deps.openLayers, () => this.schedule())
    const observer = new ResizeObserver(() => this.schedule())
    observer.observe(parts.stage)
    // A window resized or zoomed places everything again, the stage's size changed or not, so main hears where the
    // frames sit at the page's new size
    parts.stage.ownerDocument?.defaultView?.addEventListener('resize', () => this.schedule())
    parts.base.addEventListener('scroll', () => this.schedule(), { capture: true, passive: true })
  }

  // The tree view drawing a surface, made on first use
  treeOf(owner: string, surface: string): TreeView {
    if (surface === SKELETON) {
      if (this.skeleton === null || this.skeleton.owner !== owner) this.skeleton = new TreeView(owner, SKELETON, this.hooks.drawHooks(owner, SKELETON))
      return this.skeleton
    }
    let tree = this.views.get(surface)
    if (tree === undefined || tree.owner !== owner) {
      tree = new TreeView(owner, surface, this.hooks.drawHooks(owner, surface))
      tree.root.dataset.hetuView = surface
      tree.root.dataset.hetuOwner = owner
      this.views.set(surface, tree)
    }
    return tree
  }

  // A surface changed: draw it again within the owner's budget, then place everything in the next frame
  drawn(owner: string, surface: string): void {
    if (surface === SKELETON && owner !== LAYOUT_OWNER) return
    const now = performance.now()
    let spent = this.spent.get(owner)
    if (spent === undefined || now - spent.start >= 1000) {
      spent = { start: now, writes: 0 }
      this.spent.set(owner, spent)
    }
    const key = `${owner} ${surface}`
    if (spent.writes >= DRAW_WRITES_PER_SECOND) {
      // Drawn once the second is over, with whatever the tree is by then
      if (!this.waiting.has(key)) {
        this.waiting.add(key)
        setTimeout(() => {
          this.waiting.delete(key)
          this.drawn(owner, surface)
        }, Math.max(1, 1000 - (now - spent.start)))
      }
      return
    }
    spent.writes += this.treeOf(owner, surface).render(this.ui.surfaces.tree(owner, surface))
    this.schedule()
  }

  // The layout's skeleton came or went, or views came or went
  changed(): void {
    this.treeOf(LAYOUT_OWNER, SKELETON).render(this.ui.surfaces.tree(LAYOUT_OWNER, SKELETON))
    // A view that is down lost its tree with its port. Its elements go too, or the next run's draw would take over an
    // input with what was typed still in it, which that run never heard
    for (const [instance, tree] of this.views) {
      if (this.ui.views.owner(instance) === tree.owner && this.ui.views.get(instance)?.down !== true) continue
      tree.root.remove()
      this.views.delete(instance)
    }
    for (const [instance, note] of this.downs) {
      if (this.ui.views.get(instance)?.down === true) continue
      note.remove()
      this.downs.delete(instance)
    }
    this.place()
  }

  schedule(): void {
    if (this.queued) return
    this.queued = true
    requestAnimationFrame(() => {
      this.queued = false
      this.place()
    })
  }

  // The views the human sees, by instance, for the menu
  shownViews(): Set<string> {
    const shown = new Set<string>()
    for (const held of this.ui.views.all()) if (held.size !== null) shown.add(held.instance)
    return shown
  }

  // The size a view was last laid at, shown now or not, null for one never laid since the start, removed for one whose frame was
  // taken out for loading anew
  laidSize(instance: string): Size | 'removed' | null {
    const root = this.views.get(instance)?.root
    return this.frames?.laidSize(instance) ?? (root === undefined ? null : laidSize(root))
  }

  // Everything laid out again by what lays out the windows: the columns, or the plain layout while they can't
  place(): void {
    const skeleton = this.ui.drawing() !== null ? this.skeleton : null
    if (skeleton === null) return this.placeIn(null, this.plain, this.ensurePlain())
    const windows = this.windows ?? columnsSource(skeleton)
    let placeholders: Placeholder[]
    try {
      placeholders = placeholdersOf(windows, { base: this.parts.base, isElement: value => value instanceof HTMLElement, holds: instance => this.ui.views.get(instance) !== null })
    } catch (err) {
      return this.hooks.placesRefused(err)
    }
    this.placeIn(windows, windows.root, placeholders)
  }

  // What the base layer holds, each view in its slot, each lifted element over its box
  private placeIn(windows: WindowSource | null, top: HTMLElement, placeholders: Placeholder[]): void {
    const { base, stage } = this.parts
    const skeleton = windows === null ? null : this.skeleton
    // A tab or +n that holds focus, which this placing may hide or take away
    const focused = document.activeElement as HTMLElement | null
    if (base.firstElementChild !== top || base.childElementCount !== 1) base.replaceChildren(top)
    const stageBox = stage.getBoundingClientRect()
    const box = (element: HTMLElement): Rect => boxIn(stageBox, element)

    // Views over their slots in the lifted layer, frames among them. Items share a box of the drawer's over theirs
    const shown = new Map<string, Rect>()
    const framed = new Set<string>()
    // A down view in its slot, which its tab shows as selected though nothing of it is shown
    const noted = new Set<string>()
    const laid = new Set<HTMLElement>()
    // One that stands is in no slot until it is back, so its plugin hears no size on the way
    const stood = windows?.waitingSeen?.() ?? { views: [], veil: 0 }
    const standing = new Set(stood.views.map(each => each.instance))
    const items = this.ui.views.all().filter(held => held.spec.kind === 'item' && !held.down)
      .sort((a, b) => this.rankOf(a.owner, a.view) - this.rankOf(b.owner, b.view))
    for (const { node, element, closing } of placeholders) {
      if (node.kind !== 'slot') continue
      const at = closing === undefined ? box(element) : cutTo(box(element), box(closing.through), closing.fade)
      if (node.items === true) {
        const holder = this.itemBox(node.id)
        const roots: HTMLElement[] = []
        for (const held of items) {
          if (shown.has(held.instance)) continue
          shown.set(held.instance, at)
          if (held.spec.frame !== undefined) {
            framed.add(held.instance)
            this.frames?.place(held.owner, held.instance, held.spec.frame, at)
            continue
          }
          const root = this.viewRoot(held.owner, held.instance)
          lay(root, null)
          root.hidden = false
          root.removeAttribute('style')
          roots.push(root)
        }
        syncChildren(holder, roots)
        lay(holder, at)
        laid.add(holder)
        continue
      }
      const instance = node.instance as string
      const held = this.ui.views.get(instance)
      if (held === null || shown.has(instance) || standing.has(instance)) continue
      const note = this.noteFor(instance, held.owner, held.down, windows)
      if (note !== null) {
        noted.add(instance)
        lay(note, at)
        laid.add(note)
        continue
      }
      shown.set(instance, at)
      if (held.spec.frame !== undefined) {
        framed.add(instance)
        this.frames?.place(held.owner, instance, held.spec.frame, at)
        continue
      }
      const root = this.viewRoot(held.owner, instance)
      if (root.parentElement !== this.parts.lifted) this.parts.lifted.append(root)
      lay(root, at)
      laid.add(root)
    }
    this.standIn(stood, framed, laid)
    // What isn't placed this time is hidden where it is, never moved, so a view keeps its focus and scroll
    for (const element of [...this.views.values()].map(tree => tree.root).filter(root => root.parentElement === this.parts.lifted)) {
      if (!laid.has(element)) lay(element, null)
    }
    for (const element of [...this.downs.values(), ...this.itemBoxes.values()]) if (!laid.has(element)) lay(element, null)
    const before = this.shownViews()
    const moving = windows?.moving?.() === true
    if (!moving) for (const held of this.ui.views.all()) this.ui.views.shown(held.instance, held.down ? null : sizeOf(shown.get(held.instance)))
    const after = this.shownViews()
    const shownSetChanged = before.size !== after.size || [...after].some(instance => !before.has(instance))
    this.frames?.forget(framed, windows?.waitingSeen !== undefined)

    // Editors over their boxes. The first placeholder for an instance wins
    const placed = new Map<string, Rect>()
    let emptyAt: Rect | null = null
    for (const { node, element } of placeholders) {
      if (node.kind !== 'editor') continue
      const instance = node.instance === 'current' ? this.editors.current() : node.instance
      if (instance === null) {
        emptyAt ??= box(element)
        continue
      }
      if (!placed.has(instance)) placed.set(instance, box(element))
    }
    for (const id of this.editors.ids()) this.editors.place(id, placed.get(id) ?? null)
    lay(this.parts.empty, emptyAt)

    // Titles over theirs, drawn by the drawer
    const titled = this.layTitles(placeholders, windows, box, of => (of.startsWith('v') ? shown.has(of) || noted.has(of) : placed.has(of)))
    for (const [id, element] of this.lifted) {
      if (titled.has(id)) continue
      element.remove()
      this.lifted.delete(id)
    }

    for (const tree of [skeleton, ...this.views.values()]) tree?.announceDividers()
    this.frames?.placed()

    const slots: Record<string, { width: number, height: number }> = {}
    for (const { node, element } of placeholders) {
      if (node.kind === 'slot' || node.kind === 'editor') slots[node.id] = sizeOf(box(element)) as { width: number, height: number }
    }
    // A layout that throws on this state draws the plain layout and tells changed(), which places again inside this
    // call. Those passes hand the port the plain layout's state, new once at most and then skipped as the last state
    // seen, so they end within two
    if (!moving) this.hooks.state({ width: Math.round(stageBox.width), height: Math.round(stageBox.height), slots })
    if (shownSetChanged) this.hooks.viewsShownChanged()
    this.keepTabFocus(focused)
    this.windows?.placed?.()
  }

  // The views that wait stood in their boxes, never moved in the page, each kept from being hidden with the rest
  private standIn({ views, veil }: Stood, framed: Set<string>, laid: Set<HTMLElement>): void {
    for (const { instance, box, show } of views) {
      const held = this.ui.views.get(instance)
      if (held === null || held.down) continue
      if (held.spec.frame !== undefined) {
        if (this.frames?.showWaiting(instance, box, show) === true) framed.add(instance)
        continue
      }
      const root = this.views.get(instance)?.root
      if (root?.parentElement === this.parts.lifted && showWaiting(root, box, show)) laid.add(root)
    }
    if (veil === 0 && this.veil === null) return
    if (this.veil === null) {
      this.veil = document.createElement('div')
      this.veil.className = 'grid-veil'
      this.parts.lifted.append(this.veil)
    }
    this.veil.hidden = veil === 0
    this.veil.style.opacity = String(veil)
  }

  // Focus on a tab or +n that went moves to the current tab of its strip, never to the page's body. A +n stands only in a
  // strip with notes, the main one
  private keepTabFocus(held: HTMLElement | null): void {
    if (held?.matches('.hetu-title, .tab-more') !== true || (held.isConnected && !held.hidden)) return
    if (document.activeElement !== held && document.activeElement !== document.body) return
    this.hooks.restFocus(this.strips.get(held.dataset.strip ?? 'tabs-main')?.find(tab => tab.tabIndex === 0) ?? null)
  }

  // With no layout drawing, the drawer's own plain arrangement: every view in one column, each under its title, the
  // items under them and the editor beside them. A view, a file list or a quick open, works before the layout drew and
  // after it fails. Made again only when the views change
  private ensurePlain(): Placeholder[] {
    const all = this.ui.views.all()
    const views = all.filter(held => held.spec.kind !== 'item').sort((a, b) => this.rankOf(a.owner, a.view) - this.rankOf(b.owner, b.view))
    const items = all.some(held => held.spec.kind === 'item')
    const key = JSON.stringify([views.map(held => held.instance), items])
    if (key === this.plainKey) return this.plainHeld
    this.plainKey = key
    const made: Placeholder[] = []
    // A placeholder's element, kept with its node among the ones made
    const placeholder = (className: string, node: UiNode) => {
      const element = document.createElement('div')
      element.className = className
      made.push({ node, element })
      return element
    }
    const children: HTMLElement[] = []
    if (views.length > 0 || items) {
      const column = document.createElement('div')
      column.className = 'hetu-plain-views'
      for (const held of views) {
        column.append(
          placeholder('hetu-plain-title', { kind: 'title', id: `plain-t-${held.instance}`, of: held.instance } as UiNode),
          placeholder('hetu-plain-slot', { kind: 'slot', id: `plain-s-${held.instance}`, instance: held.instance } as UiNode),
        )
      }
      if (items) column.append(placeholder('hetu-plain-items', { kind: 'slot', id: 'plain-items', items: true } as UiNode))
      children.push(column)
    }
    children.push(placeholder('hetu-plain-editor', { kind: 'editor', id: 'plain', instance: 'current' } as UiNode))
    this.plain.replaceChildren(...children)
    this.plainHeld = made
    return made
  }

  private rankOf(owner: string, view: string): number {
    const at = this.favorites.indexOf(`${owner}/${view}`)
    return at === -1 ? Number.MAX_SAFE_INTEGER : at
  }

  favorites: readonly string[] = []

  // A view's tree, drawn on first use
  private viewRoot(owner: string, instance: string): HTMLElement {
    const tree = this.treeOf(owner, instance)
    if (tree.root.childElementCount === 0) tree.render(this.ui.surfaces.tree(owner, instance))
    return tree.root
  }

  private itemBox(id: string): HTMLElement {
    let holder = this.itemBoxes.get(id)
    if (holder === undefined) {
      holder = document.createElement('div')
      holder.className = 'hetu-items'
      this.parts.lifted.append(holder)
      this.itemBoxes.set(id, holder)
    }
    return holder
  }

  private noteFor(instance: string, owner: string, down: boolean, windows: WindowSource | null): HTMLElement | null {
    // In the grid a frame taken out for loading anew leaves words in its place too, as its window may come from the queue
    const removed = !down && windows?.waitingSeen !== undefined && this.frames?.laidSize(instance) === 'removed'
    if (!down && !removed) return null
    let note = this.downs.get(instance)
    if (note === undefined) {
      note = document.createElement('div')
      note.className = 'hetu-down'
      this.parts.lifted.append(note)
      this.downs.set(instance, note)
    }
    const said = removed ? `${owner}'s page loaded itself anew, so it was closed. Restart ${owner} in the trusted window's Plugins tab` : `${owner} isn't running. Restart it, or switch it on, in the trusted window's Plugins tab`
    if (note.textContent !== said) note.textContent = said
    return note
  }

  private title(id: string, of: string, layout: string): HTMLElement {
    let element = this.lifted.get(id)
    if (element === undefined) {
      element = document.createElement('div')
      element.className = 'hetu-title'
      element.id = `hetu-title-${id}`
      element.addEventListener('keydown', event => this.titleKey(element as HTMLElement, id, event))
      // A mouse press picks a tab and leaves focus where it is, as a title with no tab stop did: the note takes it once picked
      element.addEventListener('mousedown', event => {
        if (event.isTrusted) event.preventDefault()
      })
      element.addEventListener('pointerdown', event => {
        const instance = element?.dataset.of
        if (event.isTrusted && event.button === 0 && instance?.startsWith('v') === true) this.hooks.titlePressed(instance, event)
      })
      element.addEventListener('click', event => {
        if (!event.isTrusted) return
        const instance = element?.dataset.of ?? ''
        if (instance.startsWith('n') && event.target instanceof Element && event.target.closest('.tab-close') !== null) {
          this.tabStrips.hold(id)
          return this.hooks.closeNote(instance)
        }
        this.hooks.titleClicked(element?.dataset.layout ?? '', id)
      })
      this.parts.lifted.append(element)
      this.lifted.set(id, element)
    }
    element.dataset.of = of
    element.dataset.hetuTab = of
    element.dataset.layout = layout
    drawTitle(element, this.titleText(of))
    return element
  }

  private titleText(of: string): TitleText {
    if (!of.startsWith('v')) return { kind: 'note', note: this.titles.note(of) }
    const view = this.titles.view(of)
    return { kind: 'view', owner: view?.owner ?? '', name: view === null ? '' : `${view.name}${view.down ? ' (not running)' : ''}` }
  }

  // Each title the layout placed, drawn over its place and set up as a tab, the ids of those drawn. The titles of a strip
  // are laid by the strip over its box, any other over its own
  private layTitles(placeholders: Placeholder[], windows: WindowSource | null, box: (element: HTMLElement) => Rect, selected: (of: string) => boolean): Set<string> {
    const titled = new Set<string>()
    const tabs: { element: HTMLElement, place: HTMLElement, selected: boolean }[] = []
    const rows = new Map<HTMLElement, { tabs: Tab[], places: HTMLElement[] }>()
    const strips = STRIP_IDS.flatMap(id => this.stripOf(windows, id) ?? [])
    for (const { node, element } of placeholders) {
      if (node.kind !== 'title') continue
      titled.add(node.id)
      const layout = windows === null ? '' : LAYOUT_OWNER
      const title = this.title(node.id, node.of, layout)
      const current = selected(node.of)
      title.toggleAttribute('data-reach', element.dataset.reach !== undefined)
      const strip = strips.find(each => each.contains(element))
      if (strip === undefined) lay(title, box(element))
      else {
        const row = rows.get(strip) ?? { tabs: [], places: [] }
        row.tabs.push({ id: node.id, element: title, title: this.titleText(node.of), at: box(element), current, pick: () => this.hooks.titleClicked(layout, node.id) })
        row.places.push(element)
        rows.set(strip, row)
      }
      tabs.push({ element: title, place: element, selected: current })
    }
    const sample = rows.values().next().value?.tabs[0]?.element
    if (sample !== undefined) this.tabStrips.measuring(sample)
    for (const [strip, row] of rows) this.tabStrips.lay(strip, row.tabs, roomOf(strip, row.places, box))
    this.tabStrips.forgetBut(new Set(rows.keys()))
    this.markTabs(windows, tabs)
    return titled
  }

  // A strip of tabs' box by its id
  private stripOf(windows: WindowSource | null, id: string): HTMLElement | null {
    if (windows === null) return null
    return windows.strip === undefined ? this.skeleton?.element(id) ?? null : windows.strip(id)
  }

  // The list of the tabs past a strip's room, closed
  closeTabList(): void {
    this.tabStrips.close()
  }

  // The titles the layout placed in a tab strip are its tabs, the strip their tablist, and the one that takes the Tab key
  // is the one with focus, else the one selected. A title outside a strip is a button, and with no layout drawing none
  // is reachable (WAI-ARIA tabs). The strip owns its titles by id, since they are drawn in a layer of their own
  private markTabs(windows: WindowSource | null, titles: { element: HTMLElement, place: HTMLElement, selected: boolean }[]): void {
    const inStrip = new Set<HTMLElement>()
    this.strips.clear()
    for (const id of STRIP_IDS) {
      const strip = this.stripOf(windows, id)
      if (strip === null) continue
      const own = titles.filter(title => strip.contains(title.place))
      if (own.length === 0) {
        strip.removeAttribute('role')
        strip.removeAttribute('aria-owns')
        strip.removeAttribute('aria-label')
        continue
      }
      strip.setAttribute('role', 'tablist')
      strip.setAttribute('aria-owns', own.map(title => title.element.id).join(' '))
      strip.setAttribute('aria-label', STRIP_NAMES[id])
      // A tab behind +n is reached from its list, so the arrows and the Tab key go to the ones shown
      const shown = own.filter(title => !title.element.hidden)
      const stop = shown.find(title => title.element === document.activeElement) ?? shown.find(title => title.selected) ?? shown[0]
      this.strips.set(id, shown.map(title => title.element))
      for (const title of own) {
        inStrip.add(title.element)
        title.element.dataset.strip = id
        title.element.setAttribute('role', 'tab')
        title.element.setAttribute('aria-selected', String(title.selected))
        title.element.tabIndex = title === stop ? 0 : -1
      }
    }
    for (const { element } of titles) {
      if (inStrip.has(element)) continue
      delete element.dataset.strip
      element.removeAttribute('aria-selected')
      if (windows === null) {
        element.removeAttribute('role')
        element.removeAttribute('tabindex')
      } else {
        element.setAttribute('role', 'button')
        element.tabIndex = 0
      }
    }
  }

  // Arrows, Home and End move focus along the strip a title is in, Enter and Space pick it as a click does and Delete,
  // on macOS Backspace too, closes a note's. Either held goes on into nothing the pick or the close gives focus to. No other key does anything, and none goes to a frame
  private titleKey(element: HTMLElement, id: string, event: KeyboardEvent): void {
    if (!event.isTrusted || event.altKey || event.ctrlKey || event.metaKey) return
    const note = element.dataset.of?.startsWith('n') === true ? element.dataset.of : null
    const closes = note !== null && closesFocusedTab(event.key, this.mac)
    if (closes || picksTab(event.key)) {
      event.preventDefault()
      if (event.repeat) return
      keepHeldKey()
      if (closes) this.hooks.closeNote(note)
      else this.hooks.titleClicked(element.dataset.layout ?? '', id)
      return
    }
    const strip = this.strips.get(element.dataset.strip ?? '')
    const to = strip === undefined ? null : tabTarget(event.key, strip.indexOf(element), strip.length)
    const next = to === null ? undefined : strip?.[to]
    if (next === undefined) return
    event.preventDefault()
    for (const each of strip ?? []) each.tabIndex = each === next ? 0 : -1
    next.focus()
  }

  // The zones the layout marked, with their boxes, in the order drawn
  zones(): { zone: string, rect: Rect, element: HTMLElement }[] {
    if (this.skeleton === null || this.ui.drawing() === null) return []
    const stageBox = this.parts.stage.getBoundingClientRect()
    return [...this.skeleton.zones].map(([zone, element]) => ({ zone, element, rect: boxIn(stageBox, element) }))
  }
}

// An element's box as the stage measures it
function boxIn(stageBox: DOMRect, element: HTMLElement): Rect {
  const at = element.getBoundingClientRect()
  return { left: at.left - stageBox.left, top: at.top - stageBox.top, width: at.width, height: at.height }
}

// What of a box is seen through another
function cutTo(at: Rect, through: Rect, fade: number): Laid {
  const past = (px: number) => Math.max(0, px)
  return {
    ...at, fade,
    cut: {
      top: past(through.top - at.top), left: past(through.left - at.left),
      right: past(at.left + at.width - through.left - through.width), bottom: past(at.top + at.height - through.top - through.height),
    },
  }
}

function sizeOf(rect: Rect | undefined): { width: number, height: number } | null {
  return rect === undefined ? null : { width: Math.round(rect.width), height: Math.round(rect.height) }
}

// A strip's room for its tabs: its box, less what the layout stands at its end, such as the bottom panel's fold button
function roomOf(strip: HTMLElement, places: readonly HTMLElement[], box: (element: HTMLElement) => Rect): Rect {
  const at = box(strip)
  // Each place walked up to the strip's own child that holds it, once each
  const holding = new Set<Element>()
  for (const place of places) {
    let child: Element | null = place
    while (child !== null && child.parentElement !== strip) child = child.parentElement
    if (child !== null) holding.add(child)
  }
  const others = ([...strip.children] as HTMLElement[]).filter(child => !holding.has(child))
  const end = Math.min(at.left + at.width, ...others.map(other => box(other).left))
  return { ...at, width: Math.max(0, end - at.left) }
}

function syncChildren(parent: HTMLElement, children: readonly HTMLElement[]): void {
  if (children.length === parent.childElementCount && children.every((child, at) => parent.children[at] === child)) return
  parent.replaceChildren(...children)
}
