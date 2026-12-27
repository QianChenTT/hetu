import { keepHeldKey } from '../../acts.ts'
import { EDITOR, type Key } from '../grid/index.ts'
import type { GridPage } from './controller.ts'

// Focus when the window, the tab, the strip or the divider that held it goes, by the person's act, its plugin or a room too
// small for it: to what shows in its place, a strip where the window folded, else to the queue's control or the title in the
// bar, never to nothing and never to the note, where the person's next letters would be typed and the undo key would take
// text back. A head drawn anew takes the element focus was on, which goes to that view's own tab or window. A key still held
// isn't typed there. From the line in the bar it goes to the divider or the title the last act was made on

type Parts = {
  grid: Pick<GridPage, 'snapshot' | 'tabsWith' | 'focusWanted' | 'actedOn'>
  root: HTMLElement
  // The line in the bar, whose Undo goes with it
  said: HTMLElement
  // The view an instance draws, null for none
  viewOf(instance: string): Key | null
  // Focus on an element, as the page's own move
  rest(to: HTMLElement): void
}

// One that is inert is a view on its way to or from the queue, or under what covers the page
const seen = (element: Element | null): element is Element => element !== null && element !== document.body && element.isConnected && element.checkVisibility() && element.closest('[inert]') === null

export class WindowFocus {
  private readonly parts: Parts
  // Where focus was as the map took it
  private aside: { element: Element | null, view: Key | null } | null = null
  // The view focus is in, or its head, the views of its window and the element of a head that has it
  // view is '' for what stands by no view, as the line in the bar
  private held: { view: Key, tabs: Key[], inHead: Element | null, line: boolean } | null = null
  // What focus left last with nothing taking it. Where that still stands focus was moved off it, as by a press on nothing
  private left: Element | null = null

  constructor(parts: Parts) {
    this.parts = parts
  }

  watch(page: Window): void {
    page.document.addEventListener('focusin', ({ target }) => this.on(target as Element))
    page.document.addEventListener('focusout', ({ target }) => {
      const left = this.left = target as Element
      // Where nothing takes it and what it left still stands, the person pressed on nothing, which later changes give no focus
      // back for. Read once a draw that takes the element away is done with it
      queueMicrotask(() => {
        if (this.left === left && !seen(page.document.activeElement) && seen(left)) this.held = null
      })
    })
    // A frame takes focus with no more than this said
    page.addEventListener('blur', () => {
      const active = page.document.activeElement
      if (active?.localName === 'iframe') this.on(active)
    })
  }

  private on(target: Element): void {
    this.left = null
    const drawn = target.closest<HTMLElement>('[data-hetu-view]')?.dataset.hetuView
    const own = target.closest<HTMLElement>('[data-grid-window], [data-grid-strip], [data-grid-divider], [data-grid-list]')
    const { gridWindow, gridStrip, gridList, beside } = own?.dataset ?? {}
    const view = drawn !== undefined ? this.parts.viewOf(drawn) : target.closest<HTMLElement>('[data-grid-tab]')?.dataset.gridTab ?? gridWindow ?? gridStrip ?? gridList ?? beside ?? null
    const line = this.parts.said.contains(target)
    const anywhere = own !== null || line
    this.held = view === null && !anywhere ? null : { view: view ?? '', tabs: view === null ? [] : this.parts.grid.tabsWith(view), inHead: anywhere ? target : null, line }
  }

  // Everything is about to be laid out anew. The page hears nothing of focus that went from one frame to another, so the frame that
  // has it is read while it still does
  placing(): void {
    const active = document.activeElement
    if (!(active instanceof HTMLIFrameElement)) return
    const view = this.parts.viewOf(active.dataset.hetuView ?? '') ?? ''
    if (view !== this.held?.view) this.held = { view, tabs: this.parts.grid.tabsWith(view), inHead: null, line: false }
  }

  // Everything was laid out anew
  placed(): void {
    this.wanted()
    const { held } = this
    const { grid, root, rest } = this.parts
    if (held === null) return
    if (!seen(document.activeElement) && seen(this.left)) {
      this.held = null
      return
    }
    const { windows, strips } = grid.snapshot().fitted
    const drawnAnew = !seen(document.activeElement) && held.inHead?.isConnected === false
    if (seen(document.activeElement) || (!drawnAnew && root.isConnected && (windows.has(held.view) || strips.has(held.view)))) {
      const tabs = grid.tabsWith(held.view)
      if (tabs.length > 0) held.tabs = tabs
      return
    }
    this.held = null
    if (held.line && root.isConnected) {
      this.toOwn(this.acted())
      keepHeldKey()
      return
    }
    const next = root.isConnected ? [held.view, ...held.tabs].flatMap(each => grid.tabsWith(each)).find(each => windows.has(each) || strips.has(each)) : undefined
    // The view's own tab, which may stand behind the shown one, while it is still a tab of that window
    const own = next !== undefined && grid.tabsWith(held.view).includes(next) ? this.find(held.view) : null
    this.toOwn(next === undefined ? null : own ?? this.find(next))
    keepHeldKey()
  }

  // Where an act leaves focus, for one made from what the grid draws itself or the queue's control: the strip a window folded to or the window that
  // opened. A window still closing holds it only where what held it went, as its strip stands once it is closed. Focus in the
  // note or a view is left where it is
  private wanted(): void {
    const { grid, root, said, rest } = this.parts
    const view = grid.focusWanted()
    if (view === null) return
    const active = document.activeElement
    const lost = !seen(active)
    const closing = grid.snapshot().moving && grid.snapshot().arrangement.folded.includes(view)
    if (closing && !lost) return
    if (!closing) grid.focusWanted(true)
    const to = this.find(view)
    if (to === null || to === active || (!lost && !root.contains(active) && !said.contains(active) && !active.matches('[data-grid-queue]'))) return
    rest(to)
    keepHeldKey()
  }

  // The map takes focus, from the window of the view this answers
  leave(): Key | null {
    const view = this.held === null || this.held.view === '' ? null : this.held.view
    const element = document.activeElement
    this.aside = { element, view }
    // The note, and its tab, stand in the note's window by nothing the grid drew
    if (element?.closest('.editor, .hetu-title') != null) return EDITOR
    return view === null ? null : this.standing(view)
  }

  forget(): void {
    this.aside = null
  }

  // The map gives focus back to what had it. A frame's goes to the title of its view, as what the page gives a frame it can't
  // take from its keys again
  back(): void {
    const { aside } = this
    const { rest } = this.parts
    this.aside = null
    const element = aside?.element ?? null
    if (seen(element) && element.localName !== 'iframe') return rest(element as HTMLElement)
    const view = aside?.view ?? null
    const next = view === null ? null : this.standing(view)
    this.toOwn(next === null ? null : this.find(view!) ?? this.find(next))
  }

  // To this, else to what is hetu's own and there whatever window went
  toOwn(element: HTMLElement | null): void {
    const queue = document.querySelector<HTMLElement>('[data-grid-queue]')
    const own = element ?? (seen(queue) ? queue : document.getElementById('title'))
    if (own !== null) this.parts.rest(own)
  }

  // The view whose window or strip a view stands in now
  private standing(view: Key): Key | null {
    const { windows, strips } = this.parts.grid.snapshot().fitted
    return this.parts.grid.tabsWith(view).find(each => windows.has(each) || strips.has(each)) ?? null
  }

  // The divider or the title the last act was made on, else the first of either there is, else the bar's own title
  private acted(): HTMLElement | null {
    const on = this.parts.grid.actedOn()
    const { root } = this.parts
    const there = on === null ? null : 'view' in on ? this.find(on.view) : root.querySelector<HTMLElement>(`[data-grid-divider="${on.divider}"]`)
    return there ?? root.querySelector<HTMLElement>('[data-grid-divider][tabindex="0"]') ?? root.querySelector<HTMLElement>('[data-grid-window]:not(.grid-editor)')
      ?? document.getElementById('title')
  }

  private find(view: Key): HTMLElement | null {
    const name = CSS.escape(view)
    const { root } = this.parts
    return root.querySelector<HTMLElement>(`[data-grid-tab="${name}"], [data-grid-strip="${name}"] > button`) ?? root.querySelector<HTMLElement>(`[data-grid-window="${name}"]`)
  }
}
