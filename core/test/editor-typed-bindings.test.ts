// @vitest-environment happy-dom
import type { EditorView as View } from '@codemirror/view'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Drawer as PageDrawer, PortLike } from '../frontend/editor/bridge.ts'
import { fakeCore, settle } from './editor-fakes.ts'

// A key pressed in a note on macOS, from its keydown through CodeMirror and the drawer to a plugin's port. The page has
// no keyboard, so each press is the event Chromium makes of the key there and the character is put in as the browser
// does, only where nothing took the key

// CodeMirror reads the platform once as it loads, so everything that loads it comes after the stub
vi.stubGlobal('navigator', { platform: 'MacIntel', userAgent: '', vendor: '', maxTouchPoints: 0 })
const { EditorView } = await import('@codemirror/view')
const { Drawer } = await import('../frontend/editor/bridge.ts')
const { EditorViews } = await import('../frontend/editor/editor.ts')
const { CoreLink } = await import('../frontend/editor/link.ts')
const { EditorStore } = await import('../frontend/editor/store.ts')
const { viewHooks } = await import('../frontend/editor/view-hooks.ts')

const open: View[] = []
afterEach(() => {
  for (const view of open.splice(0)) view.destroy()
})

// A note open beside a plugin holding ui.command, which binds one key
async function noteWith(key: string) {
  const core = fakeCore({
    'events.subscribe': () => ({ ok: true, result: { standing: [] } }),
    'gate.reach': () => ({ ok: true, result: { read: true, edit: false, uiRead: false, list: false, verbs: ['ui.command'] } }),
  })
  const link = new CoreLink(core.bridge)
  link.start()
  const host = document.createElement('div')
  document.body.append(host)
  const store = new EditorStore(() => null)
  const parts: { notes: null, drawer: PageDrawer | null, layers: null } = { notes: null, drawer: null, layers: null }
  const views = new EditorViews(host, store, viewHooks(store, () => parts, () => {}, () => {}, true), '', true)
  const drawer = new Drawer(link, () => [views.instance('n1')!], () => {}, { mac: true })
  parts.drawer = drawer
  drawer.start()
  views.create('n1', 'to ', 'a.md')
  const view = EditorView.findFromDOM(host)!
  open.push(view)
  view.dispatch({ selection: { anchor: 3 } })
  const sent: Record<string, unknown>[] = []
  const port: PortLike = { onmessage: null, close() {}, postMessage: message => void sent.push(JSON.parse(message as string) as Record<string, unknown>) }
  drawer.connect('alpha', 1, port)
  port.onmessage?.({ data: JSON.stringify({ v: 1, kind: 'call', id: 1, verb: 'editor.bind', args: { bindings: [{ key, command: 'grab' }] } }) })
  await settle()
  await settle()
  return {
    async press(init: KeyboardEventInit, types: string) {
      const event = new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true })
      view.contentDOM.dispatchEvent(event)
      if (!event.defaultPrevented) view.dispatch({ ...view.state.replaceSelection(types), userEvent: 'input.type' })
      await settle()
      await settle()
    },
    now: () => ({ text: view.state.doc.toString(), commands: sent.filter(message => message.topic === 'editor.command').map(message => message.command) }),
  }
}

describe('a character typed into a note with Option on macOS', () => {
  it.each([
    ['Alt-@', 'Option+L on a German layout', { key: '@', code: 'KeyL', altKey: true }],
    ['Alt-[', 'Option+5 on a German layout', { key: '[', code: 'Digit5', altKey: true }],
    ['Alt--', 'a hyphen', { key: '-', code: 'Slash', altKey: true }],
    ['Alt-Shift-\\', 'Option+Shift+7 on a German layout', { key: '\\', code: 'Digit7', altKey: true, shiftKey: true }],
    ['Shift-Alt-\\', 'the same with its modifiers the other way round', { key: '\\', code: 'Digit7', altKey: true, shiftKey: true }],
    ['Ctrl-Alt-@', 'Control+Option+L on a German layout', { key: '@', code: 'KeyL', altKey: true, ctrlKey: true }],
    ['Alt-Ctrl-1', 'Control+Option+1 on a US layout', { key: '1', code: 'Digit1', altKey: true, ctrlKey: true }],
  ])('stays in the note and runs no command for a plugin that binds %s, %s', async (binding, _what, init) => {
    const note = await noteWith(binding)
    await note.press(init, init.key)
    expect(note.now()).toEqual({ text: `to ${init.key}`, commands: [] })
  })

  it('is an accent begun with Option+E on a US layout and runs no command for a plugin that binds Alt-Dead', async () => {
    const note = await noteWith('Alt-Dead')
    await note.press({ key: 'Dead', code: 'KeyE', altKey: true, keyCode: 229 }, '')
    expect(note.now().commands).toEqual([])
  })
})

describe('a key that types nothing on macOS', () => {
  it('goes to CodeMirror first where macOS gives it one, as Ctrl+B, which moves the caret there alone', async () => {
    const note = await noteWith('Ctrl-b')
    await note.press({ key: 'b', code: 'KeyB', ctrlKey: true }, '')
    expect(note.now()).toEqual({ text: 'to ', commands: [] })
  })

  it.each([
    ['Alt-F2', { key: 'F2', code: 'F2', altKey: true }],
    ['Ctrl-Alt-F2', { key: 'F2', code: 'F2', altKey: true, ctrlKey: true }],
    ['Mod-Alt-@', { key: '@', code: 'KeyL', altKey: true, metaKey: true }],
    ['Meta-Alt-Shift-k', { key: 'K', code: 'KeyK', altKey: true, metaKey: true, shiftKey: true }],
    ['Ctrl-g', { key: 'g', code: 'KeyG', ctrlKey: true }],
  ])('still runs the command of a plugin that binds %s', async (binding, init) => {
    const note = await noteWith(binding)
    await note.press(init, '')
    expect(note.now()).toEqual({ text: 'to ', commands: ['grab'] })
  })
})
