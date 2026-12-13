import { contextBridge, ipcRenderer } from 'electron'

// The trusted page's only way to the core: a message sent on the window's channel, and what comes back on it. Nothing
// else crosses the bridge and nothing else is listened for, since main sends this window none of the editor's channels
// and hears none of its words. Only the top frame gets a preload, so a frame in the window has no bridge
contextBridge.exposeInMainWorld('hetu', {
  send: (message: unknown) => ipcRenderer.send('hetu:window', message),
  listen: (listener: (message: unknown) => void) => {
    ipcRenderer.on('hetu:window', (_event, message: unknown) => listener(message))
  },
})
