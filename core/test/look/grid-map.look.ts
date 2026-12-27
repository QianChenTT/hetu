import { describe, expect, it } from 'vitest'
import { SAID_MS } from '../../frontend/editor/layout/grid-page/undo.ts'
import { benchSuite, hasPlugins } from './bench-page.ts'
import { type Bench, gridBench } from './grid-bench.ts'

// What is done with the bench's windows by keyboard alone: Arrange and its map, the views behind `+n` and Tab over the screen

const { page, open, settled, windows, focus, noteText, said, writes, layout, still, closeView, calm } = gridBench()

const FILES = 'file-explorer/files'
const SEARCH = 'search/search'
const LINKS = 'links/links'
const FOOTNOTES = 'footnotes/footnotes'
const HISTORY = 'note-history/history'
const EDITOR = 'editor'
const ARRANGE = 'ControlOrMeta+Backslash'

type Scope = { heard: string[], told: number[] }

const press = async (...keys: string[]) => {
  for (const key of keys) {
    await page().keyboard.press(key)
    await settled()
  }
}
const inNote = async () => {
  await page().locator('.editor:not([hidden]) .cm-content').click()
  return noteText()
}
const mapped = () => page().evaluate(() => [document.querySelector('.grid-map') !== null, ['base', 'editors'].every(id => document.getElementById(id)!.inert), document.documentElement.dataset.gridMapped !== undefined])
const OPEN = [true, true, true]
const SHUT = [false, false, false]
// What of the map or the list holds focus
const held = () => page().evaluate(() => {
  const active = document.activeElement as HTMLElement
  const block = active.closest<HTMLElement>('[data-grid-block]')?.dataset.gridBlock
  return active.dataset.gridLine !== undefined ? `line ${active.dataset.gridLine}` : block !== undefined ? `block ${block}` : active.closest('.grid-list') !== null ? `item ${active.getAttribute('aria-label')}` : active.id === '' ? active.className : active.id
})
const tabs = () => page().locator('[data-grid-tab]').evaluateAll(all => all.map(each => (each as HTMLElement).dataset.gridTab))
const toBlock = (view: string) => page().locator(`[data-grid-block="${view}"] > button`).first().focus()
const frames = () => page().frames().filter(frame => frame !== page().mainFrame())

describe.skipIf(!hasPlugins)(benchSuite('the grid on the bench, its map'), () => {
  it('opens by its key over an inert page and gives the note its focus back, with no key of it typed', async () => {
    await open('grid-split')
    const text = await inNote()
    await press(ARRANGE)
    expect([await mapped(), await held()]).toEqual([OPEN, `block ${EDITOR}`])
    await page().keyboard.type('abc')
    await press(ARRANGE)
    expect([await mapped(), await focus(), await noteText()]).toEqual([SHUT, 'note', text])
    await press(ARRANGE, 'Escape')
    expect([await mapped(), await focus(), await noteText(), await writes()]).toEqual([SHUT, 'note', text, 0])
  })

  it('opens once for a key held down', async () => {
    await open('grid-split')
    await inNote()
    await page().keyboard.down('ControlOrMeta')
    for (let times = 0; times < 4; times++) await page().keyboard.down('Backslash')
    await settled()
    expect(await mapped()).toEqual(OPEN)
    await page().keyboard.up('Backslash')
    await page().keyboard.up('ControlOrMeta')
  })

  it('moves a window to a side by the arrows, written once at the drop and taken back', async () => {
    await open('grid-split')
    const before = await layout()
    const text = await inNote()
    await press(ARRANGE)
    await toBlock(LINKS)
    await press('Enter')
    expect((await said())[0]).toBe('Links picked up')
    await press('ArrowLeft')
    const first = (await said())[0]
    await press('ArrowDown')
    expect([first, (await said())[0], await writes(), await layout()]).toEqual([expect.stringContaining('note'), expect.stringContaining('under'), 0, before])
    await press('Enter')
    await still()
    expect([await mapped(), await focus(), await noteText(), (await said())[1]]).toEqual([SHUT, 'note', text, true])
    expect(await layout()).not.toEqual(before)
    await expect.poll(writes).toBe(1)
    await page().locator('.grid-undo').click()
    await still()
    expect(await layout()).toEqual(before)
  })

  it('joins, moves among tabs, takes a tab out and puts away, each by keys alone', async () => {
    await open('grid-split')
    await press(ARRANGE)
    await toBlock(FOOTNOTES)
    // To the middle of the note, its left side and the middle of Files
    await press('Enter', 'ArrowLeft')
    expect((await said())[0]).toMatch(/^Footnotes joins Files/)
    await press('Enter')
    await still()
    expect(await tabs()).toEqual([FILES, FOOTNOTES])
    await press(ARRANGE)
    await page().locator(`[data-grid-line="${FOOTNOTES}"]`).focus()
    await press('Enter', 'Shift+ArrowLeft', 'Enter')
    await still()
    expect([await tabs(), await said()]).toEqual([[FOOTNOTES, FILES], ['Footnotes moved among its tabs', true]])
    await press(ARRANGE)
    await page().locator(`[data-grid-line="${FOOTNOTES}"]`).focus()
    await press('Enter', 'ArrowDown', 'Enter')
    await still()
    expect([await tabs(), (await windows()).sort()]).toEqual([[], [EDITOR, FILES, FOOTNOTES, LINKS].sort()])
    await press(ARRANGE)
    await toBlock(FILES)
    await press('Enter', 'ArrowLeft', 'Enter')
    await still()
    expect([(await windows()).includes(FILES), (await said())[0]]).toEqual([false, 'Files: to the queue'])
  })

  it('puts down what is in hand by the first Escape and leaves by the second, focus on its block between', async () => {
    await open('grid-split')
    const before = await layout()
    await inNote()
    await press(ARRANGE)
    await toBlock(FILES)
    await press('Enter', 'ArrowRight', 'Tab')
    expect(await held()).toBe(`block ${FILES}`)
    await press('Escape')
    expect([await mapped(), await held(), (await said())[0]]).toEqual([OPEN, `block ${FILES}`, 'Files put down where it was'])
    await press('Escape')
    expect([await mapped(), await focus(), await layout()]).toEqual([SHUT, 'note', before])
  })

  it('names every view with its owner, a hidden tab’s too, and never leaves focus on nothing as one goes', async () => {
    await open('grid-tabs')
    await press(ARRANGE)
    const names = await page().locator('.grid-map button').evaluateAll(all => all.map(each => each.getAttribute('aria-label')))
    expect(names).toEqual(expect.arrayContaining([
      expect.stringMatching(/^Window of 3: file-explorer · Files, search · Search, links · Links, \d+ by \d+$/), 'links · Links, by itself', expect.stringMatching(/^Editor, \d+ by \d+$/),
    ]))
    await toBlock(FILES)
    await page().locator(`[data-grid-line="${FILES}"]`).focus()
    await press('Enter')
    await closeView(FILES)
    await settled()
    expect([await mapped(), (await held()).startsWith('block') || (await held()).startsWith('line'), (await windows()).includes(FILES)]).toEqual([OPEN, true, false])
  })

  it('drags a block or one line of it by the mouse', async () => {
    await open('grid-arrange')
    expect(await mapped()).toEqual(OPEN)
    const line = (await page().locator(`[data-grid-line="${SEARCH}"]`).boundingBox())!
    const links = (await page().locator(`[data-grid-block="${LINKS}"]`).boundingBox())!
    await page().mouse.move(line.x + 20, line.y + 10)
    await calm()
    await page().mouse.down()
    await page().mouse.move(links.x + links.width / 2, links.y + links.height / 2, { steps: 6 })
    await settled()
    expect((await said())[0]).toMatch(/^Search joins Links/)
    await page().mouse.up()
    await still()
    expect([await mapped(), await tabs()]).toEqual([SHUT, [LINKS, SEARCH]])
  })

  it('tells main no box of a frame while it stands, and no frame hears a pointer or a key of it', async () => {
    await open('grid-frames')
    const { x, y } = (await page().locator(`[data-grid-window="${LINKS}"] .grid-body`).boundingBox())!
    await calm()
    await page().mouse.click(x + 60, y + 80)
    await expect.poll(() => page().evaluate(() => document.activeElement?.localName)).toBe('iframe')
    const heard = async () => (await Promise.all(frames().map(frame => frame.evaluate(() => (window as unknown as Scope).heard.splice(0))))).flat()
    await page().evaluate(() => {
      const scope = window as unknown as Scope
      scope.told = []
      window.addEventListener('message', ({ data, origin }) => {
        if (origin !== location.origin) return
        if ((data as { hetu?: string }).hetu === 'frames-at') scope.told.push((data as { places: { boxes: { url?: string | null }[] } }).places.boxes.filter(box => typeof box.url === 'string').length)
      })
    })
    await heard()
    // Main hands the key on, as the page never hears one a frame has focus for
    await page().evaluate(() => window.postMessage({ hetu: 'key', key: 'arrange' }, location.origin))
    await expect.poll(mapped).toEqual(OPEN)
    expect(await held()).toBe(`block ${LINKS}`)
    await expect.poll(() => page().evaluate(() => (window as unknown as Scope).told.at(-1))).toBe(0)
    await page().mouse.move(x + 80, y + 90, { steps: 4 })
    await page().mouse.wheel(0, 200)
    await press('Enter', 'ArrowLeft', 'Escape')
    expect((await heard()).filter(each => each !== 'blur')).toEqual([])
    await press('Escape')
    expect([await mapped(), await focus()]).toEqual([SHUT, `window ${LINKS}`])
    await expect.poll(() => page().evaluate(() => (window as unknown as Scope).told.at(-1))).toBe(2)
  })

  it('gives way to a view asked for by its shortcut', async () => {
    await open('grid-shortcut')
    await inNote()
    await press(ARRANGE, 'ControlOrMeta+p')
    await still()
    expect([await mapped(), (await windows()).includes(SEARCH), await focus()]).toEqual([SHUT, true, 'input'])
  })

  it('takes the focus the page would give the note as Real text closes over it, and Escape there closes that alone', async () => {
    await open('grid-split')
    await inNote()
    for (const shuts of ['ControlOrMeta+/', 'Escape']) {
      await press(ARRANGE)
      await toBlock(LINKS)
      await press('ControlOrMeta+/')
      expect(await page().evaluate(() => document.activeElement?.closest('#page-layers') !== null), shuts).toBe(true)
      await press(shuts)
      expect([await page().locator('#raw').isVisible(), await mapped(), await held()], shuts).toEqual([false, OPEN, `block ${LINKS}`])
      // Its keys are the map's again
      await press('Enter')
      expect(await page().locator(`[data-grid-block="${LINKS}"]`).getAttribute('data-carried'), shuts).toBe('')
      await press('Escape', 'Escape')
      expect([await mapped(), await focus()], shuts).toEqual([SHUT, 'note'])
    }
  })

  it('keeps focus on its block through a press on nothing of it', async () => {
    await open('grid-split')
    await press(ARRANGE)
    await toBlock(LINKS)
    const files = (await page().locator(`[data-grid-block="${FILES}"]`).boundingBox())!
    const under = (await page().locator('#raw-open').boundingBox())!
    // Between two blocks, and on a button of the bar
    for (const { x, y } of [{ x: files.x + files.width + 4, y: files.y + 200 }, { x: under.x + 8, y: under.y + 8 }]) {
      await calm()
      await page().mouse.click(x, y)
      await settled()
      expect([await mapped(), await held()]).toEqual([OPEN, `block ${LINKS}`])
    }
    // From Real text over the map too
    await press('ControlOrMeta+/')
    await calm()
    await page().mouse.click(under.x + 8, under.y + 8)
    await settled()
    expect([await mapped(), await held()]).toEqual([OPEN, `block ${LINKS}`])
  })

  it('has every button of the bar but its own inert, one drawn while it stands too, and none once it is shut', async () => {
    await open('grid-split')
    const inert = () => page().locator('#bar button').evaluateAll(all => all.filter(each => each.closest('.window-controls') === null).map(each => `${each.id} ${each.closest('[inert]') !== null}`))
    const said = (inert: boolean) => ['raw-open', 'views', 'security', 'late', 'arrange'].map(id => `${id} ${id !== 'arrange' && inert}`)
    await press(ARRANGE)
    await page().evaluate(() => {
      document.getElementById('security')!.after(Object.assign(document.createElement('button'), { id: 'late', textContent: 'Late' }))
    })
    await expect.poll(inert).toEqual(said(true))
    await press(ARRANGE)
    expect(await inert()).toEqual(said(false))
  })

  it('types nothing of the Enter that drops and is held on as the note has focus again', async () => {
    await open('grid-split')
    const text = await inNote()
    await press(ARRANGE)
    await toBlock(LINKS)
    await press('Enter', 'ArrowLeft', 'ArrowDown')
    for (let times = 0; times < 4; times++) await page().keyboard.down('Enter')
    await page().keyboard.up('Enter')
    await still()
    expect([await mapped(), await focus(), await noteText()]).toEqual([SHUT, 'note', text])
  })

  it('goes with the grid as the plain layout stands in, and leaves nothing inert', async () => {
    await open('grid-split')
    await inNote()
    await press(ARRANGE)
    await page().evaluate(() => { (window as unknown as Bench).benchDoor = 'nothing' })
    await page().setViewportSize({ width: 1270, height: 800 })
    await expect.poll(() => page().locator('[data-grid-room]').count()).toBe(0)
    await settled()
    expect([await mapped(), await page().locator('[inert]').count(), await focus()]).toEqual([SHUT, 0, 'note'])
    // Nor is it there again as the grid is back
    await page().evaluate(() => { (window as unknown as Bench).benchDoor = null })
    await page().setViewportSize({ width: 1280, height: 800 })
    await expect.poll(() => page().locator('[data-grid-room]').count()).toBe(1)
    expect(await mapped()).toEqual(SHUT)
  })

  it.each([900, 1280])('says what its keys do for as long as it stands, whole at %s px, and what is picked up whole in the bar', async width => {
    await open('grid-split', '', { width, height: 700 })
    const hint = page().locator('.grid-hint')
    const whole = (at: string) => page().locator(at).evaluate(each => {
      const { left, right, top, bottom } = each.getBoundingClientRect()
      const inside = each.closest('.grid-map, #bar')!.getBoundingClientRect()
      return each.scrollWidth <= each.clientWidth && left >= inside.left && right <= inside.right && top >= inside.top && bottom <= inside.bottom
    })
    await press(ARRANGE)
    await toBlock(LINKS)
    const text = 'Drag or Enter to move. Escape leaves'
    expect([await hint.textContent(), await whole('.grid-hint'), await said()]).toEqual([text, true, ['', false]])
    await page().waitForTimeout(SAID_MS + 600) // The bar's own lines go by then, and this one says that it stays only by standing
    expect(await hint.textContent()).toBe(text)
    await press('Enter')
    expect([await hint.textContent(), await whole('.grid-hint')]).toEqual(['Arrows aim, Enter drops, Escape puts it down', true])
    expect([(await said())[0], await whole('.grid-said')]).toEqual(['Links picked up', true])
    await press('Escape')
    expect([await hint.textContent(), await mapped()]).toEqual([text, OPEN])
  })

  it('stays shut under a layer of the page’s own', async () => {
    await open('grid-split')
    await press('ControlOrMeta+/')
    await press(ARRANGE)
    expect(await mapped()).toEqual(SHUT)
  })
})

describe.skipIf(!hasPlugins)(benchSuite('the grid on the bench, a plugin’s title in what hetu says'), () => {
  const title = async (view: string, title: string) => {
    const instance = await page().evaluate(view => document.querySelector<HTMLElement>(`[data-grid-window="${view}"] .grid-body`)!.dataset.of, view)
    await page().evaluate(([plugin, instance, title]) => (window as unknown as Bench).benchCall(plugin!, 'view.title', { instance, title }), [view.split('/')[0], instance, title])
    await expect.poll(() => page().locator(`[data-grid-window="${view}"] .grid-name`).first().textContent()).toBe(title)
  }
  // The words at a place as they are drawn, each run with its colour and whether its direction is its own
  const runs = (at: string) => page().locator(at).evaluate(each => {
    const ink = getComputedStyle(document.querySelector('.grid-map .grid-name')!).color
    return [...each.childNodes].map(run => {
      const { color, unicodeBidi } = getComputedStyle(run instanceof Element ? run : each)
      return `${run.textContent}|${color === ink ? 'ink' : 'tone'}|${unicodeBidi === 'isolate'}`
    })
  })

  it('is in ink and a run of its own in the bar and over the drop, with its owner where it reads as hetu’s, and hetu’s words are neither', async () => {
    await open('grid-split', '', { width: 1700, height: 1000 })
    await title(FILES, 'שלום 2')
    await title(LINKS, 'the note')
    await press(ARRANGE)
    await toBlock(LINKS)
    await press('Enter')
    for (let steps = 0; steps < 12 && !/ (joins|tab) /.test((await said())[0] as string); steps++) await press('ArrowLeft')
    const place = ['שלום 2|ink|true', ', the note moves|tone|false']
    expect([await runs('.grid-said'), await runs('.grid-drop > span')]).toEqual([['links · |tone|false', 'the note|ink|true', ' joins |tone|false', ...place], ['joins |tone|false', ...place]])
  })
})

describe.skipIf(!hasPlugins)(benchSuite('the grid on the bench, views behind +n'), () => {
  const more = () => page().locator('.grid-more')
  const list = () => page().locator('.grid-list').count()

  it('lists every view with its owner and picks one by keys, with focus on its tab', async () => {
    await open('grid-tabs-many', '', { width: 900, height: 700 })
    await more().focus()
    await press('Enter')
    expect([await list(), await held()]).toEqual([1, 'item file-explorer · Files'])
    expect(await page().locator('.grid-list > button').evaluateAll(all => all.map(each => each.getAttribute('aria-label')))).toEqual(
      ['file-explorer · Files', 'search · Search', 'links · Links', 'footnotes · Footnotes', 'images · Images', 'note-history · History'])
    await press('ArrowUp')
    expect(await held()).toBe('item note-history · History')
    await press('Enter')
    expect([await list(), await focus(), (await windows()).includes(HISTORY)]).toEqual([0, `tab ${HISTORY}`, true])
  })

  it('says the owner of a title that is its owner’s id where another in the list reads the same', async () => {
    await open('grid-tabs-named', '', { width: 900, height: 700 })
    await calm()
    await more().click()
    await settled()
    const drawn = await page().locator('.grid-list > button').evaluateAll(all => all.map(each => [each.querySelector('.grid-name')!.textContent, each.querySelector('.grid-owner')?.textContent ?? '']))
    expect(drawn.filter(([name]) => name === 'Links')).toEqual([['Links', 'search'], ['Links', 'links']])
  })

  it('goes by Escape, by Tab and by a press elsewhere, focus on its button after a key', async () => {
    await open('grid-tabs-many', '', { width: 900, height: 700 })
    for (const key of ['Escape', 'Tab']) {
      await calm()
      await more().click()
      await settled()
      expect(await list()).toBe(1)
      await press(key)
      expect([await list(), await held()], key).toEqual([0, 'grid-more'])
    }
    // Its own button closes it as well
    await calm()
    await more().click()
    await calm()
    await more().click()
    await settled()
    expect([await list(), await held()]).toEqual([0, 'grid-more'])
    // A press on a tab leaves focus where it is, so nothing but the press closes the list
    await calm()
    await more().click()
    await calm()
    await page().locator(`[data-grid-tab="${SEARCH}"]`).click()
    await settled()
    expect([await list(), (await windows()).includes(SEARCH)]).toEqual([0, true])
    await calm()
    await more().click()
    await calm()
    await page().mouse.click(700, 500)
    await settled()
    expect([await list(), await page().evaluate(() => document.activeElement === document.body)]).toEqual([0, false])
  })

  it('keeps focus off nothing as the view its item names goes', async () => {
    await open('grid-tabs-many', '', { width: 900, height: 700 })
    await calm()
    await more().click()
    await closeView(FILES)
    await settled()
    expect(await page().evaluate(() => document.activeElement === document.body)).toBe(false)
  })
})

describe.skipIf(!hasPlugins)(benchSuite('the grid on the bench, Tab'), () => {
  // The window, strip or divider focus is at, by where it stands on the screen
  const at = () => page().evaluate(() => {
    const active = document.activeElement!
    const { left, top, width } = (active.closest('#editors > *') ?? active).getBoundingClientRect()
    return { left: Math.round(left + width / 2), top: Math.round(top), staged: document.getElementById('stage')!.contains(active) }
  })

  it.each(['grid-split', 'grid-frames'])('goes through %s from left to right and back the same way', async state => {
    await open(state)
    await page().locator('#arrange').focus()
    const there: Awaited<ReturnType<typeof at>>[] = []
    for (let stops = 0; stops < 40; stops++) {
      await press('Tab')
      const now = await at()
      if (!now.staged) break
      there.push(now)
      // From inside a frame of another site the browser itself goes on, in the page's own order
      if (await page().evaluate(() => document.activeElement?.localName) === 'iframe') return expect(there.length).toBeGreaterThan(2)
      if (await focus() === 'note') break
    }
    // Files and what is in it, the divider, the note's window
    expect(there.map(each => each.left)).toEqual([...there.map(each => each.left)].sort((a, b) => a - b))
    expect(await focus()).toBe('note')
    // Tab is the note's own key, so the way back starts at its tab
    await page().locator('.hetu-title[aria-selected="true"]').focus()
    await press('Shift+Tab')
    expect(await focus()).toMatch(/^divider/)
  })
})
