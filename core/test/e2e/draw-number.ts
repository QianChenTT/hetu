// The number of the trusted page's last drawing, which a Confirm names, as main heard it
import type { ElectronApplication } from 'playwright'

// Before the trusted window opens, so its first word is heard
export const hearDraws = (app: ElectronApplication) => app.evaluate(({ app }) => {
  app.on('browser-window-created', (_event, window) => {
    window.webContents.ipc.on('hetu:window', (_event, message: { action?: string, args?: { draw?: number } }) => {
      if (message.action === 'app.drawn') (globalThis as unknown as { hetuDraw?: number }).hetuDraw = message.args?.draw
    })
  })
})

export const drawNow = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { hetuDraw: number }).hetuDraw)
