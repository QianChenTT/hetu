// The number of the trusted page's last drawing, which a Confirm names, as main heard it
import type { ElectronApplication } from 'playwright'
import { until } from './helpers.ts'

// Before the trusted window opens, so its first word is heard
export const hearDraws = (app: ElectronApplication) => app.evaluate(({ app }) => {
  app.on('browser-window-created', (_event, window) => {
    window.webContents.ipc.on('hetu:window', (_event, message: { action?: string, args?: { draw?: number } }) => {
      if (message.action === 'app.drawn') (globalThis as unknown as { hetuDraw?: number }).hetuDraw = message.args?.draw
    })
  })
})

// Waits for the page's first word, which can reach main after a test sees what the page drew
export async function drawNow(app: ElectronApplication): Promise<number> {
  let draw: number | undefined
  await until(async () => (draw = await app.evaluate(() => (globalThis as unknown as { hetuDraw?: number }).hetuDraw)) !== undefined, 'the page\'s word on its drawing')
  return draw!
}
