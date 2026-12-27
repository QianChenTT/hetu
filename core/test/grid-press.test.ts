import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Shown } from '../frontend/editor/layout/grid-page/drawing.ts'

// A press that can't hold its pointer, which no real input makes on demand

afterEach(() => { vi.unstubAllGlobals() })

describe('a press whose pointer can’t be held', () => {
  // The mark that keeps every frame from the pointer, after a press on a head where taking the pointer throws
  async function markedAfter(name: string) {
    vi.resetModules() // The presses held are the module's own
    const dataset: Record<string, string> = {}
    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal('document', Object.assign(new EventTarget(), { documentElement: { dataset } }))
    const { follow } = await import('../frontend/editor/layout/grid-page/press.ts')
    const on = { setPointerCapture: () => { throw new DOMException('', name) } } as unknown as Element
    follow({ grid: {} } as unknown as Shown, { pointerId: 1, pointerType: 'mouse' } as PointerEvent, { begins: () => {}, to: () => {}, end: () => {} }, { by: 4, on })
    return 'gridPress' in dataset
  }

  it('gives the frames the pointer back where it is gone already', async () => {
    expect(await markedAfter('NotFoundError')).toBe(false)
  })

  it('keeps it from them where what was pressed is gone and the button may still be down', async () => {
    expect(await markedAfter('InvalidStateError')).toBe(true)
  })
})
