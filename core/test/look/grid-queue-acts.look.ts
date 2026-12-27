import { afterEach, describe, expect, it } from 'vitest'
import { benchSuite, hasPlugins } from './bench-page.ts'
import { gridBench } from './grid-bench.ts'

// What a person does with the queue on the bench: by keys, by the pointer and beside what else stands over the page. What its
// frames hear meanwhile is in grid-queue.look.ts, but for a drag out of it

const { page, open, settled, focus, still } = gridBench()

const FILES = 'file-explorer/files'
const LINKS = 'links/links'
const FOOTNOTES = 'footnotes/footnotes'

type Point = { x: number, y: number }
type Scope = { heard: string[] }

const press = async (...keys: string[]) => {
  for (const key of keys) {
    await page().keyboard.press(key)
    await settled()
  }
}
const middleOf = async (selector: string): Promise<Point> => {
  const { x, y, width, height } = (await page().locator(selector).boundingBox())!
  return { x: Math.round(x + width / 2), y: Math.round(y + height / 2) }
}
// The cards and the veil drawn the same twice over a time longer than any two frames
const settledQueue = async () => {
  const drawing = () => page().evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-grid-queued], .grid-veil')].map(each => each.getAttribute('style')).join())
  for (let last = '', now = ' '; now !== last;) {
    last = now
    await page().waitForTimeout(80) // The cards move by themselves, and only standing where they stood says they are done
    now = await drawing()
  }
  await still()
}
const away = async (...views: string[]) => {
  for (const view of views) {
    // The control of the window the pointer is over, by its key as the pointer would show it
    await page().locator(`[data-grid-window="${view}"] .grid-away`).focus()
    await press('Enter')
    await settledQueue()
  }
}
const marks = () => page().evaluate(() => Object.keys(document.documentElement.dataset).filter(each => each.startsWith('grid')).sort())
const queue = async () => {
  await page().locator('[data-grid-queue]').click()
  await settledQueue()
  expect(await marks()).toEqual(['gridQueueing'])
}
const frames = () => page().frames().slice(1)
const heard = async () => (await Promise.all(frames().map(frame => frame.evaluate(() => (window as unknown as Scope).heard.splice(0))))).flat().filter(each => each !== 'blur')

// One that failed with a button down leaves none to the next
afterEach(async () => {
  if (hasPlugins) await page().mouse.up()
})

describe.skipIf(!hasPlugins)(benchSuite('the queue on the bench, beside what else stands over the page'), () => {
  it('takes the focus the page would give the note as Real text closes over it, on the card it was on', async () => {
    await open('grid-split')
    await away(LINKS, FOOTNOTES)
    await queue()
    await page().locator(`[data-grid-queued="${FOOTNOTES}"]`).focus()
    await press('ControlOrMeta+/')
    expect(await page().evaluate(() => document.activeElement?.closest('#page-layers') !== null)).toBe(true)
    await press('ControlOrMeta+/')
    expect([await marks(), await focus()]).toEqual([['gridQueueing'], `card ${FOOTNOTES}`])
  })

  it('has every button of the bar but Arrange inert, one drawn while it is open too, and none once it is shut', async () => {
    await open('grid-split')
    await away(LINKS)
    const inert = () => page().locator('#bar button').evaluateAll(all => all.filter(each => each.closest('.window-controls, .grid-saying') === null).map(each => `${each.id} ${each.closest('[inert]') !== null}`))
    const said = (inert: boolean) => ['raw-open', 'views', 'security', 'late', 'arrange'].map(id => `${id} ${id !== 'arrange' && inert}`)
    await queue()
    await page().evaluate(() => {
      document.getElementById('security')!.after(Object.assign(document.createElement('button'), { id: 'late', textContent: 'Late' }))
    })
    await expect.poll(inert).toEqual(said(true))
    await press('Escape')
    await settledQueue()
    expect(await inert()).toEqual(said(false))
  })

  it('lets no frame hear the release of a press on its control at rest', async () => {
    await open('grid-frames')
    await away(FILES)
    const at = await middleOf('[data-grid-queue]')
    const over = await middleOf('iframe[data-hetu-owner="links"]')
    await page().mouse.move(at.x, at.y)
    await heard()
    await page().mouse.down()
    await page().mouse.move(over.x, over.y, { steps: 4 })
    await settled()
    expect([await heard(), await marks()]).toEqual([[], ['gridPress']])
    await page().mouse.up()
    await settled()
    await page().waitForTimeout(60) // A frame of another site hears in a process of its own, and nothing says that it heard nothing
    // At rest over it the pointer hovers it again
    expect([(await heard()).filter(each => !/^(pointer|mouse)(over|enter|move|out)$/.test(each)), await marks()]).toEqual([[], []])
  })
})
