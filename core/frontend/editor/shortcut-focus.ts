import { keyName } from '../../api/keys.ts'
import type { Layers } from './layers.ts'
import type { UiPort } from './ui-port.ts'

// Focus in a view hetu opened by its shortcut (D-930): in the input its manifest names, or on the view itself until that
// input is drawn, so what is typed meanwhile is lost and never lands in the note. An input that isn't really visible
// gets no focus and loses the focus it had, so nothing is typed where the human can't see it. The ring is hetu's own,
// drawn by the class RING. It ends once focus is anywhere else, by the human's press or key or the view closing, and
// never brings focus back

export type FocusDeps = {
  // The view's own element while it is on screen, null once it isn't
  root(instance: string): HTMLElement | null
  // The input its tree draws under this id now, null for none or a node of another kind
  input(instance: string, node: string): HTMLElement | null
  visible(input: HTMLElement, root: HTMLElement): boolean
  active(): Element | null
  // Focus moved by the page itself, never counted as the human's
  focus(element: HTMLElement): void
}

// The class of what hetu gave focus to, whose ring shell.css draws over any style of the plugin's
export const RING = 'hetu-shortcut-focus'

export class ShortcutFocus {
  private readonly deps: FocusDeps
  // on is the element hetu gave focus to last, null before the first
  private held: { instance: string, node: string, root: HTMLElement, on: HTMLElement | null } | null = null

  constructor(deps: FocusDeps) {
    this.deps = deps
  }

  // The human pressed the shortcut and the view was placed. A view with no room on screen takes no focus
  open(instance: string, node: string): void {
    this.end()
    const root = this.deps.root(instance)
    if (root === null) return
    this.held = { instance, node, root, on: null }
    this.settle()
  }

  // Each time the page placed what it draws: the input may be there now, or no longer be visible
  settle(): void {
    const { held } = this
    if (held === null) return
    if (this.deps.root(held.instance) !== held.root || !this.holds(held.on)) return this.end()
    const input = this.deps.input(held.instance, held.node)
    const to = input !== null && this.deps.visible(input, held.root) ? input : held.root
    if (to === held.on && this.deps.active() === to) return
    held.on?.classList.remove(RING)
    held.on = to
    to.classList.add(RING)
    // The view takes focus only from here, so a press on its empty parts leaves focus as it would in any view
    held.root.tabIndex = -1
    this.deps.focus(to)
  }

  // Whether focus is still where hetu put it. An input taken out of the page drops its focus with no act of the human's
  private holds(on: HTMLElement | null): boolean {
    const active = this.deps.active()
    return on === null || active === on || (!on.isConnected && (active === null || active.localName === 'body'))
  }

  private end(): void {
    this.held?.on?.classList.remove(RING)
    this.held?.root.removeAttribute('tabindex')
    this.held = null
  }
}

// The least of an input that can be read as one, in pixels, and how solid it is with everything it sits in
const MIN_WIDTH = 40
const MIN_HEIGHT = 12
const MIN_OPACITY = 0.5
// While it is on the view, everything in it answers a hit test, so a cover that takes no pointer is found too
const PROBE = 'hetu-hit-probe'

// Whether the human really sees the input: drawn, big enough, solid and covered by nothing at six points across it
export function reallyVisible(input: HTMLElement, root: HTMLElement): boolean {
  if (!input.checkVisibility({ visibilityProperty: true })) return false
  const { left, top, width, height } = input.getBoundingClientRect()
  if (width < MIN_WIDTH || height < MIN_HEIGHT) return false
  let opacity = 1
  for (let at: Element | null = input; at !== null; at = at.parentElement) opacity *= Number(getComputedStyle(at).opacity)
  if (opacity < MIN_OPACITY) return false
  root.classList.add(PROBE)
  const seen = [0.1, 0.5, 0.9].every(x => [0.25, 0.75].every(y => document.elementFromPoint(left + width * x, top + height * y) === input))
  root.classList.remove(PROBE)
  return seen
}

type PageParts = {
  ui: UiPort
  layers: Pick<Layers, 'place' | 'treeOf'>
  mac: boolean
  // Runs a move of focus as the page's own
  move(focus: () => void): void
  // Focus in the current note, a key still held kept from it
  toNote(): void
}

// The page's side of a view with a shortcut: focus into it as the shortcut opens it and Escape out of it
export class ShortcutViews {
  private readonly parts: PageParts
  private readonly focus: ShortcutFocus

  constructor(parts: PageParts) {
    this.parts = parts
    this.focus = new ShortcutFocus({
      root: instance => this.root(instance),
      input: (instance, node) => {
        const tree = parts.layers.treeOf(parts.ui.views.owner(instance) as string, instance)
        const spec = tree.node(node)
        return spec?.kind === 'input' && spec.disabled !== true ? tree.element(node) : null
      },
      visible: reallyVisible,
      active: () => document.activeElement,
      focus: element => parts.move(() => element.focus({ preventScroll: true })),
    })
  }

  opened(instance: string, node: string): void {
    this.parts.layers.place()
    this.focus.open(instance, node)
  }

  placed(): void {
    this.focus.settle()
  }

  // Escape in a view with a shortcut closes it as the views menu's Hide does, its tree kept, and hetu gives the note its
  // focus. It comes before any binding of the plugin's and is the only close that moves focus to the note. One that
  // cancels an input method's candidate is that method's. False when the key is none of this
  escaped(event: KeyboardEvent, active: Element): boolean {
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

  private root(instance: string): HTMLElement | null {
    const owner = this.parts.ui.views.owner(instance)
    const root = owner === null ? null : this.parts.layers.treeOf(owner, instance).root
    return root?.checkVisibility() === true ? root : null
  }
}
