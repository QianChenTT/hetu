import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Frames } from '../frontend/editor/frames.ts'
import { fakeCore } from './editor-fakes.ts'

// What the editor page itself wires between its parts, run with the parts that need a real page stood in for

const made = vi.hoisted(() => ({
  frames: null as unknown,
  // A part that takes any call and does nothing
  part: () => class { constructor() { return new Proxy({}, { get: () => () => {} }) } },
}))
vi.mock('../frontend/editor/frames.ts', () => ({ FOCUS_WATCH_MS: 0, Frames: class { constructor() { made.frames = this } theme() {} } }))
vi.mock('../frontend/editor/editor.ts', () => ({ EditorViews: made.part() }))
vi.mock('../frontend/editor/layers.ts', () => ({ Layers: made.part() }))
vi.mock('../frontend/editor/core-layer.tsx', () => ({ CoreLayer: () => null }))
vi.mock('../frontend/editor/press-boxes.ts', () => ({ watchOver: () => {} }))
vi.mock('react-dom', () => ({ flushSync: () => {} }))
vi.mock('react-dom/client', () => ({ createRoot: () => ({ render: () => {} }) }))

afterEach(() => void vi.unstubAllGlobals())

async function page() {
  const posted: unknown[] = []
  const element = () => ({ addEventListener: () => {}, textContent: '' })
  vi.stubGlobal('window', { hetu: fakeCore().bridge, addEventListener: () => {}, postMessage: (data: unknown) => void posted.push(data) })
  vi.stubGlobal('document', { currentScript: null, documentElement: { classList: { add: () => {} } }, body: {}, getElementById: element, addEventListener: () => {} })
  vi.stubGlobal('location', { origin: 'hetu://editor' })
  vi.stubGlobal('navigator', { userAgent: '' })
  await import('../frontend/editor/page.ts')
  return { frames: made.frames as Frames, posted }
}

describe('what the editor page tells main as the frame focus is let into changes', () => {
  it('carries the last press the page heard and how many shortcuts main took out of a frame', async () => {
    const { frames, posted } = await page()
    frames.onLetIn!(null, 4, 2)
    expect(posted).toContainEqual({ hetu: 'focus-let-in', url: null, seen: 4, moves: 2 })
  })
})
