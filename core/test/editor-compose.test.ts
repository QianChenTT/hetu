import { afterEach, describe, expect, it, vi } from 'vitest'
import { composedAfter } from '../frontend/editor/editor.ts'

// EP-19.14 (C11): the drawer is told a composition with an input method ended only once CodeMirror took its last change
// and no other composition started, so the plugins' edits held for the note land after the composed text, never inside a
// word still being built

describe("a composition's end", () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  // A view composing as CodeMirror says, set by the test
  const standIn = () => ({ compositionStarted: false })

  it('is told after the microtask CodeMirror takes the last change in', async () => {
    vi.useFakeTimers()
    const view = standIn()
    const told: string[] = []
    composedAfter(view, () => true, () => void told.push('ended'))
    // CodeMirror flushes the composition's last change in a microtask after compositionend
    await Promise.resolve().then(() => void told.push('flushed'))
    expect(told).toEqual(['flushed'])
    await vi.advanceTimersByTimeAsync(0)
    expect(told).toEqual(['flushed', 'ended'])
  })

  it('is not told while another composition started by then, nor once the view went', async () => {
    vi.useFakeTimers()
    const view = standIn()
    let told = 0
    composedAfter(view, () => true, () => void told++)
    view.compositionStarted = true
    composedAfter({ compositionStarted: false }, () => false, () => void told++)
    await vi.advanceTimersByTimeAsync(0)
    expect(told).toBe(0)
  })
})
