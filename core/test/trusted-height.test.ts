import { afterEach, describe, expect, it, vi } from 'vitest'
import { useHeight } from '../frontend/trusted/height.ts'

// The measured height held on the page's root, with React's two hooks and the DOM as small fakes

const drawn = vi.hoisted(() => ({ current: { offsetHeight: 40, isConnected: true } }))
vi.mock('react', () => ({ useRef: () => drawn, useLayoutEffect: (effect: () => void) => effect() }))

afterEach(() => vi.unstubAllGlobals())

describe('a measured height', () => {
  it('follows the part while it is in the page and keeps the last once it is taken out', () => {
    let resized = () => {}
    vi.stubGlobal('ResizeObserver', class {
      constructor(heard: () => void) { resized = heard }
      observe() {}
      disconnect() {}
    })
    const held: Record<string, string> = {}
    vi.stubGlobal('document', { documentElement: { style: { setProperty: (name: string, value: string) => { held[name] = value }, removeProperty: () => {} } } })
    useHeight('--side')
    resized()
    expect(held).toEqual({ '--side': '40px' })
    drawn.current.offsetHeight = 64
    resized()
    expect(held).toEqual({ '--side': '64px' })
    Object.assign(drawn.current, { offsetHeight: 0, isConnected: false })
    resized()
    expect(held).toEqual({ '--side': '64px' })
  })
})
