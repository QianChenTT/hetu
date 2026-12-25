import { describe, expect, it } from 'vitest'
import type { Caller } from '../api/envelope.ts'
import { FIRST_IN_LINE_MS, type FolderDialog, INPUT_DELAY_MS, keepsOpen, pickFolder, pickPlugins, PRESS_MS, type TrustedLike } from '../backend/runtime/trusted.ts'
import { inputEvent, key, mouse, seenWindow } from './seen-window.ts'

function trusted() {
  let quitting = false
  const parts = seenWindow(() => quitting)
  return { ...parts, quit: (on: boolean) => { quitting = on } }
}

// The window open and in focus with request a first in line, its Confirm just said to be painted
function said() {
  const parts = trusted()
  parts.window.first('a')
  parts.open()
  parts.say()
  return parts
}

const editorCaller: Caller = { kind: 'window', role: 'editor', n: 1 }
type Parts = ReturnType<typeof said>

describe('the press behind a call', () => {
  it('waits 200 ms for focus and keeps a request first in line 1000 ms (D-878)', () => {
    expect(INPUT_DELAY_MS).toBe(200)
    expect(FIRST_IN_LINE_MS).toBe(1000)
    expect(PRESS_MS).toBe(FIRST_IN_LINE_MS)
  })

  it('is none before the page said its word, however long the window shows (EP-88)', () => {
    const { open, pass, click, take } = trusted()
    open()
    pass(60_000)
    click()
    expect(take()).toBeNull()
  })

  it('is one that went down INPUT_DELAY_MS after the word, and none before, its late release included (EP-88)', () => {
    const { pass, click, sendMouse, take } = said()
    click()
    expect(take()).toBeNull()
    pass(INPUT_DELAY_MS - 1)
    sendMouse('mouseDown')
    pass(5000)
    sendMouse('mouseUp')
    expect(take()).toBeNull()
    click()
    expect(take()).toMatchObject({ request: 'a' })
  })

  it('counts at 200 ms to the ms', () => {
    const { pass, click, take } = said()
    pass(INPUT_DELAY_MS)
    click()
    expect(take()).toEqual({ request: 'a', seenMs: INPUT_DELAY_MS, draw: 1 })
  })

  it('says how long its request had been seen as it went down, not as it was let go or taken (EP-88)', () => {
    const { pass, sendMouse, take } = said()
    pass(300)
    sendMouse('mouseDown')
    pass(5000)
    sendMouse('mouseUp')
    pass(500)
    expect(take()).toEqual({ request: 'a', seenMs: 300, draw: 1 })
  })

  it('names no request when the page draws none or another than the first in line', () => {
    for (const request of [null, 'b']) {
      const { open, window, say, pass, click, take } = trusted()
      window.first('a')
      open()
      say({ request })
      pass(5000)
      click()
      expect(take()).toEqual({ request: null, seenMs: 0, draw: 1 })
    }
  })

  // A release with no down seen counted before
  it.each([
    ['the left button’s', ({ sendMouse }: Parts) => sendMouse('mouseUp')],
    ['Enter’s', ({ sendKey }: Parts) => sendKey('keyUp', 'Enter')],
    ['the number pad Enter’s', ({ sendKey }: Parts) => sendKey('keyUp', 'NumpadEnter')],
    ['Space’s', ({ sendKey }: Parts) => sendKey('keyUp', 'Space')],
    ['Enter’s after a repeat alone', ({ sendKey }: Parts) => (sendKey('keyDown', 'Enter', true), sendKey('keyUp', 'Enter'))],
  ])('is none from %s release with no down seen (EP-88)', (_name, act) => {
    const parts = said()
    parts.pass(5000)
    act(parts)
    expect(parts.take()).toBeNull()
  })

  it.each([
    ['the left button', (parts: Parts) => parts.click(), true],
    ['a button with no name', ({ windows }: Parts) => {
      for (const type of ['mouseDown', 'mouseUp']) windows[0]!.webContents.emit('before-mouse-event', inputEvent(), { type })
    }, true],
    ['Enter', ({ sendKey }: Parts) => (sendKey('keyDown', 'Enter'), sendKey('keyUp', 'Enter')), true],
    ['the number pad Enter', ({ sendKey }: Parts) => (sendKey('keyDown', 'NumpadEnter'), sendKey('keyUp', 'NumpadEnter')), true],
    ['Space', ({ sendKey }: Parts) => (sendKey('keyDown', 'Space'), sendKey('keyUp', 'Space')), true],
    ['a button going down alone', ({ sendMouse }: Parts) => sendMouse('mouseDown'), false],
    ['Enter going down alone', ({ sendKey }: Parts) => sendKey('keyDown', 'Enter'), false],
    ['the right button', ({ sendMouse }: Parts) => (sendMouse('mouseDown', 'right'), sendMouse('mouseUp', 'right')), false],
    ['another key', ({ sendKey }: Parts) => (sendKey('keyDown', 'Tab'), sendKey('keyUp', 'Tab')), false],
    ['one button down and another up', ({ sendMouse }: Parts) => (sendMouse('mouseDown', 'right'), sendMouse('mouseUp')), false],
    ['a move', ({ sendMouse }: Parts) => sendMouse('mouseMove'), false],
  ])('from %s', (_name, act, counts) => {
    const parts = said()
    parts.pass(5000)
    act(parts)
    expect(parts.take() !== null).toBe(counts)
    expect(parts.take()).toBeNull()
  })

  it('keeps its down through a held key’s repeats, one that went down too early included (EP-88)', () => {
    const { pass, sendKey, take } = said()
    pass(100)
    sendKey('keyDown', 'Enter')
    pass(2000)
    sendKey('keyDown', 'Enter', true)
    sendKey('keyUp', 'Enter')
    expect(take()).toBeNull()
    const other = said()
    other.pass(300)
    other.sendKey('keyDown', 'Enter')
    other.pass(2000)
    other.sendKey('keyDown', 'Enter', true)
    other.sendKey('keyUp', 'Enter')
    expect(other.take()).toMatchObject({ seenMs: 300 })
  })

  it('counts the next press of a key or a button whose release in the delay never came', () => {
    const { pass, sendKey, sendMouse, click, take } = said()
    sendKey('keyDown', 'Enter')
    sendMouse('mouseDown')
    pass(5000)
    sendKey('keyDown', 'Enter')
    sendKey('keyUp', 'Enter')
    expect(take()).not.toBeNull()
    click()
    expect(take()).not.toBeNull()
  })

  const anew: [string, (parts: Parts) => void][] = [
    ...['show', 'focus', 'restore', 'move', 'resize'].map((event): [string, (parts: Parts) => void] => [`the window’s ${event}`, ({ windows }) => void windows[0]!.emit(event)]),
    ...['did-start-loading', 'did-navigate'].map((event): [string, (parts: Parts) => void] => [`its page’s ${event}`, ({ windows }) => void windows[0]!.webContents.emit(event)]),
    ['another request first in line', ({ window }) => window.first('b')],
    ['another draw', ({ say }) => void say({ draw: 2 })],
    ['a draw not painted yet', ({ drew }) => void drew({ draw: 2, painted: false })],
  ]
  // A button held through a focus counted once the delay passed again, and a script could time its Confirm to it
  it.each(anew)('is none once %s came after its down or its release, whatever is seen since (EP-88)', (_name, act) => {
    const held = said()
    held.pass(5000)
    held.sendMouse('mouseDown')
    act(held)
    held.say({ draw: 3 })
    held.pass(5000)
    held.sendMouse('mouseUp')
    expect(held.take()).toBeNull()
    const released = said()
    released.pass(5000)
    released.click()
    act(released)
    expect(released.take()).toBeNull()
  })

  it('stands through the release of a key that went down before the last showing', () => {
    const { windows, pass, say, sendKey, click, take } = said()
    pass(5000)
    sendKey('keyDown', 'Enter')
    windows[0]!.emit('focus')
    say()
    pass(300)
    click()
    sendKey('keyUp', 'Enter')
    expect(take()).toMatchObject({ request: 'a' })
  })

  it('stands through the same word said again and a loss of focus, neither of which starts a count', () => {
    const { windows, pass, say, click, take } = said()
    pass(1500)
    click()
    say()
    windows[0]!.emit('blur')
    expect(take()!.seenMs).toBeGreaterThanOrEqual(FIRST_IN_LINE_MS)
  })

  // Contract run 5. Two fast clicks counted for two calls before
  it('is the newest one, the ones before it gone with it, for PRESS_MS from its release (EP-88)', () => {
    const { pass, click, take } = said()
    pass(600)
    click()
    pass(250)
    click()
    expect(take()).toMatchObject({ seenMs: 850 })
    expect(take()).toBeNull()
    click()
    pass(PRESS_MS)
    expect(take()).not.toBeNull()
    click()
    pass(PRESS_MS + 1)
    expect(take()).toBeNull()
  })

  it('is each click’s own when each has its call: 0.6 s then 1.2 s (EP-88)', () => {
    const { pass, click, take } = said()
    pass(600)
    click()
    expect(take()).toMatchObject({ seenMs: 600 })
    pass(600)
    click()
    expect(take()!.seenMs).toBeGreaterThanOrEqual(FIRST_IN_LINE_MS)
  })
})

describe('a press read once main woke', () => {
  // Contract run 3
  it('is none when it went down 20 ms after the word with main stuck for 400 ms, and none of its release (EP-88)', () => {
    const { pass, stall, sendMouse, take } = said()
    pass(20)
    stall(400, () => sendMouse('mouseDown'))
    pass(1000)
    sendMouse('mouseUp')
    expect(take()).toBeNull()
  })

  // The named bound: each late tick adds 50 ms at most
  it.each([[3, null], [4, 200], [19, 950], [20, 1000]] as const)('after %i late ticks in a row is of a request seen for %s ms (EP-88)', (ticks, seenMs) => {
    const { stall, click, take } = said()
    for (let i = 1; i < ticks; i++) stall(400)
    stall(400, click)
    expect(take()?.seenMs ?? null).toBe(seenMs)
  })
})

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

  it('gives a press only to the trusted window, once, and none once it closed (D-800)', () => {
    const { window, windows, pass, click, take } = said()
    pass(5000)
    click()
    expect(window.takePress(editorCaller)).toBeNull()
    expect(take()).not.toBeNull()
    expect(take()).toBeNull()
    click()
    windows[0].close()
    expect(take()).toBeNull()
  })

  it('takes no input of a window that went as the open one’s (EP-88)', () => {
    const { windows, open, say, pass, sendMouse, take } = said()
    pass(5000)
    windows[0].destroyed = true
    open()
    say()
    pass(5000)
    for (const type of ['mouseDown', 'mouseUp']) windows[0].webContents.emit('before-mouse-event', inputEvent(), mouse(type))
    expect(take()).toBeNull()
    sendMouse('mouseDown')
    windows[0].webContents.emit('before-mouse-event', inputEvent(), mouse('mouseUp'))
    expect(take()).toBeNull()
  })

  it('lets every input go on to the page, in the delay too, and counts none of it in it', () => {
    const { windows, take } = said()
    const events = [inputEvent(), inputEvent(), inputEvent(), inputEvent()]
    windows[0].webContents.emit('before-input-event', events[0], key('keyDown', 'Enter'))
    windows[0].webContents.emit('before-mouse-event', events[1], mouse('mouseDown'))
    windows[0].webContents.emit('before-mouse-event', events[2], mouse('mouseUp'))
    windows[0].webContents.emit('before-mouse-event', events[3], mouse('mouseMove'))
    expect(events.map(each => each.prevented)).toEqual([false, false, false, false])
    expect(take()).toBeNull()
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

  it('gives no press once a quit started, though one counted before it (EP-23.21, EP-88)', () => {
    const { pass, click, take, quit } = said()
    pass(5000)
    click()
    quit(true)
    expect(take()).toBeNull()
    quit(false)
    expect(take()).not.toBeNull()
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
