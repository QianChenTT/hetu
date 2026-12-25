import type { Page } from 'playwright'
import { afterAll, describe, expect, it } from 'vitest'
import { benchPage, closeBenchPages } from './bench-page.ts'
import { atRest, still } from './look.ts'

afterAll(closeBenchPages)

// How long after its load the late page moves. The wait takes the page's first 500 ms (REST_SPAN) to read it at rest and the
// still rule then reads for 1.5 s, so a move at 1.3 s lands about 750 ms after the wait ends and about 750 ms before the still
// rule's second reading: far enough from both for a slow machine not to move it across either
const LATE = 1300

// A page with one box that moves `after` ms after its load, once or (`forever`) on every frame, the way the look run meets a
// page: opened, then waited for (atRest), then read by the rules
async function loaded(after: number, forever = false): Promise<Page> {
  const page = await benchPage({ width: 800, height: 600 })
  await page.setContent(`<p id="box" style="margin-left: 0">a box that moves</p><p>a row under it</p><script>
    const box = document.getElementById('box')
    setTimeout(() => {
      if (!${forever}) return void (box.style.marginLeft = '40px')
      let at = 0
      const step = () => {
        box.style.marginLeft = (at += 3) % 90 + 'px'
        requestAnimationFrame(step)
      }
      step()
    }, ${after})
  </script>`)
  return page
}

describe('the look suites\' wait for a page to rest', () => {
  // The wait is for the page to rest, not for a length of time: a move that lands inside the span is waited out, and one that
  // lands after it is left for the still rule, whose own 1.5 s covers it
  it('waits out a move 200 ms after the load, so nothing is left to move', async () => {
    const page = await loaded(200)
    expect(await atRest(page)).toBe(true)
    expect((await still(page)).failures).toEqual([])
  })

  it('leaves a move after the first rest span to the still rule, which fails it', async () => {
    const page = await loaded(LATE)
    expect(await atRest(page)).toBe(true)
    const { failures } = await still(page)
    expect(failures.some(failure => failure.includes('moved from') && failure.includes('with no input'))).toBe(true)
  })

  it('gives up at its bound on a page that never rests, and says so', async () => {
    const page = await loaded(0, true)
    expect(await atRest(page, { bound: 1500 })).toBe(false)
  })
})
