import { type RefObject, useLayoutEffect, useRef } from 'react'

// The height of what the ref is on, held in a property of the page's root while it is drawn, so the stylesheet can place
// what stands under it and scroll focus clear of it
export function useHeight<Drawn extends HTMLElement>(property: string): RefObject<Drawn | null> {
  const drawn = useRef<Drawn>(null)
  useLayoutEffect(() => {
    const { style } = document.documentElement
    // One taken out of the page has no height, and what stands under it would cover it
    const observer = new ResizeObserver(() => {
      if (drawn.current?.isConnected) style.setProperty(property, `${drawn.current.offsetHeight}px`)
    })
    observer.observe(drawn.current!)
    return () => {
      observer.disconnect()
      style.removeProperty(property)
    }
  }, [property])
  return drawn
}
