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
// It ends once focus is anywhere else, by the human's press or key or the view closing, and never brings focus back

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
}

// The class of what hetu gave focus to, whose ring shell.css draws over any style of the plugin's
export const RING = 'hetu-shortcut-focus'

export class ShortcutFocus {
  private readonly deps: FocusDeps
  private held: Held | null = null
  // The input hetu took focus from as it was no longer seen, with its text then
  private left: { input: HTMLInputElement, value: string } | null = null
  private leaving = false

  constructor(deps: FocusDeps) {
    this.deps = deps
  }

  // The human pressed the shortcut and the view was placed. A view with no room on screen takes no focus, and the note
  // keeps none either, since the key was taken
  open(instance: string, node: string): void {
    this.end()
    const root = this.deps.root(instance)
    if (root !== null) {
      this.held = { instance, node, root, on: null, pressed: false }
      this.settle()
    }
    if (this.on !== null && this.deps.active() === this.on) {
      // Typing starts anew over the text of before
      if (this.on !== root) (this.on as HTMLInputElement).select()
      return
    }
    this.end()
    this.deps.rest()
  }

  // Each time the page placed what it draws: the input may be there now, or no longer be visible
  settle(): void {
    const { held } = this
    if (held === null) return
    if (this.deps.root(held.instance) !== held.root || !this.holds(held)) return this.end()
    if (this.deps.active() === held.on) held.pressed = false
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
    if (to === held.on && this.deps.active() === to) return
    held.on?.classList.remove(RING)
    held.on = to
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

  private end(): void {
    this.deps.lower()
    this.on?.classList.remove(RING)
    this.held?.root.removeAttribute('tabindex')
    this.held = null
    this.left = null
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
  }

  opened(instance: string, node: string): void {
    this.parts.layers.place()
    this.focus.open(this.onScreen(instance), node)
  }

  // A shortcut main took out of a plugin's frame, with how many it took so far. Focus leaves the frame before anything
  // else, so a shortcut that opens nothing any more leaves it on the title and never in the frame
  taken(key: unknown, moves: unknown): void {
    const { drawer, frames, move, rest } = this.parts
    frames.shortcutTaken(moves)
    move(rest)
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
