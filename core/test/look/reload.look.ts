import type { Page } from 'playwright'
import { afterAll, describe, expect, it } from 'vitest'
import { benchPage, closeBenchPages } from './bench-page.ts'
import { clippedText, failOnReload, RULES_RUN, still, tabSwitch } from './look.ts'
import { LOOK } from './page.ts'

afterAll(closeBenchPages)

// A page of its own at LOOK, served again on a reload
async function blankPage(html: () => string): Promise<Page> {
  const page = await benchPage({ width: 800, height: 600 })
  await page.route(`${LOOK}**`, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: html() }))
  return page
}

// A page that reloads while a rule reads it. The rule's readings from before are gone with the page, so the rule fails
// naming the reload (never a TypeError from a record that is no longer there, never a pass on readings taken across it)
// What a call threw, as an error to read
const thrownBy = async (call: Promise<unknown>): Promise<Error> => {
  try {
    await call
  } catch (error) {
    return error as Error
  }
  throw new Error('the call did not throw')
}
const NAMED = /the page reloaded while the rule was reading it/

// Two tabs, the second of which reloads the page when picked: the reload a rule meets when the bench's live reload fires
// during it. The reload comes with the press, as the bench's does with a rebuild
const html = () => `<div role="tablist"><button role="tab" id="a" aria-selected="true">a</button><button role="tab" id="b" aria-selected="false">b</button></div>
<p>a row under the tabs</p>
<script>document.getElementById('b').addEventListener('click', () => setTimeout(() => location.reload(), 20))</script>`

describe('a rule that meets a reload of the page', () => {
  it('fails the tab rule naming the reload', async () => {
    const page: Page = await blankPage(html)
    await page.goto(LOOK)
    await expect(tabSwitch(page, '#none')).rejects.toThrow(NAMED)
  })

  it('fails the still rule naming the reload', async () => {
    const page: Page = await blankPage(html)
    await page.goto(LOOK)
    // Inside the 1.5 s the still rule watches
    await page.evaluate(() => setTimeout(() => location.reload(), 500))
    await expect(still(page)).rejects.toThrow(NAMED)
  })

  it('fails any rule that read across a reload, whatever it found or threw', async () => {
    const page: Page = await blankPage(html)
    await page.goto(LOOK)
    // A rule that reads, the page reloads, and the rule ends with a clean reading: the pass is the one that must not stand
    const rule = async () => {
      // The reload is asked for from a timer and the load is waited for as an event, so the call that asks does not meet its own page going
      const loaded = page.waitForEvent('load')
      await page.evaluate(() => { setTimeout(() => location.reload(), 0) })
      await loaded
      return clippedText(page)
    }
    await expect(failOnReload(page, rule)).rejects.toThrow(NAMED)
  })

  it('keeps what the rule threw and what it had found when the page reloaded', async () => {
    const page: Page = await blankPage(html)
    await page.goto(LOOK)
    const thrown = await thrownBy(failOnReload(page, async () => {
      const loaded = page.waitForEvent('load')
      await page.evaluate(() => { setTimeout(() => location.reload(), 0) })
      await loaded
      throw new Error('the rule threw after the reload')
    }))
    expect(thrown.message).toMatch(NAMED)
    expect((thrown.cause as Error).message).toBe('the rule threw after the reload')

    const found = await blankPage(html)
    await found.goto(LOOK)
    const returned = await thrownBy(failOnReload(found, async () => {
      const loaded = found.waitForEvent('load')
      await found.evaluate(() => { setTimeout(() => location.reload(), 0) })
      await loaded
      return { failures: ['p "a row" is clipped'], examined: 1 }
    }))
    expect(returned.message).toMatch(NAMED)
    expect(returned.message).toContain('p "a row" is clipped')
  })

  it('names the reload when it comes while the mark is being set', async () => {
    const page: Page = await blankPage(html)
    await page.goto(LOOK)
    const evaluate = page.evaluate.bind(page) as (...args: unknown[]) => Promise<unknown>
    let first = true
    Object.assign(page, {
      evaluate: async (...args: unknown[]) => {
        if (first) {
          first = false
          await page.reload()
          throw new Error('Execution context was destroyed')
        }
        return evaluate(...args)
      },
    })
    const thrown = await thrownBy(failOnReload(page, () => clippedText(page)))
    expect(thrown.message).toMatch(NAMED)
    expect((thrown.cause as Error).message).toContain('Execution context was destroyed')
  })

  it('says the page could not be asked, with the error of the asking and what the rule found, when the probe fails', async () => {
    const page: Page = await blankPage(html)
    await page.goto(LOOK)
    const evaluate = page.evaluate.bind(page) as (...args: unknown[]) => Promise<unknown>
    let gone = false
    Object.assign(page, { evaluate: (...args: unknown[]) => gone ? Promise.reject(new Error('Target crashed')) : evaluate(...args) })
    const thrown = await thrownBy(failOnReload(page, async () => {
      gone = true
      return { failures: ['p "a row" is clipped'], examined: 1 }
    }))
    expect(thrown.message).toMatch(/could not be asked/)
    expect(thrown.message).toContain('p "a row" is clipped')
    expect((thrown.cause as Error).message).toBe('Target crashed')
  })

  // lookWindow runs RULES_RUN, so a rule there that is not wrapped passes on readings from two pages. The page is reloaded once,
  // as soon as the mark is on it, which is before the rule's first reading and so leaves the rule an ordinary clean page to read
  it.for(RULES_RUN.map(([name]) => name))('is failed by the reload for the rule "%s" as lookWindow runs it', async (name) => {
    const run = RULES_RUN.find(([each]) => each === name)![1]
    const page: Page = await blankPage(html)
    await page.goto(LOOK)
    const evaluate = page.evaluate.bind(page) as (...args: unknown[]) => Promise<unknown>
    let reloads = 0
    Object.assign(page, {
      evaluate: async (...args: unknown[]) => {
        if (reloads === 0 && await evaluate(() => (window as unknown as { lookRule?: boolean }).lookRule === true)) {
          reloads++
          await page.reload()
        }
        return evaluate(...args)
      },
    })
    await expect(run(page, '#none')).rejects.toThrow(NAMED)
    expect(reloads).toBe(1)
  })

  it('leaves a rule on a page that did not reload as it was', async () => {
    const page: Page = await blankPage(html)
    await page.goto(LOOK)
    expect((await failOnReload(page, () => clippedText(page))).failures).toEqual([])
  })
})
