import { keepHeldKey } from '../../acts.ts'
import type { Key } from '../grid/index.ts'
import type { GridPage } from './controller.ts'

// Focus when the window or the tab that held it goes, by the person's put away, its plugin or a room too small for it: to the
// tab that shows in its place, else to the note, never to nothing. A key still held isn't typed there

type Parts = {
  grid: Pick<GridPage, 'snapshot' | 'tabsWith'>
  root: HTMLElement
  // The view an instance draws, null for none
  viewOf(instance: string): Key | null
  // Focus on an element, or on the note with null, as the page's own move
  rest(to: HTMLElement | null): void
}

const seen = (element: Element | null): element is Element => element !== null && element !== document.body && element.isConnected && element.checkVisibility()

export class WindowFocus {
  private readonly parts: Parts
  // The view focus is in, or its head, and the views of its window
  private held: { view: Key, tabs: Key[] } | null = null
  // What focus left last with nothing taking it. Where that still stands focus was moved off it, as by a press on nothing
  private left: Element | null = null

  constructor(parts: Parts) {
    this.parts = parts
  }

  watch(page: Window): void {
    page.document.addEventListener('focusin', ({ target }) => this.on(target as Element))
    page.document.addEventListener('focusout', ({ target }) => {
      this.left = target as Element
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
    const head = target.closest<HTMLElement>('[data-grid-window]')
    const view = drawn !== undefined ? this.parts.viewOf(drawn) : target.closest<HTMLElement>('[data-grid-tab]')?.dataset.gridTab ?? head?.dataset.gridWindow ?? null
    this.held = view === null ? null : { view, tabs: this.parts.grid.tabsWith(view) }
  }

  // Everything was laid out anew
  placed(): void {
    const { held } = this
    const { grid, root, rest } = this.parts
    if (held === null) return
    if (!seen(document.activeElement) && seen(this.left)) {
      this.held = null
      return
    }
    const { windows } = grid.snapshot().fitted
    if (seen(document.activeElement) || (root.isConnected && windows.has(held.view))) {
      const tabs = grid.tabsWith(held.view)
      if (tabs.length > 0) held.tabs = tabs
      return
    }
    this.held = null
    const next = root.isConnected ? held.tabs.flatMap(each => grid.tabsWith(each)).find(each => windows.has(each)) : undefined
    const name = next === undefined ? '' : CSS.escape(next)
    rest(next === undefined ? null : root.querySelector<HTMLElement>(`[data-grid-tab="${name}"]`) ?? root.querySelector<HTMLElement>(`[data-grid-window="${name}"]`))
    keepHeldKey()
  }
}
