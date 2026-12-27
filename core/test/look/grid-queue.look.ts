import { beforeEach, describe, expect, it } from 'vitest'
import { benchSuite, hasPlugins } from './bench-page.ts'
import { type Bench, gridBench } from './grid-bench.ts'

// The queue in the bench's grid over real frames of another site, which log every event they hear. The page's clock is held and
// moved by hand, so each step of a motion stands still while the pointer, the wheel and the keys are tried on it

const { page, open, windows, focus, said, noteText, still, released, calm } = gridBench()

const FILES = 'file-explorer/files'
const LINKS = 'links/links'

type Point = { x: number, y: number }
type Scope = Bench & {
  // Everything a frame heard since it was last asked
  all: string[]
  // What main was told of the frames last, as the plugins whose frame has a box, and every word of the let-in
  boxed: string[]
  letIn: (string | null)[]
  held: { at: number, due: FrameRequestCallback[], frame: typeof requestAnimationFrame, now: () => number } | null
}

const frameOf = (plugin: string) => page().frames().find(each => each.url().includes(`plugin=${plugin}`))!
const heardBy = (plugin: string) => frameOf(plugin).evaluate(() => (window as unknown as Scope).all.splice(0))

// Two frames drawn by the browser, whatever the page's own clock says
const drawn = () => page().evaluate(() => new Promise<void>(done => {
  const frame = (window as unknown as Scope).held?.frame ?? requestAnimationFrame
  frame.call(window, () => frame.call(window, () => done()))
}))
const hold = () => page().evaluate(() => {
  const scope = window as unknown as Scope
  const held = scope.held = { at: performance.now(), due: [], frame: requestAnimationFrame, now: performance.now.bind(performance) } as NonNullable<Scope['held']>
  window.requestAnimationFrame = run => held.due.push(run)
  performance.now = () => held.at
})
// So many ms later by the page's clock, with what waited for a frame run once
const step = async (ms: number) => {
  await page().evaluate(ms => {
    const held = (window as unknown as Scope).held!
    held.at += ms
    for (const run of held.due.splice(0)) run(held.at)
  }, ms)
  await drawn()
}
const free = async () => {
  await page().evaluate(() => {
    const scope = window as unknown as Scope
    const held = scope.held!
    window.requestAnimationFrame = held.frame
    performance.now = held.now
    scope.held = null
    for (const run of held.due) requestAnimationFrame(run)
  })
  await drawn()
}

const listen = async (plugins = ['footnotes', 'links']) => {
  for (const frame of page().frames().slice(1)) {
    await frame.evaluate(() => {
      const scope = window as unknown as Scope
      scope.all = []
      // Every event the browser has a handler for, on the window and on the document
      for (const target of [window, document]) {
        for (const name in target) if (name.startsWith('on')) target.addEventListener(name.slice(2), event => { if (event.target === target || target === window) scope.all.push(event.type) }, { capture: true, passive: true })
      }
    })
  }
  await page().evaluate(() => {
    const scope = window as unknown as Scope
    scope.boxed = []
    scope.letIn = []
    window.addEventListener('message', ({ data, origin }) => {
      if (origin !== location.origin) return
      const { hetu, places, url } = (data ?? {}) as { hetu?: string, places?: { boxes: { url?: string | null }[] }, url?: string | null }
      if (hetu === 'frames-at') scope.boxed = places!.boxes.flatMap(box => (typeof box.url === 'string' ? [new URL(box.url).searchParams.get('plugin')!] : [])).sort()
      if (hetu === 'focus-let-in') scope.letIn.push(url ?? null)
    })
  })
  // Main is told again only once something moved
  for (const width of [1270, 1280]) {
    await page().setViewportSize({ width, height: 800 })
    await still()
  }
  await expect.poll(() => page().evaluate(() => (window as unknown as Scope).boxed)).toEqual(plugins)
  for (const plugin of plugins) await heardBy(plugin)
}

// How a plugin's frame stands: seen or not, inert, what is on top at its middle and whether main has a box of it
const stands = (plugin: string) => page().evaluate(plugin => {
  const frame = document.querySelector<HTMLIFrameElement>(`iframe[data-hetu-owner="${plugin}"]`)!
  const seen = frame.checkVisibility()
  const { left, top, width, height } = frame.getBoundingClientRect()
  const over = document.elementFromPoint(left + width / 2, top + height / 2)
  return { seen, inert: frame.inert, covered: seen ? over?.closest('[data-grid-queued]') != null : null, boxed: (window as unknown as Scope).boxed.includes(plugin) }
}, plugin)
const GUARDED = { seen: true, inert: true, covered: true, boxed: false }
// What a frame hears as focus is taken from it
const LOST = ['blur', 'focusout', 'selectionchange']
const HIDDEN = { seen: false, inert: false, covered: null, boxed: false }
const LIVE = { seen: true, inert: false, covered: false, boxed: true }

const middleOf = (selector: string): Promise<Point> => page().evaluate(selector => {
  const { left, top, width, height } = document.querySelector(selector)!.getBoundingClientRect()
  return { x: Math.round(left + width / 2), y: Math.round(top + height / 2) }
}, selector)
const frameAt = (plugin: string) => middleOf(`iframe[data-hetu-owner="${plugin}"]`)
const cardAt = (view: string) => middleOf(`[data-grid-queued="${view}"]`)

// The pointer over a frame from beside it, the wheel, a letter and Tab. Named by its step, as is all it is held to
async function tried(name: string, at: Point, plugin = 'links') {
  await page().mouse.move(at.x + 7, at.y + 5)
  await page().mouse.move(at.x, at.y, { steps: 3 })
  await page().mouse.wheel(0, 90)
  await page().keyboard.press('x')
  await page().keyboard.press('Tab')
  await drawn()
  expect({ name, heard: await heardBy(plugin) }).toEqual({ name, heard: [] })
}
const away = async (view: string) => {
  await calm()
  const at = await middleOf(`[data-grid-window="${view}"] .grid-away`)
  await page().mouse.move(at.x, at.y)
  await drawn()
  await calm()
  await page().mouse.click(at.x, at.y)
  await drawn()
}
const queueOpen = () => page().evaluate(() => document.querySelector('[data-grid-queueing]') !== null)
const instanceOf = (plugin: string) => page().evaluate(plugin => document.querySelector<HTMLElement>(`iframe[data-hetu-owner="${plugin}"]`)!.dataset.hetuView!, plugin)
// Nothing of the queue is left on the page: no mark, no cover, no veil, nothing inert or scaled
const left = () => page().evaluate(() => ({
  cards: document.querySelectorAll('[data-grid-queued]').length,
  veils: [...document.querySelectorAll('.grid-veil')].filter(each => each.checkVisibility()).length,
  stood: document.querySelectorAll('.grid-stood').length,
  inert: document.querySelectorAll('[inert]').length,
  marks: [...document.documentElement.attributes].map(each => each.name).filter(name => name.startsWith('data-grid')),
}))
// Once the pause after the last press is over
const cleared = async () => {
  await calm()
  return left()
}
const NOTHING = { cards: 0, veils: 0, stood: 0, inert: 0, marks: [] }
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

describe.skipIf(!hasPlugins)(benchSuite('the queue on the bench, over real frames'), () => {
  beforeEach(async () => {
    await open('grid-frames')
    await listen()
  })

  it('lets a waiting frame hear nothing on any step, out and back, and tells main no box of it', async () => {
    const live = await frameAt('links')
    expect(await stands('links')).toEqual(LIVE)

    await hold()
    await away(LINKS)
    expect({ at: 'put away, first frame', ...await stands('links') }).toEqual({ at: 'put away, first frame', ...GUARDED })
    await tried('put away, first frame', await frameAt('links'))
    await step(90)
    expect({ at: 'put away, half way', ...await stands('links') }).toEqual({ at: 'put away, half way', ...GUARDED })
    await tried('put away, half way', await frameAt('links'))
    await step(89)
    expect({ at: 'put away, last frame', ...await stands('links') }).toEqual({ at: 'put away, last frame', ...GUARDED })
    await tried('put away, last frame', await frameAt('links'))
    await step(2)
    expect({ at: 'waiting', ...await stands('links') }).toEqual({ at: 'waiting', ...HIDDEN })
    await tried('waiting, the queue closed', await cardAt(LINKS))
    await page().setViewportSize({ width: 1180, height: 760 })
    await drawn()
    await step(16)
    await tried('waiting, the app window resized', live)

    const button = await middleOf('[data-grid-queue]')
    await calm()
    await page().mouse.click(button.x, button.y)
    await step(1)
    expect({ at: 'opening, first frame', ...await stands('links') }).toEqual({ at: 'opening, first frame', ...GUARDED })
    await tried('opening, first frame', await frameAt('links'))
    await step(130)
    expect({ at: 'opening, half way', ...await stands('links') }).toEqual({ at: 'opening, half way', ...GUARDED })
    await tried('opening, half way', await frameAt('links'))
    await step(200)
    expect({ at: 'open', ...await stands('links') }).toEqual({ at: 'open', ...GUARDED })
    await tried('open, the pointer over its card', await cardAt(LINKS))
    // Its window is a live one, which the app window's resize resized
    await heardBy('footnotes')
    await tried('open, over the other plugin’s live frame', await frameAt('footnotes'), 'footnotes')
    expect((await stands('footnotes')).boxed).toBe(false)
    await page().setViewportSize({ width: 1280, height: 800 })
    await drawn()
    await step(16)
    expect({ at: 'open, resized', ...await stands('links') }).toEqual({ at: 'open, resized', ...GUARDED })
    await tried('open, the app window resized', await cardAt(LINKS))

    await page().keyboard.press('Escape')
    await step(60)
    expect([await queueOpen(), await stands('links')]).toEqual([false, GUARDED])
    await tried('closing by Escape, part way', await frameAt('links'))
    // Opened again and closed in the middle of its motion
    const again = await middleOf('[data-grid-queue]')
    await calm()
    await page().mouse.click(again.x, again.y)
    await step(70)
    await page().keyboard.press('Escape')
    await step(1)
    expect({ at: 'closed while it opens', ...await stands('links') }).toEqual({ at: 'closed while it opens', ...GUARDED })
    await tried('closed while it opens', await frameAt('links'))
    await step(300)
    expect({ at: 'closed', ...await stands('links') }).toEqual({ at: 'closed', ...HIDDEN })

    await calm()
    await page().mouse.click(again.x, again.y)
    await step(300)
    expect(await queueOpen()).toBe(true)
    const card = await cardAt(LINKS)
    await page().mouse.move(card.x, card.y)
    await calm()
    await page().mouse.down()
    await drawn()
    expect({ at: 'pressed', heard: await heardBy('links') }).toEqual({ at: 'pressed', heard: [] })
    await page().mouse.up()
    await drawn()
    expect({ at: 'let go', heard: await heardBy('links') }).toEqual({ at: 'let go', heard: [] })
    expect([await queueOpen(), (await windows()).includes(LINKS)]).toEqual([false, true])
    await step(1)
    expect({ at: 'back, first frame', ...await stands('links') }).toEqual({ at: 'back, first frame', ...GUARDED })
    await tried('back, first frame', await frameAt('links'))
    await step(258)
    expect({ at: 'back, last frame', ...await stands('links') }).toEqual({ at: 'back, last frame', ...GUARDED })
    await tried('back, last frame', await frameAt('links'))
    await page().mouse.move(5, 5)
    await step(5)
    await step(16)
    expect(await cleared()).toEqual(NOTHING)
    expect({ at: 'back', ...await stands('links') }).toEqual({ at: 'back', ...LIVE })
    // Main holds it let in by nothing said along the way
    expect(await page().evaluate(() => (window as unknown as Scope).letIn.filter(url => url !== null))).toEqual([])
    await free()
    await heardBy('links')
    const there = await frameAt('links')
    await calm()
    await page().mouse.click(there.x, there.y)
    expect(await heardBy('links')).toEqual(expect.arrayContaining(['pointerdown', 'mouseup', 'click']))
  })

  it('takes focus and the let-in from a frame put away while it has them, and types nothing into it or the note', async () => {
    const at = await frameAt('links')
    await page().evaluate(({ x, y }) => window.postMessage({ hetu: 'press', press: { down: true, x, y, n: 1 } }, location.origin), at)
    await calm()
    await page().mouse.click(at.x, at.y)
    await expect.poll(() => page().evaluate(() => (window as unknown as Scope).letIn.at(-1))).toMatch(/plugin=links/)
    expect(await focus()).toBe('iframe')
    const note = await noteText()
    await heardBy('links')
    await hold()
    await away(LINKS)
    expect([await focus(), await page().evaluate(() => (window as unknown as Scope).letIn.at(-1))]).toEqual(['queue', null])
    // It is told that it lost what it had, and nothing after
    expect((await heardBy('links')).filter(each => !LOST.includes(each))).toEqual([])
    await page().keyboard.type('abc')
    expect(await heardBy('links')).toEqual([])
    await free()
    await settledQueue()
    // The browser says the pointer left it no later than it is hidden
    await heardBy('links')
    await page().keyboard.type('def')
    expect([await noteText(), await heardBy('links')]).toEqual([note, []])
    await page().keyboard.press('ControlOrMeta+z')
    await settledQueue()
    expect([(await windows()).includes(LINKS), (await said())[0]]).toEqual([true, 'Undone'])
  })

  it('takes focus from a frame the person went to from another, which the page hears nothing of', async () => {
    let n = 0
    for (const plugin of ['footnotes', 'links']) {
      const at = await frameAt(plugin)
      await page().evaluate(({ x, y, n }) => window.postMessage({ hetu: 'press', press: { down: true, x, y, n } }, location.origin), { ...at, n: ++n })
      await calm()
      await page().mouse.click(at.x, at.y)
      await expect.poll(() => page().evaluate(() => (window as unknown as Scope).letIn.at(-1))).toMatch(`plugin=${plugin}`)
    }
    await away(LINKS)
    expect([await focus(), await page().evaluate(() => (window as unknown as Scope).letIn.at(-1))]).toEqual(['queue', null])
    await settledQueue()
    await heardBy('links')
    await page().keyboard.type('abc')
    expect([await heardBy('links'), (await heardBy('footnotes')).filter(each => /key|input/.test(each))]).toEqual([[], []])
  })

  it('tells a view that comes back at another size nothing of it before it stands, by an event or by its plugin’s port', async () => {
    const told = () => page().evaluate(() => (window as unknown as Scope).benchHeard.filter(each => each.startsWith('links')))
    await away(LINKS)
    await settledQueue()
    await page().setViewportSize({ width: 960, height: 640 })
    await settledQueue()
    const before = await told()
    expect(before.at(-1)).toBe('links view.hidden')
    await calm()
    await page().locator('[data-grid-queue]').click()
    await settledQueue()
    await hold()
    const card = await cardAt(LINKS)
    await calm()
    await page().mouse.click(card.x, card.y)
    for (const ms of [1, 120, 130]) {
      await step(ms)
      expect({ at: ms, heard: await heardBy('links'), told: await told(), ...await stands('links') }).toEqual({ at: ms, heard: [], told: before, ...GUARDED })
    }
    await page().mouse.move(5, 5)
    await step(20)
    await step(16)
    await free()
    await settledQueue()
    expect(await heardBy('links')).toContain('resize')
    const after = await told()
    expect([after.length, after.at(-1)]).toEqual([before.length + 1, expect.stringMatching(/^links view\.shown \d+ \d+$/)])
  })

  it('stands no view on the way where the person wants no motion, and guards those of the open queue', async () => {
    await page().emulateMedia({ reducedMotion: 'reduce' })
    await away(LINKS)
    expect(await stands('links')).toEqual(HIDDEN)
    const { x, y } = await middleOf('[data-grid-queue]')
    await calm()
    await page().mouse.click(x, y)
    await drawn()
    expect(await stands('links')).toEqual(GUARDED)
    await tried('open with no motion', await cardAt(LINKS))
    const card = await cardAt(LINKS)
    await calm()
    await page().mouse.click(card.x, card.y)
    await page().mouse.move(5, 5)
    await drawn()
    expect([await cleared(), await stands('links')]).toEqual([NOTHING, LIVE])
    await page().emulateMedia({ reducedMotion: null })
  })

  it('leaves main no let-in after a press on a card, brought back by the pointer', async () => {
    await away(LINKS)
    await settledQueue()
    await calm()
    await page().locator('[data-grid-queue]').click()
    await settledQueue()
    // The first card has focus, and the pointer that opened it is on none
    expect(await page().locator('.grid-preview').count()).toBe(1)
    const card = await cardAt(LINKS)
    // Main tells the page of each press too
    await page().evaluate(({ x, y }) => window.postMessage({ hetu: 'press', press: { down: true, x, y, n: 1 } }, location.origin), card)
    await calm()
    await page().mouse.click(card.x, card.y)
    await settledQueue()
    expect([await windows(), await focus(), await said()]).toEqual([expect.arrayContaining([LINKS]), `window ${LINKS}`, ['Links is back', true]])
    await page().keyboard.type('z')
    expect((await heardBy('links')).filter(each => /key|input|focus/.test(each))).toEqual([])
    expect(await page().evaluate(() => (window as unknown as Scope).letIn.filter(url => url !== null))).toEqual([])
  })

  it('lets no frame hear the release of a press on a card that Escape or its plugin ended', async () => {
    const instance = await instanceOf('links')
    const over = await frameAt('footnotes')
    await away(LINKS)
    for (const ended of ['Escape', 'its plugin']) {
      await settledQueue()
      await calm()
      await page().locator('[data-grid-queue]').click()
      await settledQueue()
      const card = await cardAt(LINKS)
      await page().mouse.move(card.x, card.y)
      await calm()
      await page().mouse.down()
      if (ended === 'Escape') await page().keyboard.press('Escape')
      else await page().evaluate(instance => (window as unknown as Scope).benchCall('links', 'view.close', { instance }), instance)
      await settledQueue()
      expect([ended, await queueOpen()]).toEqual([ended, false])
      await heardBy('footnotes')
      await page().mouse.move(over.x, over.y, { steps: 4 })
      await page().mouse.up()
      await drawn()
      expect({ ended, heard: (await heardBy('footnotes')).filter(each => /down|up|click|key|wheel|focus/.test(each)) }).toEqual({ ended, heard: [] })
      await page().mouse.move(5, 5)
      expect((await cleared()).marks).toEqual([])
    }
  })

  it('gives the frames the pointer back after a press whose release the page never heard', async () => {
    await away(LINKS)
    await settledQueue()
    await calm()
    await page().locator('[data-grid-queue]').click()
    await settledQueue()
    const card = await cardAt(LINKS)
    await page().mouse.move(card.x, card.y)
    await calm()
    await page().mouse.down()
    await page().keyboard.press('Escape')
    await settledQueue()
    expect([(await left()).marks, (await stands('footnotes')).boxed]).toEqual([['data-grid-press'], false])
    await released({ x: 300, y: 300 })
    await settledQueue()
    expect([(await cleared()).marks, await stands('footnotes')]).toEqual([[], LIVE])
    await page().mouse.up()
  })

  it('brings a window back by keys alone, and gives focus back to the control on Escape', async () => {
    await page().locator(`[data-grid-window="${LINKS}"] .grid-away`).focus()
    await page().keyboard.press('Enter')
    await settledQueue()
    expect(await focus()).toBe('queue')
    await page().keyboard.press('Enter')
    await settledQueue()
    expect([await queueOpen(), await focus()]).toEqual([true, `card ${LINKS}`])
    const outlined = await page().evaluate(() => {
      const { left, top, width, height } = document.querySelector('.grid-preview')!.getBoundingClientRect()
      return [left, top, width, height]
    })
    await page().keyboard.press('Escape')
    await settledQueue()
    expect([await queueOpen(), await focus()]).toEqual([false, 'queue'])
    await page().keyboard.press('Enter')
    await page().keyboard.press('Enter')
    await settledQueue()
    await calm()
    expect([(await windows()).includes(LINKS), await focus(), await left()]).toEqual([true, `window ${LINKS}`, NOTHING])
    const { x, y, width, height } = (await page().locator(`[data-grid-window="${LINKS}"]`).boundingBox())!
    expect([x, y, width, height]).toEqual(outlined)
  })

  it.each(['as it is put away', 'as the queue opens', 'with the queue open', 'as it comes back'])('leaves no card, cover or mark of a view its plugin closes %s', async when => {
    const instance = await instanceOf('links')
    const close = () => page().evaluate(instance => (window as unknown as Scope).benchCall('links', 'view.close', { instance }), instance)
    await hold()
    await away(LINKS)
    await step(60)
    if (when !== 'as it is put away') {
      await step(200)
      await step(16)
      const { x, y } = await middleOf('[data-grid-queue]')
      await calm()
      await page().mouse.click(x, y)
      await step(100)
      if (when !== 'as the queue opens') await step(300)
      if (when === 'as it comes back') {
        const card = await cardAt(LINKS)
        await calm()
        await page().mouse.click(card.x, card.y)
        await step(100)
      }
    }
    expect({ when, ...await stands('links') }).toEqual({ when, ...GUARDED })
    await close()
    await drawn()
    await step(16)
    await step(400)
    await step(16)
    expect([await cleared(), await page().locator('iframe[data-hetu-owner="links"]').count(), await queueOpen()]).toEqual([NOTHING, 0, false])
    expect((await stands('footnotes'))).toEqual(LIVE)
    await free()
  })

  it.each(['opening', 'open'])('leaves nothing of the queue when the grid gives up with it %s', async when => {
    await hold()
    await away(LINKS)
    await step(300)
    const { x, y } = await middleOf('[data-grid-queue]')
    await calm()
    await page().mouse.click(x, y)
    await step(when === 'open' ? 400 : 60)
    await page().evaluate(() => { (window as unknown as Scope).benchDoor = 'throws' })
    await page().setViewportSize({ width: 1200, height: 780 })
    await drawn()
    await step(16)
    await step(16)
    expect(await page().locator('.hetu-plain').count()).toBe(1)
    const { cards: _, ...rest } = await cleared()
    expect(rest).toEqual({ veils: 0, stood: 0, inert: 0, marks: [] })
    expect(await page().locator('[data-grid-queued]:visible, [data-grid-queue]:visible').count()).toBe(0)
    // The plain layout shows every view, the one that waited too
    expect(await stands('links')).toEqual(LIVE)
    await free()
  })

  it('stands still and guarded while the page draws no frame, and ends once it does', async () => {
    await hold()
    await away(LINKS)
    await step(60)
    // No frame for a long while, as in a hidden page, whose clock goes on
    await page().evaluate(() => { (window as unknown as Scope).held!.at += 60_000 })
    await drawn()
    await tried('no frame drawn', await frameAt('links'))
    expect(await stands('links')).toEqual(GUARDED)
    await step(1)
    expect(await stands('links')).toEqual(HIDDEN)
    await free()
  })

  it('tells no plugin that the queue is open', async () => {
    const told = () => page().evaluate(() => (window as unknown as Scope).benchHeard.filter(each => each.startsWith('file-explorer')))
    await away(FILES)
    await settledQueue()
    const before = await told()
    await calm()
    await page().locator('[data-grid-queue]').click()
    await settledQueue()
    await page().keyboard.press('Escape')
    await settledQueue()
    expect(await told()).toEqual(before)
  })
})

describe.skipIf(!hasPlugins)(benchSuite('the queue on the bench, over a frame that works against it'), () => {
  const opened = async () => {
    await open('grid-frames')
    await listen()
    await away(LINKS)
    await settledQueue()
    await calm()
    await page().locator('[data-grid-queue]').click()
    await settledQueue()
    await calm()
    await heardBy('links')
  }
  const steals = (every: number | null) => frameOf('links').evaluate(every => {
    const scope = window as unknown as { thief?: ReturnType<typeof setInterval> }
    const steal = () => {
      window.focus()
      document.querySelector('input')!.focus()
    }
    clearInterval(scope.thief)
    if (every === null) return
    steal()
    scope.thief = setInterval(steal, every)
  }, every)

  const holds = () => frameOf('links').evaluate(() => document.hasFocus())

  // hetu's own Chromium lets no frame do this but for 5 s after the person's input in it, and main drops each key headed for a frame
  // not let in. Headless Chrome has neither, so what is heard here is what the page alone can't keep from it
  it('takes focus back to the card from the waiting frame each time it asks for it, which hears keys only between the two', async () => {
    await opened()
    const note = await noteText()
    // Once and no more
    await steals(60_000)
    await expect.poll(() => heardBy('links')).toContain('focus')
    // The page's active element is the card all along, so the frame says who has focus
    await expect.poll(holds).toBe(false)
    await steals(null)
    await heardBy('links')
    await page().keyboard.type('abc')
    expect(await heardBy('links')).toEqual([])

    await steals(3)
    for (let i = 0; i < 40; i++) await page().keyboard.press('x')
    const heard = await heardBy('links')
    // Never the pointer, whatever has focus
    const card = await cardAt(LINKS)
    await page().mouse.move(card.x + 5, card.y)
    await page().mouse.move(card.x, card.y, { steps: 3 })
    await page().mouse.wheel(0, 90)
    expect([...heard, ...await heardBy('links')].filter(each => /pointer|mouse|wheel|click|touch/.test(each))).toEqual([])
    expect([await noteText(), await page().evaluate(() => (window as unknown as Scope).letIn.filter(url => url !== null))]).toEqual([note, []])
    await steals(null)
    await expect.poll(holds).toBe(false)
    expect(await focus()).toBe(`card ${LINKS}`)
    await page().keyboard.press('Enter')
    await settledQueue()
    expect((await windows()).includes(LINKS)).toBe(true)
  })

  it('uses up the leave to take focus that the person’s input gave the frame, as focus is taken back', async () => {
    await opened()
    // What a driver runs in a frame counts as the person's input there, so all of it is read in one go
    const told = await frameOf('links').evaluate(async () => {
      const may = () => navigator.userActivation.isActive
      const before = may()
      window.focus()
      document.querySelector('input')!.focus()
      const took = document.hasFocus()
      for (let i = 0; i < 100 && document.hasFocus(); i++) await new Promise(done => setTimeout(done, 10)) // The step it looks again at, up to a second in all, as it ends once focus is gone
      return { before, took, has: document.hasFocus(), after: may() }
    })
    expect(told).toEqual({ before: true, took: true, has: false, after: false })
  })

  it('says of a frame that loaded itself anew while it waits that it did, on its card and in its window once it is back', async () => {
    await opened()
    await frameOf('links').evaluate(() => { location.reload() }).catch(() => {})
    await expect.poll(() => page().locator('iframe[data-hetu-owner="links"]').count()).toBe(0)
    await expect.poll(() => page().locator('.grid-card-blank').allTextContents()).toEqual(['closed, it reloaded itself'])
    await page().keyboard.press('Enter')
    await settledQueue()
    expect([(await windows()).includes(LINKS), await page().locator('iframe[data-hetu-owner="links"]').count(), await page().locator('.hetu-down:visible').allTextContents()])
      .toEqual([true, 0, [expect.stringMatching(/^links's page loaded itself anew, so it was closed/)]])
  })
})

describe.skipIf(!hasPlugins)(benchSuite('the queue on the bench, views not opened since the start'), () => {
  it('says so on each card, mounts no frame to show one and brings it back live', async () => {
    await open('grid-queue')
    const frames = () => page().locator('iframe').count()
    await calm()
    await page().locator('[data-grid-queue]').click()
    await settledQueue()
    expect(await page().locator('.grid-card-blank').allTextContents()).toEqual(['not opened yet', 'not opened yet'])
    expect(await page().locator('[data-grid-queued]').evaluateAll(all => all.map(each => each.getAttribute('aria-label')))).toEqual(['Bring back Links, not opened yet', 'Bring back Footnotes, not opened yet'])
    expect(await frames()).toBe(0)
    const card = await cardAt(LINKS)
    await calm()
    await page().mouse.click(card.x, card.y)
    await settledQueue()
    expect([(await windows()).includes(LINKS), await focus()]).toEqual([true, `window ${LINKS}`])
    await expect.poll(frames).toBe(1)
    await listen(['links'])
    const at = await frameAt('links')
    await calm()
    await page().mouse.click(at.x, at.y)
    expect(await heardBy('links')).toEqual(expect.arrayContaining(['pointerdown', 'mouseup', 'click']))
  })

  it('takes focus from the box typed in within a view the page draws, to the control, and types nothing there while it waits', async () => {
    await open('grid-split')
    // No stand-in here draws a box to type in, so one is put in its view
    await page().evaluate(() => {
      const box = document.createElement('input')
      document.querySelector('[data-hetu-owner="links"]')!.append(box)
      box.focus()
    })
    expect(await focus()).toBe('input')
    const note = await noteText()
    await hold()
    await away(LINKS)
    const stood = () => page().evaluate(() => {
      const view = document.querySelector<HTMLElement>('[data-hetu-owner="links"]')!
      return [view.inert, view.matches('.grid-stood'), view.querySelector('input')!.value]
    })
    expect([await focus(), await stood()]).toEqual(['queue', [true, true, '']])
    await page().keyboard.type('abc')
    expect([await stood(), await noteText()]).toEqual([[true, true, ''], note])
    await free()
  })
})
