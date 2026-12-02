// Keeps what the human presses under the pointer. A part of the list that holds a Confirm keeps the room it took until
// the answer is in, so nothing below comes up while it applies. Then the room closes and moved is told, which holds
// back a press that starts right after, on whatever came up under the pointer
import { type RefObject, useLayoutEffect, useRef } from 'react'

export function useStay<Box extends HTMLElement>(holding: boolean, moved: () => void): RefObject<Box | null> {
  const box = useRef<Box>(null)
  const held = useRef(false)
  useLayoutEffect(() => {
    const drawn = box.current!
    if (holding) {
      drawn.style.minHeight = `${Math.max(drawn.offsetHeight, parseFloat(drawn.style.minHeight) || 0)}px`
      held.current = true
    } else if (held.current) {
      const was = drawn.offsetHeight
      drawn.style.minHeight = ''
      held.current = false
      if (drawn.offsetHeight < was) moved()
    }
  })
  return box
}

const CONTROLS = 'button, input, select, summary, label'
const keyOf = (control: Element | null) => (control instanceof HTMLElement ? control.dataset.key : undefined)

// Told of each draw from the core's list. A control that came under the pointer in it, in place of none or of another,
// is one the human didn't aim at
// Where the pointer last was in the window, null before it moved
let pointer: { x: number, y: number } | null = null
export const pointerAt = () => pointer

export function usePointerKept(drawn: unknown, moved: () => void): void {
  const at = useRef<{ x: number, y: number, on: Element | null } | null>(null)
  useLayoutEffect(() => {
    const note = (event: PointerEvent) => {
      pointer = { x: event.clientX, y: event.clientY }
      at.current = { x: event.clientX, y: event.clientY, on: event.target instanceof Element ? event.target.closest(CONTROLS) : null }
    }
    window.addEventListener('pointermove', note, { passive: true })
    window.addEventListener('pointerdown', note, { passive: true })
    return () => {
      window.removeEventListener('pointermove', note)
      window.removeEventListener('pointerdown', note)
    }
  }, [])
  useLayoutEffect(() => {
    if (at.current === null) return
    const { x, y, on } = at.current
    const now = document.elementFromPoint(x, y)?.closest(CONTROLS) ?? null
    const same = now === on || (keyOf(now) !== undefined && keyOf(now) === keyOf(on))
    if (now !== null && !same) moved()
    at.current.on = now
  }, [drawn, moved])
}
