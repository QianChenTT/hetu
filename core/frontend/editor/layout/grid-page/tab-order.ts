// Tab through the windows as they stand on the screen (WCAG 2.4.3). The views, the frames, the titles and the note are laid over
// the grid from a layer of their own and are never moved in the page, so the page's own order reaches them after every head and
// divider. Each stop is taken with the window, strip or divider it stands in, those in the order the grid draws them

const STOPS = 'a[href], button, input, select, textarea, iframe, [tabindex], [contenteditable="true"]'
const PARTS = '[data-grid-window], [data-grid-strip], [data-grid-divider]'
// How far apart two stops of one row may stand, px
const ROW = 8

// Every stop there is, in the page's own order
export const stops = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(STOPS)].filter(each =>
  each.getAttribute('tabindex') !== '-1' && !each.matches(':disabled') && each.closest('[inert]') === null && each.checkVisibility({ visibilityProperty: true }))

// The element Tab, back with Shift, goes to from the focused one. null where the browser's own order is right: with neither of
// the two on the stage, or none focused
export function tabStep(root: HTMLElement, back: boolean): HTMLElement | null {
  const stage = document.getElementById('stage')
  const from = document.activeElement
  if (stage === null || !root.isConnected || !(from instanceof HTMLElement)) return null
  const staged = (each: Element) => stage.contains(each)
  const parts = [...root.querySelectorAll<HTMLElement>(PARTS)].map(element => ({ element, box: element.getBoundingClientRect() }))
  const all = stops()
  const placed = all.filter(staged).map(each => {
    // What is laid over the grid is taken by the box it was laid in, which for the note is its editor's, however far it is scrolled
    const { left, top, width, height } = (each.closest<HTMLElement>('#editors > *') ?? each).getBoundingClientRect()
    const x = left + width / 2
    const y = top + Math.min(height / 2, 4)
    const own = parts.findIndex(part => part.element.contains(each))
    const at = own >= 0 ? own : parts.findIndex(({ element, box }) => !element.matches('[data-grid-divider]') && x >= box.left && x < box.right && y >= box.top && y < box.bottom)
    return { each, at: at < 0 ? parts.length : at, top, left }
  })
  // One host's stops keep the page's order, as the sort is stable
  placed.sort((a, b) => a.at - b.at || (Math.abs(a.top - b.top) > ROW ? a.top - b.top : a.left - b.left))
  const first = all.findIndex(staged)
  if (first < 0) return null
  const order = [...all.slice(0, first), ...placed.map(stop => stop.each), ...all.slice(first).filter(each => !staged(each))]
  const at = order.indexOf(from)
  const to = at < 0 ? undefined : order[at + (back ? -1 : 1)]
  return to === undefined || (!staged(from) && !staged(to)) ? null : to
}

// Heard after everything else, so a note or a view that takes Tab itself keeps it
export function watchTab(root: HTMLElement, over: () => boolean): void {
  window.addEventListener('keydown', event => {
    if (event.key !== 'Tab' || !event.isTrusted || event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey || over()) return
    const to = tabStep(root, event.shiftKey)
    if (to === null) return
    event.preventDefault()
    to.focus()
  })
}
