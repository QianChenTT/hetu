import { type RefObject, useLayoutEffect, useRef } from 'react'

// The height of what the ref is on, held in a property of the page's root while it is drawn, so the stylesheet can place
// what stands under it and scroll focus clear of it
export function useHeight<Drawn extends HTMLElement>(property: string): RefObject<Drawn | null> {
  const drawn = useRef<Drawn>(null)
  useLayoutEffect(() => {
    const { style } = document.documentElement
    const observer = new ResizeObserver(() => style.setProperty(property, `${drawn.current?.offsetHeight ?? 0}px`))
    observer.observe(drawn.current!)
    return () => {
      observer.disconnect()
      style.removeProperty(property)
    }
  }, [property])
  return drawn
}
