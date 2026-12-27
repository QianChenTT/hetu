import { ipcRenderer } from 'electron'
import { exposePressBridge } from '../preload/press-bridge.ts'
import { exposeWindowBridge } from '../preload/window-bridge.ts'
import { onOwnMessage } from '../lib/own-messages.ts'

// The shell's way to the core, the bridge every window has
exposeWindowBridge()
// The page's ask of main which press it pushed last, answered on hetu:presses-pushed
exposePressBridge()

// A plugin worker's port to the drawer and its end, from main only, named with the plugin and its incarnation. A port
// can't cross the context bridge, so it reaches the page by window.postMessage, as in the worker host page
ipcRenderer.on('hetu:drawer', (event, named: { plugin?: unknown, incarnation?: unknown }) => {
  window.postMessage({ hetu: 'drawer', plugin: named.plugin, incarnation: named.incarnation }, location.origin, event.ports)
})
// A core key main took from the window's input before it reached any frame
ipcRenderer.on('hetu:key', (_event, key: unknown) => {
  window.postMessage({ hetu: 'key', key }, location.origin)
})
// Undo, Redo or Select All picked from macOS's Edit menu with focus in the page's own document, only which of them
ipcRenderer.on('hetu:edit', (_event, edit: unknown) => {
  window.postMessage({ hetu: 'edit', edit }, location.origin)
})
// A key a plugin's views bound that main took while focus was in one of that plugin's frames, with the frame's URL
ipcRenderer.on('hetu:view-key', (_event, pressed: { url?: unknown, key?: unknown }) => {
  window.postMessage({ hetu: 'view-key', url: pressed.url, key: pressed.key }, location.origin)
})
// A view's shortcut main took out of a plugin's frame, never saying which frame, with how many it took so far
ipcRenderer.on('hetu:shortcut', (_event, pressed: { key?: unknown, moves?: unknown }) => {
  window.postMessage({ hetu: 'shortcut', key: pressed.key, moves: pressed.moves }, location.origin)
})
// Main moving focus into the frame served from that URL
ipcRenderer.on('hetu:focus-frame', (_event, asked: { url?: unknown }) => {
  window.postMessage({ hetu: 'focus-frame', url: asked.url }, location.origin)
})
// Each press and release in the window, a frame's included, at its point on the page, as main saw it
ipcRenderer.on('hetu:press', (_event, press: unknown) => {
  window.postMessage({ hetu: 'press', press }, location.origin)
})
// Main's answer to the page's ask, with the number of the last press it pushed. It takes the way of the presses, both
// hops of it, so the page heard every press pushed before it
ipcRenderer.on('hetu:presses-pushed', (_event, pushed: unknown) => {
  window.postMessage({ hetu: 'presses-pushed', pushed }, location.origin)
})
// Main's word that it dropped a key headed for a frame the page didn't let focus into, so the page takes focus back
ipcRenderer.on('hetu:key-dropped', () => {
  window.postMessage({ hetu: 'key-dropped' }, location.origin)
})
// A key main let go on to a frame, never which
ipcRenderer.on('hetu:frame-key', () => {
  window.postMessage({ hetu: 'frame-key' }, location.origin)
})
// The page's word to main of the frame it let focus into, null for none, with the last press and shortcut it heard, so main drops
// keys headed for any other frame, of where its frames sit, so main tests each press itself, and of whether the note in
// front is unsaved, and of an Undo, Redo or Select All picked with focus in no note. Only the page's own message, never a
// frame's
onOwnMessage<{ hetu?: unknown, edit?: unknown, url?: unknown, seen?: unknown, moves?: unknown, places?: unknown, edited?: unknown }>(data => {
  if (data?.hetu === 'focus-let-in') ipcRenderer.send('hetu:focus-let-in', { url: typeof data.url === 'string' ? data.url : null, seen: data.seen, moves: data.moves })
  else if (data?.hetu === 'frames-at') ipcRenderer.send('hetu:frames-at', data.places)
  else if (data?.hetu === 'edited') ipcRenderer.send('hetu:edited', { edited: data.edited === true })
  else if (data?.hetu === 'own-edit') ipcRenderer.send('hetu:own-edit', data.edit)
})
ipcRenderer.on('hetu:drawer-end', (_event, named: { plugin?: unknown, incarnation?: unknown }) => {
  window.postMessage({ hetu: 'drawer-end', plugin: named.plugin, incarnation: named.incarnation }, location.origin)
})
