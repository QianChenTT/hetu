// Keeps what the human presses under the pointer. A part of the list that holds a Confirm keeps the room it took until
// the answer is in, so nothing below comes up while it applies
import { type RefObject, useLayoutEffect, useRef } from 'react'

export function useStay<Box extends HTMLElement>(holding: boolean): RefObject<Box | null> {
  const box = useRef<Box>(null)
  const held = useRef(false)
  useLayoutEffect(() => {
    const drawn = box.current!
    if (holding) {
      drawn.style.minHeight = `${Math.max(drawn.offsetHeight, parseFloat(drawn.style.minHeight) || 0)}px`
      held.current = true
    } else if (held.current) {
      drawn.style.minHeight = ''
      held.current = false
    }
  })
  return box
}

// Where the pointer last was in the window, null before it moved
let pointer: { x: number, y: number } | null = null
export const pointerAt = () => pointer

export function usePointerTracked(): void {
  useLayoutEffect(() => {
    const note = (event: PointerEvent) => {
      pointer = { x: event.clientX, y: event.clientY }
    }
    window.addEventListener('pointermove', note, { passive: true })
    window.addEventListener('pointerdown', note, { passive: true })
    return () => {
      window.removeEventListener('pointermove', note)
      window.removeEventListener('pointerdown', note)
    }
  }, [])
}
