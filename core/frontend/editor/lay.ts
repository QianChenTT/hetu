import type { Rect } from './drag.ts'

// A box of the stage, or one seen only in part: cut in from its sides by cut, px, and faded, as under a window that closes
export type Laid = Rect & { cut?: { top: number, right: number, bottom: number, left: number }, fade?: number }

// The elements cut or faded now, so any other's own style is left alone
const inPart = new WeakSet<HTMLElement>()

// An element of the lifted layer laid over a box of the stage, or hidden. A cut is an inset in pixels, set anew with each
// placing and moved by no style, since that is the cut press-boxes.ts reads. One faded to nothing takes no press
export function lay(element: HTMLElement, box: Laid | null): void {
  endWaiting(element)
  element.hidden = box === null
  if (box === null) return
  element.style.left = `${box.left}px`
  element.style.top = `${box.top}px`
  element.style.width = `${box.width}px`
  element.style.height = `${box.height}px`
  const { cut, fade } = box
  if (cut === undefined && !inPart.has(element)) return
  element.style.clipPath = cut === undefined ? '' : `inset(${cut.top}px ${cut.right}px ${cut.bottom}px ${cut.left}px)`
  element.style.opacity = fade === undefined ? '' : String(fade)
  element.style.pointerEvents = fade === 0 ? 'none' : ''
  if (cut === undefined) inPart.delete(element)
  else inPart.add(element)
}

// The elements that stand scaled now, so no other loses a mark of its own
const standing = new WeakSet<HTMLElement>()

export type Size = { width: number, height: number }

// The size an element was last laid at, hidden since or not, null for one never laid
export function laidSize(element: HTMLElement): Size | null {
  const [width, height] = [parseFloat(element.style.width), parseFloat(element.style.height)]
  return width > 0 && height > 0 ? { width, height } : null
}

// An element laid before, shown scaled into a box at the size it was laid at, so what draws in it hears of none. It is inert
// before it is seen there and gives up focus, so it takes no pointer and no key brings focus into it. A frame's own focus() takes
// focus and the keys after it all the same: main drops those, as nothing let it in, and what stands over the page takes focus
// back (page-under.ts). False for one never laid, which has nothing to show
export function showWaiting(element: HTMLElement, box: Rect, show: number): boolean {
  const size = laidSize(element)
  if (size === null) return false
  element.inert = true
  const active = document.activeElement
  if (active instanceof HTMLElement && element.contains(active)) active.blur()
  standing.add(element)
  const scale = box.width / size.width
  element.classList.add('grid-stood')
  element.style.left = `${box.left}px`
  element.style.top = `${box.top}px`
  element.style.transform = `scale(${scale})`
  element.style.clipPath = `inset(0 0 ${Math.max(0, size.height - box.height / scale)}px 0)`
  element.style.opacity = String(show)
  element.hidden = false
  return true
}

function endWaiting(element: HTMLElement): void {
  if (!standing.delete(element)) return
  element.inert = false
  element.classList.remove('grid-stood')
  for (const name of ['transform', 'clip-path', 'opacity']) element.style.removeProperty(name)
}
