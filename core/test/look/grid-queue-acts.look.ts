import { afterEach, describe, expect, it } from 'vitest'
import { benchSuite, hasPlugins } from './bench-page.ts'
import { gridBench } from './grid-bench.ts'

// What a person does with the queue on the bench: by keys, by the pointer and beside what else stands over the page. What its
// frames hear meanwhile is in grid-queue.look.ts, but for a drag out of it

const { page, open, settled, windows, focus, noteText, said, dragging, writes, layout, still, calm } = gridBench()

const FILES = 'file-explorer/files'
const SEARCH = 'search/search'
const LINKS = 'links/links'
const FOOTNOTES = 'footnotes/footnotes'
const IMAGES = 'images/images'
const HISTORY = 'note-history/history'
const MARKS = 'hidden-marks/settings'
const UNLINKED = 'links/unlinked'
const EIGHT = [FILES, SEARCH, LINKS, FOOTNOTES, IMAGES, HISTORY, MARKS, UNLINKED]

type Point = { x: number, y: number }
type Scope = { heard: string[], boxes: number }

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
  await calm()
  await page().locator('[data-grid-queue]').click()
  await settledQueue()
  await calm()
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

  it('keeps it from the title too, where the page gives it with no note open', async () => {
    await open('grid-split')
    for (let notes = 1; notes >= 0; notes--) {
      await page().locator('.hetu-title').nth(notes).click({ position: { x: 10, y: 10 } })
      await page().locator('.hetu-title').nth(notes).locator('.tab-close').click()
      await expect.poll(() => page().locator('.hetu-title').count()).toBe(notes)
    }
    await away(LINKS)
    await queue()
    await press('ControlOrMeta+/')
    expect(await page().evaluate(() => document.activeElement?.closest('#page-layers') !== null)).toBe(true)
    await press('ControlOrMeta+/')
    expect([await marks(), await focus()]).toEqual([['gridQueueing'], `card ${LINKS}`])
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
    expect((await heard()).filter(each => !/^(pointer|mouse)(over|enter|move|out)$/.test(each))).toEqual([])
    await calm()
    expect(await marks()).toEqual([])
  })
})

const veil = () => page().locator('.grid-veil:visible').count()
const cards = () => page().locator('[data-grid-queued]').evaluateAll(all => all.map(each => ({ id: (each as HTMLElement).dataset.gridQueued!, ...each.getBoundingClientRect().toJSON() as { left: number, right: number, top: number, bottom: number } })))

describe.skipIf(!hasPlugins)(benchSuite('a card dragged out of the queue on the bench'), () => {
  // Main's boxes of the frames, as last told
  const listen = () => page().evaluate(() => {
    window.addEventListener('message', ({ data, origin }) => {
      if (origin !== location.origin) return
      const { hetu, places } = (data ?? {}) as { hetu?: string, places: { boxes: { url?: string | null }[] } }
      if (hetu === 'frames-at') (window as unknown as Scope).boxes = places.boxes.filter(box => typeof box.url === 'string').length
    })
  })
  const boxes = () => page().evaluate(() => (window as unknown as Scope).boxes)
  const under = async () => {
    const { x, y, width, height } = (await page().locator(`[data-grid-window="${FILES}"]`).boundingBox())!
    return { x: Math.round(x + width / 2), y: Math.round(y + height - 40) }
  }
  let text = ''
  // A card pressed and moved off it, over the other plugin's frame
  const lift = async () => {
    await open('grid-frames')
    await listen()
    await away(LINKS)
    // Focus is back in the note, which hears no key of the drag
    await page().locator('.editor:not([hidden]) .cm-content').click()
    text = await noteText()
    await queue()
    const card = await middleOf(`[data-grid-queued="${LINKS}"]`)
    await page().mouse.move(card.x, card.y)
    await heard()
    await page().mouse.down()
    await page().mouse.move(card.x + 12, card.y)
    await settled()
    // Within a slip it is a press on the card still
    expect([await dragging(), await veil(), await marks()]).toEqual([null, 1, ['gridPress', 'gridQueueing']])
    await page().mouse.move(card.x + 40, card.y, { steps: 3 })
    await settled()
    return card
  }

  it('leaves the blur at once and is heard by no frame from the card to the drop, which lands where it was shown', async () => {
    await lift()
    expect([await dragging(), await veil(), await marks(), await focus(), await page().locator('.grid-label').innerText()]).toEqual(['window', 0, ['gridDrag', 'gridPress'], 'queue', 'Links'])
    const over = await middleOf('iframe[data-hetu-owner="footnotes"]')
    await page().mouse.move(over.x, over.y, { steps: 5 })
    await page().mouse.wheel(0, 90)
    await page().keyboard.press('x')
    await settled()
    expect([await heard(), await boxes(), await noteText()]).toEqual([[], 0, text])
    const to = await under()
    await page().mouse.move(to.x, to.y, { steps: 5 })
    await settled()
    const shown = await page().locator('.grid-drop').boundingBox()
    expect(await heard()).toEqual([])
    await page().mouse.up()
    // On its way from its outline it is guarded as one brought back is
    expect(await heard()).toEqual([])
    await settledQueue()
    await calm()
    expect([await windows(), (await said())[0], await focus(), await marks()]).toEqual([expect.arrayContaining([LINKS]), 'Links moved under Files', `window ${LINKS}`, []])
    expect(await page().locator(`[data-grid-window="${LINKS}"]`).boundingBox()).toEqual(shown)
    await expect.poll(boxes).toBe(2)
    await heard()
    const live = await middleOf('iframe[data-hetu-owner="links"]')
    await page().mouse.click(live.x, live.y)
    await expect.poll(heard).toEqual(expect.arrayContaining(['pointerdown', 'pointerup', 'click']))
    await page().keyboard.press('Tab')
  })

  it.each(['Escape', 'the undo key', 'a drop on nothing'])('waits on after %s, with nothing written and no frame hearing the release', async ends => {
    await lift()
    const written = await writes()
    const over = await middleOf('iframe[data-hetu-owner="footnotes"]')
    if (ends === 'a drop on nothing') await page().mouse.move(700, 798)
    else {
      await page().keyboard.press(ends === 'Escape' ? 'Escape' : 'ControlOrMeta+z')
      await settled()
      expect([await dragging(), await marks()]).toEqual([null, ['gridPress']])
      await page().mouse.move(over.x, over.y, { steps: 4 })
    }
    await page().mouse.up()
    await settled()
    await page().waitForTimeout(60) // A frame of another site hears in a process of its own, and nothing says that it heard nothing
    expect((await heard()).filter(each => !/^(pointer|mouse)(over|enter|move|out)$/.test(each))).toEqual([])
    await calm()
    expect([(await windows()).includes(LINKS), await page().locator('[data-grid-queued]').count(), await veil(), await focus(), await marks(), await writes()]).toEqual([false, 1, 0, 'queue', [], written])
  })

  it('gives the dropped window focus with another still waiting, whose control had it for the drag', async () => {
    await open('grid-split')
    await away(LINKS, FOOTNOTES)
    await queue()
    const card = await middleOf(`[data-grid-queued="${LINKS}"]`)
    const to = await under()
    await page().mouse.move(card.x, card.y)
    await page().mouse.down()
    await page().mouse.move(to.x, to.y, { steps: 6 })
    await settled()
    expect([await dragging(), await focus()]).toEqual(['window', 'queue'])
    await page().mouse.up()
    await settledQueue()
    expect([(await windows()).includes(LINKS), await page().locator('[data-grid-queued]').count(), await focus()]).toEqual([true, 1, `window ${LINKS}`])
  })

  it('drags nothing once Escape shut the queue under the press', async () => {
    await open('grid-frames')
    await away(LINKS)
    await queue()
    const card = await middleOf(`[data-grid-queued="${LINKS}"]`)
    await page().mouse.move(card.x, card.y)
    await page().mouse.down()
    await page().keyboard.press('Escape')
    await page().mouse.move(card.x + 60, card.y + 60, { steps: 4 })
    await settled()
    expect([await dragging(), await marks()]).toEqual([null, ['gridPress']])
    await page().mouse.up()
    await settledQueue()
    await calm()
    expect([(await windows()).includes(LINKS), await marks()]).toEqual([false, []])
  })
})

describe.skipIf(!hasPlugins)(benchSuite('the queue on the bench, by keys'), () => {

  it('goes through the cards by arrows, Home and End, and by Tab on into the bar, with the landing of each outlined', async () => {
    await open('grid-queue-eight', '', { width: 900, height: 700 })
    await page().locator('[data-grid-queue]').focus()
    await press('Enter')
    await settledQueue()
    const at = await cards()
    expect(at.map(each => each.id)).toEqual(EIGHT)
    expect(await focus()).toBe(`card ${FILES}`)
    const [first, second] = at as [typeof at[0], typeof at[0]]
    expect(second.left).toBeGreaterThan(first.right)
    await press('ArrowRight')
    expect([await focus(), await page().locator('.grid-preview').count()]).toEqual([`card ${SEARCH}`, 1])
    await press('ArrowLeft', 'ArrowLeft')
    expect(await focus()).toBe(`card ${FILES}`)
    // The rows wrap, so one below the first stands lower than all of it
    await press('ArrowDown')
    const lower = (await focus()).replace('card ', '')
    expect(at.find(each => each.id === lower)!.top).toBeGreaterThan(first.bottom)
    await press('ArrowUp')
    const upper = (await focus()).replace('card ', '')
    expect(at.find(each => each.id === upper)!.top).toBeLessThan(at.find(each => each.id === lower)!.top)
    await press('End')
    expect(await focus()).toBe(`card ${UNLINKED}`)
    await press('Home')
    expect(await focus()).toBe(`card ${FILES}`)
    for (const next of EIGHT.slice(1)) {
      await press('Tab')
      expect(await focus()).toBe(`card ${next}`)
    }
    await press('Shift+Tab')
    expect(await focus()).toBe(`card ${MARKS}`)
    // The bench's own link to its index stands after everything hetu draws
    await page().locator('a[href]', { hasText: 'bench frame' }).evaluateAll(all => all.forEach(each => each.remove()))
    // Round through the bar's live buttons and the cards, each once, the other way as well
    const stop = () => page().evaluate(() => {
      const active = document.activeElement as HTMLElement
      return active.dataset.gridQueued ?? (active.closest('#bar') !== null && active.closest('[inert]') === null ? `bar ${active.id || active.getAttribute('aria-label')}` : 'elsewhere')
    })
    const round = async (key: string) => {
      const begun = await stop()
      const met = [begun]
      for (;;) {
        await press(key)
        const now = await stop()
        if (now === begun || met.length > 30) return met
        met.push(now)
      }
    }
    const onward = await round('Tab')
    expect([onward.filter(each => !each.startsWith('bar ')).sort(), onward.includes('bar arrange'), onward.includes('elsewhere'), new Set(onward).size]).toEqual([[...EIGHT].sort(), true, false, onward.length])
    expect(await round('Shift+Tab')).toEqual([onward[0], ...onward.slice(1).reverse()])
  })

  it('brings each card on screen as a key goes to it, by its own scroll and never the browser’s, and scrolls by the wheel', async () => {
    // Views of a large window, whose cards have no room in a small one
    await open('grid-eight', '', { width: 2560, height: 1600 })
    await away(...EIGHT)
    await page().setViewportSize({ width: 900, height: 700 })
    await settledQueue()
    await page().locator('[data-grid-queue]').focus()
    await press('Enter')
    // While the cards are still on their way
    await press('End')
    await settledQueue()
    const stage = (await page().locator('#stage').boundingBox())!
    const inside = async (id: string) => {
      const card = (await cards()).find(each => each.id === id)!
      return card.top >= stage.y && card.bottom <= stage.y + stage.height
    }
    const scrolled = () => page().evaluate(() => [...document.querySelectorAll('.grid-lights, .grid-queue-layer, #stage, html')].map(each => each.scrollTop))
    const order = (await cards()).map(each => each.id)
    const last = order.at(-1)!
    expect([await focus(), await inside(last), await inside(order[0]!)]).toEqual([`card ${last}`, true, false])
    for (const id of order.reverse().slice(1)) {
      await press('Shift+Tab')
      expect([await focus(), await inside(id), await scrolled()]).toEqual([`card ${id}`, true, [0, 0, 0, 0]])
    }
    await page().mouse.move(stage.x + 5, stage.y + 200)
    for (let i = 0; i < 12; i++) await page().mouse.wheel(0, 200)
    await expect.poll(() => inside(last)).toBe(true)
  })

  it('names each card for a reader with its owner and its state, in a dialog that counts them, and no outline at rest', async () => {
    await open('grid-queue-eight')
    const tree = () => page().locator('.grid-lights').ariaSnapshot()
    expect(await tree()).toBe('- button "Queue, 8 waiting": "8"')
    await queue()
    const lines = await tree()
    expect(lines).toContain('dialog "Queue, 8 waiting"')
    expect(lines).toContain('button "Bring back links · Unlinked, not opened yet"')
    expect(lines.match(/button/g)).toHaveLength(8)
  })

  it('has each owner over the blurred page in ink where that is a mid grey, as in light', async () => {
    await open('grid-queue-eight')
    await queue()
    const colours = () => page().locator('.grid-card-label > .grid-owner').evaluateAll(all => [...new Set(all.map(each => getComputedStyle(each).color))])
    const ink = () => page().locator('.grid-card-title > .grid-name').first().evaluate(each => getComputedStyle(each).color)
    expect(await colours()).not.toEqual([await ink()])
    await page().evaluate(() => { document.documentElement.dataset.theme = 'light' })
    expect(await colours()).toEqual([await ink()])
  })

  it('brings one back by Enter held on, which presses nothing after it and types nothing', async () => {
    await open('grid-split')
    await page().locator('.editor:not([hidden]) .cm-content').click()
    const text = await noteText()
    await away(LINKS, FOOTNOTES)
    await page().locator('[data-grid-queue]').focus()
    await press('Enter')
    await settledQueue()
    await press('ArrowRight')
    const id = (await focus()).replace('card ', '')
    for (let times = 0; times < 4; times++) await page().keyboard.down('Enter')
    await page().keyboard.up('Enter')
    await settledQueue()
    expect([(await windows()).includes(id), await page().locator('[data-grid-queued]').count(), await focus(), await noteText()]).toEqual([true, 1, `window ${id}`, text])
  })
})

describe.skipIf(!hasPlugins)(benchSuite('the queue on the bench, shut by itself'), () => {
  const instance = (plugin: string) => page().locator(`[data-hetu-owner="${plugin}"]`).getAttribute('data-hetu-view')
  const close = async (plugin: string) => page().evaluate(([plugin, instance]) => (window as unknown as { benchCall(plugin: string, verb: string, args: object): void }).benchCall(plugin!, 'view.close', { instance }), [plugin, await instance(plugin)])
  // Focus in the note, which its opening by the pointer leaves there
  const inNote = async () => {
    await page().locator('.editor:not([hidden]) .cm-content').click()
    return noteText()
  }
  const typed = async () => {
    await page().keyboard.press('Enter')
    await page().keyboard.type('abc')
    await settled()
  }

  it.each(['the pointer', 'a key'])('leaves the person’s next letters out of the note as its plugin closes the last that waits, opened by %s', async by => {
    await open('grid-split')
    await away(LINKS)
    const text = await inNote()
    if (by === 'the pointer') await queue()
    else {
      await page().locator('[data-grid-queue]').focus()
      await press('Enter')
      await settledQueue()
    }
    expect(await focus()).toBe(`card ${LINKS}`)
    await close('links')
    await expect.poll(async () => (await marks()).includes('gridQueueing')).toBe(false)
    expect(await focus()).toBe('title')
    await typed()
    expect(await noteText()).toBe(text)
  })

  it('leaves them out as a larger app window gives the last that waits its room', async () => {
    await open('grid-split')
    // Too small for all of them, so some wait, and large enough again
    await page().setViewportSize({ width: 700, height: 420 })
    await settledQueue()
    expect(await page().locator('[data-grid-queued]').count()).toBeGreaterThan(0)
    const text = await inNote()
    await queue()
    await page().setViewportSize({ width: 1700, height: 1100 })
    await settledQueue()
    expect([await page().locator('[data-grid-queued]').count(), (await marks()).includes('gridQueueing'), await focus()]).toEqual([0, false, 'title'])
    await typed()
    expect(await noteText()).toBe(text)
  })

  it('gives focus back to the note where the person shut it', async () => {
    await open('grid-split')
    await away(LINKS)
    await inNote()
    await queue()
    await press('Escape')
    expect(await focus()).toBe('note')
  })

  it('opens by Enter held on and presses no card with it', async () => {
    await open('grid-split')
    await away(LINKS)
    await page().locator('[data-grid-queue]').focus()
    for (let times = 0; times < 5; times++) {
      await page().keyboard.down('Enter')
      await settled()
    }
    expect([await marks().then(all => all.includes('gridQueueing')), await focus(), (await windows()).includes(LINKS)]).toEqual([true, `card ${LINKS}`, false])
    await page().keyboard.up('Enter')
    await press('Enter')
    expect((await windows()).includes(LINKS)).toBe(true)
  })
})

describe.skipIf(!hasPlugins)(benchSuite('the windows that wait on the bench’s map'), () => {
  const block = (view: string) => page().locator(`[data-grid-waits] [data-grid-block="${view}"]`)
  const map = async () => {
    await open('grid-split')
    await away(LINKS)
    await calm()
    await page().locator('#arrange').click()
    await settledQueue()
    await calm()
  }

  it('stand in a column of their own that no block is under, named with why they wait', async () => {
    await map()
    expect(await page().locator('[data-grid-waits] button').evaluateAll(all => all.map(each => each.getAttribute('aria-label')))).toEqual(['Links, put away'])
    const column = (await page().locator('[data-grid-waits].grid-map-queue').boundingBox())!
    const others = await page().locator('.grid-map > .grid-block').evaluateAll(all => all.map(each => each.getBoundingClientRect().left))
    expect([others.length, Math.min(...others) >= column.x + column.width]).toEqual([3, true])
    // Focus is on a window and not on what waits
    expect(await page().evaluate(() => document.activeElement?.closest('[data-grid-waits]') === null && document.activeElement?.closest('[data-grid-block]') !== null)).toBe(true)
    const [right] = (await page().locator('.grid-map > .grid-block').evaluateAll(all => all.map(each => each.getBoundingClientRect().right))).sort((a, b) => b - a)
    expect(right).toBeLessThanOrEqual(1281)
  })

  it('are picked up by a key, aimed by the arrows and dropped', async () => {
    await map()
    await block(LINKS).locator('button').focus()
    await press('Enter')
    expect([(await said())[0], await block(LINKS).getAttribute('data-carried')]).toEqual(['Links picked up', ''])
    await press('ArrowRight', 'ArrowDown')
    expect((await said())[0]).toMatch(/^Links goes under Files/)
    await press('Enter')
    await settledQueue()
    await calm()
    expect([(await windows()).includes(LINKS), await marks(), await page().locator('.grid-map').count()]).toEqual([true, [], 0])
  })

  it('are dragged out of the column and a window into it, by the mouse, each landing where the map shows it', async () => {
    await map()
    const from = await middleOf('[data-grid-waits] [data-grid-block]')
    const files = (await page().locator(`[data-grid-block="${FILES}"]`).boundingBox())!
    await page().mouse.move(from.x, from.y)
    await page().mouse.down()
    await page().mouse.move(files.x + files.width / 2, files.y + files.height - 30, { steps: 6 })
    await settled()
    const drop = (await page().locator('.grid-drop').boundingBox())!
    expect([Math.abs(drop.x - files.x) < 6, Math.abs(drop.width - files.width) < 10, drop.y > files.y + 100, (await said())[0]]).toEqual([true, true, true, 'Links goes under Files'])
    await page().mouse.up()
    await settledQueue()
    expect((await windows()).includes(LINKS)).toBe(true)

    await away(FOOTNOTES)
    await calm()
    await page().locator('#arrange').click()
    await settledQueue()
    await calm()
    const before = await layout()
    const of = await middleOf(`[data-grid-block="${LINKS}"]`)
    const column = (await page().locator('.grid-map-queue').boundingBox())!
    await page().mouse.move(of.x, of.y)
    await page().mouse.down()
    await page().mouse.move(column.x + 60, column.y + 300, { steps: 6 })
    await settled()
    expect([(await said())[0], await layout()]).toEqual(['Links: to the queue', before])
    await page().mouse.up()
    await settledQueue()
    expect([(await windows()).includes(LINKS), await page().locator('.grid-queue-count').innerText()]).toEqual([false, '2'])
  })

  it('leave the map as their plugin closes them, with focus on a block that stands', async () => {
    await map()
    await block(LINKS).locator('button').focus()
    const instance = await page().locator('[data-hetu-owner="links"]').getAttribute('data-hetu-view')
    await page().evaluate(instance => (window as unknown as { benchCall(plugin: string, verb: string, args: object): void }).benchCall('links', 'view.close', { instance }), instance)
    await settledQueue()
    expect([await page().locator('[data-grid-waits]').count(), await page().evaluate(() => document.activeElement?.closest('[data-grid-block]') !== null)]).toEqual([0, true])
  })
})
