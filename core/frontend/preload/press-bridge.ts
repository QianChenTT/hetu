import { contextBridge, ipcRenderer } from 'electron'

// The press bridge on the editor's page, exposed by the function below
export type PressBridge = {
  ask(ask: number): void
}

// The editor page's ask for the number of the last press main pushed. On a bridge and not by window.postMessage as the
// page's other words to main, so a frame that floods the page with messages can't hold the ask back behind them
export function exposePressBridge(): void {
  contextBridge.exposeInMainWorld('hetuPresses', {
    ask: (ask: number) => ipcRenderer.send('hetu:presses-asked', ask),
  } satisfies PressBridge)
}
