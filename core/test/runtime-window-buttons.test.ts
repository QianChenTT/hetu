import { EventEmitter } from 'node:events'
import type { Caller } from '../api/envelope.ts'
import { describe, expect, it } from 'vitest'
import { callerWindow, isWindowButton, pressButton, tellMaximized, windowButtons, type ButtonedWindow } from '../backend/runtime/window-buttons.ts'

// A window's own Minimize, Maximize and Close as main does them on a window (D-904). Which window a call reaches and
// who may send one are end to end in window.test.ts

class FakeWindow extends EventEmitter implements ButtonedWindow {
  did: string[] = []
  maximized = false
  destroyed = false
  isDestroyed(): boolean { return this.destroyed }
  isMaximized(): boolean { return this.maximized }
  minimize(): void { this.did.push('minimize') }
  maximize(): void {
    this.did.push('maximize')
    this.maximized = true
    this.emit('maximize')
  }

  unmaximize(): void {
    this.did.push('unmaximize')
    this.maximized = false
    this.emit('unmaximize')
  }

  close(): void { this.did.push('close') }
}

const refused = (run: () => void) => {
  try {
    run()
  } catch (err) {
    return err
  }
  return null
}

describe('a window\'s own buttons', () => {
  it('are app.minimize, app.maximize and app.close, and nothing else is one', () => {
    expect(windowButtons).toEqual(['app.minimize', 'app.maximize', 'app.close'])
    expect(Object.isFrozen(windowButtons)).toBe(true)
    for (const action of windowButtons) expect(isWindowButton(action)).toBe(true)
    for (const action of ['app.quit', 'window.minimize', 'app.restore', 'app.minimize ', 'toString']) expect(isWindowButton(action), action).toBe(false)
  })

  it('minimize, maximize, restore a maximized window and close it through its own close', () => {
    const window = new FakeWindow()
    for (const action of ['app.minimize', 'app.maximize', 'app.maximize', 'app.maximize', 'app.close'] as const) expect(pressButton(action, window, false)).toBeNull()
    expect(window.did).toEqual(['minimize', 'maximize', 'unmaximize', 'maximize', 'close'])
  })

  it('do nothing during a quit, whose hidden windows a maximize would show again (EP-23.16)', () => {
    const window = new FakeWindow()
    for (const action of windowButtons) expect(pressButton(action, window, true)).toBeNull()
    expect(window.did).toEqual([])
  })

  it('refuse with no window to act on or one that is gone, and touch no other', () => {
    for (const action of windowButtons) expect(refused(() => pressButton(action, null, false))).toEqual({ code: 'unavailable' })
    const gone = new FakeWindow()
    gone.destroyed = true
    for (const action of windowButtons) expect(refused(() => pressButton(action, gone, false))).toEqual({ code: 'unavailable' })
    expect(gone.did).toEqual([])
  })
})

describe('the window a press acts on', () => {
  const windows = { editor: 'the editor', trusted: 'the trusted window' }
  it('is the calling window\'s own, by its role', () => {
    expect(callerWindow({ kind: 'window', role: 'editor', n: 1 }, windows)).toBe('the editor')
    expect(callerWindow({ kind: 'window', role: 'trusted', n: 0 }, windows)).toBe('the trusted window')
    expect(callerWindow({ kind: 'window', role: 'trusted', n: 0 }, { ...windows, trusted: null })).toBeNull()
  })

  it('is none for a role it has no case for, never the editor, nor for a caller that is no window', () => {
    const unknown = { kind: 'window', role: 'drawer', n: 1 } as unknown as Caller
    expect(refused(() => callerWindow(unknown, windows))).toEqual({ code: 'unavailable' })
    const plugin = { kind: 'plugin', plugin: 'search', part: 'frontend' } as unknown as Caller
    expect(refused(() => callerWindow(plugin, windows))).toEqual({ code: 'unavailable' })
  })
})

describe('what main tells a window of whether it is maximized', () => {
  it('says maximized on each maximize and unmaximize, however it came, and once per page loaded', () => {
    const window = new FakeWindow()
    const contents = new EventEmitter()
    const told: boolean[] = []
    tellMaximized(window, contents, maximized => told.push(maximized))
    expect(told).toEqual([])
    contents.emit('did-navigate')
    pressButton('app.maximize', window, false)
    // Win+Up, a snap or a double click on the bar, with no press of hetu's own button
    window.emit('unmaximize')
    window.emit('maximize')
    window.maximized = true
    contents.emit('did-navigate')
    expect(told).toEqual([false, true, false, true, true])
  })
})
