import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import type { Caller } from '../api/envelope.ts'
import { FIRST_IN_LINE_MS, type FolderDialog, INPUT_DELAY_MS, TrustedInput, keepsOpen, pickFolder, pickPlugins, PRESS_MS, TrustedWindow, type TrustedLike } from '../backend/runtime/trusted.ts'

const key = (type: 'keyDown' | 'keyUp', code: string, isAutoRepeat = false) => ({ type, code, key: code === 'Space' ? ' ' : code.replace('Numpad', ''), isAutoRepeat })
const mouse = (type: string, button: 'left' | 'right' | 'middle' = 'left') => ({ type, button })

function clocked() {
  let now = 0
  const delay = new TrustedInput(() => now)
  return { delay, at: (ms: number) => { now = ms } }
}

describe('the input delay', () => {
  it('waits 200 ms for focus and keeps a request first in line 1000 ms (D-878)', () => {
    expect(INPUT_DELAY_MS).toBe(200)
    expect(FIRST_IN_LINE_MS).toBe(1000)
    expect(PRESS_MS).toBe(FIRST_IN_LINE_MS)
  })

  // Whether a whole press and release of a key or a button counts for a call now
  const clicks = (delay: TrustedInput) => {
    delay.mouse(mouse('mouseDown'))
    delay.mouse(mouse('mouseUp'))
    return delay.takePress()
  }

  it('counts no press until the window shows', () => {
    const { delay, at } = clocked()
    at(5000)
    expect(delay.armed()).toBe(false)
    expect(clicks(delay)).toBe(false)
  })

  it('arms INPUT_DELAY_MS after the window shows and again after each time it gains focus (D-878)', () => {
    const { delay, at } = clocked()
    delay.restart()
    at(INPUT_DELAY_MS - 1)
    expect(delay.armed()).toBe(false)
    at(INPUT_DELAY_MS)
    expect(delay.armed()).toBe(true)
    delay.restart()
    expect(delay.armed()).toBe(false)
    at(2 * INPUT_DELAY_MS)
    expect(delay.armed()).toBe(true)
  })

  it('counts a whole press past the delay and none inside it', () => {
    const { delay, at } = clocked()
    delay.restart()
    expect(clicks(delay)).toBe(false)
    at(INPUT_DELAY_MS - 1)
    expect(clicks(delay)).toBe(false)
    at(INPUT_DELAY_MS)
    expect(clicks(delay)).toBe(true)
  })

  it('counts no release inside the delay, of a press made before it or of one made elsewhere', () => {
    const { delay, at } = clocked()
    delay.restart()
    at(INPUT_DELAY_MS)
    delay.mouse(mouse('mouseDown'))
    delay.restart()
    delay.mouse(mouse('mouseUp'))
    delay.key(key('keyUp', 'Enter'))
    expect(delay.takePress()).toBe(false)
  })

  it('counts no press of a key or a button that went down in the delay, its repeats and its late release included', () => {
    const { delay, at } = clocked()
    delay.restart()
    delay.key(key('keyDown', 'Enter'))
    delay.mouse(mouse('mouseDown'))
    at(5000)
    delay.key(key('keyDown', 'Enter', true))
    delay.key(key('keyUp', 'Enter'))
    delay.mouse(mouse('mouseUp'))
    expect(delay.takePress()).toBe(false)
  })

  it('counts the next press of a key or a button whose release in the delay never came', () => {
    const { delay, at } = clocked()
    delay.restart()
    delay.key(key('keyDown', 'Enter'))
    delay.mouse(mouse('mouseDown'))
    at(5000)
    delay.key(key('keyDown', 'Enter'))
    delay.key(key('keyUp', 'Enter'))
    expect(delay.takePress()).toBe(true)
    expect(clicks(delay)).toBe(true)
  })

  it('counts the release of a button pressed while armed, even once a focus restarted the delay', () => {
    const { delay, at } = clocked()
    delay.restart()
    at(INPUT_DELAY_MS)
    delay.mouse(mouse('mouseDown'))
    delay.restart()
    at(5000)
    delay.mouse(mouse('mouseUp'))
    expect(delay.takePress()).toBe(true)
  })
})

describe('the press behind a call', () => {
  function armedNow() {
    const made = clocked()
    made.delay.restart()
    made.at(INPUT_DELAY_MS)
    return { ...made, now: INPUT_DELAY_MS }
  }

  it('is none with no input', () => {
    expect(armedNow().delay.takePress()).toBe(false)
  })

  it.each([
    ['the left button’s release', (delay: TrustedInput) => (delay.mouse(mouse('mouseDown')), delay.mouse(mouse('mouseUp'))), true],
    ['a release that names no button', (delay: TrustedInput) => delay.mouse({ type: 'mouseUp' }), true],
    ['Enter’s release', (delay: TrustedInput) => (delay.key(key('keyDown', 'Enter')), delay.key(key('keyUp', 'Enter'))), true],
    ['the number pad Enter’s release', (delay: TrustedInput) => delay.key(key('keyUp', 'NumpadEnter')), true],
    ['Space’s release', (delay: TrustedInput) => delay.key(key('keyUp', 'Space')), true],
    ['a button going down', (delay: TrustedInput) => delay.mouse(mouse('mouseDown')), false],
    ['Enter going down', (delay: TrustedInput) => delay.key(key('keyDown', 'Enter')), false],
    ['the right button’s release', (delay: TrustedInput) => delay.mouse(mouse('mouseUp', 'right')), false],
    ['another key’s release', (delay: TrustedInput) => delay.key(key('keyUp', 'Tab')), false],
    ['a move', (delay: TrustedInput) => delay.mouse(mouse('mouseMove')), false],
  ] as const)('%s', (_name, act, counts) => {
    const { delay } = armedNow()
    act(delay)
    expect(delay.takePress()).toBe(counts)
    expect(delay.takePress()).toBe(false)
  })

  it('counts each press once, for PRESS_MS from its release (D-768)', () => {
    const { delay, at, now } = armedNow()
    delay.mouse(mouse('mouseUp'))
    delay.mouse(mouse('mouseUp'))
    expect([delay.takePress(), delay.takePress(), delay.takePress()]).toEqual([true, true, false])
    delay.mouse(mouse('mouseUp'))
    at(now + PRESS_MS)
    expect(delay.takePress()).toBe(true)
    delay.mouse(mouse('mouseUp'))
    at(now + 2 * PRESS_MS + 1)
    expect(delay.takePress()).toBe(false)
  })

  it('is none from a key or a button that went down in the delay, its late release included', () => {
    const { delay, at, now } = armedNow()
    delay.restart()
    delay.mouse(mouse('mouseDown'))
    delay.key(key('keyDown', 'Enter'))
    delay.mouse(mouse('mouseUp'))
    at(now + INPUT_DELAY_MS)
    delay.key(key('keyUp', 'Enter'))
    expect(delay.takePress()).toBe(false)
  })

  it('goes when the window shows, gains focus or loads again', () => {
    const { delay, at, now } = armedNow()
    delay.mouse(mouse('mouseUp'))
    delay.restart()
    at(now + INPUT_DELAY_MS)
    expect(delay.takePress()).toBe(false)
  })
})

// A BrowserWindow as the trusted window uses it
class FakeWindow extends EventEmitter {
  readonly webContents = new EventEmitter()
  destroyed = false
  shown = 0
  focused = 0

  show(): void {
    this.shown++
    this.emit('show')
  }

  focus(): void {
    this.focused++
    this.emit('focus')
  }

  isDestroyed(): boolean {
    return this.destroyed
  }

  close(): void {
    this.destroyed = true
    this.emit('closed')
  }
}

function event() {
  return { prevented: false, preventDefault() { this.prevented = true } }
}

function trusted() {
  let now = 0
  let quitting = false
  const windows: FakeWindow[] = []
  const window = new TrustedWindow({
    open: () => {
      const made = new FakeWindow()
      windows.push(made)
      return made as unknown as TrustedLike
    },
    quitting: () => quitting,
    showing: () => {},
    clock: () => now,
  })
  return { window, windows, at: (ms: number) => { now = ms }, quit: (on: boolean) => { quitting = on } }
}

const trustedCaller: Caller = { kind: 'window', role: 'trusted', n: 1 }
const editorCaller: Caller = { kind: 'window', role: 'editor', n: 1 }

describe('the trusted window', () => {
  it('opens one window and focuses it when asked again', () => {
    const { window, windows } = trusted()
    window.show()
    window.show()
    expect(windows).toHaveLength(1)
    expect(windows[0].focused).toBe(1)
  })

  it('opens a new one once the last closed', () => {
    const { window, windows } = trusted()
    window.show()
    windows[0].close()
    window.show()
    expect(windows).toHaveLength(2)
  })

  it('counts a Confirm only from the trusted window, past the delay since it showed or gained focus', () => {
    const { window, windows, at } = trusted()
    expect(window.armed(trustedCaller)).toBe(false)
    window.show()
    windows[0].emit('show')
    expect(window.armed(trustedCaller)).toBe(false)
    at(INPUT_DELAY_MS)
    expect(window.armed(trustedCaller)).toBe(true)
    expect(window.armed(editorCaller)).toBe(false)
    windows[0].emit('focus')
    expect(window.armed(trustedCaller)).toBe(false)
    at(2 * INPUT_DELAY_MS)
    expect(window.armed(trustedCaller)).toBe(true)
    windows[0].close()
    expect(window.armed(trustedCaller)).toBe(false)
  })

  it('takes a press only for the trusted window, as main lets its release through (D-800)', () => {
    const { window, windows, at } = trusted()
    expect(window.takePress(trustedCaller)).toBe(false)
    window.show()
    windows[0].emit('show')
    at(INPUT_DELAY_MS)
    windows[0].webContents.emit('before-mouse-event', event(), mouse('mouseUp'))
    expect(window.takePress(editorCaller)).toBe(false)
    expect(window.takePress(trustedCaller)).toBe(true)
    expect(window.takePress(trustedCaller)).toBe(false)
    windows[0].webContents.emit('before-input-event', event(), key('keyUp', 'Enter'))
    windows[0].close()
    expect(window.takePress(trustedCaller)).toBe(false)
  })

  // A reload was a new page armed at once
  it('starts the delay again whenever its page starts loading', () => {
    const { window, windows, at } = trusted()
    window.show()
    windows[0].emit('show')
    at(INPUT_DELAY_MS)
    expect(window.armed(trustedCaller)).toBe(true)
    windows[0].webContents.emit('did-start-loading')
    expect(window.armed(trustedCaller)).toBe(false)
  })

  it('lets every input go on to the page, in the delay too, and counts none of it in it', () => {
    const { window, windows, at } = trusted()
    window.show()
    windows[0].emit('show')
    const events = [event(), event(), event(), event()]
    windows[0].webContents.emit('before-input-event', events[0], key('keyDown', 'Enter'))
    windows[0].webContents.emit('before-mouse-event', events[1], mouse('mouseDown'))
    windows[0].webContents.emit('before-mouse-event', events[2], mouse('mouseUp'))
    windows[0].webContents.emit('before-mouse-event', events[3], mouse('mouseMove'))
    expect(events.map(each => each.prevented)).toEqual([false, false, false, false])
    expect(window.takePress(trustedCaller)).toBe(false)
    at(INPUT_DELAY_MS)
    windows[0].webContents.emit('before-mouse-event', event(), mouse('mouseDown'))
    windows[0].webContents.emit('before-mouse-event', event(), mouse('mouseUp'))
    expect(window.takePress(trustedCaller)).toBe(true)
  })
})

// A quit hides hetu and waits for a save, and a window or a picker shown meanwhile brings it back on the screen
describe('the trusted window and its pickers once a quit started', () => {
  it('neither opens nor focuses the window, and does both again with no quit under way (EP-23.21)', () => {
    const { window, windows, quit } = trusted()
    quit(true)
    expect(window.show()).toBeNull()
    expect(windows).toHaveLength(0)
    quit(false)
    expect(window.show()).toBe(windows[0])
    quit(true)
    expect(window.show()).toBeNull()
    expect([windows.length, windows[0].focused]).toEqual([1, 0])
    quit(false)
    expect(window.show()).toBe(windows[0])
    expect(windows[0].focused).toBe(1)
  })

  it('opens no folder and no plugin picker over an open window, answers as cancelled and asks for nothing, and picks again with no quit under way (EP-23.21)', async () => {
    const { window, quit } = trusted()
    window.show()
    let opened = 0
    const dialog: FolderDialog = async () => {
      opened++
      return { canceled: false, filePaths: ['/picked'] }
    }
    const requested: unknown[] = []
    const ask = async (change: unknown) => (requested.push(change), { applied: true })
    quit(true)
    expect(await pickFolder(window, dialog, ask)).toBeNull()
    expect(await pickPlugins(window, dialog, 'zip')).toBeNull()
    expect(await pickPlugins(window, dialog, 'folder')).toBeNull()
    expect([opened, requested]).toEqual([0, []])
    quit(false)
    expect(await pickFolder(window, dialog, ask)).toEqual({ applied: true })
    expect(await pickPlugins(window, dialog, 'zip')).toBe('/picked')
    expect([opened, requested]).toEqual([2, [{ kind: 'luoshu.pick', folder: '/picked' }]])
  })

  // The quit hiding the window ends a picker open over it, which may then answer a path nobody picked
  it.each([
    ['a path', { canceled: false, filePaths: ['/nobody/picked'] }],
    ['a cancel that names a path', { canceled: true, filePaths: ['/nobody/picked'] }],
    ['no path', { canceled: false, filePaths: [] }],
  ])('takes %s from a picker the quit found open as cancelled and asks for nothing (EP-23.21)', async (_what, answer) => {
    const { window, quit } = trusted()
    window.show()
    const requested: unknown[] = []
    const dialog: FolderDialog = async () => {
      quit(true)
      return answer
    }
    expect(await pickFolder(window, dialog, async change => (requested.push(change), { applied: true }))).toBeNull()
    quit(false)
    expect(await pickPlugins(window, dialog, 'zip')).toBeNull()
    quit(false)
    expect(await pickPlugins(window, dialog, 'folder')).toBeNull()
    expect(requested).toEqual([])
  })

  it('counts no Confirm that comes after the quit started, though the window is past its delay (EP-23.21)', () => {
    const { window, windows, at, quit } = trusted()
    window.show()
    windows[0].emit('show')
    at(INPUT_DELAY_MS)
    expect(window.armed(trustedCaller)).toBe(true)
    quit(true)
    expect(window.armed(trustedCaller)).toBe(false)
  })
})

describe('picking the notes folder', () => {
  it('opens the OS folder dialog over the trusted window and asks for the folder picked, or for nothing when cancelled', async () => {
    const { window } = trusted()
    const parent = window.show()
    const asked: { parent: TrustedLike, properties: string[] }[] = []
    const dialog: FolderDialog = async (over, options) => {
      asked.push({ parent: over, properties: options.properties })
      return { canceled: false, filePaths: ['/Users/someone/notes'] }
    }
    const requested: unknown[] = []
    const ask = async (change: unknown) => (requested.push(change), { held: 'r1' })
    expect(await pickFolder(window, dialog, ask)).toEqual({ held: 'r1' })
    expect(asked).toEqual([{ parent, properties: ['openDirectory', 'createDirectory'] }])
    expect(requested).toEqual([{ kind: 'luoshu.pick', folder: '/Users/someone/notes' }])
    expect(await pickFolder(window, async () => ({ canceled: true, filePaths: [] }), ask)).toBeNull()
    expect(requested).toHaveLength(1)
  })

  it('opens no dialog while no trusted window is open', async () => {
    const { window } = trusted()
    let asked = 0
    expect(await pickFolder(window, async () => {
      asked++
      return { canceled: false, filePaths: ['/notes'] }
    }, async () => ({ held: 'r1' }))).toBeNull()
    expect(asked).toBe(0)
  })
})

describe('picking plugins to install', () => {
  it('opens a dialog for one zip or one folder over the trusted window and answers the path, or null when cancelled', async () => {
    const { window } = trusted()
    const parent = window.show()
    const asked: { parent: TrustedLike, properties: string[], filters?: { name: string, extensions: string[] }[] }[] = []
    const dialog: FolderDialog = async (over, options) => {
      asked.push({ parent: over, properties: options.properties, filters: options.filters })
      return { canceled: false, filePaths: ['/Users/someone/plugins.zip'] }
    }
    expect(await pickPlugins(window, dialog, 'zip')).toBe('/Users/someone/plugins.zip')
    expect(await pickPlugins(window, dialog, 'folder')).toBe('/Users/someone/plugins.zip')
    expect(asked).toEqual([
      { parent, properties: ['openFile'], filters: [{ name: 'Plugin zip', extensions: ['zip'] }] },
      { parent, properties: ['openDirectory'], filters: undefined },
    ])
    expect(await pickPlugins(window, async () => ({ canceled: true, filePaths: [] }), 'zip')).toBeNull()
  })

  it('opens no dialog while no trusted window is open', async () => {
    const { window } = trusted()
    let asked = 0
    expect(await pickPlugins(window, async () => {
      asked++
      return { canceled: false, filePaths: ['/p.zip'] }
    }, 'zip')).toBeNull()
    expect(asked).toBe(0)
  })
})

// A shutdown or a logoff closes the windows with no quit, so a close refused then would hold the session up
describe('closing the trusted window while the startup flow is due', () => {
  it('is refused while the startup flow is due and nothing ends hetu', () => {
    expect(keepsOpen({ due: true, quitting: false, sessionEnding: false })).toBe(true)
  })

  it('goes through once the startup flow ended', () => {
    expect(keepsOpen({ due: false, quitting: false, sessionEnding: false })).toBe(false)
  })

  it('goes through while hetu quits', () => {
    expect(keepsOpen({ due: true, quitting: true, sessionEnding: false })).toBe(false)
  })

  it('goes through once the system said its session ends, for a shutdown, a restart or a logoff', () => {
    expect(keepsOpen({ due: true, quitting: false, sessionEnding: true })).toBe(false)
  })
})
