import { onOwnMessage } from '../lib/own-messages.ts'

// The menus, dialogs, popovers and lists open in the window, one set whatever draws each of them, with the frame rules
// they are held to. Escape closes the one opened last, once, unless a handler claimed the key first. A press main
// reports closes each one it was outside of, since the page alone never hears a press in a frame. Focus that was in
// one that closed goes back to what opened it, never to a frame, and to the page's own place when that is gone

export type Point = { x: number, y: number }

// How far apart the page and main may put one press, main taking its point from the screen
const SAME_PRESS_PX = 2
const same = (a: Point | null, b: Point) => a !== null && Math.abs(a.x - b.x) <= SAME_PRESS_PX && Math.abs(a.y - b.y) <= SAME_PRESS_PX

// One menu, dialog, popover or list. What draws it keeps its elements and its close up to date
export class Layer {
  content: HTMLElement | null = null
  trigger: HTMLElement | null = null
  // The one it was drawn inside of, which a press in it is inside of too
  parent: Layer | null = null
  close: () => void = () => {}
  // Left open by a press outside of it
  keepsOnOutsidePress = false
  // Once closed, focus goes to the page's own place and not to what opened it
  returnsToPage = false
  // What opened it, then what opened the one that sat in
  openers: readonly HTMLElement[] = []
  closedByPress = false

  readonly setContent = (element: HTMLElement | null): void => {
    this.content = element
  }

  readonly setTrigger = (element: HTMLElement | null): void => {
    this.trigger = element
  }

  holds(at: Node | null): boolean {
    return at !== null && (this.content?.contains(at) === true || this.trigger?.contains(at) === true)
  }
}

type Key = Pick<KeyboardEvent, 'key' | 'defaultPrevented' | 'isTrusted' | 'isComposing' | 'repeat' | 'preventDefault'>

export class OpenLayers {
  // Where every layer is drawn, an element of the core layer
  readonly container: HTMLElement
  private readonly focusBack: () => void
  private readonly open: Layer[] = []
  // The one just closed whose focus hasn't been given back yet
  private closing: Layer | null = null
  // A press the page felt that main hasn't reported yet, with what it was outside of, and one main reported that the
  // page hasn't felt yet
  private felt: Point & { outside: readonly Layer[] } | null = null
  private reported: Point | null = null

  // focusBack gives focus to the page's own place, the note
  constructor(container: HTMLElement, focusBack: () => void) {
    if (!container.isConnected || container.tagName === 'BODY') throw new Error('the layers need an element of their own in the page')
    this.container = container
    this.focusBack = focusBack
  }

  // Listens to the window until the answer is called
  start(): () => void {
    const listening = new AbortController()
    const { signal } = listening
    document.addEventListener('keydown', event => this.escape(event), { signal })
    window.addEventListener('pointerdown', event => this.feel(event), { capture: true, signal })
    const stop = onOwnMessage<{ hetu?: unknown, press?: unknown }>(data => {
      if (data?.hetu === 'press') this.pushed(data.press)
    })
    return () => {
      listening.abort()
      stop()
    }
  }

  // A layer opened, until the answer is called. What opened it is whatever holds focus before the layer takes it. One
  // opened as another closes, as a dialog from a menu, has the other's focus to give back
  opened(layer: Layer): () => void {
    const active = document.activeElement as HTMLElement | null
    const closing = this.closing !== layer && active?.tagName === 'BODY' ? this.closing : null
    const within = this.open.find(each => each !== layer && each.holds(active)) ?? closing
    if (closing !== null) this.closing = null
    layer.openers = [active, within?.trigger ?? null, ...(within?.openers ?? [])].filter(each => each !== null)
    layer.closedByPress = false
    this.open.push(layer)
    return () => {
      this.open.splice(this.open.indexOf(layer), 1)
      this.closing = layer
      // Once what draws it has taken it away
      queueMicrotask(() => this.giveBack(layer))
    }
  }

  // A press as main reported it. Enter in a frame comes with no point and closes nothing
  pushed(press: unknown): void {
    const { down, x, y } = (typeof press === 'object' && press !== null ? press : {}) as Record<string, unknown>
    if (down === true && typeof x === 'number' && typeof y === 'number') this.pressed({ x, y })
  }

  // A press the page heard itself, judged by what was under it then, since the page can act on it before main's word of
  // it arrives
  feel(event: { clientX: number, clientY: number, isTrusted: boolean, target: EventTarget | null }): void {
    if (!event.isTrusted) return
    const point = { x: event.clientX, y: event.clientY }
    this.felt = same(this.reported, point) ? null : { ...point, outside: this.outside(event.target as Element | null) }
    this.reported = null
  }

  // The layers open that this is in none of, the latest first
  private outside(at: Element | null): Layer[] {
    const inside = new Set<Layer>()
    for (const layer of this.open.filter(each => each.holds(at))) {
      for (let up: Layer | null = layer; up !== null; up = up.parent) inside.add(up)
    }
    return this.open.filter(each => !each.keepsOnOutsidePress && !inside.has(each)).reverse()
  }

  // Closes what the press was outside of
  private pressed(point: Point): void {
    const own = same(this.felt, point) ? this.felt : null
    if (own === null) this.reported = point
    else this.felt = null
    for (const layer of own?.outside ?? this.outside(document.elementFromPoint(point.x, point.y))) {
      if (!this.open.includes(layer)) continue
      layer.closedByPress = true
      layer.close()
    }
  }

  // Heard last on the document, so what is inside a layer claims Escape first. A held key and one an input method
  // composes with close nothing
  escape(event: Key): void {
    const top = this.open.at(-1)
    if (top === undefined || event.key !== 'Escape' || event.defaultPrevented || !event.isTrusted || event.isComposing) return
    event.preventDefault()
    if (event.repeat) return
    top.closedByPress = false
    top.close()
  }

  // After a press focus goes where the human pressed, and focus already elsewhere stays there, but for a layer that
  // returns it to the page, where only focus in another open layer does
  private giveBack(layer: Layer): void {
    const last = this.closing === layer
    if (last) this.closing = null
    if (!last || this.open.includes(layer) || layer.closedByPress) return
    const active = document.activeElement
    if (layer.returnsToPage) {
      if (!this.open.some(each => each.content?.contains(active))) this.focusBack()
      return
    }
    if (active !== null && active.tagName !== 'BODY' && layer.content?.contains(active) !== true) return
    for (const element of [layer.trigger, ...layer.openers]) {
      if (element === null || !element.isConnected || element.tagName === 'IFRAME') continue
      element.focus({ preventScroll: true })
      if (document.activeElement === element && element.tagName !== 'BODY') return
    }
    this.focusBack()
  }
}
