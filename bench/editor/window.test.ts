import { describe, expect, it, vi } from 'vitest'
import { startMaximized, tellWindow } from './window.ts'

describe('the fake window', () => {
  it('tells core.window to a page that subscribes to it, maximized or not', () => {
    const told: unknown[] = []
    const send = (topic: string, fields?: Record<string, unknown>) => void told.push([topic, fields])
    tellWindow(['core.status'], send)
    expect(told).toEqual([])
    tellWindow(['core.window'], send)
    // A window that is its own parent, as one opened on its own, so maximize asks no frame around it
    const alone: { parent?: unknown } = {}
    alone.parent = alone
    vi.stubGlobal('window', alone)
    startMaximized()
    tellWindow(['core.window'], send)
    expect(told).toEqual([['core.window', { maximized: false }], ['core.window', { maximized: true }]])
  })
})
