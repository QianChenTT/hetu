// Real text on the driven build with the shipped plugins: where it sits in every case and that it covers what it sits
// on. The boxes are read from the page and the least box is written out here in numbers, so a change to the product's
// own arithmetic shows. One instance walks every case, the dividers and the window's size moving between them
import type { Page } from 'playwright'
import { describe, expect, it } from 'vitest'
import { start, until, type Instance } from './instance.ts'
import { readState } from './state.ts'
import { current, note, openFromFiles, shownNote, sizeWindow, step, typeInNote } from './journeys/steps.ts'

type Box = { left: number, top: number, width: number, height: number }

const EDITOR = '[data-hetu-editor]:not([hidden])'
const LEFT = 'Resize left side'
const BOTTOM = 'Resize bottom panel'

// The least box Real text takes over the editor: 320 by 200 px or 40% by 50% of the stage, the larger on each side.
// Either side short of it and Real text takes the whole stage
const least = (stage: Box) => ({ width: Math.max(320, stage.width * 0.4), height: Math.max(200, stage.height * 0.5) })

async function boxOf(editor: Page, selector: string): Promise<Box> {
  const box = await editor.locator(selector).boundingBox()
  if (box === null) throw new Error(`${selector} isn't drawn`)
  return { left: box.x, top: box.y, width: box.width, height: box.height }
}

const near = (a: Box, b: Box) => (['left', 'top', 'width', 'height'] as const).every(side => Math.abs(a[side] - b[side]) <= 1)

// Waits for Real text to be drawn at the box wanted, which follows the layout by a frame, then says both when it isn't.
// A wait in which either box was never read says that
async function sitsAt(editor: Page, wanted: () => Promise<Box>, what: string): Promise<Box> {
  let read: { got: Box, want: Box } | null = null
  await until(async () => {
    read = { got: await boxOf(editor, '#raw'), want: await wanted() }
    return near(read.got, read.want)
  }, what).catch((error: unknown) => {
    const last = read as { got: Box, want: Box } | null
    if (last === null) throw new Error(`${what}: a box was never read`, { cause: error })
    expect(last.got, what).toEqual(last.want)
    throw error
  })
  return read!.got
}
const overEditor = (editor: Page, what: string) => sitsAt(editor, () => boxOf(editor, EDITOR), `Real text over the editor's box, ${what}`)
const overStage = (editor: Page, what: string) => sitsAt(editor, () => boxOf(editor, '#stage'), `Real text over the whole stage, ${what}`)

// The points of a box, a grid from just inside one edge to just inside the other, where something else than Real text
// would take a press
const uncovered = (editor: Page, box: Box) => editor.evaluate(({ left, top, width, height }) => {
  const along = (start: number, size: number) => Array.from({ length: 9 }, (_, at) => start + 1 + (size - 2) * at / 8)
  return along(top, height).flatMap(y => along(left, width).flatMap(x => {
    const hit = document.elementFromPoint(x, y)
    return hit?.closest('#raw') ? [] : [`${Math.round(x)},${Math.round(y)} hits ${hit?.tagName}.${hit?.className}`]
  }))
}, box)

// What stands beside the editor: the bar, the tabs and the shown views, each still taking a press at its middle and
// none under Real text
const beside = (editor: Page) => editor.evaluate(() => {
  const raw = document.querySelector('#raw')!.getBoundingClientRect()
  const shown = [...document.querySelectorAll<HTMLElement>('#bar, #stage [data-hetu-view], #stage [data-hetu-tab]')].filter(each => each.checkVisibility() && each.getBoundingClientRect().width > 0)
  return {
    names: shown.map(each => each.id === 'bar' ? 'bar' : each.dataset.hetuOwner ?? 'tab'),
    covered: shown.flatMap(each => {
      const box = each.getBoundingClientRect()
      const over = Math.min(box.right, raw.right) - Math.max(box.left, raw.left) > 1 && Math.min(box.bottom, raw.bottom) - Math.max(box.top, raw.top) > 1
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
      return over || !(hit === each || each.contains(hit)) ? [each.dataset.hetuOwner ?? each.dataset.hetuTab ?? each.id] : []
    }),
  }
})

async function covers(editor: Page): Promise<void> {
  expect(await uncovered(editor, await boxOf(editor, '#raw')), 'points of Real text that something else takes').toEqual([])
}

async function openRaw(instance: Instance, editor: Page): Promise<void> {
  await instance.press(editor, 'Mod+/')
  await until(() => editor.locator('#raw').isVisible(), 'Real text')
}
async function closeRaw(instance: Instance, editor: Page): Promise<void> {
  await instance.press(editor, 'Escape')
  await until(async () => !(await editor.locator('#raw').isVisible()), 'Real text closed')
}

// Drags a divider so the editor's box loses this many pixels on the side the divider moves, or gains them when negative.
// A press on a divider that travels 4 px or less is a click and moves nothing, so a smaller step is two drags: back past
// it, then on
async function shrinkEditor(instance: Instance, editor: Page, divider: typeof LEFT | typeof BOTTOM, by: number): Promise<void> {
  if (by !== 0 && Math.abs(by) <= 4) {
    await shrinkEditor(instance, editor, divider, -10)
    return shrinkEditor(instance, editor, divider, by + 10)
  }
  const side = divider === LEFT ? 'width' : 'height'
  const locator = editor.locator(`#base .hetu-divider[aria-label="${divider}"]`)
  const before = await boxOf(editor, EDITOR)
  await instance.drag(locator, divider === LEFT ? { x: by, y: 0 } : { x: 0, y: -by })
  await until(async () => Math.abs((await boxOf(editor, EDITOR))[side] - (before[side] - by)) < 1, `the editor's ${side} ${by} px less after ${divider}`)
}

// Both sides of a threshold on one side of the box: just at the least the editor's box is kept, a pixel under it the
// whole stage is taken. Leaves the editor a pixel under
async function threshold(instance: Instance, editor: Page, divider: typeof LEFT | typeof BOTTOM): Promise<void> {
  const side = divider === LEFT ? 'width' : 'height'
  const floor = least(await boxOf(editor, '#stage'))[side]
  await shrinkEditor(instance, editor, divider, Math.floor((await boxOf(editor, EDITOR))[side] - floor))
  const at = (await boxOf(editor, EDITOR))[side]
  expect(at - floor, `the editor's ${side} at the least`).toBeGreaterThanOrEqual(0)
  expect(at - floor, `the editor's ${side} at the least`).toBeLessThan(1)
  await overEditor(editor, `its ${side} ${at} px with the least ${floor}`)
  await shrinkEditor(instance, editor, divider, 1)
  await overStage(editor, `the editor's ${side} ${at - 1} px with the least ${floor}`)
}

// The stage once the window has the size
async function resize(instance: Instance, editor: Page, width: number, height: number): Promise<Box> {
  await sizeWindow(instance, editor, width, height)
  return boxOf(editor, '#stage')
}

describe('Real text on the driven build', () => {
  it('sits over the editor\'s box, follows it, takes the whole stage with no box to sit on and covers what it sits on', async context => {
    const instance = await start(context, { seeded: true })
    const editor = await instance.editor()
    await step(instance, state => (state.files?.rows?.length ?? 0) > 0)

    // No note open
    await openRaw(instance, editor)
    await overStage(editor, 'with no note open')
    await covers(editor)
    await closeRaw(instance, editor)

    // Over the editor, the views beside it clear of it, its text the note's with what isn't saved yet
    await openFromFiles(instance, editor, note(2))
    const typed = current(await typeInNote(instance, editor, 'UNSAVED '))!.text!
    await openRaw(instance, editor)
    const first = await overEditor(editor, 'as the window opens')
    expect(first, 'the editor\'s box, not the stage').not.toEqual(await boxOf(editor, '#stage'))
    await covers(editor)
    expect(await editor.locator('#raw-text').textContent()).toBe(typed)
    const views = await beside(editor)
    for (const owner of ['bar', 'file-explorer', 'tab']) expect(views.names).toContain(owner)
    expect(views.covered, 'beside the editor, under Real text').toEqual([])

    // It follows the box a divider moves, then both sides of each share's threshold
    await shrinkEditor(instance, editor, LEFT, 60)
    const followed = await overEditor(editor, 'after the left side grew')
    expect(Math.round(first.width - followed.width)).toBe(60)
    const start0 = await boxOf(editor, EDITOR)
    expect(least(await boxOf(editor, '#stage')).width, 'the share is the least width here').toBeGreaterThan(320)
    await threshold(instance, editor, LEFT)
    await covers(editor)
    // Over the whole stage it covers the dividers too, so it closes for the drag back
    await closeRaw(instance, editor)
    await shrinkEditor(instance, editor, LEFT, Math.floor((await boxOf(editor, EDITOR)).width - start0.width))
    await openRaw(instance, editor)
    await overEditor(editor, 'wide enough again')
    const tall = await boxOf(editor, EDITOR)
    expect(least(await boxOf(editor, '#stage')).height, 'the share is the least height here').toBeGreaterThan(200)
    await threshold(instance, editor, BOTTOM)
    await covers(editor)
    await closeRaw(instance, editor)
    await shrinkEditor(instance, editor, BOTTOM, Math.floor((await boxOf(editor, EDITOR)).height - tall.height))
    await openRaw(instance, editor)
    await overEditor(editor, 'tall enough again')
    await closeRaw(instance, editor)

    // A view in front in the main column, where the editor was
    const state = await readState(instance)
    const title = state.tabs.find(tab => tab.text.startsWith('note-history · '))
    if (title === undefined) throw new Error(`no History tab among ${state.tabs.map(tab => tab.text).join(', ')}`)
    const tab = editor.locator(`#stage [data-hetu-tab="${title.instance}"]`)
    const [from, to] = [await boxOf(editor, `#stage [data-hetu-tab="${title.instance}"]`), await boxOf(editor, EDITOR)]
    await instance.drag(tab, { x: to.left + to.width / 2 - from.left - from.width / 2, y: to.top + to.height / 2 - from.top - from.height / 2 })
    await until(async () => !(await editor.locator(EDITOR).isVisible()), 'the view in front of the editor')
    await openRaw(instance, editor)
    await overStage(editor, 'with a view in front in the main column')
    await covers(editor)
    expect(await editor.locator('#raw-text').textContent()).toBe(typed)
    await closeRaw(instance, editor)
    // Back to the note by its tab
    const noteTab = (await readState(instance)).tabs.find(each => each.text.startsWith(note(2)))!
    await instance.click(editor.locator(`#stage [data-hetu-tab="${noteTab.instance}"]`))
    await until(() => shownNote(editor).isVisible(), 'the note in front again')

    // A window small enough that the pixels are the least, not the share. Height first: a box over the share and under
    // 200 px takes the stage. The window is wide enough that the editor's box stays over the least width with a view on
    // each side, so only its height decides
    const low = await resize(instance, editor, 1000, 450)
    expect(least(low).height, 'the pixels are the least height here').toBe(200)
    expect((await boxOf(editor, EDITOR)).width, 'the editor\'s box over the least width here').toBeGreaterThan(least(low).width)
    await shrinkEditor(instance, editor, BOTTOM, Math.floor((await boxOf(editor, EDITOR)).height - 201))
    await openRaw(instance, editor)
    await overEditor(editor, 'a box of just over 200 px tall')
    await threshold(instance, editor, BOTTOM)
    await covers(editor)
    await closeRaw(instance, editor)

    // Width: at 780 px 40% is 312, so 320 is the least. The left side gives up 130 px first, so with a view on each side
    // the editor starts wider than that. The main column stops at 320, so a drag reaches the threshold from above only,
    // and at it the editor's box is kept
    await shrinkEditor(instance, editor, LEFT, -130)
    const slim = await resize(instance, editor, 780, 600)
    expect(least(slim).width, 'the pixels are the least width here').toBe(320)
    const wide = (await boxOf(editor, EDITOR)).width
    expect(wide, 'the editor\'s box over the least width before the drag').toBeGreaterThan(320)
    await shrinkEditor(instance, editor, LEFT, Math.floor(wide - 320))
    expect((await boxOf(editor, EDITOR)).width).toBe(320)
    await openRaw(instance, editor)
    await overEditor(editor, 'a box of 320 px wide')
    await covers(editor)
    await closeRaw(instance, editor)
    await instance.quit()
  })
})
