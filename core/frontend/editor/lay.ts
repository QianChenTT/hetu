import type { Rect } from './drag.ts'

// A box of the stage, or one seen only in part: cut in from its sides by cut, px, and faded, as under a window that closes
export type Laid = Rect & { cut?: { top: number, right: number, bottom: number, left: number }, fade?: number }

// The elements cut or faded now, so any other's own style is left alone
const inPart = new WeakSet<HTMLElement>()

// An element of the lifted layer laid over a box of the stage, or hidden. A cut is an inset in pixels, set anew with each
// placing and moved by no style, since that is the cut press-boxes.ts reads. One faded to nothing takes no press
export function lay(element: HTMLElement, box: Laid | null): void {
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
