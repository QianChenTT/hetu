import { keyName } from '../../api/keys.ts'
import type { Drawer } from './bridge.ts'
import type { Frames } from './frames.ts'
import type { Layers } from './layers.ts'
import { LiftedInput } from './lifted-input.ts'
import type { UiPort } from './ui-port.ts'

// Focus in a view hetu opened by its shortcut (D-930): in the input its manifest names, or on the view itself until that
// input is drawn, so what is typed meanwhile is lost and never lands in the note. An input that isn't really visible
// gets no focus and loses the focus it had, looked at each time the page placed what it draws and again before anything
// typed lands in it, so nothing is typed where the human can't see it. The ring is hetu's own, drawn by the class RING.
// It ends once focus is anywhere else, by the human's press or key or the view closing, and never brings focus back from
// there. Only a frame that took focus by itself loses it to here again, since what is typed next was meant for the input

export type FocusDeps = {
  // The view's own element while it is on screen, null once it isn't
  root(instance: string): HTMLElement | null
  // The input its tree draws under this id now, null for none or a node of another kind
  input(instance: string, node: string): HTMLElement | null
  // The input lifted over what else its view draws: whether the human really sees it. lower() ends that
  liftAndSee(input: HTMLElement, root: HTMLElement): boolean
  lower(): void
  active(): Element | null
  // Focus moved by the page itself, never counted as the human's
  focus(element: HTMLElement): void
  // Focus on the page's own title, out of the note, where what is typed is lost
  rest(): void
}

type Held = {
  instance: string, node: string, root: HTMLElement
  // What hetu gave focus to last, null before the first
  on: HTMLElement | null
  // The human pressed elsewhere since, so focus on nothing is theirs
  pressed: boolean
  // The title, while focus rests there until main says whether the human put it in the frame that took it from here
  away: Element | null
  // It rested there once. The page can't tell what the human's next press on nothing would have left without that wait
  waited: boolean
}

// The class of what hetu gave focus to, whose ring shell.css draws over any style of the plugin's
export const RING = 'hetu-shortcut-focus'

export class ShortcutFocus {
  private readonly deps: FocusDeps
  private held: Held | null = null
  // The input hetu took focus from as it was no longer seen, with its text then
  private left: { input: HTMLInputElement, value: string } | null = null
  private leaving = false
  // Focus is on the page's title or on nothing since it left a view opened here with no act of the human's, or on
  // something else in that view since the human moved on to it. What it was on, null for nothing, and that view
  private rested: { on: Element | null, view: HTMLElement | null } | null = null

  constructor(deps: FocusDeps) {
    this.deps = deps
  }

  // The human pressed the shortcut and the view was placed. A view with no room on screen takes no focus, and the note
  // keeps none either, since the key was taken
  open(instance: string, node: string): void {
    this.end()
    const root = this.deps.root(instance)
    if (root !== null) {
      this.held = { instance, node, root, on: null, pressed: false, away: null, waited: false }
      this.settle()
    }
    if (this.on !== null && this.deps.active() === this.on) {
      // Typing starts anew over the text of before
      if (this.on !== root) (this.on as HTMLInputElement).select()
      return
    }
    this.rest()
  }

  // Focus on the title, out of the note and of any frame
  rest(): void {
    this.end()
    this.deps.rest()
    this.rested = { on: this.deps.active(), view: null }
  }

  // A frame took focus by itself and the page takes it back: to the input here that held it while it is still seen, to
  // the view that waited for one, else to the title. False when focus was the human's own to have elsewhere
  back(): boolean {
    const { held } = this
    if (held === null) {
      if (this.rested === null) return false
      this.rest()
      return true
    }
    if (this.lost(held)) {
      this.rest()
      return true
    }
    // Its input may have gone while focus rested on the title, which leaves the view, as it does with focus here
    const onView = held.on === held.root || held.away !== null
    this.toInput(held)
    if (this.deps.active() !== held.on || (held.on === held.root && !onView)) this.rest()
    return true
  }

  // Whether focus is no longer hetu's to give here: the human pressed elsewhere or the view went
  private lost(held: Held): boolean {
    return held.pressed || this.deps.root(held.instance) !== held.root
  }

  // A frame holds focus and the page takes it to the title. While main hasn't said whose focus it is, meanwhile, what
  // hetu had here is kept for back() to give focus again. Else it is over, as the human pressed in that frame last. False
  // when focus was the human's own to have elsewhere
  toTitle(meanwhile: boolean): boolean {
    const { held } = this
    if (held === null && this.rested === null) return false
    if (held === null || !meanwhile || this.lost(held)) {
      this.rest()
      return true
    }
    held.on?.classList.remove(RING)
    this.leaving = true
    this.deps.rest()
    this.leaving = false
    held.away = this.deps.active()
    held.waited = true
    return true
  }

  // Focus moved in the page. Anywhere but where hetu put it, hetu's focus here is over: the human moved it, or the page
  // did. A draw never moves it to another element. One back in the input hetu took it from may be an input method's,
  // which typed() judges. Elsewhere in the same view, a row after Tab say, focus a frame takes still never goes to the note
  focusMoved(): void {
    const active = this.deps.active()
    // The page's own move to the title, which the browser may tell of only later
    if (this.leaving || (active !== null && active === this.held?.away)) return
    if (this.held !== null && this.wentBack(this.held, active)) return this.settle()
    if (this.held !== null && (active !== this.on || this.held.away !== null) && active !== this.left?.input) {
      const { root } = this.held
      this.end()
      if (root.contains(active)) this.rested = { on: active, view: root }
    } else if (active !== this.rested?.on && this.rested?.view?.contains(active) !== true) this.rested = null
  }

  // Each time the page placed what it draws: the input may be there now, or no longer be visible
  settle(): void {
    const { held } = this
    if (held === null) return
    const active = this.deps.active()
    // In a frame, which was let in, told by end(), or took it by itself, told by back()
    if (active?.localName === 'iframe') return
    const back = this.wentBack(held, active)
    if (held.away !== null && !held.pressed && !back) {
      if (!this.lost(held)) return
      // The view went while focus rests on the title for it
      const { away } = held
      this.end()
      this.rested = { on: away, view: null }
      return
    }
    if (back || active === held.on) held.pressed = false
    if (this.deps.root(held.instance) !== held.root || !(back || this.holds(held))) {
      const dropped = (!held.pressed || held.waited) && (active === held.on || active === null || active.localName === 'body')
      this.end()
      if (dropped) this.rested = { on: null, view: null }
      return
    }
    this.toInput(held)
  }

  // Whether the human went back themselves before main answered: to the view's input, drawn anew meanwhile or not, or to
  // the view with none seen in it. The view beside its input, or an input nobody sees, is somewhere else
  private wentBack(held: Held, active: Element | null): boolean {
    if (held.away === null || active === null || this.deps.root(held.instance) !== held.root) return false
    const input = this.deps.input(held.instance, held.node)
    if (active !== input && active !== held.root) return false
    const seen = input !== null && this.deps.liftAndSee(input, held.root)
    return active === (seen ? input : held.root)
  }

  // Into the input while it is there and really seen, else on the view
  private toInput(held: Held): void {
    const input = this.deps.input(held.instance, held.node)
    if (input === null || !this.deps.liftAndSee(input, held.root)) return this.toView(held)
    this.put(held, input)
    // Looked at again with the look its plugin gives it on focus
    if (!this.deps.liftAndSee(input, held.root)) this.toView(held)
  }

  // The human pressed there. Focus the press takes to nothing isn't an input its plugin took out
  pressed(at: Node | null): void {
    if (this.held !== null && !this.on?.contains(at)) this.held.pressed = true
  }

  // Before something typed lands in the input, by the event's type, and as it did: true to drop it, the input no longer
  // seen and focus gone from it to the view. An input method puts its text in all the same and takes focus back with it,
  // so that text is taken out again and focus moved once more
  typed(type: string, target: EventTarget | null): boolean {
    const { held, left } = this
    if (held === null) return false
    if (left !== null && target === left.input) {
      if (type === 'input') {
        left.input.value = left.value
        if (!this.leaving) this.toView(held)
        return true
      }
      // The human's own focus in it since
      if (!this.leaving) this.left = null
    }
    if (target === null || target !== held.on || held.on === held.root) return false
    const input = held.on as HTMLInputElement
    const { value } = input
    if (this.deps.liftAndSee(input, held.root)) return false
    this.left = { input, value }
    this.leaving = true
    this.toView(held)
    this.leaving = false
    return true
  }

  private get on(): HTMLElement | null {
    return this.held?.on ?? null
  }

  private toView(held: Held): void {
    this.deps.lower()
    this.put(held, held.root)
  }

  private put(held: Held, to: HTMLElement): void {
    if (to === held.on && held.away === null && this.deps.active() === to) return
    held.on?.classList.remove(RING)
    held.on = to
    held.away = null
    to.classList.add(RING)
    if (to !== held.root) this.left = null
    // The view takes focus only from here, so a press on its empty parts leaves focus as it would in any view
    held.root.tabIndex = -1
    this.deps.focus(to)
  }

  // Whether focus is still where hetu put it. An input taken out of the page drops its focus with no act of the human's
  private holds({ on, pressed }: Held): boolean {
    const active = this.deps.active()
    return on === null || active === on || (!pressed && !on.isConnected && (active === null || active.localName === 'body'))
  }

  // Focus went elsewhere by the human, into a frame let in too
  end(): void {
    this.deps.lower()
    this.on?.classList.remove(RING)
    this.held?.root.removeAttribute('tabindex')
    this.held = null
    this.left = null
    this.rested = null
  }
}

type PageParts = {
  ui: UiPort
  layers: Pick<Layers, 'place' | 'treeOf'>
  mac: boolean
  // Runs a move of focus as the page's own
  move(focus: () => void): void
  // Focus in the current note, a key still held kept from it
  toNote(): void
  drawer: Pick<Drawer, 'shortcutKey'>
  frames: Pick<Frames, 'shortcutTaken'>
  // Focus on the page's own title
  rest(): void
}

// The page's side of a view with a shortcut: focus into it as the shortcut opens it and Escape out of it
export class ShortcutViews {
  private readonly parts: PageParts
  private readonly focus: ShortcutFocus

  constructor(parts: PageParts) {
    this.parts = parts
    const lifted = new LiftedInput()
    this.focus = new ShortcutFocus({
      root: instance => this.root(instance),
      input: (instance, node) => {
        const tree = parts.layers.treeOf(parts.ui.views.owner(instance) as string, instance)
        const spec = tree.node(node)
        return spec?.kind === 'input' && spec.disabled !== true ? tree.element(node) : null
      },
      liftAndSee: (input, root) => lifted.liftAndSee(input, root),
      lower: () => lifted.lower(),
      active: () => document.activeElement,
      focus: element => parts.move(() => element.focus({ preventScroll: true })),
      rest: () => parts.move(parts.rest),
    })
  }

  // Everything typed in the page passes here before any plugin's input or binding, and every press. Escape goes on, to
  // close the view
  watch(page: Window): void {
    const typed = (event: Event) => {
      if (!event.isTrusted || !this.focus.typed(event.type, event.target) || (event as KeyboardEvent).key === 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    for (const type of ['keydown', 'compositionstart', 'beforeinput', 'input']) page.addEventListener(type, typed, true)
    page.addEventListener('pointerdown', event => {
      if (event.isTrusted) this.focus.pressed(event.target as Node | null)
    }, true)
    page.addEventListener('focusin', () => this.focus.focusMoved(), true)
  }

  // A frame was let in, by the human's press or the core's own move, and holds focus now
  frameLetIn(): void {
    this.focus.end()
  }

  // The page takes focus from a frame: whether that went back into a view opened here or to the title for it, and not to
  // the note. With wait main hasn't said yet whose focus it is, and note may follow
  takeBack(to: 'note' | 'title' | 'wait'): boolean {
    return to === 'note' ? this.focus.back() : this.focus.toTitle(to === 'wait')
  }

  opened(instance: string, node: string): void {
    this.parts.layers.place()
    this.focus.open(this.onScreen(instance), node)
  }

  // A shortcut main took out of a plugin's frame, with how many it took so far. Focus leaves the frame before anything
  // else, so a shortcut that opens nothing any more leaves it on the title and never in the frame
  taken(key: unknown, moves: unknown): void {
    const { drawer, frames } = this.parts
    frames.shortcutTaken(moves)
    this.focus.rest()
    if (typeof key === 'string') drawer.shortcutKey(key)
  }

  placed(): void {
    this.focus.settle()
  }

  // Escape in a view with a shortcut closes it as the views menu's Hide does, its tree kept, and hetu gives the note its
  // focus. It comes before any binding of the plugin's and is the only close that moves focus to the note. One that
  // cancels an input method's candidate is that method's. False when the key is none of this
  takeEscape(event: KeyboardEvent, active: Element): boolean {
    const { ui, layers, mac, move, toNote } = this.parts
    const instance = active.closest<HTMLElement>('[data-hetu-view]')?.dataset.hetuView
    if (keyName(event, mac) !== 'Escape' || instance === undefined || ui.views.get(instance)?.spec.opens === undefined) return false
    if (!event.isTrusted || event.isComposing || event.repeat) return true
    event.preventDefault()
    ui.closeView(instance)
    layers.place()
    move(toNote)
    return true
  }

  // The instance of the asked one's view that the layout shows, which another the plugin opened may be
  private onScreen(instance: string): string {
    const { views } = this.parts.ui
    const asked = views.get(instance)
    if (asked === null || this.root(instance) !== null) return instance
    return views.all().find(each => each.owner === asked.owner && each.view === asked.view && this.root(each.instance) !== null)?.instance ?? instance
  }

  private root(instance: string): HTMLElement | null {
    const owner = this.parts.ui.views.owner(instance)
    const root = owner === null ? null : this.parts.layers.treeOf(owner, instance).root
    return root?.checkVisibility() === true ? root : null
  }
}
