import type { Caller } from '../../api/envelope.ts'
import { frozen } from '../../api/plain.ts'

// A window as its own buttons move it, Electron's BrowserWindow
export type ButtonedWindow = {
  isDestroyed(): boolean
  isMaximized(): boolean
  minimize(): void
  maximize(): void
  unmaximize(): void
  close(): void
  on(event: 'maximize' | 'unmaximize', listener: () => void): unknown
}

// The actions a window's own Minimize, Maximize and Close send (D-904)
export const windowButtons = frozen(['app.minimize', 'app.maximize', 'app.close'] as const)
export type WindowButton = typeof windowButtons[number]
export const isWindowButton = (action: string): action is WindowButton => (windowButtons as readonly string[]).includes(action)

// The window a press came from, the caller's own and no other (D-904). A caller that is no window, or a role with no
// case here, is refused, so a role added later never reaches the editor by default
export function callerWindow<W>(caller: Caller, windows: { readonly editor: W | null, readonly trusted: W | null }): W | null {
  if (caller.kind !== 'window') throw { code: 'unavailable' }
  const role = caller.role
  switch (role) {
    case 'editor': return windows.editor
    case 'trusted': return windows.trusted
    default: {
      // Fails to compile once a role is added with no case
      const unknown: never = role
      void unknown
      throw { code: 'unavailable' }
    }
  }
}

// A press of one of the window's own buttons, on the window that sent it and no other. Maximize restores a window that
// is maximized. Close goes through the window's own close, so what its close event does runs as for the system's button:
// the editor's quit with its drafts kept, the trusted window staying open while the startup flow needs it. During a quit
// a press does nothing, since maximizing a hidden window shows it again
export function pressButton(action: WindowButton, window: ButtonedWindow | null, quitting: boolean): null {
  if (window === null || window.isDestroyed()) throw { code: 'unavailable' }
  if (quitting) return null
  if (action === 'app.minimize') window.minimize()
  else if (action === 'app.close') window.close()
  else if (window.isMaximized()) window.unmaximize()
  else window.maximize()
  return null
}

// Tells whether the window is maximized each time that changes, by its own button, Win+Up, a snap or a double click on
// its bar, and once for each page it loads
export function tellMaximized(window: ButtonedWindow, contents: { on(event: 'did-navigate', listener: () => void): unknown }, tell: (maximized: boolean) => void): void {
  window.on('maximize', () => tell(true))
  window.on('unmaximize', () => tell(false))
  contents.on('did-navigate', () => tell(window.isMaximized()))
}
