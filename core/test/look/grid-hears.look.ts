import { afterEach, describe, expect, it } from 'vitest'
import { benchSuite, hasPlugins } from './bench-page.ts'
import { gridBench } from './grid-bench.ts'

// What a plugin's frame hears of a press on what the grid draws: nothing, its release too, whatever ends what the press was for.
// By a real mouse over real frames of another site

const { page, open, settled, dragging, closeView, released, touch, calm } = gridBench()

const FILES = 'file-explorer/files'
const LINKS = 'links/links'
const FOOTNOTES = 'footnotes/footnotes'

type Point = { x: number, y: number }
type Scope = { heard: string[], told: number }

const frames = () => page().frames().slice(1)
const heard = async () => (await Promise.all(frames().map(frame => frame.evaluate(() => (window as unknown as Scope).heard.splice(0))))).flat().filter(each => each !== 'blur')
// A pointer at rest over a frame hovers it once no button is down
const pressHeard = async () => (await heard()).filter(each => !/^(pointer|mouse)(over|enter|move|out)$/.test(each))
const marks = () => page().evaluate(() => Object.keys(document.documentElement.dataset).filter(each => each.startsWith('grid')).sort())
const over = async (view: string, x = 0.5, y = 0.6): Promise<Point> => {
  const box = (await page().locator(`[data-grid-window="${view}"]`).boundingBox())!
  return { x: Math.round(box.x + box.width * x), y: Math.round(box.y + box.height * y) }
}
const headOf = async (view: string): Promise<Point> => {
  const { x, y } = (await page().locator(`[data-grid-window="${view}"] .grid-head`).boundingBox())!
  return { x: Math.round(x + 24), y: Math.round(y + 12) }
}
const down = async ({ x, y }: Point) => {
  await page().mouse.move(x, y)
  await settled()
  await heard()
  await page().mouse.down()
  await settled()
}
// The button still down over a frame and let go there: no frame hears a move, then none the release
const letGoOver = async (view: string) => {
  const { x, y } = await over(view)
  await page().mouse.move(x, y, { steps: 5 })
  await settled()
  expect([await heard(), await marks()]).toEqual([[], expect.arrayContaining(['gridPress'])])
  await page().mouse.up()
  await settled()
  await page().waitForTimeout(60) // A frame of another site hears in a process of its own, and nothing says that it heard nothing
  expect(await pressHeard()).toEqual([])
  await calm()
  expect(await marks()).toEqual([])
}
// Main's boxes of the frames, as last told
const listen = () => page().evaluate(() => {
  window.addEventListener('message', ({ data, origin }) => {
    if (origin !== location.origin) return
    const { hetu, places } = (data ?? {}) as { hetu?: string, places: { boxes: { url?: string | null }[] } }
    if (hetu === 'frames-at') (window as unknown as Scope).told = places.boxes.filter(box => typeof box.url === 'string').length
  })
})
const told = () => page().evaluate(() => (window as unknown as Scope).told)

// One that failed with a button or a finger down leaves neither to the next, and there is mostly none to lift
afterEach(async () => {
  if (!hasPlugins) return
  await page().mouse.up()
  await page().mouse.up({ button: 'middle' })
  await touch('touchCancel').catch(() => {})
})

describe.skipIf(!hasPlugins)(benchSuite('the grid on the bench, what a frame hears of a press'), () => {
  it('has each mark on the page’s root take the pointer from every frame as drawn, and no other rule to do it', async () => {
    await open('grid-frames')
    const read = await page().evaluate(() => {
      const root = document.documentElement
      const all = [...document.querySelectorAll('iframe')]
      const taken = () => all.map(frame => {
        const { left, top, width, height } = frame.getBoundingClientRect()
        return getComputedStyle(frame).pointerEvents !== 'none' || document.elementFromPoint(left + width / 2, top + height / 2) === frame
      })
      const marks: [string, string][] = [['gridDrag', 'row'], ['gridDrag', 'column'], ['gridDrag', 'window'], ['gridPress', ''], ['gridMapped', ''], ['gridQueueing', ''], ['gridListing', '']]
      const open = marks.filter(([mark, value]) => {
        root.dataset[mark] = value
        const heard = taken().some(each => each)
        delete root.dataset[mark]
        return heard
      }).map(each => each.join(' '))
      // Each mark a rule that takes the pointer from what is lifted over the page is written with
      const rules = [...document.styleSheets].flatMap(sheet => [...sheet.cssRules]).filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule && rule.style.pointerEvents === 'none' && /^html\b/.test(rule.selectorText))
      const written = new Set(rules.flatMap(rule => [...rule.selectorText.matchAll(/data-grid-[a-z]+/g)].map(([mark]) => mark)))
      return { frames: all.length, rest: taken(), open, written: [...written].sort() }
    })
    expect(read).toEqual({ frames: 2, rest: [true, true], open: [], written: ['data-grid-drag', 'data-grid-listing', 'data-grid-mapped', 'data-grid-press', 'data-grid-queueing'] })
  })

  describe('by the list behind +n', () => {
    const list = () => page().locator('.grid-list').count()
    const listed = async () => {
      await open('grid-tabs-frames')
      expect(frames()).toHaveLength(1)
      await page().locator('.grid-more').click()
      await calm()
      expect([await list(), await marks()]).toEqual([1, ['gridListing']])
    }

    it('hears nothing of a press on it that closes the list, its release over it too, and has its box back after', async () => {
      await listed()
      await listen()
      await down(await over(LINKS))
      expect([await list(), await heard(), await marks()]).toEqual([0, [], ['gridPress']])
      await letGoOver(LINKS)
      expect(await page().evaluate(() => document.activeElement?.localName)).not.toBe('iframe')
      expect(await told()).toBe(1)
      // The next press is its own again
      const at = await over(LINKS)
      await page().mouse.click(at.x, at.y)
      await expect.poll(heard).toEqual(expect.arrayContaining(['pointerdown', 'pointerup', 'click']))
    })

    it('hears nothing of one by another button, nor of the main one pressed after it', async () => {
      await listed()
      const { x, y } = await over(LINKS)
      await page().mouse.move(x, y)
      await page().mouse.down({ button: 'middle' })
      await page().mouse.down()
      await page().mouse.up()
      await settled()
      expect([await list(), await heard(), await marks()]).toEqual([0, [], ['gridPress']])
      await page().mouse.up({ button: 'middle' })
      await settled()
      expect(await pressHeard()).toEqual([])
      await calm()
      expect(await marks()).toEqual([])
    })

    it('hears nothing of a press on its list that Escape closes before the button is up', async () => {
      await listed()
      const { x, y } = (await page().locator('.grid-list > button').nth(1).boundingBox())!
      await down({ x: x + 8, y: y + 8 })
      // Nor is it a drag of the window the list is of
      await page().mouse.move(x + 30, y + 30, { steps: 3 })
      await settled()
      expect([await dragging(), await list()]).toEqual([null, 1])
      await page().keyboard.press('Escape')
      await settled()
      expect(await list()).toBe(0)
      await letGoOver(LINKS)
    })

    it('hears nothing of a finger’s tap that closes it', async () => {
      await listed()
      await heard()
      await touch('touchStart', await over(LINKS))
      await settled()
      expect([await list(), await marks()]).toEqual([0, ['gridPress']])
      await touch('touchEnd')
      await page().waitForTimeout(400) // The browser makes a click of a tap a while after it
      await calm()
      expect([await heard(), await marks(), await page().evaluate(() => document.activeElement?.localName)]).toEqual([[], [], expect.not.stringMatching('iframe')])
    })
  })

  // What ends a press on a head before it is a drag, or the drag it became, with the button still down
  const ways: Record<string, () => Promise<unknown>> = {
    'its plugin closes the view': () => closeView(LINKS),
    'the app loses focus': () => page().evaluate(() => {
      const { hasFocus } = document
      document.hasFocus = () => false
      window.dispatchEvent(new Event('blur'))
      document.hasFocus = hasFocus
    }),
    'the page goes out of sight': () => page().evaluate(() => document.dispatchEvent(new Event('visibilitychange'))),
    'the pointer is lost': async () => {
      // Holding a pointer begins with the next the page hears of it
      const from = await headOf(LINKS)
      await page().mouse.move(from.x + 2, from.y)
      await settled()
      await page().evaluate(() => {
        for (const each of document.querySelectorAll('*')) if (each.hasPointerCapture(1)) each.releasePointerCapture(1)
      })
      const { x, y } = await headOf(FILES)
      await page().mouse.move(x, y)
    },
    'a pointercancel comes': () => page().evaluate(() => window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, pointerType: 'mouse' }))),
    'Escape is pressed': () => page().keyboard.press('Escape'),
    'the undo key is pressed': () => page().keyboard.press('ControlOrMeta+z'),
  }
  it.each(Object.keys(ways).flatMap(way => [[way, 'a press not yet a drag'], [way, 'a drag']] as const))('hears no move and no release after %s in %s', async (way, what) => {
    await open('grid-frames')
    await listen()
    await down(await headOf(LINKS))
    if (what === 'a drag') {
      const { x, y } = await over(FILES)
      await page().mouse.move(x, y, { steps: 4 })
      await settled()
      expect(await dragging()).toBe('window')
    }
    await ways[way]!()
    await settled()
    // A key ends a drag alone
    if (what === 'a drag' || !way.endsWith('pressed')) await expect.poll(dragging).toBeNull()
    await letGoOver(FOOTNOTES)
    // One let go as a tab hides the frame behind it
    expect(await told()).toBe(await page().locator('iframe:visible').count())
  })

  it('hears nothing of a press on a divider that its plugin ends', async () => {
    await open('grid-frames')
    const { x, y, height } = (await page().locator('[data-grid-divider=":0"]').boundingBox())!
    await down({ x: x + 4, y: y + height / 2 })
    await closeView(LINKS)
    await expect.poll(dragging).toBeNull()
    await letGoOver(FOOTNOTES)
  })

  it('hears nothing of a press on the map that Escape closes before the button is up', async () => {
    await open('grid-frames')
    await page().locator('#arrange').click()
    await calm()
    const files = (await page().locator(`[data-grid-block="${FILES}"]`).boundingBox())!
    // The gap between two blocks, which drags nothing
    await down({ x: files.x + files.width + 4, y: files.y + files.height / 2 })
    await page().keyboard.press('Escape')
    await settled()
    expect(await page().locator('.grid-map').count()).toBe(0)
    await letGoOver(LINKS)
  })

  it('keeps a held mouse from every frame through a finger’s tap elsewhere', async () => {
    await open('grid-frames')
    await listen()
    await down(await headOf(LINKS))
    await touch('touchStart', await headOf(FILES))
    await touch('touchEnd')
    await settled()
    expect(await marks()).toEqual(['gridPress'])
    await letGoOver(FOOTNOTES)
    // One let go as a tab hides the frame behind it
    expect(await told()).toBe(await page().locator('iframe:visible').count())
  })

  it('keeps a mouse the browser takes for a drag of its own from every frame, as its button may be down', async () => {
    await open('grid-tabs-frames')
    await page().locator('.grid-more').click()
    await calm()
    // What the browser drags by itself, put on the page for this: hetu keeps its own parts from being dragged so
    await page().evaluate(() => {
      const scope = window as unknown as { cancelled: [string, boolean][] }
      scope.cancelled = []
      window.addEventListener('pointercancel', event => scope.cancelled.push([event.pointerType, event.isTrusted]), true)
      const dragged = Object.assign(document.createElement('div'), { id: 'dragged', draggable: true, textContent: 'dragged' })
      dragged.style.cssText = 'position:fixed;left:600px;top:400px;width:80px;height:40px;z-index:99'
      document.body.append(dragged)
    })
    await down({ x: 620, y: 420 })
    expect(await marks()).toEqual(['gridPress'])
    await page().mouse.move(680, 480, { steps: 5 })
    await expect.poll(() => page().evaluate(() => (window as unknown as { cancelled: [string, boolean][] }).cancelled)).toEqual([['mouse', true]])
    expect(await marks()).toEqual(['gridPress'])
  })

  it('gets the pointer back where the release never came, by the next move with no button down', async () => {
    await open('grid-frames')
    await listen()
    await down(await headOf(LINKS))
    expect(await marks()).toEqual(['gridPress'])
    await released(await over(FOOTNOTES))
    await settled()
    expect([await marks(), await told()]).toEqual([[], 2])
  })

  it('gets it back from a finger lifted unheard by the next touch, and at once from one the system took', async () => {
    // Before the page's own listeners, so none of them hears the lift
    await page().addInitScript(() => window.addEventListener('pointerup', event => {
      if ((window as unknown as { unheard?: boolean }).unheard === true) event.stopImmediatePropagation()
    }, true))
    const unheard = (on: boolean) => page().evaluate(on => { (window as unknown as { unheard: boolean }).unheard = on }, on)
    await open('grid-frames')
    await listen()
    const tap = async () => {
      await touch('touchStart', await headOf(LINKS))
      await touch('touchEnd')
      await settled()
    }
    await unheard(true)
    await tap()
    expect(await marks()).toEqual(['gridPress'])
    await unheard(false)
    await tap()
    expect([await marks(), await told()]).toEqual([[], 2])
    await touch('touchStart', await headOf(LINKS))
    await settled()
    expect(await marks()).toEqual(['gridPress'])
    await touch('touchCancel')
    await settled()
    expect([await marks(), await told()]).toEqual([[], 2])
  })
})

describe.skipIf(!hasPlugins)(benchSuite('the grid on the bench, what a frame hears of a press right after what stood over it went'), () => {
  // The part of a frame that lies under this element, or under none of its kind with `beside`
  const under = (plugin: string, selector: string, beside = false) => page().evaluate(({ plugin, selector, beside }) => {
    const frame = document.querySelector(`iframe[data-hetu-owner="${plugin}"]`)!.getBoundingClientRect()
    const over = [...document.querySelectorAll(selector)].map(each => each.getBoundingClientRect())
    for (let y = frame.bottom - 12; y > frame.top; y -= 12) {
      for (let x = frame.left + 12; x < frame.right; x += 12) {
        const covered = over.some(box => x > box.left + 6 && x < box.right - 6 && y > box.top + 6 && y < box.bottom - 6)
        if (covered !== beside) return { x: Math.round(x), y: Math.round(y) }
      }
    }
    throw new Error(`no part of ${plugin} there`)
  }, { plugin, selector, beside })
  const press = async (nth = 1) => {
    await page().mouse.down({ clickCount: nth })
    await page().mouse.up({ clickCount: nth })
  }
  // Pressed again so long after, at the same place, and what any frame heard till well after
  const again = async (ms: number) => {
    await page().waitForTimeout(ms) // The pause between the two presses is what is tried
    await press(2)
    await page().waitForTimeout(60) // A frame of another site hears in a process of its own, and nothing says that it heard nothing
    return [await pressHeard(), await page().evaluate(() => document.activeElement?.localName === 'iframe')]
  }
  const NOTHING = [[], false]
  // Its own again once the pause is over
  const live = async (at: Point) => {
    await calm()
    await page().mouse.move(at.x + 2, at.y)
    await heard()
    await press()
    await expect.poll(heard).toEqual(expect.arrayContaining(['pointerdown', 'pointerup', 'click']))
  }
  const waits = async () => {
    await open('grid-frames')
    await page().locator(`[data-grid-window="${LINKS}"] .grid-away`).focus()
    await page().keyboard.press('Enter')
    await calm()
  }
  const queue = async () => {
    await waits()
    await page().locator('[data-grid-queue]').click()
    await calm()
    await page().waitForFunction(() => document.querySelector<HTMLElement>('.grid-veil')?.style.opacity === '1')
  }
  const count = (selector: string) => page().locator(selector).count()

  it.each([40, 90, 150, 220])('hears nothing of a card’s double click, its second press %i ms after the first', async ms => {
    await queue()
    const at = await under('footnotes', '[data-grid-queued]')
    await page().mouse.move(at.x, at.y)
    await heard()
    await press()
    expect(await again(ms)).toEqual(NOTHING)
    // The window it brought back stays the one in use
    expect([await page().locator('[data-current]').getAttribute('data-grid-window'), await count('[data-grid-queueing]')]).toEqual([LINKS, 0])
    await live(at)
  })

  it.each([40, 220])('hears nothing of a double click beside the cards, %i ms between', async ms => {
    await queue()
    const at = await under('footnotes', '[data-grid-queued], .grid-card-label', true)
    await page().mouse.move(at.x, at.y)
    await heard()
    await press()
    expect(await count('[data-grid-queueing]')).toBe(0)
    expect(await again(ms)).toEqual(NOTHING)
    await live(at)
  })

  it.each(['the queue', 'the map'])('hears nothing of a press right after Escape shut %s', async what => {
    if (what === 'the queue') await queue()
    else {
      await open('grid-frames')
      await page().locator('#arrange').click()
      await calm()
    }
    const at = await over(FOOTNOTES)
    await page().mouse.move(at.x, at.y)
    await heard()
    await page().keyboard.press('Escape')
    expect(await marks()).toEqual(['gridPress'])
    expect(await again(90)).toEqual(NOTHING)
    await live(at)
  })

  it('hears nothing of the second press on it after one that shut the list behind +n', async () => {
    await open('grid-tabs-frames')
    await page().locator('.grid-more').click()
    await calm()
    const at = await over(LINKS)
    await page().mouse.move(at.x, at.y)
    await heard()
    await press()
    expect(await count('.grid-list')).toBe(0)
    expect(await again(150)).toEqual(NOTHING)
    await live(at)
  })

  it('hears nothing of a drop on the map pressed on right after', async () => {
    await open('grid-frames')
    await page().locator('#arrange').click()
    await calm()
    const from = (await page().locator(`[data-grid-block="${FILES}"]`).boundingBox())!
    const at = await over(LINKS, 0.5, 0.9)
    await page().mouse.move(from.x + 40, from.y + 40)
    await page().mouse.down()
    await page().mouse.move(at.x, at.y, { steps: 6 })
    await heard()
    await page().mouse.up()
    expect(await count('.grid-map')).toBe(0)
    expect(await again(90)).toEqual(NOTHING)
  })

  it.each([90, 250])('hears nothing of a folded strip’s double click, its second press %i ms after the one that opened it', async ms => {
    await open('grid-frames')
    await page().getByRole('separator', { name: 'Between Editor and Links' }).focus()
    await page().keyboard.press('Enter')
    await calm()
    const box = (await page().locator(`[data-grid-strip="${LINKS}"] .grid-cap`).boundingBox())!
    const at = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + Math.min(box.height / 2, 200)) }
    await page().mouse.move(at.x, at.y)
    await heard()
    await press()
    expect(await again(ms)).toEqual(NOTHING)
    await live(at)
  })

  it.each(['right', 'middle'] as const)('has the page hear nothing of one by the %s button, its menu or its click neither', async button => {
    await waits()
    const at = (await page().locator('[data-grid-window="editor"]').boundingBox())!
    await page().evaluate(() => {
      const scope = window as unknown as { pageHeard: string[] }
      scope.pageHeard = []
      for (const type of ['pointerdown', 'mousedown', 'mouseup', 'auxclick', 'contextmenu']) document.addEventListener(type, () => scope.pageHeard.push(type), true)
    })
    const pageHeard = () => page().evaluate(() => (window as unknown as { pageHeard: string[] }).pageHeard.splice(0))
    await page().mouse.move(at.x + at.width / 2, at.y + at.height / 2)
    await page().locator('[data-grid-queue]').focus()
    await page().keyboard.press('Enter')
    await calm()
    await page().keyboard.press('Escape')
    await page().mouse.click(at.x + at.width / 2, at.y + at.height / 2, { button })
    await settled()
    expect(await pageHeard()).toEqual([])
    await calm()
    await page().mouse.click(at.x + at.width / 2, at.y + at.height / 2, { button })
    await expect.poll(pageHeard).toEqual(expect.arrayContaining(['pointerdown', 'mousedown', 'mouseup', 'auxclick', ...(button === 'right' ? ['contextmenu'] : [])]))
  })

  it('makes no window the one in use by a press that main tells of meanwhile', async () => {
    await waits()
    const current = () => page().evaluate(() => document.querySelector<HTMLElement>('[data-current]')?.dataset.gridWindow ?? null)
    const at = await over(FOOTNOTES)
    const tells = async () => {
      await page().evaluate(({ x, y }) => window.postMessage({ hetu: 'press', press: { down: true, x, y } }, location.origin), at)
      await settled()
    }
    const before = await current()
    expect(before).not.toBe(FOOTNOTES)
    await page().locator('[data-grid-queue]').focus()
    await page().keyboard.press('Enter')
    await calm()
    await page().keyboard.press('Escape')
    await tells()
    expect([await marks(), await current()]).toEqual([['gridPress'], before])
    await calm()
    await tells()
    expect(await current()).toBe(FOOTNOTES)
  })

  it('leaves the queue, the map and the list open that a double click on their control opened', async () => {
    await waits()
    await page().locator('[data-grid-queue]').dblclick()
    expect(await count('[data-grid-queueing]')).toBe(1)
    await page().keyboard.press('Escape')
    await calm()
    await page().locator('#arrange').dblclick()
    expect(await count('.grid-map')).toBe(1)
    await open('grid-tabs-frames')
    await page().locator('.grid-more').dblclick()
    expect(await count('.grid-list')).toBe(1)
  })
})
