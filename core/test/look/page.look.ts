import { afterAll, describe, expect, it } from 'vitest'
import { cleanup } from '../e2e/helpers.ts'
import { quietWindow } from './page.ts'

afterAll(cleanup)

// The look suites' blank window, as hetu's own windows open in a quiet run: on a page it draws frames at full rate and it
// is never seen on a screen
describe('the look suites\' quiet window', () => {
  it('draws more than 30 frames a second on a page', async ({ annotate }) => {
    const { page } = await quietWindow({ width: 800, height: 600 })
    await page.evaluate(() => { document.body.innerHTML = '<ul>' + '<li>a row of a list</li>'.repeat(500) + '</ul>' })
    // Counted inside the page over one second of its own clock, so the check sets no wait of its own
    const frames = await page.evaluate(() => new Promise<number>(resolve => {
      let count = 0
      const start = performance.now()
      const step = (now: number) => {
        if (now - start >= 1000) return resolve(count)
        count++
        requestAnimationFrame(step)
      }
      requestAnimationFrame(step)
    }))
    // An annotation is in the run's own report, where console output is not
    await annotate(`quiet window frames in one second: ${frames}`)
    expect(frames).toBeGreaterThan(30)
  })

  it('opens off every screen where the system allows it, see-through and unable to take focus, at the size asked for', async () => {
    const { app, page } = await quietWindow({ width: 1280, height: 800, useContentSize: true })
    const window = await app.evaluate(({ BrowserWindow }) => {
      const found = BrowserWindow.getAllWindows()[0]!
      return { position: found.getPosition(), opacity: found.getOpacity(), focusable: found.isFocusable(), visible: found.isVisible(), content: found.getContentSize() }
    })
    // macOS keeps a window on a display, so there being see-through is what hides it
    if (process.platform !== 'darwin') expect(window.position).toEqual([-32000, -32000])
    expect(window.opacity).toBe(0)
    expect(window.visible).toBe(true)
    expect(window.content).toEqual([1280, 800])
    if (process.platform !== 'linux') expect(window.focusable).toBe(false)
    expect(await page.evaluate(() => [innerWidth, innerHeight])).toEqual([1280, 800])
  })
})
