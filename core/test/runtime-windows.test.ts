import { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { BrowserWindow, Session, WebContents } from 'electron'
import { describe, expect, it } from 'vitest'
import { MAX_FRAME_PLACES } from '../api/ui-limits.ts'
import { appMenu, menuEdit, pageEdit, coreKeyOfInput, ownBar, guardedKeyOf, editorKeyOfInput, frameKeyOfInput, childFrameOf, framePlacesOf, guardContents, LetIn, letInAfterPress, openEditor, openTrusted, quietPlacement, TRUSTED_URL, typedInFrame, webPreferences } from '../backend/runtime/windows.ts'

// A web contents as the guard sees it: events to answer, the window open handler and the WebRTC policy
class FakeContents extends EventEmitter {
  opener: ((details: { url: string }) => { action: string }) | null = null
  webrtc = 'default'

  setWebRTCIPHandlingPolicy(policy: string): void {
    this.webrtc = policy
  }

  setWindowOpenHandler(handler: (details: { url: string }) => { action: string }): void {
    this.opener = handler
  }
}

// An event as Electron passes it, telling whether a guard called preventDefault
function event() {
  return { prevented: false, preventDefault() { this.prevented = true } }
}

function guarded() {
  const contents = new FakeContents()
  guardContents(contents as unknown as WebContents)
  return contents
}

describe('the window guards', () => {
  it('denies every navigation a page starts', () => {
    const contents = guarded()
    const navigation = event()
    contents.emit('will-navigate', navigation, 'https://example.com/')
    expect(navigation.prevented).toBe(true)
  })

  it('denies every new window', () => {
    const contents = guarded()
    expect(contents.opener?.({ url: 'hetu://editor/' })).toEqual({ action: 'deny' })
  })

  it('denies every webview', () => {
    const contents = guarded()
    const attach = event()
    contents.emit('will-attach-webview', attach, {}, {})
    expect(attach.prevented).toBe(true)
  })

  it('picks no Bluetooth device, where Electron would pick the first one found', () => {
    const contents = guarded()
    const pick = event()
    const picked: string[] = []
    contents.emit('select-bluetooth-device', pick, [{ deviceId: 'a' }], (id: string) => picked.push(id))
    expect(pick.prevented).toBe(true)
    expect(picked).toEqual([''])
  })

  it('lets WebRTC send no UDP but through a proxy, so a frame reaches no STUN or TURN server over UDP', () => {
    expect(guarded().webrtc).toBe('disable_non_proxied_udp')
  })

  it('gives a page the sandbox, isolation, no Node and no webview, with DevTools only in a run from the source', () => {
    const session = {} as Session
    for (const packaged of [true, false]) {
      expect(webPreferences(session, packaged)).toEqual({
        session, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: false,
        nodeIntegrationInSubFrames: false, webviewTag: false, spellcheck: false, navigateOnDragDrop: false,
        safeDialogs: true, devTools: !packaged,
      })
    }
  })
})

describe('quiet windows for runs from the source', () => {
  const displays = [
    { id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1040 } },
    { id: 2, workArea: { x: 1920, y: 0, width: 2560, height: 1400 } },
  ]

  it('opens without focus on a display other than the one under the cursor when HETU_QUIET_WINDOWS is 1', () => {
    expect(quietPlacement({ packaged: false, env: { HETU_QUIET_WINDOWS: '1' }, displays, cursorDisplay: 1 })).toEqual({ quiet: true, at: { x: 1960, y: 40 } })
    expect(quietPlacement({ packaged: false, env: { HETU_QUIET_WINDOWS: '1' }, displays, cursorDisplay: 2 })).toEqual({ quiet: true, at: { x: 40, y: 40 } })
    expect(quietPlacement({ packaged: false, env: { HETU_QUIET_WINDOWS: '1' }, displays: displays.slice(0, 1), cursorDisplay: 1 })).toEqual({ quiet: true })
  })

  it('opens as usual otherwise and always in a packaged build', () => {
    expect(quietPlacement({ packaged: false, env: {}, displays, cursorDisplay: 1 })).toEqual({ quiet: false })
    expect(quietPlacement({ packaged: true, env: { HETU_QUIET_WINDOWS: '1' }, displays, cursorDisplay: 1 })).toEqual({ quiet: false })
    expect(quietPlacement({ packaged: false, env: { HETU_QUIET_WINDOWS: '0' }, displays, cursorDisplay: 1 })).toEqual({ quiet: false })
  })

  it('shows a quiet editor without focus, where it was placed', () => {
    const made: { options: Record<string, unknown>, shown: string[], window: EventEmitter }[] = []
    class FakeWindow extends EventEmitter {
      shown: string[] = []
      webContents = {}
      constructor(options: Record<string, unknown>) {
        super()
        made.push({ options, shown: this.shown, window: this })
      }
      show() { this.shown.push('show') }
      showInactive() { this.shown.push('showInactive') }
      loadURL() { return Promise.resolve() }
    }
    const session = {} as Session
    openEditor(FakeWindow as unknown as typeof BrowserWindow, session, false, { quiet: true, at: { x: 1960, y: 40 } })
    openEditor(FakeWindow as unknown as typeof BrowserWindow, session, false)
    for (const { window } of made) window.emit('ready-to-show')
    expect(made.map(({ options, shown }) => [options.x, options.y, shown])).toEqual([[1960, 40, ['showInactive']], [undefined, undefined, ['show']]])
  })

  it('leaves opacity and focusable to Electron for a window that is not hidden', () => {
    const made: Record<string, unknown>[] = []
    class FakeWindow extends EventEmitter {
      webContents = {}
      constructor(options: Record<string, unknown>) {
        super()
        made.push(options)
      }
      show() {}
      showInactive() {}
      loadURL() { return Promise.resolve() }
    }
    for (const placement of [undefined, { quiet: false }, { quiet: true }, { quiet: true, at: { x: 1960, y: 40 } }]) {
      openEditor(FakeWindow as unknown as typeof BrowserWindow, {} as Session, false, placement)
      openTrusted(FakeWindow as unknown as typeof BrowserWindow, {} as Session, false, placement)
    }
    expect(made).toHaveLength(8)
    for (const options of made) {
      expect('opacity' in options).toBe(false)
      expect('focusable' in options).toBe(false)
    }
  })

  // hetu's own bar stands in the title bar's place (D-904)
  it('opens both windows with no title bar of the system\'s on Windows and Linux and on macOS its title bar hidden, its own buttons kept', () => {
    expect(ownBar('win32')).toEqual({ frame: false })
    expect(ownBar('linux')).toEqual({ frame: false })
    expect(ownBar('darwin')).toEqual({ titleBarStyle: 'hidden' })
    const made: Record<string, unknown>[] = []
    class FakeWindow extends EventEmitter {
      webContents = {}
      constructor(options: Record<string, unknown>) {
        super()
        made.push(options)
      }
      show() {}
      showInactive() {}
      loadURL() { return Promise.resolve() }
    }
    openEditor(FakeWindow as unknown as typeof BrowserWindow, {} as Session, false)
    openTrusted(FakeWindow as unknown as typeof BrowserWindow, {} as Session, false, { quiet: true, at: { x: -32000, y: -32000 }, hide: { opacity: 0 } })
    for (const options of made) expect(options).toMatchObject(ownBar(process.platform))
  })

  // The packaged build ignores the switch only if main passes its locked flag, which no test of quietPlacement alone sees
  it('is placed from main with the locked flag as packaged', async () => {
    const source = await readFile(path.join(import.meta.dirname, '..', 'backend', 'main.ts'), 'utf8')
    const calls = [...source.matchAll(/quietPlacement\(\{\s*packaged:\s*(\w+),/g)].map(match => match[1])
    expect(calls).toEqual(['LOCKED'])
    expect(source.match(/quietPlacement\(/g)).toHaveLength(1)
  })

  it('opens off every display, see-through and unable to take focus when HETU_QUIET_WINDOWS is hidden', () => {
    const hidden = { quiet: true, at: { x: -32000, y: -32000 }, hide: { opacity: 0, focusable: false } }
    expect(quietPlacement({ packaged: false, env: { HETU_QUIET_WINDOWS: 'hidden' }, displays, cursorDisplay: 1, platform: 'win32' })).toEqual(hidden)
    expect(quietPlacement({ packaged: false, env: { HETU_QUIET_WINDOWS: 'hidden' }, displays, cursorDisplay: 1, platform: 'darwin' })).toEqual(hidden)
    // A window that can't take focus on Linux leaves the window manager and stays on top
    expect(quietPlacement({ packaged: false, env: { HETU_QUIET_WINDOWS: 'hidden' }, displays, cursorDisplay: 1, platform: 'linux' }))
      .toEqual({ quiet: true, at: { x: -32000, y: -32000 }, hide: { opacity: 0 } })
  })

  // A quit can start while a window still loads, which would then show itself in the quit's grace
  it('never shows an editor or a trusted window that draws once it may not, as while hetu quits (EP-23.16)', () => {
    const made: { shown: string[], window: EventEmitter }[] = []
    class FakeWindow extends EventEmitter {
      shown: string[] = []
      webContents = {}
      constructor() {
        super()
        made.push({ shown: this.shown, window: this })
      }
      show() { this.shown.push('show') }
      showInactive() { this.shown.push('showInactive') }
      loadURL() { return Promise.resolve() }
    }
    let quitting = false
    for (const placement of [{ quiet: false, mayShow: () => !quitting }, { quiet: true, mayShow: () => !quitting }]) {
      openEditor(FakeWindow as unknown as typeof BrowserWindow, {} as Session, false, placement)
      openTrusted(FakeWindow as unknown as typeof BrowserWindow, {} as Session, false, placement)
    }
    made[0]!.window.emit('ready-to-show')
    quitting = true
    for (const { window } of made.slice(1)) window.emit('ready-to-show')
    expect(made.map(({ shown }) => shown)).toEqual([['show'], [], [], []])
  })

  it('ignores hidden in a packaged build and any other value', () => {
    expect(quietPlacement({ packaged: true, env: { HETU_QUIET_WINDOWS: 'hidden' }, displays, cursorDisplay: 1, platform: 'win32' })).toEqual({ quiet: false })
    expect(quietPlacement({ packaged: false, env: { HETU_QUIET_WINDOWS: 'Hidden' }, displays, cursorDisplay: 1, platform: 'win32' })).toEqual({ quiet: false })
    expect(quietPlacement({ packaged: false, env: { HETU_QUIET_WINDOWS: 'hidden ' }, displays, cursorDisplay: 1, platform: 'win32' })).toEqual({ quiet: false })
  })

  it('opens a hidden editor and trusted window with the hiding options, shown without focus', () => {
    const made: { options: Record<string, unknown>, shown: string[], window: EventEmitter }[] = []
    class FakeWindow extends EventEmitter {
      shown: string[] = []
      webContents = {}
      constructor(options: Record<string, unknown>) {
        super()
        made.push({ options, shown: this.shown, window: this })
      }
      show() { this.shown.push('show') }
      showInactive() { this.shown.push('showInactive') }
      loadURL() { return Promise.resolve() }
    }
    const placement = { quiet: true, at: { x: -32000, y: -32000 }, hide: { opacity: 0, focusable: false } }
    openEditor(FakeWindow as unknown as typeof BrowserWindow, {} as Session, false, placement)
    openTrusted(FakeWindow as unknown as typeof BrowserWindow, {} as Session, false, placement)
    for (const { window } of made) window.emit('ready-to-show')
    expect(made.map(({ options, shown }) => [options.x, options.y, options.opacity, options.focusable, options.show, shown]))
      .toEqual([[-32000, -32000, 0, false, false, ['showInactive']], [-32000, -32000, 0, false, false, ['showInactive']]])
  })
})

describe('the trusted window', () => {
  it('opens its own page in the trusted session with the bridge of the shell, shown once drawn', () => {
    const made: { options: Record<string, unknown>, shown: string[], loaded: string[], window: EventEmitter }[] = []
    class FakeWindow extends EventEmitter {
      shown: string[] = []
      loaded: string[] = []
      webContents = {}
      constructor(options: Record<string, unknown>) {
        super()
        made.push({ options, shown: this.shown, loaded: this.loaded, window: this })
      }
      show() { this.shown.push('show') }
      showInactive() { this.shown.push('showInactive') }
      loadURL(url: string) { this.loaded.push(url); return Promise.resolve() }
    }
    const session = { trusted: true } as unknown as Session
    openTrusted(FakeWindow as unknown as typeof BrowserWindow, session, false, { quiet: false }, 'trusted-preload.js')
    const [{ options, shown, loaded, window }] = made
    expect(loaded).toEqual([TRUSTED_URL])
    expect(TRUSTED_URL).toBe('hetu://trusted/')
    expect(options.show).toBe(false)
    expect((options.webPreferences as Record<string, unknown>).session).toBe(session)
    expect((options.webPreferences as Record<string, unknown>).preload).toBe('trusted-preload.js')
    expect((options.webPreferences as Record<string, unknown>).sandbox).toBe(true)
    window.emit('ready-to-show')
    expect(shown).toEqual(['show'])
  })
})

// Electron's default menu put Reload and Close within a key of the trusted window
describe('the application menu', () => {
  it('is none on Windows and Linux', () => {
    expect(appMenu('win32', () => {})).toBe(null)
    expect(appMenu('linux', () => {})).toBe(null)
  })

  it('is Quit, an Edit menu and the Window role on macOS, where the menu bar is the app’s', () => {
    expect(appMenu('darwin', () => {})).toEqual([{ label: 'hetu', submenu: [{ role: 'quit' }] }, expect.objectContaining({ label: 'Edit', role: 'editMenu' }), { role: 'windowMenu' }])
  })

  it('has the items of Electron’s Edit role there, with Undo, Redo and Select All of its own on the same keys', () => {
    const items = appMenu('darwin', () => {})![1]!.submenu!
    const named = (list: typeof items): unknown[] => list.map(item => item.submenu ? [item.label, named(item.submenu)] : item.role ?? item.type ?? `${item.label} ${item.accelerator}`)
    expect(named(items)).toEqual([
      'Undo CommandOrControl+Z', 'Redo Shift+CommandOrControl+Z', 'separator',
      'cut', 'copy', 'paste', 'pasteAndMatchStyle', 'delete', 'Select All CommandOrControl+A', 'separator',
      ['Substitutions', ['showSubstitutions', 'separator', 'toggleSmartQuotes', 'toggleSmartDashes', 'toggleTextReplacement']],
      ['Speech', ['startSpeaking', 'stopSpeaking']],
    ])
  })

  it('says which of Undo, Redo and Select All was picked, over which window', () => {
    const picked: unknown[] = []
    const items = appMenu('darwin', (which, window) => picked.push([which, window]))![1]!.submenu!
    const window = {}
    items[0]!.click!(items[0], window)
    items[1]!.click!(items[1], undefined)
    const all = items.find(item => item.label === 'Select All')!
    all.click!(all, window)
    expect(picked).toEqual([['undo', window], ['redo', undefined], ['selectAll', window]])
  })

  const framed = { url: 'hetu://files.views/1/v.html', parent: { url: 'hetu://editor/', parent: null } }
  const over = (url: string, focusedFrame: typeof framed | { url: string, parent: null } | null) => {
    const told: unknown[] = []
    return { told, window: { webContents: { getURL: () => url, focusedFrame, send: (...sent: unknown[]) => told.push(sent) } } }
  }

  it.each([['the page’s own document', { url: 'hetu://editor/', parent: null }], ['nothing', null]])('tells the editor page an Undo and a Select All with focus in %s', (_where, focused) => {
    const { told, window } = over('hetu://editor/', focused)
    const system: string[] = []
    for (const which of ['undo', 'selectAll'] as const) menuEdit(which, window, action => system.push(action))
    expect(told).toEqual([['hetu:edit', 'undo'], ['hetu:edit', 'selectAll']])
    expect(system).toEqual([])
  })

  it.each([
    ['a plugin’s frame', over('hetu://editor/', framed)],
    ['the trusted window', over(TRUSTED_URL, null)],
    ['no window', { told: [], window: undefined }],
  ])('leaves a Redo and a Select All over %s to the system’s own action', (_where, { told, window }) => {
    const system: string[] = []
    for (const which of ['redo', 'selectAll'] as const) menuEdit(which, window, action => system.push(action))
    expect(system).toEqual(['redo:', 'selectAll:'])
    expect(told).toEqual([])
  })

  it.each([
    ['an undo', 'undo', { url: 'hetu://editor/', parent: null }, ['undo']],
    ['a redo with focus nowhere', 'redo', null, ['redo']],
    ['a select all', 'selectAll', { url: 'hetu://editor/', parent: null }, ['selectAll']],
    ['nothing once focus is in a plugin’s frame', 'undo', framed, []],
    ['no select all there either', 'selectAll', framed, []],
    ['nothing for another word', 'cut', null, []],
    ['nothing for no word', undefined, null, []],
  ])('does %s of the window’s own at the page’s answer', (_what, told, focusedFrame, done) => {
    const did: string[] = []
    pageEdit(told, { focusedFrame, undo: () => did.push('undo'), redo: () => did.push('redo'), selectAll: () => did.push('selectAll') })
    expect(did).toEqual(done)
  })

  // The keys of Electron's own items in the two roles on macOS, as its lib/browser/api/menu-item-roles.ts lists
  // them. macOS's Window role holds no Close, so Cmd+W closes no window from the menu
  const menuKeys: [string, { key: string, code: string, shift?: boolean, alt?: boolean }][] = [
    ['undo', { key: 'z', code: 'KeyZ' }],
    ['redo', { key: 'z', code: 'KeyZ', shift: true }],
    ['cut', { key: 'x', code: 'KeyX' }],
    ['copy', { key: 'c', code: 'KeyC' }],
    ['paste', { key: 'v', code: 'KeyV' }],
    ['pasteAndMatchStyle', { key: 'v', code: 'KeyV', shift: true, alt: true }],
    ['selectAll', { key: 'a', code: 'KeyA' }],
    ['minimize', { key: 'm', code: 'KeyM' }],
  ]
  const files = 'hetu://files.views/1/v.html'
  const input = (pressed: typeof menuKeys[number][1]) =>
    ({ type: 'keyDown', control: false, meta: true, alt: false, shift: false, isAutoRepeat: false, ...pressed })

  it.each(menuKeys)('takes no core key for %s, which goes on from the page', (_role, pressed) => {
    expect(coreKeyOfInput(input(pressed), true)).toBe(null)
    expect(guardedKeyOf(input(pressed), { focused: null, frame: null }, null, new Map(), true)).toEqual({ prevented: false, sent: null })
  })

  it.each(menuKeys)('holds back %s headed for a frame the page let no focus into', (_role, pressed) => {
    expect(guardedKeyOf(input(pressed), { focused: files, frame: files }, null, new Map(), true)).toEqual({ prevented: true, sent: { channel: 'hetu:key-dropped', sent: null } })
  })
})

describe('the core keys main takes', () => {
  const press = (key: string, extra: Partial<{ code: string, control: boolean, meta: boolean, alt: boolean, shift: boolean, type: string, isAutoRepeat: boolean }> = {}) =>
    ({ type: 'keyDown', key, code: '', control: true, meta: false, alt: false, shift: false, isAutoRepeat: false, ...extra })

  it('names the core keys from the window\'s input before any frame hears them, the page\'s own way', () => {
    expect(coreKeyOfInput(press('/'), false)).toBe('raw')
    expect(coreKeyOfInput(press('p'), false)).toBeNull()
    expect(coreKeyOfInput(press('ы', { code: 'KeyS' }), false)).toBe('save')
    expect(coreKeyOfInput(press('q', { control: false, meta: true }), true)).toBe('quit')
    expect(coreKeyOfInput(press('\\'), false)).toBe('arrange')
  })

  it('goes by the character the layout types where the physical key says another letter', () => {
    expect(coreKeyOfInput(press('a', { code: 'KeyQ' }), false)).toBeNull()
    expect(coreKeyOfInput(press('z', { code: 'Slash' }), false)).toBeNull()
    expect(coreKeyOfInput(press('q', { code: 'KeyX' }), false)).toBe('quit')
  })

  it('takes nothing else, no key up and no other modifier', () => {
    expect(coreKeyOfInput(press('k'), false)).toBe(null)
    expect(coreKeyOfInput(press('/', { control: false }), false)).toBe(null)
    expect(coreKeyOfInput(press('s', { alt: true }), false)).toBe(null)
    expect(coreKeyOfInput(press('s', { type: 'keyUp' }), false)).toBe(null)
  })
})

describe('the keys main matches while focus is in a plugin frame', () => {
  const press = (key: string, extra: Partial<{ code: string, control: boolean, meta: boolean, alt: boolean, shift: boolean, type: string, isAutoRepeat: boolean }> = {}) =>
    ({ type: 'keyDown', key, code: '', control: false, meta: false, alt: false, shift: false, isAutoRepeat: false, ...extra })
  const kanban = 'hetu://kanban.views/0123456789abcdef0123456789abcdef/board.html'
  const bound = new Map([['kanban', new Set(['j', 'Mod-k', 'Mod-s'])], ['files', new Set(['x'])]])

  it('sends a key bound by the plugin of the focused frame to the page with the frame and keeps it from the frame', () => {
    expect(editorKeyOfInput(press('k', { control: true }), kanban, bound, false)).toEqual({ channel: 'hetu:view-key', sent: { url: kanban, key: 'Mod-k' } })
    expect(editorKeyOfInput(press('j'), kanban, bound, false)).toEqual({ channel: 'hetu:view-key', sent: { url: kanban, key: 'j' } })
    expect(editorKeyOfInput(press('k', { meta: true }), kanban, bound, true)).toEqual({ channel: 'hetu:view-key', sent: { url: kanban, key: 'Mod-k' } })
    expect(editorKeyOfInput(press('j', { isAutoRepeat: true }), kanban, bound, false)).toEqual({ channel: 'hetu:view-key', sent: { url: kanban, key: 'j' } })
  })

  it('takes a core key first whatever a frame bound and sends a held one once', () => {
    expect(editorKeyOfInput(press('s', { control: true }), kanban, bound, false)).toEqual({ channel: 'hetu:key', sent: 'save' })
    expect(editorKeyOfInput(press('s', { control: true }), null, bound, false)).toEqual({ channel: 'hetu:key', sent: 'save' })
    expect(editorKeyOfInput(press('s', { control: true, isAutoRepeat: true }), kanban, bound, false)).toEqual({ channel: null })
  })

  it('takes Arrange from a frame whatever its plugin bound and sends a held one once', () => {
    const own = new Map([['kanban', new Set(['Mod-\\'])]])
    expect(editorKeyOfInput(press('\\', { control: true }), kanban, own, false)).toEqual({ channel: 'hetu:key', sent: 'arrange' })
    expect(editorKeyOfInput(press('\\', { meta: true }), kanban, own, true)).toEqual({ channel: 'hetu:key', sent: 'arrange' })
    expect(editorKeyOfInput(press('\\', { control: true, isAutoRepeat: true }), kanban, own, false)).toEqual({ channel: null })
  })

  it('leaves alone a key the plugin of the focused frame never bound, a key up and a key with focus outside any plugin frame', () => {
    expect(editorKeyOfInput(press('x'), kanban, bound, false)).toBe(null)
    expect(editorKeyOfInput(press('k'), kanban, bound, false)).toBe(null)
    expect(editorKeyOfInput(press('j', { type: 'keyUp' }), kanban, bound, false)).toBe(null)
    expect(editorKeyOfInput(press('j'), 'hetu://editor/', bound, false)).toBe(null)
    expect(editorKeyOfInput(press('j'), null, bound, false)).toBe(null)
    expect(editorKeyOfInput(press('j'), 'hetu://x.kanban.views/0123456789abcdef0123456789abcdef/board.html', bound, false)).toBe(null)
    expect(editorKeyOfInput(press('j'), 'not a url', bound, false)).toBe(null)
    expect(editorKeyOfInput(press('Shift', { shift: true }), kanban, new Map([['kanban', new Set(['Shift'])]]), false)).toBe(null)
  })

  it('names the focused plugin frame of an Enter going down, which the page counts as a press there', () => {
    expect(frameKeyOfInput(press('Enter'), kanban)).toBe(kanban)
    expect(frameKeyOfInput(press(' '), kanban)).toBe(null)
    expect(frameKeyOfInput(press('Enter', { shift: true }), kanban)).toBe(kanban)
  })

  it('names nothing for another key, a key up, a held key, a key with Ctrl, Alt or Meta or focus outside any plugin frame', () => {
    expect(frameKeyOfInput(press('a'), kanban)).toBe(null)
    expect(frameKeyOfInput(press('Tab'), kanban)).toBe(null)
    expect(frameKeyOfInput(press('Enter', { type: 'keyUp' }), kanban)).toBe(null)
    expect(frameKeyOfInput(press('Enter', { isAutoRepeat: true }), kanban)).toBe(null)
    expect(frameKeyOfInput(press('Enter', { control: true }), kanban)).toBe(null)
    expect(frameKeyOfInput(press(' ', { alt: true }), kanban)).toBe(null)
    expect(frameKeyOfInput(press('Enter', { meta: true }), kanban)).toBe(null)
    expect(frameKeyOfInput(press('Enter'), null)).toBe(null)
    expect(frameKeyOfInput(press('Enter'), 'hetu://editor/')).toBe(null)
    expect(frameKeyOfInput(press('Enter'), 'hetu://x.kanban.views/0123456789abcdef0123456789abcdef/board.html')).toBe(null)
    expect(frameKeyOfInput(press('Enter'), 'https://kanban.views/')).toBe(null)
    expect(frameKeyOfInput(press('Enter'), 'not a url')).toBe(null)
  })
})

describe('a key main drops before it reaches a frame the page did not let focus into', () => {
  const press = (key: string, extra: Partial<{ code: string, control: boolean, meta: boolean, alt: boolean, shift: boolean, type: string, isAutoRepeat: boolean }> = {}) =>
    ({ type: 'keyDown', key, code: '', control: false, meta: false, alt: false, shift: false, isAutoRepeat: false, ...extra })
  const kanban = 'hetu://kanban.views/0123456789abcdef0123456789abcdef/board.html'
  const board = 'hetu://board.views/fedcba9876543210fedcba9876543210/board.html'
  const bound = new Map([['kanban', new Set(['j'])]])
  const page = { focused: 'hetu://editor/', frame: null }
  const inKanban = { focused: kanban, frame: kanban }
  // The page's word to take focus back from a frame it didn't let in
  const keyDropped = { channel: 'hetu:key-dropped', sent: null }

  it('lets a key go on to the page, to the frame let in and with no frame let in to the page', () => {
    expect(guardedKeyOf(press('a'), page, null, bound, false)).toEqual({ prevented: false, sent: null })
    expect(guardedKeyOf(press('a'), page, kanban, bound, false)).toEqual({ prevented: false, sent: null })
    expect(guardedKeyOf(press('a'), { focused: null, frame: null }, null, bound, false)).toEqual({ prevented: false, sent: null })
    expect(guardedKeyOf(press('a'), inKanban, kanban, bound, false)).toEqual({ prevented: false, sent: null })
    expect(guardedKeyOf(press('a', { type: 'keyUp' }), inKanban, kanban, bound, false)).toEqual({ prevented: false, sent: null })
  })

  it('tells a key down typed in a frame, whichever, from a modifier alone, a key up and one typed in the page', () => {
    for (const key of ['a', 'F2', 'Enter', 'Process', 'Escape']) expect(typedInFrame(press(key), kanban)).toBe(true)
    expect(typedInFrame(press('A', { shift: true }), kanban)).toBe(true)
    for (const key of ['Shift', 'Control', 'Alt', 'Meta', 'AltGraph']) expect(typedInFrame(press(key), kanban)).toBe(false)
    expect(typedInFrame(press('a', { type: 'keyUp' }), kanban)).toBe(false)
    expect(typedInFrame(press('a'), null)).toBe(false)
  })

  it('drops a key down or up headed for a frame not let in, with none let in or another, then has the page take focus back', () => {
    expect(guardedKeyOf(press('a'), inKanban, null, bound, false)).toEqual({ prevented: true, sent: keyDropped })
    expect(guardedKeyOf(press('a'), inKanban, board, bound, false)).toEqual({ prevented: true, sent: keyDropped })
    expect(guardedKeyOf(press('a', { type: 'keyUp' }), inKanban, null, bound, false)).toEqual({ prevented: true, sent: keyDropped })
    expect(guardedKeyOf(press('a', { isAutoRepeat: true }), inKanban, null, bound, false)).toEqual({ prevented: true, sent: keyDropped })
  })

  it('drops the key an IME composes with headed for a frame not let in and has the page take focus back, so the composition lands in the note', () => {
    const composing = press('Process')
    expect(guardedKeyOf(composing, inKanban, null, bound, false)).toEqual({ prevented: true, sent: keyDropped })
    expect(guardedKeyOf({ ...composing, type: 'keyUp' }, inKanban, board, bound, false)).toEqual({ prevented: true, sent: keyDropped })
    expect(guardedKeyOf(composing, inKanban, kanban, bound, false)).toEqual({ prevented: false, sent: null })
    expect(guardedKeyOf(composing, page, null, bound, false)).toEqual({ prevented: false, sent: null })
  })

  it('drops a key headed for a frame inside a frame not let in, whatever that inner frame is served from', () => {
    expect(guardedKeyOf(press('a'), { focused: 'about:blank', frame: kanban }, null, bound, false)).toEqual({ prevented: true, sent: keyDropped })
    expect(guardedKeyOf(press('a'), { focused: 'about:srcdoc', frame: kanban }, board, bound, false)).toEqual({ prevented: true, sent: keyDropped })
    expect(guardedKeyOf(press('a'), { focused: 'about:blank', frame: kanban }, kanban, bound, false)).toEqual({ prevented: false, sent: null })
  })

  it('lets a key go on to the frame let in after it moved within its own page by hash or history', () => {
    expect(guardedKeyOf(press('a'), { focused: `${kanban}#x`, frame: `${kanban}#x` }, kanban, bound, false)).toEqual({ prevented: false, sent: null })
    const moved = 'hetu://kanban.views/0123456789abcdef0123456789abcdef/list/2?y=1'
    expect(guardedKeyOf(press('a'), { focused: moved, frame: moved }, kanban, bound, false)).toEqual({ prevented: false, sent: null })
  })

  it('drops a key headed for another frame of the same plugin, under a ticket of its own, or a frame on no ticket', () => {
    const other = 'hetu://kanban.views/ffffffffffffffffffffffffffffffff/board.html'
    expect(guardedKeyOf(press('a'), { focused: other, frame: other }, kanban, bound, false)).toEqual({ prevented: true, sent: keyDropped })
    expect(guardedKeyOf(press('a'), { focused: 'about:blank', frame: 'about:blank' }, kanban, bound, false)).toEqual({ prevented: true, sent: keyDropped })
    const bare = 'hetu://kanban.views/board.html'
    expect(guardedKeyOf(press('a'), { focused: bare, frame: bare }, bare, bound, false)).toEqual({ prevented: true, sent: keyDropped })
  })

  it('drops a key headed for the frame let in once main saw a press land outside it while the page is held (D-909)', () => {
    const letIn = letInAfterPress(kanban, { x: 500, y: 50, width: 1000, height: 600 }, side)
    expect(guardedKeyOf(press('a'), inKanban, letIn, bound, false)).toEqual({ prevented: true, sent: keyDropped })
    expect(guardedKeyOf(press('a'), { focused: board, frame: board }, letIn, bound, false)).toEqual({ prevented: true, sent: keyDropped })
    expect(guardedKeyOf(press('a'), page, letIn, bound, false)).toEqual({ prevented: false, sent: null })
  })

  it('lets a key go on to the frame let in after a press in it while the page is held (D-909)', () => {
    const letIn = letInAfterPress(kanban, { x: 50, y: 50, width: 1000, height: 600 }, side)
    expect(guardedKeyOf(press('a'), inKanban, letIn, bound, false)).toEqual({ prevented: false, sent: null })
  })

  it('still hands the page a core key headed for a frame not let in', () => {
    expect(guardedKeyOf(press('s', { control: true }), inKanban, null, bound, false)).toEqual({ prevented: true, sent: { channel: 'hetu:key', sent: 'save' } })
    expect(guardedKeyOf(press('s', { control: true, isAutoRepeat: true }), inKanban, null, bound, false)).toEqual({ prevented: true, sent: null })
  })

  it('hands the page neither a bound key nor Enter as a press headed for a frame not let in', () => {
    expect(guardedKeyOf(press('j'), inKanban, null, bound, false)).toEqual({ prevented: true, sent: keyDropped })
    expect(guardedKeyOf(press('Enter'), inKanban, null, bound, false)).toEqual({ prevented: true, sent: keyDropped })
  })

  it('hands the page a bound key and Enter as a press headed for the frame let in, as before', () => {
    expect(guardedKeyOf(press('j'), inKanban, kanban, bound, false)).toEqual({ prevented: true, sent: { channel: 'hetu:view-key', sent: { url: kanban, key: 'j' } } })
    expect(guardedKeyOf(press('Enter'), inKanban, kanban, bound, false)).toEqual({ prevented: false, sent: { channel: 'hetu:press', sent: { key: true, url: kanban } } })
  })

  it("names the page's frame focus is in or inside of and none with focus in the page or nowhere", () => {
    const top = { url: 'hetu://editor/', parent: null }
    const frame = { url: kanban, parent: top }
    const inner = { url: 'about:blank', parent: frame }
    expect(childFrameOf(null)).toBe(null)
    expect(childFrameOf(top)).toBe(null)
    expect(childFrameOf(frame)).toBe(kanban)
    expect(childFrameOf(inner)).toBe(kanban)
    expect(childFrameOf({ url: 'about:blank', parent: inner })).toBe(kanban)
  })
})

// Kanban's frame on the left, board's beside it, in a page 1000 by 600
const kanbanAt = 'hetu://kanban.views/0123456789abcdef0123456789abcdef/board.html'
const boardAt = 'hetu://board.views/fedcba9876543210fedcba9876543210/index.html'
const side = { width: 1000, height: 600, boxes: [{ url: kanbanAt, left: 0, top: 0, width: 300, height: 600 }, { url: boardAt, left: 300, top: 0, width: 300, height: 600 }] }
// Something of the page's own, such as a menu, over the top of kanban's frame
const menu = { url: null, left: 100, top: 0, width: 400, height: 200 }
const at = (x: number, y: number) => ({ x, y, width: 1000, height: 600 })

// D-930, threat 109
describe('a view\'s shortcut main takes out of a plugin\'s frame', () => {
  const press = (key: string, extra: Partial<{ control: boolean, meta: boolean, alt: boolean, shift: boolean, type: string }> = {}) =>
    ({ type: 'keyDown', key, code: '', control: true, meta: false, alt: false, shift: false, isAutoRepeat: false, ...extra })
  const typed = (key: string) => press(key, { control: false })
  const inKanban = { focused: kanbanAt, frame: kanbanAt }
  const dropped = { prevented: true, sent: { channel: 'hetu:key-dropped', sent: null } }
  const goesOn = { prevented: false, sent: null }
  const keys = { bound: new Map([['kanban', new Set(['Mod-j'])], ['quick', new Set(['Mod-u'])]]), shortcuts: new Set(['Mod-p', 'Mod-j']) }
  const taken = (moves: number) => ({ prevented: true, sent: { channel: 'hetu:shortcut', sent: { key: 'Mod-p', moves } } })
  const letInto = (url: string) => {
    const letIn = new LetIn()
    letIn.placed(side)
    letIn.told({ url, seen: 0, moves: 0 })
    return letIn
  }

  it('goes to the page from the frame let in and from one inside it, never saying which frame', () => {
    expect(letInto(kanbanAt).key(press('p'), inKanban, keys, false)).toEqual(taken(1))
    expect(letInto(kanbanAt).key(press('p'), { focused: 'about:srcdoc', frame: kanbanAt }, keys, false)).toEqual(taken(1))
    expect(letInto(kanbanAt).key(press('p', { control: false, meta: true }), inKanban, keys, true)).toEqual(taken(1))
  })

  it('is let go on in the page itself, which hears it, and is none with a modifier more, on a key up or as plain typing', () => {
    expect(letInto(kanbanAt).key(press('p'), { focused: 'hetu://editor/', frame: null }, keys, false)).toEqual(goesOn)
    for (const input of [press('p', { alt: true }), press('p', { shift: true }), press('p', { type: 'keyUp' }), typed('p')]) {
      expect(letInto(kanbanAt).key(input, inKanban, keys, false)).toEqual(goesOn)
    }
  })

  it('is the only key of another plugin\'s that leaves the frame: one bound in a view elsewhere, and any not declared, goes on to it', () => {
    for (const key of ['u', 'k', 'ArrowLeft', 'Backspace']) expect(letInto(kanbanAt).key(press(key), inKanban, keys, false)).toEqual(goesOn)
    expect(letInto(kanbanAt).key(press('@', { control: false, alt: true }), inKanban, keys, true)).toEqual(goesOn)
  })

  it('gives way to the frame\'s own binding of the same key, which keeps the frame let in', () => {
    const letIn = letInto(kanbanAt)
    expect(letIn.key(press('j'), inKanban, keys, false)).toEqual({ prevented: true, sent: { channel: 'hetu:view-key', sent: { url: kanbanAt, key: 'Mod-j' } } })
    expect(letIn.current()).toBe(kanbanAt)
  })

  it('is dropped as any key is with focus in a frame not let in', () => {
    expect(new LetIn().key(press('p'), inKanban, keys, false)).toEqual(dropped)
    expect(letInto(boardAt).key(press('p'), inKanban, keys, false)).toEqual(dropped)
  })

  // Threat 102: the page held, focus is still in the frame as the next letters come
  it('ends the let-in as main takes it, so no letter after it reaches the frame', () => {
    const letIn = letInto(kanbanAt)
    expect(letIn.key(typed('a'), inKanban, keys, false)).toEqual(goesOn)
    expect(letIn.key(press('p'), inKanban, keys, false)).toEqual(taken(1))
    expect(letIn.current()).toBe(null)
    for (const key of ['m', 'e', 'Enter']) expect(letIn.key(typed(key), inKanban, keys, false)).toEqual(dropped)
    expect(letIn.key(press('p'), inKanban, keys, false)).toEqual(dropped)
  })

  it('leaves a word the page sent before it heard the shortcut without effect, and takes one from after it', () => {
    const letIn = letInto(kanbanAt)
    letIn.key(press('p'), inKanban, keys, false)
    for (const old of [{ url: kanbanAt, seen: 0, moves: 0 }, { url: kanbanAt, seen: 0 }]) {
      letIn.told(old)
      expect(letIn.current()).toBe(null)
    }
    letIn.told({ url: boardAt, seen: 0, moves: 1 })
    expect(letIn.current()).toBe(boardAt)
    letIn.unloaded()
    letIn.told({ url: kanbanAt, seen: 0, moves: 0 })
    expect(letIn.current()).toBe(kanbanAt)
  })
})

describe('the frame let in after a press main pushes, by where the page placed its frames (D-909)', () => {
  it('keeps it on a press inside it, the frame moved within its own page included', () => {
    expect(letInAfterPress(kanbanAt, at(150, 300), side)).toBe(kanbanAt)
    expect(letInAfterPress(`${kanbanAt}#x`, at(150, 300), side)).toBe(`${kanbanAt}#x`)
    expect(letInAfterPress(boardAt, at(450, 10), side)).toBe(boardAt)
  })

  it('ends it on a press in another frame or on the page', () => {
    expect(letInAfterPress(kanbanAt, at(450, 300), side)).toBe(null)
    expect(letInAfterPress(kanbanAt, at(800, 300), side)).toBe(null)
    expect(letInAfterPress(boardAt, at(150, 300), side)).toBe(null)
    expect(letInAfterPress(kanbanAt, at(-1, 300), side)).toBe(null)
  })

  it('keeps it on its left and top edges and ends it on its right and bottom ones, which belong to what is beyond', () => {
    expect(letInAfterPress(kanbanAt, at(0, 0), side)).toBe(kanbanAt)
    expect(letInAfterPress(kanbanAt, at(299.9, 599.9), side)).toBe(kanbanAt)
    expect(letInAfterPress(kanbanAt, at(300, 300), side)).toBe(null)
    expect(letInAfterPress(kanbanAt, at(150, 600), side)).toBe(null)
    expect(letInAfterPress(boardAt, at(300, 300), side)).toBe(boardAt)
  })

  it('ends it on any press with no word yet on where frames sit', () => {
    expect(letInAfterPress(kanbanAt, at(150, 300), null)).toBe(null)
  })

  it('ends it on a press once the frame closed, the page placing the others without it', () => {
    expect(letInAfterPress(kanbanAt, at(150, 300), { ...side, boxes: side.boxes.slice(1) })).toBe(null)
    expect(letInAfterPress(kanbanAt, at(150, 300), { ...side, boxes: [] })).toBe(null)
  })

  it('ends it on a press inside it before the page placed its frames at the window\'s size now, after a resize or zoom', () => {
    expect(letInAfterPress(kanbanAt, { x: 150, y: 300, width: 1200, height: 600 }, side)).toBe(null)
    expect(letInAfterPress(kanbanAt, { x: 150, y: 300, width: 1000, height: 500 }, side)).toBe(null)
    expect(letInAfterPress(kanbanAt, { x: 150, y: 300, width: 1000.8, height: 599.2 }, side)).toBe(kanbanAt)
  })

  it('never lets a frame in itself, a press in one with none let in or on a frame of no ticket', () => {
    expect(letInAfterPress(null, at(150, 300), side)).toBe(null)
    expect(letInAfterPress(null, at(450, 300), side)).toBe(null)
    const bare = 'hetu://kanban.views/board.html'
    expect(letInAfterPress(bare, at(150, 300), { ...side, boxes: [{ ...side.boxes[0]!, url: bare }] })).toBe(null)
  })

  it('ends it on a press on anything drawn over it, the page\'s own or a frame sharing its place, and keeps it beside what is drawn over it', () => {
    const covered = { ...side, boxes: [...side.boxes, menu] }
    expect(letInAfterPress(kanbanAt, at(150, 100), covered)).toBe(null)
    expect(letInAfterPress(kanbanAt, at(50, 100), covered)).toBe(kanbanAt)
    expect(letInAfterPress(kanbanAt, at(150, 300), covered)).toBe(kanbanAt)
    expect(letInAfterPress(boardAt, at(450, 100), covered)).toBe(null)
    // Two frames in one place: the one drawn later takes every press there, the one under it none
    const shared = { ...side, boxes: [side.boxes[0]!, { ...side.boxes[0]!, url: boardAt }] }
    expect(letInAfterPress(kanbanAt, at(150, 300), shared)).toBe(null)
    expect(letInAfterPress(boardAt, at(150, 300), shared)).toBe(boardAt)
  })

  it('keeps it on a press over what is drawn under it, the frame drawn later than another or the page\'s own', () => {
    const under = { ...side, boxes: [menu, { ...side.boxes[0]!, url: boardAt }, side.boxes[0]!] }
    expect(letInAfterPress(kanbanAt, at(150, 100), under)).toBe(kanbanAt)
  })

  it('ends it on any press when the frame let in is in no box or in more than one, which leaves where it sits in doubt', () => {
    const twice = { ...side, boxes: [side.boxes[0]!, { ...side.boxes[0]!, url: `${kanbanAt}#x`, left: 600 }] }
    expect(letInAfterPress(kanbanAt, at(150, 300), twice)).toBe(null)
    expect(letInAfterPress(kanbanAt, at(650, 300), twice)).toBe(null)
    expect(letInAfterPress(kanbanAt, at(150, 300), { ...side, boxes: [menu] })).toBe(null)
  })

  it('takes the page\'s word on where frames sit only as plain numbers and URLs or none, and none past the cap', () => {
    expect(framePlacesOf(side)).toEqual(side)
    expect(framePlacesOf({ ...side, boxes: [menu] })).toEqual({ ...side, boxes: [menu] })
    for (const told of [null, 'x', {}, { ...side, width: '1000' }, { ...side, height: Number.NaN }, { ...side, boxes: {} }, { width: 1000, height: 600, frames: side.boxes },
      { ...side, boxes: [{ ...side.boxes[0]!, left: Infinity }] }, { ...side, boxes: [{ ...side.boxes[0]!, url: 1 }] }, { ...side, boxes: [{ ...menu, url: undefined }] }, { ...side, boxes: [null] }]) {
      expect(framePlacesOf(told)).toBe(null)
    }
    const many = Array.from({ length: MAX_FRAME_PLACES + 1 }, () => side.boxes[0]!)
    expect(framePlacesOf({ ...side, boxes: many.slice(1) })).not.toBe(null)
    expect(framePlacesOf({ ...side, boxes: many })).toBe(null)
    expect(framePlacesOf({ ...side, boxes: [{ ...side.boxes[0]!, extra: 1 }] })).toEqual({ ...side, boxes: [side.boxes[0]] })
  })
})

describe('what main holds of the frame let in, the page\'s word and its own presses (D-909)', () => {
  const placed = () => {
    const letIn = new LetIn()
    letIn.placed(side)
    return letIn
  }

  it('takes the page\'s word once the page heard every press main pushed, and a word of none at any time', () => {
    const letIn = placed()
    letIn.told({ url: kanbanAt, seen: 0 })
    expect(letIn.current()).toBe(kanbanAt)
    expect(letIn.pressed(at(150, 300))).toBe(1)
    expect(letIn.current()).toBe(kanbanAt)
    letIn.told({ url: boardAt, seen: 0 })
    expect(letIn.current()).toBe(kanbanAt)
    letIn.told({ url: null, seen: 0 })
    expect(letIn.current()).toBe(null)
    letIn.told({ url: kanbanAt, seen: 1 })
    expect(letIn.current()).toBe(kanbanAt)
    for (const told of [null, {}, { url: 1, seen: 1 }]) {
      letIn.told({ url: kanbanAt, seen: 1 })
      letIn.told(told)
      expect(letIn.current()).toBe(null)
    }
  })

  it('never lets an older word undo a press elsewhere it pushed since: a press in one frame, then another, the first answered late', () => {
    const letIn = placed()
    letIn.pressed(at(150, 300))
    letIn.pressed(at(450, 300))
    letIn.told({ url: kanbanAt, seen: 1 })
    expect(letIn.current()).toBe(null)
    letIn.told({ url: boardAt, seen: 2 })
    expect(letIn.current()).toBe(boardAt)
  })

  it('ends the frame let in on a press outside it and keeps it through presses in it', () => {
    const letIn = placed()
    letIn.told({ url: kanbanAt, seen: 0 })
    letIn.pressed(at(10, 10))
    letIn.pressed(at(200, 500))
    expect(letIn.current()).toBe(kanbanAt)
    letIn.pressed(at(450, 300))
    expect(letIn.current()).toBe(null)
    letIn.pressed(at(10, 10))
    expect(letIn.current()).toBe(null)
  })

  it('takes a word on where frames sit that it can\'t read as none, so the next press ends the frame let in', () => {
    const letIn = placed()
    letIn.told({ url: kanbanAt, seen: 0 })
    letIn.placed({ width: 1000 })
    letIn.pressed(at(150, 300))
    expect(letIn.current()).toBe(null)
  })

  // The page's channels, each word heard in turn and each answer kept
  const listening = (own: boolean) => {
    const heard = new Map<string, (event: { senderFrame: unknown }, told: unknown) => void>()
    const sent: [string, unknown][] = []
    const letIn = placed()
    letIn.listen({ ipc: { on: (channel, listener) => heard.set(channel, listener) }, send: (channel, told) => void sent.push([channel, told]) }, () => own)
    return { letIn, sent, say: (channel: string, told: unknown) => heard.get(channel)!({ senderFrame: null }, told) }
  }

  it('answers the page\'s ask at once with the number of the last press it pushed, 0 before the first and once the page went (EP-23.25)', () => {
    const { letIn, sent, say } = listening(true)
    say('hetu:presses-asked', 1)
    letIn.pressed(at(150, 300))
    letIn.pressed(at(450, 300))
    say('hetu:presses-asked', 2)
    letIn.unloaded()
    say('hetu:presses-asked', 1)
    expect(sent).toEqual([['hetu:presses-pushed', { ask: 1, n: 0 }], ['hetu:presses-pushed', { ask: 2, n: 2 }], ['hetu:presses-pushed', { ask: 1, n: 0 }]])
  })

  it('hears the page\'s own frame alone, a frame\'s word or ask changing and answering nothing', () => {
    const own = listening(true)
    own.say('hetu:focus-let-in', { url: kanbanAt, seen: 0 })
    expect(own.letIn.current()).toBe(kanbanAt)
    own.say('hetu:frames-at', null)
    own.letIn.pressed(at(150, 300))
    expect(own.letIn.current()).toBe(null)
    const other = listening(false)
    other.say('hetu:focus-let-in', { url: kanbanAt, seen: 0 })
    other.say('hetu:presses-asked', 1)
    expect(other.letIn.current()).toBe(null)
    expect(other.sent).toEqual([])
  })

  it('forgets everything with the page, counting presses again from none', () => {
    const letIn = placed()
    letIn.pressed(at(150, 300))
    letIn.told({ url: kanbanAt, seen: 1 })
    letIn.unloaded()
    expect(letIn.current()).toBe(null)
    letIn.told({ url: kanbanAt, seen: 0 })
    expect(letIn.current()).toBe(kanbanAt)
    letIn.pressed(at(150, 300))
    expect(letIn.current()).toBe(null)
  })
})
