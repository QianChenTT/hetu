import { describe, expect, it } from 'vitest'
import { benchSuite, hasPlugins } from './bench-page.ts'
import { type Bench, gridBench } from './grid-bench.ts'

// A window dragged by its head and a tab by itself in the bench's grid, by a real mouse, over real frames of another site

const { page, open, settled, windows, focus, noteText, touch, released, said, writes, layout, still, dragging, closeView, calm } = gridBench()

const FILES = 'file-explorer/files'
const LINKS = 'links/links'
const FOOTNOTES = 'footnotes/footnotes'
const EDITOR = 'editor'
const UNDO = 'ControlOrMeta+z'
const CALLED_OFF = 'Drag called off, nothing changed'

type Point = { x: number, y: number }
const boxOf = async (selector: string) => (await page().locator(selector).boundingBox())!
const windowBox = (view: string) => boxOf(`[data-grid-window="${view}"]`)
// A point of a window by the share of its width and height
const part = async (view: string, x: number, y: number): Promise<Point> => {
  const box = await windowBox(view)
  return { x: Math.round(box.x + box.width * x), y: Math.round(box.y + box.height * y) }
}
// Where a person takes hold: the title, or for the note the head past its tabs
const headOf = async (view: string): Promise<Point> => {
  const { x, y, width } = await boxOf(`[data-grid-window="${view}"] .grid-head`)
  return { x: Math.round(view === EDITOR ? x + width - 60 : x + 24), y: Math.round(y + 12) }
}
const tabAt = async (view: string): Promise<Point> => {
  const { x, y, width, height } = await boxOf(`[data-grid-tab="${view}"]`)
  return { x: Math.round(x + width / 2), y: Math.round(y + height / 2) }
}
const tabs = () => page().locator('[data-grid-tab]').evaluateAll(all => all.map(each => (each as HTMLElement).dataset.gridTab))
// Pressed at the first point and moved over the rest, the button still down
async function take(from: Point, ...over: Point[]): Promise<void> {
  await page().mouse.move(from.x, from.y)
  await calm()
  await page().mouse.down()
  for (const { x, y } of over) await page().mouse.move(x, y, { steps: 6 })
  await settled()
}
const drop = async () => {
  await page().mouse.up()
  await still()
}
const joined = async () => {
  await take(await headOf(LINKS), await part(FILES, 0.5, 0.5))
  await drop()
}
// Where a drop would go, as drawn once its glide is over
const landing = async () => {
  await page().waitForTimeout(120) // The glide is 70 ms and nothing says it is over
  return page().evaluate(() => {
    const room = document.querySelector('[data-grid-room]')!.getBoundingClientRect()
    const drawn = document.querySelector<HTMLElement>('.grid-drop, .grid-drop-line')
    if (drawn === null) return null
    const { left, top, width, height } = drawn.getBoundingClientRect()
    return { at: [left - room.left, top - room.top, width, height].map(Math.round), words: drawn.textContent, refused: drawn.dataset.refused !== undefined, line: drawn.matches('.grid-drop-line') }
  })
}
const standsAt = async (view: string) => {
  const room = await boxOf('[data-grid-room]')
  const { x, y, width, height } = await windowBox(view)
  return [x - room.x, y - room.y, width, height].map(Math.round)
}
const inNote = async () => {
  await page().locator('.editor:not([hidden]) .cm-content').click()
  await page().keyboard.type('typed')
  return noteText()
}

describe.skipIf(!hasPlugins)(benchSuite('the grid on the bench, a window dragged'), () => {
  it.each([['left', 0.15, 0.5, 'left of'], ['right', 0.95, 0.5, 'right of'], ['top', 0.5, 0.06, 'above'], ['bottom', 0.5, 0.95, 'under']] as const)(
    'moves a window to the %s of another, to where it was drawn, written once and taken back by the undo key', async (_, x, y, side) => {
      await open('grid-split')
      const before = await layout()
      await take(await headOf(LINKS), await part(FOOTNOTES, 0.5, 0.5), await part(FILES, x, y))
      expect([await dragging(), await layout(), await writes()]).toEqual(['window', before, 0])
      const shown = (await landing())!
      expect((await said())[0]).toMatch(new RegExp(`^Links goes ${side} Files`))
      await drop()
      expect([await dragging(), await standsAt(LINKS)]).toEqual([null, shown.at])
      expect([await said(), await focus()]).toEqual([[`Links moved ${side} Files`, true], `window ${LINKS}`])
      await expect.poll(writes).toBe(1)
      await page().keyboard.press(UNDO)
      await still()
      expect([await layout(), await said()]).toEqual([before, ['Undone', false]])
    })

  it('joins a window as a tab by its middle, moves it among the tabs and takes one out by itself', async () => {
    await open('grid-split')
    await take(await headOf(LINKS), await part(FILES, 0.5, 0.5))
    expect(await landing()).toMatchObject({ words: 'joins Files, the note moves', refused: false, line: false })
    await drop()
    expect([await windows(), await said(), await focus()]).toEqual([[LINKS, EDITOR, FOOTNOTES], ['Links joined Files', true], `tab ${LINKS}`])
    expect(await tabs()).toEqual([FILES, LINKS])
    const first = await tabAt(FILES)
    await take(await tabAt(LINKS), { x: first.x - 12, y: first.y })
    expect(await landing()).toMatchObject({ line: true, refused: false })
    await drop()
    expect([await tabs(), await said()]).toEqual([[LINKS, FILES], ['Links moved among its tabs', true]])
    await take(await tabAt(FILES), await part(EDITOR, 0.97, 0.5))
    await drop()
    expect([await tabs(), (await said())[0], (await windows()).includes(FILES)]).toEqual([[], 'Files moved right of the note', true])
  })

  it('takes a window of several whole by its head', async () => {
    await open('grid-split')
    await joined()
    // Past the tabs and short of `away`
    const away = await boxOf(`[data-grid-window="${LINKS}"] .grid-away`)
    await take({ x: away.x - 4, y: away.y + 8 }, await part(FOOTNOTES, 0.97, 0.5))
    expect(await page().locator('.grid-label').textContent()).toBe('Files and Links')
    await drop()
    expect([await said(), await tabs(), await windows()]).toEqual([['Files and Links moved right of Footnotes', true], [FILES, LINKS], [EDITOR, FOOTNOTES, LINKS]])
  })

  it('puts a window away by the border, and moves the note by its head with no key of it typed', async () => {
    await open('grid-split')
    const room = await boxOf('[data-grid-room]')
    await take(await headOf(FILES), { x: room.x + 3, y: room.y + 400 })
    expect(await landing()).toMatchObject({ words: 'to the queue', refused: false })
    await drop()
    expect([await windows(), await said()]).toEqual([[EDITOR, FOOTNOTES, LINKS], ['Files: to the queue', true]])
    const text = await inNote()
    await take(await headOf(EDITOR), await part(LINKS, 0.9, 0.5))
    const shown = (await landing())!
    expect(shown.refused).toBe(false)
    await page().keyboard.type('x')
    await drop()
    expect([await standsAt(EDITOR), await noteText(), await focus()]).toEqual([shown.at, text, `window ${EDITOR}`])
  })

  it('says in the bar why a drop is refused, over the part that refuses it, and leaves everything as it was', async () => {
    await open('grid-split')
    const before = await layout()
    const why = 'the note keeps its own window, drop at its side'
    await take(await headOf(LINKS), await part(EDITOR, 0.5, 0.5))
    expect([await landing(), (await said())[0]]).toMatchObject([{ words: why, refused: true }, `Links: ${why}`])
    await drop()
    expect([await layout(), await said(), await writes(), await focus()]).toEqual([before, [`Links: ${why}`, false], 0, `window ${LINKS}`])
  })

  it('takes a press that moved less than 8 px as a press: on a tab it picks, on a head it moves nothing', async () => {
    await open('grid-split')
    await joined()
    const from = await tabAt(FILES)
    await take(from, { x: from.x + 5, y: from.y + 5 })
    expect(await dragging()).toBeNull()
    await drop()
    expect(await windows()).toEqual([FILES, EDITOR, FOOTNOTES])
    const head = await headOf(FOOTNOTES)
    const before = await layout()
    await take(head, { x: head.x + 5, y: head.y + 5 })
    await drop()
    expect(await layout()).toEqual(before)
    // Dragged away and back to where it began, a tab isn't picked
    await take(await tabAt(LINKS), await part(EDITOR, 0.5, 0.5), await tabAt(LINKS))
    await drop()
    expect((await windows())[0]).toBe(FILES)
  })

  const ends: Record<string, (at: Point) => Promise<unknown>> = {
    'Escape': () => page().keyboard.press('Escape'),
    'the undo key': () => page().keyboard.press(UNDO),
    'the pointer lost to the system': async at => {
      await page().evaluate(() => { document.documentElement.releasePointerCapture(1) })
      await page().mouse.move(at.x + 4, at.y)
    },
    'the app losing focus': () => page().evaluate(() => {
      document.hasFocus = () => false
      window.dispatchEvent(new Event('blur'))
    }),
    'the page out of sight': () => page().evaluate(() => document.dispatchEvent(new Event('visibilitychange'))),
    'the window resized': () => page().setViewportSize({ width: 1270, height: 800 }),
    'a release that was missed': at => released({ x: at.x + 4, y: at.y }),
  }
  it.each(Object.entries(ends))('ends the drag with everything as it was, and says so: %s', async (_, ends) => {
    await open('grid-split')
    const text = await inNote()
    // An older act, which no end of a drag takes back
    await page().locator('[data-grid-divider=":0"]').focus()
    await page().keyboard.press('ArrowRight')
    await expect.poll(writes).toBe(1)
    const before = await layout()
    const at = await part(FILES, 0.5, 0.5)
    await take(await headOf(LINKS), at)
    expect(await dragging()).toBe('window')
    await ends(at)
    await expect.poll(dragging).toBeNull()
    await still()
    expect([(await said())[0], await page().locator('.grid-carrying').count(), await focus()]).toEqual([CALLED_OFF, 0, `window ${LINKS}`])
    // The button still down moves nothing, nor does its release
    await page().mouse.move(600, 400, { steps: 4 })
    await page().mouse.up()
    await page().setViewportSize({ width: 1280, height: 800 })
    await still()
    expect([await layout(), await noteText(), await writes()]).toEqual([before, text, 1])
    // The next one is taken as before
    await joined()
    expect((await said())[0]).toBe('Links joined Files')
  })

  it.each([['the one dragged', LINKS], ['another', FOOTNOTES]])('calls the drag off as a plugin closes a view, %s, focus never on the body', async (_, closed) => {
    await open('grid-split')
    await take(await headOf(LINKS), await part(FILES, 0.5, 0.5))
    await closeView(closed)
    await expect.poll(dragging).toBeNull()
    await still()
    expect([(await said())[0], await focus()]).toEqual([CALLED_OFF, closed === LINKS ? 'title' : `window ${LINKS}`])
    await drop()
    expect((await windows()).sort()).toEqual([EDITOR, FILES, FOOTNOTES, LINKS].filter(each => each !== closed).sort())
  })

  it('calls the drag off as a view comes, which then stands in its place, and the let go after it moves nothing', async () => {
    await open('grid-split')
    await closeView(LINKS)
    await expect.poll(windows).not.toContain(LINKS)
    await still()
    await take(await headOf(FILES), await part(FOOTNOTES, 0.5, 0.95))
    expect(await dragging()).toBe('window')
    await page().evaluate(() => (window as unknown as Bench).benchCall('links', 'view.open', { view: 'links' }))
    await expect.poll(dragging).toBeNull()
    await still()
    const stands = await layout()
    expect([(await said())[0], await focus(), (await windows()).sort()]).toEqual([CALLED_OFF, `window ${FILES}`, [EDITOR, FILES, FOOTNOTES, LINKS].sort()])
    await drop()
    expect(await layout()).toEqual(stands)
  })

  it('changes nothing by a let go outside the app’s window', async () => {
    await open('grid-split')
    const before = await layout()
    await take(await headOf(LINKS), await part(FILES, 0.5, 0.5), { x: 600, y: 900 })
    await drop()
    expect([await dragging(), await layout(), (await said())[0]]).toEqual([null, before, 'Nothing changed'])
    await page().mouse.move(100, 400)
    await settled()
    expect(await page().locator('.grid-carrying').count()).toBe(0)
  })

  it('leaves the drag to the pointer that began it, whatever a second one presses', async () => {
    await open('grid-split')
    const before = await layout()
    await take(await headOf(LINKS), await part(FILES, 0.5, 0.5))
    const line = await said()
    const divider = await boxOf('[data-grid-divider=":0"]')
    for (const at of [await headOf(FOOTNOTES), { x: divider.x + 4, y: divider.y + 300 }]) {
      await touch('touchStart', at)
      await touch('touchMove', { x: at.x + 60, y: at.y + 40 })
      await touch('touchEnd')
      expect([await dragging(), await said(), await layout()]).toEqual(['window', line, before])
    }
    await page().keyboard.press('Escape')
    await page().mouse.up()
    expect(await layout()).toEqual(before)
  })

  it('drags by a finger, and calls it off as the system takes that', async () => {
    await open('grid-split')
    const before = await layout()
    await touch('touchStart', await headOf(LINKS))
    await touch('touchMove', await part(FILES, 0.5, 0.5))
    await expect.poll(dragging).toBe('window')
    await touch('touchCancel')
    await expect.poll(dragging).toBeNull()
    expect([await layout(), (await said())[0]]).toEqual([before, CALLED_OFF])
  })

  it('takes nothing a script makes for a person’s: no press, no move and no let go', async () => {
    await open('grid-split')
    const before = await layout()
    const made = (type: string, at: Point, on: string | null) => page().evaluate(([type, { x, y }, on]) => {
      const target = on === null ? window : document.querySelector(on)!
      target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y }))
    }, [type, at, on] as const)
    const [from, to] = [await headOf(LINKS), await part(FILES, 0.5, 0.5)]
    await made('pointerdown', from, `[data-grid-window="${LINKS}"] .grid-head`)
    await made('pointermove', to, null)
    expect(await dragging()).toBeNull()
    await take(from, await part(FOOTNOTES, 0.5, 0.5))
    const line = await said()
    await made('pointermove', to, null)
    await made('pointerup', to, null)
    expect([await dragging(), await said(), await layout()]).toEqual(['window', line, before])
    await page().keyboard.press('Escape')
    await page().mouse.up()
  })
})

type Placed = { url: string, at: number[] }
type Told = { drag: boolean, boxes: Placed[], drawn: Placed[] }
type Scope = { told: Told[], heard: string[] }
const byUrl = (all: Placed[]) => all.toSorted((a, b) => a.url.localeCompare(b.url))

describe.skipIf(!hasPlugins)(benchSuite('the grid on the bench, a window dragged over real frames'), () => {
  const frames = () => page().frames().slice(1)
  const heard = async () => (await Promise.all(frames().map(frame => frame.evaluate(() => (window as unknown as Scope).heard.splice(0))))).flat()
  // Focus leaves the frame that had it as the press lands on hetu's own head, which that frame is told as a blur
  const heardOfIt = async () => (await heard()).filter(each => each !== 'blur')
  // What main is told of the frames from here on, beside where each stands as it is told
  const listen = () => page().evaluate(() => {
    const scope = window as unknown as Scope
    scope.told = []
    window.addEventListener('message', ({ data, origin }) => {
      if (origin !== location.origin) return
      type Box = { left: number, top: number, width: number, height: number }
      const { hetu, places } = (data ?? {}) as { hetu?: string, places: { boxes: (Box & { url?: string | null })[] } }
      if (hetu !== 'frames-at') return
      const rounded = ({ left, top, width, height }: Box) => [left, top, width, height].map(Math.round)
      scope.told.push({
        drag: document.documentElement.dataset.gridDrag !== undefined,
        boxes: places.boxes.filter(box => typeof box.url === 'string').map(box => ({ url: box.url!, at: rounded(box) })),
        drawn: [...document.querySelectorAll('iframe')].filter(each => each.checkVisibility()).map(each => ({ url: each.src, at: rounded(each.getBoundingClientRect()) })),
      })
    })
  })
  const told = () => page().evaluate(() => (window as unknown as Scope).told.splice(0))
  // The person's press in a frame as main tells the page of it, which lets focus in
  const pressIn = async (view: string) => {
    const at = await part(view, 0.5, 0.8)
    await page().evaluate(({ x, y }) => window.postMessage({ hetu: 'press', press: { down: true, x, y, n: 1 } }, location.origin), at)
    await page().mouse.click(at.x, at.y)
    await page().waitForTimeout(200) // Past the time a frame let in by no press would lose focus again
    expect(await focus()).toBe('iframe')
  }

  it('lets no frame hear a move, a press, the wheel or a key of it, before, during and after the drop, and tells main no box meanwhile', async () => {
    await open('grid-frames')
    expect(frames()).toHaveLength(2)
    await listen()
    await pressIn(FOOTNOTES)
    await page().keyboard.type('a')
    // The stand-ins do hear what is theirs
    expect(await heard()).toEqual(expect.arrayContaining(['pointerdown', 'mouseup', 'focus', 'keydown']))
    const from = await headOf(LINKS)
    await page().mouse.move(from.x, from.y)
    await settled()
    await heard()
    await told()
    await page().mouse.down()
    // Not a drag yet
    await page().mouse.move(from.x, from.y + 7)
    await settled()
    expect([await dragging(), await heardOfIt()]).toEqual([null, []])
    for (const [view, x, y] of [[LINKS, 0.5, 0.5], [FOOTNOTES, 0.5, 0.5], [EDITOR, 0.5, 0.5], [LINKS, 0.3, 0.9], [FOOTNOTES, 0.95, 0.5]] as const) {
      const at = await part(view, x, y)
      await page().mouse.move(at.x, at.y, { steps: 8 })
      await page().mouse.wheel(0, 120)
      await page().keyboard.press('b')
      await settled()
      expect([await dragging(), await focus(), await heardOfIt()]).toEqual(['window', `window ${LINKS}`, []])
    }
    const during = await told()
    expect(during.length).toBeGreaterThan(0)
    expect(during.filter(each => each.boxes.length > 0)).toEqual([])
    await page().mouse.up()
    await settled()
    // The pointer at rest over a frame hovers it, with no press
    expect((await heardOfIt()).filter(each => !/^(pointer|mouse)(over|enter|move)$/.test(each))).toEqual([])
    expect(await said()).toEqual(['Links moved right of Footnotes', true])
    const after = await told()
    expect(after.length).toBeGreaterThan(0)
    for (const { drag, boxes, drawn } of after) {
      expect([drag, boxes.length]).toEqual([false, 2])
      expect(byUrl(boxes)).toEqual(byUrl(drawn))
    }
    await page().keyboard.press('c')
    expect((await heard()).filter(each => each.startsWith('key'))).toEqual([])
  })

  it('drags by one move from the head straight into a frame, which hears nothing, and gives the boxes back after a press alone', async () => {
    await open('grid-frames')
    await listen()
    const [from, into] = [await headOf(LINKS), await part(LINKS, 0.5, 0.6)]
    await page().mouse.move(from.x, from.y)
    await settled()
    await heard()
    await page().mouse.down()
    await settled()
    expect((await told()).at(-1)!.boxes).toEqual([])
    await page().mouse.up()
    await settled()
    expect((await told()).at(-1)!.boxes).toHaveLength(2)
    await page().mouse.down()
    await settled()
    await page().mouse.move(into.x, into.y)
    await settled()
    expect([await dragging(), await heardOfIt()]).toEqual(['window', []])
    await page().keyboard.press('Escape')
    await page().mouse.up()
  })

  it('gives every frame its box again once the button of a drag called off is up, which no frame hears, and none its focus', async () => {
    await open('grid-frames')
    await listen()
    await pressIn(LINKS)
    await told()
    await take(await headOf(LINKS), await part(FOOTNOTES, 0.5, 0.5))
    await page().keyboard.press('Escape')
    await settled()
    expect([await dragging(), (await told()).at(-1)!.boxes]).toEqual([null, []])
    await heard()
    const over = await part(FOOTNOTES, 0.3, 0.7)
    await page().mouse.move(over.x, over.y, { steps: 3 })
    await page().keyboard.type('late')
    await settled()
    expect(await heardOfIt()).toEqual([])
    await page().mouse.up()
    await settled()
    const last = (await told()).at(-1)!
    expect([last.drag, last.boxes.length, byUrl(last.boxes)]).toEqual([false, 2, byUrl(last.drawn)])
    expect([await focus(), (await heard()).filter(each => /^(?:(?:key|pointer|mouse)(?:down|up)|click)$/.test(each))]).toEqual([`window ${LINKS}`, []])
  })
})
