import type { Rect } from './drag.ts'

// An element of the lifted layer laid over a box of the stage, or hidden
export function lay(element: HTMLElement, box: Rect | null): void {
  element.hidden = box === null
  if (box === null) return
  element.style.left = `${box.left}px`
  element.style.top = `${box.top}px`
  element.style.width = `${box.width}px`
  element.style.height = `${box.height}px`
}
