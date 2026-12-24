import { contextBridge, ipcRenderer } from 'electron'

// The bridge on a window's page, exposed by the function below
export type WindowBridge = {
  send(message: unknown): void
  listen(listener: (message: unknown) => void): void
}

// A window's only way to the core: a message sent on the window's channel, and what comes back on it. Nothing else
// crosses the bridge. Only the top frame gets a preload, so a frame in the window has no bridge
export function exposeWindowBridge(): void {
  contextBridge.exposeInMainWorld('hetu', {
    send: (message: unknown) => ipcRenderer.send('hetu:window', message),
    listen: (listener: (message: unknown) => void) => {
      ipcRenderer.on('hetu:window', (_event, message: unknown) => listener(message))
    },
  } satisfies WindowBridge)
}
