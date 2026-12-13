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

// A press of one of the window's own buttons, on the window that sent it and no other. Maximize restores a window that
// is maximized. Close goes through the window's own close, so what its close event does runs as for the system's button:
// the editor's quit with its drafts kept, the trusted window staying open while the startup flow needs it
export function pressButton(action: WindowButton, window: ButtonedWindow | null): null {
  if (window === null || window.isDestroyed()) throw { code: 'unavailable' }
  if (action === 'app.minimize') window.minimize()
  else if (action === 'app.close') window.close()
  else if (window.isMaximized()) window.unmaximize()
  else window.maximize()
  return null
}

// Tells whether the window is maximized each time that changes, by its own button, Win+Up, a snap or a double click on
// its bar, and once for each page it loads
export function tellShape(window: ButtonedWindow, contents: { on(event: 'did-navigate', listener: () => void): unknown }, tell: (maximized: boolean) => void): void {
  window.on('maximize', () => tell(true))
  window.on('unmaximize', () => tell(false))
  contents.on('did-navigate', () => tell(window.isMaximized()))
}
