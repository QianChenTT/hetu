import { describe, expect, it } from 'vitest'
import { SAID_MS } from '../../frontend/editor/layout/grid-page/undo.ts'
import { benchSuite, hasPlugins } from './bench-page.ts'
import { type Bench, gridBench } from './grid-bench.ts'

// The dividers, the strips and the undo of the bench's grid, by a real mouse and real keys

const { page, open, settled, windows, focus, noteText, touch, released } = gridBench()

const FILES = 'file-explorer/files'
const LINKS = 'links/links'
const FOOTNOTES = 'footnotes/footnotes'
const LEFT = ':0'
const UNDO = 'ControlOrMeta+z'

const divider = (id: string) => page().locator(`[data-grid-divider="${id}"]`)
const between = (name: string) => page().locator(`[role="separator"][aria-label="Between ${name}"]`)
const middle = async (of: ReturnType<typeof between>) => {
  const { x, y, width, height } = (await of.boundingBox())!
  return { x: Math.round(x + width / 2), y: Math.round(y + height / 2) }
}
const heightOf = async (view: string) => (await page().locator(`[data-grid-window="${view}"]`).boundingBox())!.height
const closeLinks = async () => {
  const instance = await page().evaluate(view => document.querySelector<HTMLElement>(`[data-grid-window="${view}"] .grid-body`)?.dataset.of, LINKS)
  await page().evaluate(instance => (window as unknown as Bench).benchCall('links', 'view.close', { instance }), instance)
}
// Text typed in the note, so an undo or an Enter that reaches it shows
async function typed(): Promise<string> {
  await page().locator('.editor:not([hidden]) .cm-content').click()
  await page().keyboard.type('typed')
  return noteText()
}
const strip = (view: string) => page().locator(`[data-grid-strip="${view}"]`)
const widthOf = async (view: string) => (await page().locator(`[data-grid-window="${view}"]`).boundingBox())?.width ?? null
const said = () => page().evaluate(() => [document.querySelector('.grid-said')?.textContent, document.querySelector('.grid-undo') !== null])
const writes = () => page().evaluate(() => (window as unknown as Bench).benchCalls.filter(call => call === 'storage.set arrangement').length)
// Everything the grid drew, by where it stands
const layout = () => page().evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-grid-window], [data-grid-strip]')]
  .map(each => [each.dataset.gridWindow ?? `strip ${each.dataset.gridStrip}`, ...['left', 'top', 'width', 'height'].map(side => each.style.getPropertyValue(side))].join(' ')).sort())
// Drawn the same twice over a time longer than any two frames
const still = async () => {
  for (let last = '', now = ' '; now !== last;) {
    last = now
    await page().waitForTimeout(80) // The windows move by themselves, and only standing where they stood says they are done
    now = JSON.stringify(await layout())
  }
}
const dragging = () => page().evaluate(() => document.documentElement.dataset.gridDrag ?? null)

// The middle of a divider pressed and moved by so many px, the button still down
async function pull(id: string, ...by: number[]): Promise<{ x: number, y: number }> {
  const { x, y, width, height } = (await divider(id).boundingBox())!
  const from = { x: x + width / 2, y: y + height / 2 }
  await page().mouse.move(from.x, from.y)
  await page().mouse.down()
  for (const each of by) await page().mouse.move(from.x + each, from.y, { steps: 4 })
  await settled()
  return from
}

describe.skipIf(!hasPlugins)(benchSuite('the grid on the bench, its windows moved'), () => {
  it('drags a divider, the window sized with it, and takes that back by the undo key with focus on the divider', async () => {
    await open('grid-split')
    const before = await layout()
    const width = (await widthOf(FILES))!
    await pull(LEFT, 60)
    expect([await dragging(), await widthOf(FILES)]).toEqual(['row', width + 60])
    await page().mouse.up()
    await settled()
    expect([await dragging(), await widthOf(FILES), await said(), await focus()]).toEqual([null, width + 60, ['Files resized', true], `divider ${LEFT}`])
    await page().keyboard.press(UNDO)
    await still()
    await settled()
    expect(await layout()).toEqual(before)
    expect(await said()).toEqual(['Undone', false])
  })

  it('closes a window under the pointer, cut and fading at the size it had, folds it past halfway and opens it by a press', async () => {
    await open('grid-split')
    await pull(LEFT, -100, -170)
    const pane = page().locator('.hetu-surface[data-hetu-owner="file-explorer"]')
    const style = () => pane.evaluate(({ style }) => ({ width: style.width, cut: style.clipPath, fade: Number(style.opacity) }))
    const closing = await style()
    expect(closing.width).toBe('160px')
    expect(closing.cut).toMatch(/^inset\(0px 0px 0px \d+px\)$/)
    expect(closing.fade).toBeLessThan(0.5)
    await page().mouse.up()
    await still()
    expect(await strip(FILES).count()).toBe(1)
    expect([await focus(), await said()]).toEqual([`strip ${FILES}`, ['Files folded, a press opens it', true]])
    await strip(FILES).click()
    await still()
    expect([await widthOf(FILES), await focus()]).toEqual([264, `window ${FILES}`])
    expect(await style()).toEqual({ width: '260px', cut: '', fade: 0 })
  })

  it('keeps a pane at its size through a fold and an open by Enter, and tells no plugin of a size on the way', async () => {
    await open('grid-split')
    await page().evaluate(() => {
      const scope = window as unknown as { seenWidths: Set<string>, benchHeard: string[] }
      scope.seenWidths = new Set()
      const panes = [...document.querySelectorAll<HTMLElement>('.hetu-surface[data-hetu-owner="file-explorer"]')]
      new MutationObserver(() => { for (const pane of panes) if (!pane.hidden) scope.seenWidths.add(`${pane.style.width} ${pane.style.height}`) }).observe(panes[0]!, { attributes: true })
      scope.benchHeard.length = 0
    })
    const heard = () => page().evaluate(() => (window as unknown as Bench).benchHeard.splice(0).map(each => each.split(' ').slice(0, 2).join(' ')).sort())
    await divider(LEFT).focus()
    await page().keyboard.press('Enter')
    await expect.poll(focus).toBe(`strip ${FILES}`)
    await settled()
    // Footnotes stands under the note, which took the room
    expect(await heard()).toEqual(['file-explorer view.hidden', 'footnotes view.shown'])
    await page().keyboard.press('Enter')
    await still()
    await settled()
    expect(await heard()).toEqual(['file-explorer view.shown', 'footnotes view.shown'])
    expect(await page().evaluate(() => [...(window as unknown as { seenWidths: Set<string> }).seenWidths])).toHaveLength(1)
  })

  it('tells a plugin beside a drag its size once, as the drag ends, and writes once', async () => {
    await open('grid-split')
    await page().evaluate(() => { (window as unknown as Bench).benchHeard.length = 0 })
    const heard = () => page().evaluate(() => (window as unknown as Bench).benchHeard.filter(each => each.includes('view.')).length)
    await pull(LEFT, 30, 60, 90)
    expect(await heard()).toBe(0)
    await page().mouse.up()
    // Files and Footnotes, each once
    await expect.poll(heard).toBe(2)
    await expect.poll(writes).toBe(1)
    await page().waitForTimeout(700) // Past the time a write waits, as nothing says that no second one came
    expect([await heard(), await writes()]).toEqual([2, 1])
  })

  it('tells main where everything is at most once a drawn frame of a drag', async () => {
    await open('grid-crowded', '', { width: 1800, height: 1000 })
    await pull(LEFT, 5)
    await page().evaluate(() => {
      const scope = window as unknown as { told: number, drawn: number }
      Object.assign(scope, { told: 0, drawn: 0 })
      window.addEventListener('message', ({ data }) => { if ((data as { hetu?: string }).hetu === 'frames-at') scope.told++ })
      const count = () => {
        scope.drawn++
        requestAnimationFrame(count)
      }
      requestAnimationFrame(count)
    })
    const { x, y, width, height } = (await divider(LEFT).boundingBox())!
    for (let i = 0; i < 120; i++) await page().mouse.move(x + width / 2 + (i % 40), y + height / 2)
    const { told, drawn } = await page().evaluate(() => {
      const { told, drawn } = window as unknown as { told: number, drawn: number }
      return { told, drawn }
    })
    expect(told).toBeGreaterThan(5)
    expect(told).toBeLessThanOrEqual(drawn)
    await page().mouse.up()
  })

  it('calls a drag off by the undo key held down, taking nothing older back and nothing in the note', async () => {
    await open('grid-split')
    await page().locator('.editor:not([hidden]) .cm-content').click()
    await page().keyboard.type('typed')
    const text = await noteText()
    await divider(LEFT).focus()
    await page().keyboard.press('ArrowRight')
    const before = await layout()
    await pull(LEFT, 80)
    await page().keyboard.down('ControlOrMeta')
    for (let i = 0; i < 5; i++) await page().keyboard.down('z')
    await page().keyboard.up('z')
    await page().keyboard.up('ControlOrMeta')
    await still()
    expect([await layout(), (await said())[0]]).toEqual([before, 'Drag called off, nothing changed'])
    // The button still down moves nothing
    await page().mouse.move(700, 400)
    await page().mouse.up()
    await settled()
    expect([await layout(), await noteText()]).toEqual([before, text])
  })

  it('leaves the undo key to the note with focus in it, which moves no window, and takes no text back from outside it', async () => {
    await open('grid-split')
    await page().locator('.editor:not([hidden]) .cm-content').click()
    const empty = await noteText()
    await page().keyboard.type('typed')
    const text = await noteText()
    expect(text).not.toBe(empty)
    await pull(LEFT, 40)
    await page().mouse.up()
    await settled()
    const moved = await layout()
    await page().locator('.editor:not([hidden]) .cm-content').click()
    await page().keyboard.press(UNDO)
    await settled()
    expect([await noteText(), await layout()]).toEqual([empty, moved])
    await page().keyboard.press('ControlOrMeta+Shift+z')
    expect(await noteText()).toBe(text)
    // From the divider: the drag, then nothing more, and never the text
    await divider(LEFT).focus()
    await page().keyboard.press(UNDO)
    await still()
    await page().keyboard.press(UNDO)
    await settled()
    expect(await layout()).not.toEqual(moved)
    expect(await noteText()).toBe(text)
  })

  const ends: Record<string, (from: { x: number, y: number }) => Promise<unknown>> = {
    'Escape': () => page().keyboard.press('Escape'),
    // Heard with whatever the pointer does next
    'the pointer lost to the system': async from => {
      await page().evaluate(() => { document.documentElement.releasePointerCapture(1) })
      await page().mouse.move(from.x + 90, from.y)
    },
    'the app losing focus': () => page().evaluate(() => {
      document.hasFocus = () => false
      window.dispatchEvent(new Event('blur'))
    }),
    'the page out of sight': () => page().evaluate(() => document.dispatchEvent(new Event('visibilitychange'))),
    'the window resized': () => page().setViewportSize({ width: 1270, height: 800 }),
    'a plugin closing its view': closeLinks,
    'a release that was missed': from => released({ x: from.x + 90, y: from.y }),
  }
  it.each(Object.entries(ends))('ends a drag with everything as it was, and says so: %s', async (_, ends) => {
    await open('grid-split')
    const width = await widthOf(FILES)
    const from = await pull(LEFT, 80)
    await ends(from)
    await expect.poll(dragging).toBeNull()
    await still()
    expect([await widthOf(FILES), (await said())[0]]).toEqual([width, 'Drag called off, nothing changed'])
    expect(await focus()).toBe(`divider ${LEFT}`)
    // The page takes a press as before, once the button is let go
    await page().mouse.move(from.x + 200, from.y)
    await page().mouse.up()
    expect(await widthOf(FILES)).toBe(width)
    await pull(LEFT, 30)
    await page().mouse.up()
    await settled()
    expect(await widthOf(FILES)).toBe(width! + 30)
  })

  it('calls a drag off as the system cancels its pointer', async () => {
    await open('grid-split')
    const width = (await widthOf(FILES))!
    const from = await middle(divider(LEFT))
    await touch('touchStart', from)
    await touch('touchMove', { x: from.x + 80, y: from.y })
    await expect.poll(() => widthOf(FILES)).toBe(width + 80)
    await touch('touchCancel')
    await expect.poll(dragging).toBeNull()
    await still()
    expect([await widthOf(FILES), (await said())[0]]).toEqual([width, 'Drag called off, nothing changed'])
  })

  it('moves nothing of a second pointer’s drag with the first, whose own was called off', async () => {
    await open('grid-split')
    await pull(LEFT, 40)
    await closeLinks()
    await expect.poll(dragging).toBeNull()
    await still()
    const under = between('Editor and Footnotes')
    const height = await heightOf(FOOTNOTES)
    const from = await middle(under)
    await touch('touchStart', from)
    await expect.poll(dragging).toBe('column')
    // The first pointer, its button still down
    await page().mouse.move(from.x, from.y - 150, { steps: 4 })
    await settled()
    expect([await dragging(), await heightOf(FOOTNOTES)]).toEqual(['column', height])
    await touch('touchMove', { x: from.x, y: from.y - 30 })
    await expect.poll(() => heightOf(FOOTNOTES)).toBe(height + 30)
    await page().mouse.up()
    expect(await dragging()).toBe('column')
    await touch('touchEnd')
    await expect.poll(dragging).toBeNull()
    await settled()
    expect(await heightOf(FOOTNOTES)).toBe(height + 30)
  })

  // Each leaves the button by a key, so whatever is typed next is the person's next key
  const taken: Record<string, string> = { 'its button': 'Enter', 'the undo key on its button': UNDO }
  it.each(Object.entries(taken))('keeps the step while focus is on Undo and rests on the divider, never in the note: %s', async (_, key) => {
    await open('grid-split')
    const text = await typed()
    const before = await layout()
    await pull(LEFT, 60)
    await page().mouse.up()
    await settled()
    await page().locator('.grid-undo').focus()
    await page().waitForTimeout(SAID_MS + 500) // Past the time the line stays with focus elsewhere
    expect(await said()).toEqual(['Files resized', true])
    await page().keyboard.press(key)
    await still()
    await settled()
    expect([await layout(), await said(), await focus()]).toEqual([before, ['Undone', false], `divider ${LEFT}`])
    await page().keyboard.press(UNDO)
    await settled()
    expect(await noteText()).toBe(text)
  })

  it('rests on the title of a view an undo brought back, and on the divider where the step goes under focus', async () => {
    await open('grid-split')
    const text = await typed()
    await page().locator(`[data-grid-window="${LINKS}"] .grid-away`).focus()
    await page().keyboard.press('Enter')
    await still()
    await page().locator('.grid-undo').focus()
    await page().keyboard.press('Enter')
    await still()
    await expect.poll(focus).toBe(`window ${LINKS}`)
    // Too narrow for Links, which a window that grew brings back, and with that the step goes and the button with it
    await page().setViewportSize({ width: 720, height: 800 })
    await expect.poll(windows).not.toContain(LINKS)
    await pull(LEFT, -20)
    await page().mouse.up()
    await settled()
    await page().locator('.grid-undo').focus()
    await page().setViewportSize({ width: 1320, height: 800 })
    await expect.poll(async () => (await said())[1]).toBe(false)
    await settled()
    expect(await focus()).toBe(`divider ${LEFT}`)
    await page().keyboard.press(UNDO)
    await settled()
    expect(await noteText()).toBe(text)
  })

  it('rests on the bar’s title where the button goes with no divider and no other window there, never in the note', async () => {
    await open('grid-fresh')
    await typed()
    await page().locator(`[data-grid-window="${FILES}"] .grid-away`).focus()
    await page().keyboard.press('Enter')
    await still()
    await page().locator('.grid-undo').focus()
    // Stands for whatever takes it from under focus
    await page().evaluate(() => document.querySelector('.grid-undo')!.remove())
    await page().setViewportSize({ width: 1290, height: 800 })
    await settled()
    expect(await page().evaluate(() => document.activeElement!.id)).toBe('title')
  })

  it('takes the undo key on what is hetu’s own only, so a view drawn for a plugin moves no window', async () => {
    await open('grid-split')
    await pull(LEFT, 60)
    await page().mouse.up()
    await settled()
    const moved = await layout()
    // The stand-in's pane, given focus as a row of a drawn view takes it
    await page().evaluate(() => {
      const view = document.querySelector<HTMLElement>('.hetu-surface[data-hetu-owner="file-explorer"]:not([hidden])')!
      view.tabIndex = -1
      view.focus()
    })
    expect(await page().evaluate(() => document.activeElement?.closest('.hetu-surface') !== null)).toBe(true)
    await page().keyboard.press(UNDO)
    await still()
    await settled()
    expect([await layout(), (await said())[1]]).toEqual([moved, true])
    await page().locator(`[data-grid-window="${FILES}"]`).focus()
    await page().keyboard.press(UNDO)
    await still()
    expect(await said()).toEqual(['Undone', false])
  })

  it('keeps a drag let go outside the window', async () => {
    await open('grid-split')
    const from = await pull(LEFT, 60)
    const width = await widthOf(FILES)
    await page().mouse.move(from.x + 90, 900)
    await page().mouse.up()
    await still()
    expect([await dragging(), await widthOf(FILES), await focus()]).toEqual([null, width! + 30, `divider ${LEFT}`])
    await page().mouse.move(600, 300)
    await settled()
    expect(await widthOf(FILES)).toBe(width! + 30)
  })

  it('folds and opens once by an Enter held down, focus on the strip and nothing typed in the note', async () => {
    await open('grid-split')
    const text = await noteText()
    await divider(LEFT).focus()
    await page().keyboard.down('Enter')
    for (let i = 0; i < 12; i++) {
      await page().keyboard.down('Enter')
      await page().waitForTimeout(30) // The pace of a held key, past the end of the fold
    }
    expect([await strip(FILES).count(), await focus()]).toEqual([1, `strip ${FILES}`])
    await page().keyboard.up('Enter')
    await page().keyboard.press('Enter')
    expect(await focus()).toBe(`window ${FILES}`)
    await still()
    expect([await focus(), await noteText()]).toEqual([`window ${FILES}`, text])
  })

  it('leaves focus in the note when a strip is pressed, and moves it off Undo as its line goes', async () => {
    await open('grid-folded')
    await page().locator('.editor:not([hidden]) .cm-content').click()
    await strip(FOOTNOTES).click()
    await still()
    expect([await windows(), await focus()]).toEqual([['editor', FOOTNOTES, LINKS], 'note'])
    await page().locator('.grid-undo').focus()
    await page().keyboard.press('Enter')
    await still()
    expect([await strip(FOOTNOTES).count(), await focus()]).toEqual([1, `strip ${FOOTNOTES}`])
  })

  it('names each divider and says where it stands and how far it goes, beside a part folded whole too', async () => {
    await open('grid-folded')
    const said = await page().locator('[role="separator"]').evaluateAll(all => all.map(each => ['aria-label', 'aria-orientation', 'aria-valuenow', 'aria-valuemin', 'aria-valuemax'].map(name => each.getAttribute(name))))
    expect(said.map(each => each[0])).toEqual(['Between Files and Editor', 'Between Editor and Footnotes', 'Between Editor and Links'])
    for (const [, , ...values] of said) for (const value of values) expect(value).toMatch(/^\d+$/)
    // The strips are the stops there
    expect(await page().locator('[role="separator"]').evaluateAll(all => all.map(each => (each as HTMLElement).tabIndex))).toEqual([-1, -1, 0])
  })

  it('folds at once for a person who asked for no motion', async () => {
    await page().emulateMedia({ reducedMotion: 'reduce' })
    try {
      await open('grid-split')
      await divider(LEFT).focus()
      await page().keyboard.press('Enter')
      expect([await strip(FILES).count(), await page().locator('[data-grid-ghost]').count(), await focus()]).toEqual([1, 0, `strip ${FILES}`])
    } finally {
      await page().emulateMedia({ reducedMotion: null })
    }
  })

  it('keeps the note’s text where it stands as a window beside it folds, and centres it by a drag', async () => {
    await open('grid-split', '', { width: 1600, height: 800 })
    const left = () => page().locator('.editor:not([hidden]) .cm-content').evaluate(text => Math.round(text.getBoundingClientRect().left))
    const before = await left()
    await page().locator('.editor:not([hidden]) .cm-content').click()
    await divider(LEFT).focus()
    await page().keyboard.press('Enter')
    await still()
    expect(await left()).toBe(before)
    await strip(FILES).click()
    await still()
    await pull(LEFT, 60)
    await page().mouse.up()
    await settled()
    expect(await left()).toBe(before + 30)
  })
})
