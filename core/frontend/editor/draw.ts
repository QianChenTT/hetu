import { type Enter, nodeIn, type NodeEventType, noteOn, type Payload, type PayloadType, type UiNode } from '../../api/ui.ts'
import { dividerRange, type ColumnDivider, columnMove, columnRange, stepSizes } from './drag.ts'
import { dividerDelta } from './keys.ts'
import { dividerName } from './layout/arrange.ts'
import { type EnterInput, RowEnter } from './row-enter.ts'
import { LAYOUT_OWNER, SKELETON } from './ui-port.ts'

// One plugin's tree drawn with the drawer's own elements. Nodes are kept by id, so a redraw changes elements in place
// and an input keeps its focus and what is typed. Styles go in as values with style.setProperty, already checked
// against the list, and hover, focus and pressed styles apply here with no round trip. Text is always text. The layout's
// slots, editors and titles are placeholders the drawer fills or lays its own elements over. A redraw writes only what
// changed and counts its writes, which the page holds each owner to a budget of. Every element knows its owner and
// surface, which the page reads to send an event to that owner and no other

export type DrawHooks = {
  event(node: string, type: NodeEventType, value?: string | boolean): void
  // A node carrying a payload was pressed: the drawer runs the drag
  dragStart(node: string, payload: Payload, event: PointerEvent): void
  // A node carrying a payload was clicked from the keyboard, Enter or Space on it with focus, which counts as a click.
  // payload is the one it carried when the key went down
  payloadActivated(node: string, payload: Payload): void
  // Enter in an input opens the note on the row its plugin named for it. acts is what acts answered at that Enter
  rowEntered(note: string, acts: number): void
  // How many times the human has acted, the key being handled counted
  acts(): number
  // A split's divider was pressed
  divider(node: string, index: number, event: PointerEvent, split: HTMLElement): void
  // An arrow key moved a split's divider, to these sizes, which the owner hears as it hears a drag's end
  dividerMoved(node: string, sizes: number[]): void
  // Where an icon of the owner's own files loads from
  iconUrl(src: string): string
  // A URL main minted for one load of a note's image for the owner, null when it minted none
  imageUrl(path: string): Promise<string | null>
  // A list scrolled or its box changed size, so its rows on screen changed
  scrolled(): void
}

export type Tagged = { readonly tree: TreeView, readonly id: string }
const tags = new WeakMap<Element, Tagged>()

// The node an element belongs to, walking up from it, with the tree that drew it
export function taggedOf(start: Element | null): Tagged | null {
  for (let at = start; at !== null; at = at.parentElement) {
    const tag = tags.get(at)
    if (tag !== undefined) return tag
  }
  return null
}

type States = { hover: boolean, focus: boolean, pressed: boolean }
// look is the style last put on the element, so an unchanged one writes nothing. placed is what the parent last set on
// the element to place it, a list row's class and box or a split child's flex, which goes once another parent or none
// places the element
type Held = {
  node: UiNode, element: HTMLElement, states: States, applied: string[], look: string, value?: unknown
  placed: Placed | null
}
type Placed = { row: boolean, style: Record<string, string> }

// Rows drawn past each edge of a list: as many as the list shows and at least this many, so the rows a fast scroll
// brings on screen are drawn before its scroll event comes
const MIN_LIST_SLACK = 4

export class TreeView {
  readonly owner: string
  readonly surface: string
  readonly root: HTMLElement
  private readonly hooks: DrawHooks
  private held = new Map<string, Held>()
  private tree: UiNode | null = null
  // The ids a parent placed in the draw going on
  private placedThisDraw = new Set<string>()
  // Each list's height its rows were last counted for. A list whose box changes size draws its rows again
  private readonly listHeights = new Map<HTMLElement, number>()
  private sized: ResizeObserver | null = null
  private readonly rowEnter = new RowEnter(() => performance.now())
  // The row each input names for Enter anew in the draw going on, by the input
  private named = new Map<string, string>()
  // Filled each draw: the layout's placeholders, zones and drop targets by node id
  placeholders = new Map<string, { node: UiNode, element: HTMLElement }>()
  zones = new Map<string, HTMLElement>()

  constructor(owner: string, surface: string, hooks: DrawHooks) {
    this.owner = owner
    this.surface = surface
    this.hooks = hooks
    this.root = document.createElement('div')
    this.root.className = 'hetu-surface'
  }

  node(id: string): UiNode | null {
    return this.held.get(id)?.node ?? null
  }

  element(id: string): HTMLElement | null {
    return this.held.get(id)?.element ?? null
  }

  // Draws the tree, answering how many writes to the page it took. Focus an element held before the draw stays on
  // it when the draw moved it, which takes focus away
  render(tree: UiNode | null): number {
    const focused = this.focused()
    this.tree = tree
    this.writes = 0
    const seen = new Set<string>()
    this.placedThisDraw = new Set()
    this.placeholders = new Map()
    this.zones = new Map()
    this.named = new Map()
    const top = tree === null ? [] : [this.build(tree, seen)]
    this.writes += this.sync(this.root, top)
    for (const [id, held] of this.held) {
      if (seen.has(id)) {
        if (held.placed !== null && !this.placedThisDraw.has(id)) this.place(held, null)
        continue
      }
      this.drop(held.element)
      this.held.delete(id)
      this.writes++
    }
    // For the input holding focus alone, so a draw naming rows for many inputs looks through its lists once
    const named = focused === null ? undefined : this.named.get(focused.id)
    if (named !== undefined) this.intoSight(named)
    // Read before focus is put back, which would count as an act of the human's
    const entered = this.rowEnter.drawn(id => this.inputNow(id))
    this.refocus(focused)
    if (entered !== null) this.hooks.rowEntered(entered.note, entered.acts)
    return this.writes
  }

  // The row holding this node scrolled into sight, its list alone moved and no further than it takes. The scroll draws the
  // rows then on screen as the human's own does
  private intoSight(id: string): void {
    for (const { node, element } of this.held.values()) {
      const at = node.kind === 'list' ? node.rows.findIndex(row => nodeIn(row, id) !== null) : -1
      const room = element.clientHeight
      if (node.kind !== 'list' || at === -1 || room === 0) continue
      const top = at * node.rowHeight
      const to = Math.min(top, Math.max(element.scrollTop, top + node.rowHeight - room))
      if (to === element.scrollTop) continue
      element.scrollTop = to
      this.writes++
    }
  }

  // An input as Enter in it reads it, null when the tree draws none of that id that takes text
  private inputNow(id: string): EnterInput | null {
    const held = this.held.get(id)
    if (held?.node.kind !== 'input' || held.node.disabled === true) return null
    return { text: (held.element as HTMLInputElement).value, enter: held.node.enter, note: node => noteOn(this.tree, node), acts: this.hooks.acts() }
  }

  // The node of this tree holding focus, with the element in it that does
  private focused(): { id: string, active: Element } | null {
    const active = document.activeElement
    const tag = taggedOf(active)
    return active !== null && tag?.tree === this ? { id: tag.id, active } : null
  }

  // Focus back on the element that held it, when the draw took it away and the element is still drawn. Focus the human or
  // the page moved elsewhere stays there. An element of another kind drawn under the same id never gets it: the plugin
  // would put a button where the human types, whose keys are bindings and whose Space opens a note (D-930)
  private refocus(was: { id: string, active: Element } | null): void {
    if (was === null || document.activeElement === was.active) return
    if (document.activeElement !== null && document.activeElement !== document.body) return
    const element = this.held.get(was.id)?.element
    if (element?.isConnected === true && element.contains(was.active)) (was.active as HTMLElement).focus({ preventScroll: true })
  }

  // What the parent sets on an element to place it, written only where it changed, or null for an element no parent
  // placed this draw. A property the parent no longer sets goes and the plugin's own style is put back in its place
  private place(held: Held, placed: Placed | null): void {
    const element = held.element
    const before = held.placed
    if (placed !== null) this.placedThisDraw.add(held.node.id)
    if ((before?.row ?? false) !== (placed?.row ?? false)) {
      element.classList.toggle('hetu-row', placed?.row === true)
      this.writes++
    }
    let cleared = false
    for (const name of Object.keys(before?.style ?? {})) {
      if (placed?.style[name] !== undefined) continue
      element.style.removeProperty(name)
      this.writes++
      cleared = true
    }
    held.placed = placed
    if (cleared) {
      held.look = ''
      this.writes += style(held)
    }
    for (const [name, value] of Object.entries(placed?.style ?? {})) this.put(element, name, value)
  }

  // An element taken out or moved while the pointer was on it never hears the pointer leave, so it drops the hover and
  // pressed looks it had
  private dropPointerStates(element: Element): void {
    const tag = tags.get(element)
    if (tag?.tree !== this) return
    const held = this.held.get(tag.id)
    if (held?.element !== element || (!held.states.hover && !held.states.pressed)) return
    held.states.hover = false
    held.states.pressed = false
    this.writes += style(held)
  }

  // The parent's children made exactly these, in order. Those no longer among them go first, so one that stays moves
  // only when it is out of place among the others. Answers the moves
  private sync(parent: HTMLElement, children: readonly HTMLElement[]): number {
    let moves = 0
    const keep = new Set<Element>(children)
    for (let at = parent.firstElementChild; at !== null;) {
      const next = at.nextElementSibling
      if (!keep.has(at)) {
        at.remove()
        this.dropPointerStates(at)
        moves++
      }
      at = next
    }
    let at = parent.firstElementChild
    for (const child of children) {
      if (child === at) {
        at = at.nextElementSibling
        continue
      }
      if (child.parentElement !== null) this.dropPointerStates(child)
      parent.insertBefore(child, at)
      moves++
    }
    return moves
  }

  private writes = 0
  // The arrow presses a focused divider is in the middle of
  private readonly arrows = new WeakMap<HTMLElement, ReturnType<typeof arrowSteps>>()

  // A property set only when it differs, counted
  private put(element: HTMLElement, name: string, value: string): void {
    if (element.style.getPropertyValue(name) === value) return
    element.style.setProperty(name, value)
    this.writes++
  }

  // A list scrolled: draw the rows now on screen
  refresh(): number {
    return this.render(this.tree)
  }

  private build(node: UiNode, seen: Set<string>): HTMLElement {
    seen.add(node.id)
    let held = this.held.get(node.id)
    let made = false
    if (held === undefined || held.node.kind !== node.kind) {
      if (held !== undefined) this.drop(held.element)
      const element = this.create(node)
      held = { node, element, states: { hover: false, focus: false, pressed: false }, applied: [], look: '', placed: null }
      this.held.set(node.id, held)
      this.wire(held)
      made = true
      this.writes++
    }
    const before = held.node
    // What the node had before, to write only what changed. A new element has nothing yet
    const was = made ? null : before
    held.node = node
    const element = held.element
    this.writes += style(held)
    if (was?.tip !== node.tip || made) {
      if (node.tip === undefined) element.removeAttribute('title')
      else element.title = node.tip
    }
    // The note a row carries, which tier 0 reads the row by
    const note = node.drag?.type === 'note' ? node.drag.value : undefined
    if (element.dataset.hetuNotePath !== note) {
      if (note === undefined) delete element.dataset.hetuNotePath
      else element.dataset.hetuNotePath = note
    }
    if (node.zone !== undefined) this.zones.set(node.zone, element)
    switch (node.kind) {
      case 'box':
      case 'scroll':
        this.writes += this.sync(element, this.kids(node.children, seen))
        break
      case 'text':
        if (was?.kind !== 'text' || was.text !== node.text) {
          element.textContent = node.text
          this.writes++
        }
        break
      case 'icon': {
        const image = element as HTMLImageElement
        const src = this.hooks.iconUrl(node.src)
        if (image.getAttribute('src') !== src) image.src = src
        image.alt = node.alt ?? ''
        break
      }
      case 'image': {
        const image = element as HTMLImageElement
        image.alt = node.alt ?? ''
        // Each URL loads once, so one is asked for a new element or another path only
        if (was?.kind !== 'image' || was.path !== node.path) this.image(held, node.path)
        break
      }
      case 'button':
        if (was?.kind !== 'button' || was.text !== node.text) {
          element.textContent = node.text
          this.writes++
        }
        // The layout's own button stays focusable while it does nothing, as disabled would drop the focus on it
        if (this.surface === SKELETON) element.ariaDisabled = String(node.disabled === true)
        else (element as HTMLButtonElement).disabled = node.disabled === true
        break
      case 'input': {
        const input = element as HTMLInputElement
        // Only a value the plugin changed is put back, so what the human is typing isn't overwritten by an older one
        if (before.kind !== 'input' || before.value !== node.value || held.value === undefined) input.value = node.value
        held.value = node.value
        input.placeholder = node.placeholder ?? ''
        input.disabled = node.disabled === true
        if (was?.kind === 'input' && node.enter !== undefined && namesAnew(was.enter, node.enter)) this.named.set(node.id, node.enter.node)
        break
      }
      case 'checkbox': {
        const box = element.querySelector('input') as HTMLInputElement
        box.checked = node.checked
        box.disabled = node.disabled === true
        if (was?.kind !== 'checkbox' || was.label !== node.label) {
          ;(element.querySelector('span') as HTMLElement).textContent = node.label ?? ''
          this.writes++
        }
        break
      }
      case 'select': {
        const select = element as HTMLSelectElement
        if (was?.kind !== 'select' || JSON.stringify(was.options) !== JSON.stringify(node.options)) {
          select.replaceChildren(...node.options.map(option => {
            const made = document.createElement('option')
            made.value = option.value
            made.textContent = option.text
            return made
          }))
          this.writes += node.options.length + 1
        }
        if (select.value !== node.value) select.value = node.value
        select.disabled = node.disabled === true
        break
      }
      case 'list':
        this.list(held, node, seen)
        break
      case 'split':
        this.split(element, node, seen)
        break
      case 'slot':
      case 'editor':
      case 'title':
        this.placeholders.set(node.id, { node, element })
        break
    }
    return element
  }

  // A node's children, built
  private kids(children: UiNode[] | undefined, seen: Set<string>): HTMLElement[] {
    return (children ?? []).map(child => this.build(child, seen))
  }

  // The image shows once its URL comes, while the element still draws that path. A URL loads once, so a load that
  // fails, as a second request for it does, asks for one new URL and no more
  private image(held: Held, path: string, again = true): void {
    const image = held.element as HTMLImageElement
    image.removeAttribute('src')
    this.writes++
    const current = () => this.held.get(held.node.id) === held && held.node.kind === 'image' && held.node.path === path
    void this.hooks.imageUrl(path).then(url => {
      if (url === null || !current()) return
      if (again) {
        image.addEventListener('error', () => {
          if (current() && image.getAttribute('src') === url) this.image(held, path, false)
        }, { once: true })
      }
      image.src = url
    }, () => {})
  }

  private list(held: Held, node: Extract<UiNode, { kind: 'list' }>, seen: Set<string>): void {
    const element = held.element
    const inner = element.firstElementChild as HTMLElement
    this.put(inner, 'height', `${node.rows.length * node.rowHeight}px`)
    this.listHeights.set(element, element.clientHeight)
    const shows = Math.ceil((element.clientHeight || 600) / node.rowHeight)
    const slack = Math.max(MIN_LIST_SLACK, shows)
    const first = Math.max(0, Math.floor(element.scrollTop / node.rowHeight) - slack)
    const count = shows + slack * 2
    const rows: HTMLElement[] = []
    for (let at = first; at < Math.min(node.rows.length, first + count); at++) {
      const row = this.build(node.rows[at] as UiNode, seen)
      this.place(this.heldOf(row), { row: true, style: { top: `${at * node.rowHeight}px`, height: `${node.rowHeight}px` } })
      rows.push(row)
    }
    this.writes += this.sync(inner, rows)
  }

  private split(element: HTMLElement, node: Extract<UiNode, { kind: 'split' }>, seen: Set<string>): void {
    const children = this.kids(node.children, seen)
    this.put(element, 'display', 'flex')
    this.put(element, 'flex-direction', node.direction)
    const ordered: HTMLElement[] = []
    const filler = fillerOf(node.sizes, children.length)
    // In hetu's own layout the sides narrow together in a window too narrow for their set widths, each down to its least.
    // A plugin's split keeps the sizes it set
    const shrink = this.owner === LAYOUT_OWNER && node.direction === 'row' ? 1 : 0
    // While the human drags a divider the children stay as the drag left them, whatever draws again meanwhile
    const dragged = element.dataset.dragged !== undefined
    children.forEach((child, at) => {
      const size = node.sizes?.[at]
      const last = at === children.length - 1
      const drawn = at === filler || size === undefined ? '1 1 0' : `0 ${shrink} ${size}px`
      const flex = dragged ? child.style.flex || drawn : drawn
      const min = node.direction === 'row' ? 'min-width' : 'min-height'
      this.place(this.heldOf(child), { row: false, style: { flex, [min]: `${node.min?.[at] ?? 0}px` } })
      ordered.push(child)
      if (!last && node.resizable === true) {
        const divider = element.querySelector<HTMLElement>(`:scope > [data-divider="${at}"]`) ?? this.divider(node, at, element)
        const label = dividerName(this.heldOf(child).node.id, children[at + 1] === undefined ? undefined : this.heldOf(children[at + 1] as HTMLElement).node.id) ?? `Resize panels ${at + 1} and ${at + 2}`
        if (divider.getAttribute('aria-label') !== label) divider.setAttribute('aria-label', label)
        ordered.push(divider)
      }
    })
    this.writes += this.sync(element, ordered)
  }

  // A split's divider after child at. The window splitter pattern: a separator, its size the child before it, moved by
  // arrows. It joins the Tab order once it announces a size, since a separator with no value says nothing
  private divider(node: Extract<UiNode, { kind: 'split' }>, at: number, split: HTMLElement): HTMLElement {
    const divider = document.createElement('div')
    divider.dataset.divider = String(at)
    divider.className = `hetu-divider hetu-divider-${node.direction}`
    divider.setAttribute('role', 'separator')
    divider.setAttribute('aria-orientation', node.direction === 'row' ? 'vertical' : 'horizontal')
    divider.addEventListener('focus', () => this.announce(divider))
    divider.addEventListener('blur', () => this.arrows.delete(divider))
    divider.addEventListener('keydown', event => {
      const delta = event.isTrusted && !event.altKey && !event.ctrlKey && !event.metaKey ? dividerDelta(event.key, node.direction) : null
      if (delta === null) return
      event.preventDefault()
      const sizes = this.stepped(divider, delta)
      if (sizes !== null) this.hooks.dividerMoved(node.id, sizes)
      requestAnimationFrame(() => this.announce(divider))
    })
    divider.addEventListener('pointerdown', event => {
      if (!event.isTrusted || event.button !== 0) return
      event.preventDefault()
      this.hooks.divider(node.id, at, event, split)
    })
    return divider
  }

  // The split a divider is in and what it was drawn from, null for a divider outside any split of this tree
  private splitOf(divider: HTMLElement): { split: HTMLElement, spec: Extract<UiNode, { kind: 'split' }> } | null {
    const split = divider.parentElement
    const spec = split === null ? null : this.node((tags.get(split) as Tagged | undefined)?.id ?? '')
    return split === null || spec?.kind !== 'split' ? null : { split, spec }
  }

  // The size a divider announces: the child before it and the room it has, read from where the children are now. A
  // divider with nothing laid out says nothing and stays out of the Tab order
  announce(divider: HTMLElement): void {
    const at = this.splitOf(divider)
    if (at === null) return
    const children = splitChildren(at.split)
    const sizes = standingSizesOf(children, at.spec.direction, at.spec)
    if (sizes.every(size => size === 0)) return
    const index = Number(divider.dataset.divider)
    const column = columnDividerOf(children, at.spec, sizes, index)
    const { now, min, max } = column === null ? dividerRange(sizes, at.spec.min, index) : columnRange(column)
    divider.setAttribute('aria-valuenow', String(now))
    divider.setAttribute('aria-valuemin', String(min))
    divider.setAttribute('aria-valuemax', String(max))
    divider.tabIndex = 0
  }

  // The sizes of a split once an arrow key moved a divider one step, set on its children at once as a drag sets them, so
  // a key held down steps from the new size and not the one drawn before
  private stepped(divider: HTMLElement, delta: number): number[] | null {
    const at = this.splitOf(divider)
    if (at === null) return null
    const children = splitChildren(at.split)
    const index = Number(divider.dataset.divider)
    if (narrowableSetSizes(children).every(size => size === null)) {
      const { sizes } = dividerMoves(children, at.spec, index)(delta)
      sizeChildren(children, at.spec, sizes)
      return sizes
    }
    let run = this.arrows.get(divider)
    if (run === undefined || !run.holds(children)) this.arrows.set(divider, run = arrowSteps(children, at.spec, index))
    return run.step(delta)
  }

  // Every divider of the tree announcing where it stands, which the page asks once the boxes are laid out
  announceDividers(): void {
    for (const divider of this.root.querySelectorAll<HTMLElement>('[data-divider]')) this.announce(divider)
  }

  // What the tree holds for an element it built this draw
  private heldOf(element: HTMLElement): Held {
    return this.held.get((tags.get(element) as Tagged).id) as Held
  }

  // An element the tree no longer draws, taken out of the page and no longer watched
  private drop(element: HTMLElement): void {
    element.remove()
    this.listHeights.delete(element)
    this.sized?.unobserve(element)
  }

  // A list is watched for a change of its size, which no draw follows when it comes from the window or a divider. A
  // list out of the page, as in a tree the page dropped, asks for nothing
  private watch(list: HTMLElement): void {
    this.sized ??= new ResizeObserver(entries => {
      const changed = entries.some(entry => {
        const counted = this.listHeights.get(entry.target as HTMLElement)
        return entry.target.isConnected && counted !== undefined && counted !== (entry.target as HTMLElement).clientHeight
      })
      if (changed) this.hooks.scrolled()
    })
    this.sized.observe(list)
  }

  private create(node: UiNode): HTMLElement {
    let element: HTMLElement
    switch (node.kind) {
      case 'text':
        element = document.createElement('span')
        break
      case 'icon':
      case 'image':
        element = document.createElement('img')
        ;(element as HTMLImageElement).draggable = false
        break
      case 'button':
        element = document.createElement('button')
        ;(element as HTMLButtonElement).type = 'button'
        break
      case 'input': {
        const input = document.createElement('input')
        input.type = 'text'
        input.autocomplete = 'off'
        input.spellcheck = false
        element = input
        break
      }
      case 'checkbox': {
        element = document.createElement('label')
        const box = document.createElement('input')
        box.type = 'checkbox'
        element.append(box, document.createElement('span'))
        break
      }
      case 'select':
        element = document.createElement('select')
        break
      case 'list':
        element = document.createElement('div')
        element.append(document.createElement('div'))
        element.addEventListener('scroll', () => this.hooks.scrolled(), { passive: true })
        this.watch(element)
        break
      default:
        element = document.createElement('div')
    }
    // A title or editor placeholder is the layout's box, apart from the element the drawer lays over it
    element.classList.add('hetu-node', node.kind === 'title' || node.kind === 'editor' ? `hetu-${node.kind}-place` : `hetu-${node.kind}`)
    return element
  }

  // Listeners made once per element, reading the node as it is now
  private wire(held: Held): void {
    const element = held.element
    const id = held.node.id
    tags.set(element, { tree: this, id })
    const state = (name: keyof States, on: boolean) => {
      if (held.states[name] === on) return
      held.states[name] = on
      style(held)
    }
    element.addEventListener('pointerenter', () => state('hover', true))
    element.addEventListener('pointerleave', () => {
      state('hover', false)
      state('pressed', false)
    })
    element.addEventListener('pointerdown', event => {
      state('pressed', true)
      const { drag } = held.node
      if (drag !== undefined && event.isTrusted && event.button === 0) {
        event.stopPropagation()
        this.hooks.dragStart(id, drag, event)
      }
    })
    element.addEventListener('pointerup', () => state('pressed', false))
    element.addEventListener('focusin', () => state('focus', true))
    element.addEventListener('focusout', () => state('focus', false))
    // The payload as Enter or Space went down on this node itself, taken once by the click that key makes, as a press
    // takes it at pointerdown. A held key's repeats arm nothing, so a payload drawn anew under a held key never opens
    let armed: Payload | null = null
    element.addEventListener('keydown', event => {
      const key = event.key === 'Enter' || event.key === ' '
      armed = event.isTrusted && key && !event.repeat && event.target === element ? held.node.drag ?? null : null
    })
    element.addEventListener('click', event => {
      if (!event.isTrusted || element.ariaDisabled === 'true') return
      const { node } = held
      // A pointer's click came through the drag already. A keyboard's carries no pointer, detail 0
      const payload = armed
      armed = null
      if (event.detail === 0 && event.target === element && payload !== null) this.hooks.payloadActivated(id, payload)
      if (node.kind === 'button' || node.click === true) {
        event.stopPropagation()
        this.hooks.event(id, 'click')
      }
    })
    if (held.node.kind === 'input') {
      const input = element as HTMLInputElement
      input.addEventListener('input', event => {
        if (event.isTrusted) this.hooks.event(id, 'input', input.value)
      })
      input.addEventListener('keydown', event => {
        if (event.isTrusted && event.key === 'Enter') this.hooks.event(id, 'submit', input.value)
        const at = this.inputNow(id)
        const note = at === null ? null : this.rowEnter.pressed(id, event, at)
        if (at !== null && note !== null) this.hooks.rowEntered(note, at.acts)
      })
    }
    if (held.node.kind === 'checkbox') {
      const box = element.querySelector('input') as HTMLInputElement
      box.addEventListener('change', event => {
        if (event.isTrusted) this.hooks.event(id, 'change', box.checked)
      })
    }
    if (held.node.kind === 'select') {
      const select = element as HTMLSelectElement
      select.addEventListener('change', event => {
        if (event.isTrusted) this.hooks.event(id, 'change', select.value)
      })
    }
  }

  // Whether the node takes a drop of this type
  accepts(id: string): readonly PayloadType[] {
    return this.held.get(id)?.node.accepts ?? []
  }
}

// Whether Enter stands for another row now, or for one of other text's rows, which may sit elsewhere
const namesAnew = (was: Enter | undefined, now: Enter): boolean => was?.node !== now.node || was.typed !== now.typed

// The children of a split drawn by the drawer, its dividers left out
export function splitChildren(split: HTMLElement): HTMLElement[] {
  return [...split.children].filter(child => !(child as HTMLElement).dataset.divider) as HTMLElement[]
}

// How big each child is drawn along the split, in pixels
export function sizesOf(children: readonly HTMLElement[], direction: 'row' | 'column'): number[] {
  return children.map(child => (direction === 'row' ? child.getBoundingClientRect().width : child.getBoundingClientRect().height))
}

// The flex basis in pixels a child was set to, null for one that takes what the others leave
function basisOf(child: HTMLElement): number | null {
  const basis = child.style.flexGrow === '0' ? /^(\d+(?:\.\d+)?)px$/.exec(child.style.flexBasis) : null
  return basis === null ? null : Number(basis[1])
}

// Whether a child was set a size it may be drawn under once its split runs out of room, true when it has room too
function mayNarrow(child: HTMLElement): boolean {
  return child.style.flexGrow === '0' && child.style.flexShrink === '1'
}

// What each child that may be drawn narrower than it was set was set to, null for the others
export function narrowableSetSizes(children: readonly HTMLElement[]): (number | null)[] {
  return children.map(child => (mayNarrow(child) ? basisOf(child) : null))
}

// The divider as hetu's own columns move it, null in a split whose children don't narrow
function columnDividerOf(children: readonly HTMLElement[], spec: Extract<UiNode, { kind: 'split' }>, from: readonly number[], index: number): ColumnDivider | null {
  const set = narrowableSetSizes(children)
  const room = set.every(size => size === null) ? null : roomOf(children[0]?.parentElement ?? null, spec.direction)
  return room === null ? null : { set, min: spec.min, from, room, index }
}

// The moves of one divider from where its split stands now, as a drag or an arrow key makes them: the sizes a move by
// delta leaves the children set to and whether the owner keeps them
export function dividerMoves(children: readonly HTMLElement[], spec: Extract<UiNode, { kind: 'split' }>, index: number): (delta: number) => { sizes: number[], kept: boolean } {
  const from = standingSizesOf(children, spec.direction, spec)
  const column = columnDividerOf(children, spec, from, index)
  if (column === null) return delta => ({ sizes: stepSizes(from, spec.min, index, delta), kept: true })
  const unmoved = from.map((size, at) => column.set[at] ?? size)
  return delta => {
    const moved = columnMove(column, delta)
    return { sizes: moved ?? unmoved, kept: moved !== null }
  }
}

// A divider held by the pointer: move follows it and end answers the sizes to keep, null to keep none. In hetu's own
// layout nothing moves before the press is a drag, so a click that wobbles keeps and draws nothing. A cancelled pointer
// puts every child back as the press found it
export function dividerHold(children: readonly HTMLElement[], spec: Extract<UiNode, { kind: 'split' }>, index: number, own: boolean): { move: (delta: number, dragging: boolean) => void, end: (how: 'drop' | 'click' | 'cancel') => number[] | null } {
  const found = children.map(child => child.style.flex)
  const moves = dividerMoves(children, spec, index)
  let last = moves(0)
  return {
    move(delta, dragging) {
      if (own && !dragging) return
      last = moves(delta)
      sizeChildren(children, spec, last.sizes)
    },
    end(how) {
      if (how === 'cancel') {
        children.forEach((child, at) => child.style.setProperty('flex', found[at] as string))
        return null
      }
      return (own && how === 'click') || !last.kept ? null : last.sizes
    },
  }
}

// The arrow presses on one divider of hetu's own columns, counted from where the first found them as one drag is, so
// the opposite arrow gives back what a press took, the pushed side's set width too. A press that moves nothing is not
// counted. holds answers whether the columns still stand as the last press left them
export function arrowSteps(children: readonly HTMLElement[], spec: Extract<UiNode, { kind: 'split' }>, index: number): { step: (delta: number) => number[] | null, holds: (now: readonly HTMLElement[]) => boolean } {
  const move = dividerMoves(children, spec, index)
  const room = () => roomOf(children[0]?.parentElement ?? null, spec.direction)
  const began = room()
  let total = 0
  let last = move(0).sizes
  return {
    step(delta) {
      const { sizes } = move(total + delta)
      if (sizes.every((size, at) => size === last[at])) return null
      total += delta
      last = sizes
      sizeChildren(children, spec, sizes)
      return sizes
    },
    holds: now => room() === began && narrowableSetSizes(now).every((size, at) => now[at] === children[at] && (size === null || size === last[at])),
  }
}

// The sizes a split's children stand at: each child's flex basis where it was given one in pixels and keeps it, the
// filler what the split has left for it, neither under the child's minimum, which it is drawn at in a split too small
// for them all. A child that narrows with its split or has nothing set yet is read as drawn. A step or a drag starts
// from these: a child that keeps its set size draws over it with a border or padding, and a step from the drawn size
// would carry the difference. The columns of hetu's layout, which narrow, have neither
export function standingSizesOf(children: readonly HTMLElement[], direction: 'row' | 'column', spec: Extract<UiNode, { kind: 'split' }>): number[] {
  const drawn = sizesOf(children, direction)
  const filler = fillerOf(spec.sizes, children.length)
  const least = (at: number) => spec.min?.[at] ?? 0
  const sizes = children.map((child, at) => {
    const basis = mayNarrow(child) ? null : basisOf(child)
    return basis === null ? (drawn[at] as number) : Math.max(least(at), basis)
  })
  const room = roomOf(children[0]?.parentElement ?? null, direction)
  const others = sizes.reduce((sum, size, at) => (at === filler ? sum : sum + size), 0)
  sizes[filler] = room === null ? drawn[filler] as number : Math.max(least(filler), room - others)
  return sizes
}

// What a split has along its direction for its children: its inside less what its dividers and gaps take, null before
// it is laid out
function roomOf(split: HTMLElement | null, direction: 'row' | 'column'): number | null {
  if (split === null) return null
  const look = getComputedStyle(split)
  const row = direction === 'row'
  const inside = (row ? split.clientWidth : split.clientHeight) - Number.parseFloat(row ? look.paddingLeft : look.paddingTop) - Number.parseFloat(row ? look.paddingRight : look.paddingBottom)
  const kids = [...split.children] as HTMLElement[]
  const dividers = kids.filter(kid => kid.dataset.divider !== undefined).reduce((sum, kid) => sum + (row ? kid.getBoundingClientRect().width : kid.getBoundingClientRect().height), 0)
  const gap = Number.parseFloat(row ? look.columnGap : look.rowGap) || 0
  const room = inside - dividers - gap * (kids.length - 1)
  return Number.isFinite(room) && room > 0 ? room : null
}

// The children sized as a divider's move leaves them, the one that takes what the others leave still taking it
export function sizeChildren(children: readonly HTMLElement[], spec: Extract<UiNode, { kind: 'split' }>, sizes: readonly number[]): void {
  const filler = fillerOf(spec.sizes, children.length)
  children.forEach((child, at) => child.style.setProperty('flex', at === filler ? '1 1 0' : `0 ${mayNarrow(child) ? 1 : 0} ${sizes[at]}px`))
}

// The child of a split that takes the space the others leave: the one sized 0, else the last
export function fillerOf(sizes: readonly number[] | undefined, count: number): number {
  const zero = sizes?.indexOf(0) ?? -1
  return zero === -1 ? count - 1 : zero
}

// The node's style with the states it is in, on its element. Nothing is written when it is the style
// put there last, else the properties set last time are cleared first. Answers the writes
function style(held: Held): number {
  const { node, element, states } = held
  const merged = {
    ...node.style,
    ...(states.hover ? node.hover : {}),
    ...(states.focus ? node.focus : {}),
    ...(states.pressed ? node.pressed : {}),
  }
  const look = JSON.stringify(merged)
  if (look === held.look) return 0
  for (const name of held.applied) element.style.removeProperty(name)
  for (const [name, value] of Object.entries(merged)) element.style.setProperty(name, value)
  held.applied = Object.keys(merged)
  held.look = look
  return held.applied.length + 1
}
