import { expect, it, type TestContext } from 'vitest'
import type { Enter } from '../../api/ui.ts'
import { OPEN_GRACE_MS, OPEN_HOLD_MS } from '../../api/ui-limits.ts'
import { ENTER_WAIT_MS } from '../../frontend/editor/row-enter.ts'
import type { Ask, Heard, ProbeLink } from './drawer-probe.ts'

// The drawer as the probe plugin meets it: what its frame asks, what its worker asks and hears, each answer read
// through the plugin's own port. The probe lists the notes at the top and in own/, reads own/ and reads the others
// through ui.read, so a.md, c.md and z.md reach it only once the human opened them and hidden/x.md, which it neither
// lists nor reads, never. A side starts with notes, the probe running and its frame loaded
const picture = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30"/></svg>'
export const notes = { 'Welcome.md': 'welcome', 'a.md': 'alpha', 'c.md': 'gamma', 'z.md': 'zeta', 'own/b.md': 'see [beta](d.md) or [[wiki]] text[^1]', 'own/d.md': 'delta', 'own/e.md': 'epsilon', 'own/t.md': '---\n- [ ] meta\n---\n\n- [ ] one\n  1. [X] two\n\n> - [ ] three\n\n```\n- [ ] fenced\n```\ntext - [ ] four\n', 'own/u.md': 'top\n\n| a | *b* |\n|---|--:|\n| [c](d.md) |\n| 1 | 2 | 3 |\n\n> | q |\n> |---|\n\n```\n| f |\n|---|\n```\n\n| no | table |\n', 'own/i.md': 'top\n\n![one](p.svg) and ![two](/own/p.svg)\n\n![no](../hidden/p.svg) ![web](https://a.b/p.svg) ![out](../../p.svg) ![note](b.md)\n', 'own/p.svg': picture, 'hidden/p.svg': picture, 'hidden/x.md': 'hidden' }

export type DrawerSide = {
  // The human pressed in the probe's frame, holding the press holdMs before the release, or anywhere else on the page
  press(where: 'frame' | 'elsewhere', holdMs?: number): Promise<void>
  // The human clicked the middle of the probe's first link in own/b.md, on screen, with Ctrl, Cmd on macOS, or plainly
  linkClick(how: 'mod' | 'plain'): Promise<void>
  // The boxes drawn in the note in front, whether each is checked, in the order of the text
  boxes(): Promise<boolean[]>
  // The human clicked the nth of them, with Ctrl, Cmd on macOS, or plainly
  boxClick(nth: number, how: 'mod' | 'plain'): Promise<void>
  // The tables drawn in the note in front, the text of each row's cells, in the order of the text
  tables(): Promise<string[][][]>
  // The human clicked the first cell of the nth of them plainly, or the note's first line, which no table is in
  tableClick(nth: number): Promise<void>
  // The words of each picture drawn in the note in front, in the order of the text, and a plain click on the nth
  images(): Promise<string[]>
  imageClick(nth: number): Promise<void>
  topClick(): Promise<void>
  // The path of the note in front
  front(): Promise<string | null>
  // The notes the human opened, as a plugin reading them through ui.read alone reaches them
  humanPaths(): Promise<string[]>
  // The human pressed Enter wherever focus is
  enter(): Promise<void>
  // The human clicked in the probe's frame, whose click asks to open each path, with the ask and the press, or the
  // release of one held holdMs, reaching the page so close that either may come first
  lateClick(paths: string[], holdMs?: number): Promise<void>
  // The human pressed in the probe's frame as press does, its click asking to open each path from the frame's own
  // handler, as a control in a plugin's frame asks the moment it is clicked
  pressOpening(paths: string[], holdMs?: number): Promise<void>
  // The same press, its click posting data to the worker from the frame's own handler
  pressPosting(data: unknown): Promise<void>
  // The human pressed Enter wherever focus is, a keydown reaching the probe's frame asking to open each path from the
  // frame's own handler
  enterOpening(paths: string[]): Promise<void>
  // The human pressed the shortcut the probe's finder declares, or Escape, wherever focus is but in a frame
  shortcut(): Promise<void>
  escape(): Promise<void>
  // The human typed the text in the finder's input, which has focus, or pressed Enter in it
  typeIn(text: string): Promise<void>
  enterIn(): Promise<void>
  // Where focus is: the note, the finder's input, the finder itself or none of them
  focusAt(): Promise<'note' | 'input' | 'view' | null>
  // What the frame's script does through @hetu/sdk/frame
  frameOpen(path: string): Promise<void>
  framePost(data: unknown): Promise<void>
  frameReceived(): Promise<unknown[]>
  dragToken(path: string): Promise<string | null>
  // What the worker asks through its port, a refusal as { refused: code }
  ask(ask: Ask): Promise<unknown>
  // Time passing for the press credit: a fake clock moved on, or a real wait
  wait(ms: number): Promise<void>
}
export type MakeDrawer = (context: TestContext) => Promise<DrawerSide>

const paths = (side: DrawerSide) => side.ask({ op: 'paths' }) as Promise<string[]>
const heardOf = (side: DrawerSide) => side.ask({ op: 'heard' }) as Promise<Heard>
const refused = (code: string) => ({ refused: code })

// Polls until read answers what is wanted, then checks it once more so a miss names what it last read
async function until<T>(read: () => Promise<T>, wanted: T): Promise<void> {
  // performance's clock, since a fake side moves Date
  for (const end = performance.now() + 10_000; performance.now() < end; await new Promise(resolve => setTimeout(resolve, 50))) {
    if (JSON.stringify(await read()) === JSON.stringify(wanted)) return
  }
  expect(await read()).toEqual(wanted)
}

// What reached the probe once the steps before had their turn: a fresh press and an open of z.md its click asked, after
// them on the same port, must reach it too, so an earlier open that reached nothing was taken and not still on its way. An open still waiting for its press is
// given time to end first, so the fresh press is never that one's
async function reached(side: DrawerSide, wanted: string[]): Promise<void> {
  await side.wait(OPEN_HOLD_MS + 200)
  await side.pressOpening(['z.md'])
  await until(() => paths(side), [...wanted, 'z.md'].sort())
}

// Links over own/b.md's text: in its Markdown link, over more than it, over its wikilink, its footnote and its text
const spans = { inside: [5, 9], target: [10, 16], wide: [4, 18], wiki: [22, 26], footnote: [33, 37], words: [29, 33] } as const
const over = (span: keyof typeof spans, id = 'a'): ProbeLink => ({ id, from: spans[span][0], to: spans[span][1] })

// own/b.md open in the background and in front, since no note is, with the probe's links, a click on one opening each path
async function linked(side: DrawerSide, links: ProbeLink[], opens: string[]): Promise<void> {
  expect(await side.ask({ op: 'open', path: 'own/b.md' })).toBeNull()
  await until(() => paths(side), ['own/b.md'])
  expect(await side.ask({ op: 'link', path: 'own/b.md', links, opens })).toBeNull()
  await until(() => side.front(), 'own/b.md')
}

// own/t.md's tasks and what only looks like one: in its frontmatter, its fence and its text
const text = notes['own/t.md']
const spanOf = (words: string, width = 6): [number, number] => [text.indexOf(words), text.indexOf(words) + width]
const tasks = [spanOf('- [ ] one'), spanOf('1. [X] two', 7), spanOf('- [ ] three')]
const looks = [spanOf('- [ ] meta'), spanOf('- [ ] fenced'), spanOf('- [ ] four'), spanOf('[ ] one', 4)]

// own/t.md open in front with the probe's task marks
async function tasked(side: DrawerSide, ranges: [number, number][]): Promise<void> {
  expect(await side.ask({ op: 'open', path: 'own/t.md' })).toBeNull()
  await until(() => paths(side), ['own/t.md'])
  expect(await side.ask({ op: 'task', path: 'own/t.md', ranges })).toBeNull()
  await until(() => side.front(), 'own/t.md')
}

// own/u.md's tables and what only looks like one: in its fence, its text and more or less than a table
const grids = notes['own/u.md']
const endOf = (words: string) => grids.indexOf(words) + words.length
const first: [number, number] = [grids.indexOf('| a |'), endOf('| 1 | 2 | 3 |')]
const quoted: [number, number] = [grids.indexOf('| q |'), endOf('> |---|')]
const noTables: [number, number][] = [
  [0, grids.length], [grids.indexOf('| f |'), endOf('| f |\n|---|')], [grids.indexOf('| no'), endOf('table |')], [first[0], first[1] - 1], [first[0] - 1, first[1]], [first[0], quoted[1]],
]

// own/u.md open in front with the probe's table marks
async function tabled(side: DrawerSide, ranges: [number, number][]): Promise<void> {
  expect(await side.ask({ op: 'open', path: 'own/u.md' })).toBeNull()
  await until(() => paths(side), ['own/u.md'])
  expect(await side.ask({ op: 'table', path: 'own/u.md', ranges })).toBeNull()
  await until(() => side.front(), 'own/u.md')
}

// own/i.md's pictures: two the probe reads, then one it can't read, one on the web, one outside the notes folder and a note
const album = notes['own/i.md']
const pictures = [...album.matchAll(/!\[\w+\]\([^)]*\)/g)].map((found): [number, number] => [found.index, found.index + found[0].length])

// own/i.md open in front with the probe's image marks
async function pictured(side: DrawerSide, ranges: [number, number][]): Promise<void> {
  expect(await side.ask({ op: 'open', path: 'own/i.md' })).toBeNull()
  await until(() => paths(side), ['own/i.md'])
  expect(await side.ask({ op: 'image', path: 'own/i.md', ranges })).toBeNull()
  await until(() => side.front(), 'own/i.md')
}

// The notes the human opened once the steps before had their turn, a fresh press and an open of z.md its click asked,
// told after them
async function humanOnly(side: DrawerSide, wanted: string[]): Promise<void> {
  await side.wait(OPEN_HOLD_MS + 200)
  await side.pressOpening(['z.md'])
  await until(() => side.humanPaths(), [...wanted, 'z.md'].sort())
}

export function drawerCases(make: MakeDrawer): void {
  // X1: the open a frame asks right after the human's press is theirs, so ui.read reaches the note
  it('counts the frame\'s open right after a press in it as the human\'s, the note then reached through ui.read, and nothing at the start', async context => {
    const side = await make(context)
    expect(await paths(side)).toEqual([])
    expect(await side.ask({ op: 'read', path: 'Welcome.md' })).toBeNull()
    await side.pressOpening(['a.md'])
    await until(() => paths(side), ['a.md'])
    expect(await side.ask({ op: 'read', path: 'a.md' })).toBe('alpha')
    expect((await heardOf(side)).opened).toBe(1)
    await reached(side, ['a.md'])
  })

  // X1: with no press the open is the plugin's own, in the background where its luoshu.read reaches and nowhere else
  it('opens a frame\'s open with no press as the plugin\'s own, only where its luoshu.read reaches', async context => {
    const side = await make(context)
    await side.frameOpen('a.md')
    await side.frameOpen('own/b.md')
    await reached(side, ['own/b.md'])
  })

  // X1: the worker's editor.open is never the human's and leaves the press to the frame
  it('takes the worker\'s editor.open as the plugin\'s own, refusing a note it only lists and spending no press', async context => {
    const side = await make(context)
    expect(await side.ask({ op: 'open', path: 'a.md' })).toEqual(refused('not-granted'))
    // One press sets off the whole chain in the page, so no harness step runs inside the grace: the frame posts, the
    // worker opens own/b.md and posts back, then the frame asks for a.md
    await side.pressPosting({ open: 'own/b.md', next: 'a.md' })
    await until(() => paths(side), ['a.md', 'own/b.md'])
    expect((await heardOf(side)).opens).toEqual([null])
    await until(() => side.humanPaths(), ['a.md'])
    // The worker's open right after a press is refused the same way, inside the grace
    await side.pressPosting({ open: 'c.md' })
    await until(async () => (await heardOf(side)).opens, [null, 'not-granted'])
    await reached(side, ['a.md', 'own/b.md'])
  })

  it('counts no human open of a note the plugin neither lists nor reads', async context => {
    const side = await make(context)
    await side.pressOpening(['hidden/x.md'])
    await reached(side, [])
  })

  it('counts one open for each press', async context => {
    const side = await make(context)
    await side.pressOpening(['a.md', 'c.md'])
    await reached(side, ['a.md'])
  })

  it(`counts no open past ${OPEN_GRACE_MS} ms after the press, and a held press from its release`, async context => {
    // D-740's grace, shared by both sides through core/api
    expect(OPEN_GRACE_MS).toBe(500)
    const side = await make(context)
    await side.press('frame')
    await side.wait(OPEN_GRACE_MS + 200)
    await side.frameOpen('a.md')
    await reached(side, [])
    await side.pressOpening(['c.md'], OPEN_GRACE_MS + 300)
    await until(() => paths(side), ['c.md', 'z.md'])
  })

  // The press and the frame's ask reach the page on paths of their own
  it('counts a press that comes just after the open it asked, once', async context => {
    expect(OPEN_HOLD_MS).toBe(50)
    const side = await make(context)
    await side.lateClick(['a.md', 'c.md'])
    await until(() => paths(side), ['a.md'])
    expect(await side.ask({ op: 'read', path: 'a.md' })).toBe('alpha')
    await reached(side, ['a.md'])
  })

  it('counts a held press whose release comes just after the open it asked, once', async context => {
    const side = await make(context)
    await side.lateClick(['a.md', 'c.md'], OPEN_GRACE_MS + 300)
    await until(() => paths(side), ['a.md'])
    await reached(side, ['a.md'])
  })

  it('counts no press in the frame for an open that came after a press elsewhere and waited past the hold', async context => {
    const side = await make(context)
    await side.press('elsewhere')
    await side.frameOpen('a.md')
    await side.wait(OPEN_HOLD_MS + 200)
    await side.pressOpening(['c.md'])
    await until(() => paths(side), ['c.md'])
    await reached(side, ['c.md'])
  })

  it('counts no open after a later press outside the frame', async context => {
    const side = await make(context)
    await side.press('frame')
    await side.press('elsewhere')
    await side.frameOpen('a.md')
    await reached(side, [])
  })

  it('counts Enter as a press only in the frame holding focus from a press', async context => {
    const side = await make(context)
    await side.press('frame')
    await side.wait(OPEN_GRACE_MS + 200)
    await side.enterOpening(['a.md'])
    await until(() => paths(side), ['a.md'])
    await side.press('elsewhere')
    await side.enter()
    await side.frameOpen('c.md')
    await reached(side, ['a.md'])
  })

  // The human's own click on the plugin's link mark inside a Markdown link gives its worker one open
  it('brings the worker\'s editor.open right after a Ctrl or Cmd click on its mark in a Markdown link to the front, once each click and not as the human\'s', async context => {
    const side = await make(context)
    await linked(side, [over('inside'), over('target', 'b')], ['own/d.md', 'own/e.md'])
    await side.linkClick('mod')
    await until(() => side.front(), 'own/d.md')
    await until(async () => (await heardOf(side)).opens, [null, null])
    expect((await heardOf(side)).links).toEqual(['a'])
    await until(() => paths(side), ['own/b.md', 'own/d.md', 'own/e.md'])
    await side.wait(OPEN_HOLD_MS + 200)
    expect(await side.front()).toBe('own/d.md')
    await humanOnly(side, [])
  })

  it('gives a link click no open past the grace, after a press elsewhere or in the frame nor any of the frame\'s own', async context => {
    const side = await make(context)
    await linked(side, [over('inside')], [])
    await side.linkClick('mod')
    await side.wait(OPEN_GRACE_MS + 200)
    await side.ask({ op: 'open', path: 'own/d.md' })
    for (const where of ['elsewhere', 'frame'] as const) {
      await side.linkClick('mod')
      await side.press(where)
      await side.ask({ op: 'open', path: 'own/d.md' })
    }
    await side.linkClick('mod')
    await side.frameOpen('own/e.md')
    await until(() => paths(side), ['own/b.md', 'own/d.md', 'own/e.md'])
    expect((await heardOf(side)).links).toEqual(['a', 'a', 'a', 'a'])
    await side.wait(OPEN_HOLD_MS + 200)
    expect(await side.front()).toBe('own/b.md')
    await humanOnly(side, [])
  })

  it('gives a link click no open on a tie, a plain click or once an open was refused, which it only lists', async context => {
    const side = await make(context)
    await linked(side, [over('inside'), over('inside', 'b')], ['own/d.md'])
    await side.linkClick('mod')
    await side.ask({ op: 'open', path: 'own/d.md' })
    await side.ask({ op: 'link', path: 'own/b.md', links: [over('inside')], opens: ['a.md', 'own/e.md'] })
    await side.linkClick('plain')
    await side.ask({ op: 'open', path: 'own/d.md' })
    expect((await heardOf(side)).links).toEqual([])
    await side.linkClick('mod')
    await until(async () => (await heardOf(side)).opens, ['not-granted', null])
    await side.wait(OPEN_HOLD_MS + 200)
    expect(await side.front()).toBe('own/b.md')
    await humanOnly(side, [])
  })

  it('gives a click on a mark over a wikilink, a footnote, plain text, more than the Markdown link or the whole note no open, laid as the click comes too', async context => {
    const side = await make(context)
    await linked(side, [], ['own/d.md'])
    const whole: ProbeLink = { id: 'a', from: 0, to: notes['own/b.md'].length }
    const marks = [over('wiki'), over('footnote'), over('words'), over('wide'), whole]
    for (const [nth, mark] of marks.entries()) {
      const laid = side.ask({ op: 'link', path: 'own/b.md', links: [mark], opens: ['own/d.md'] })
      await side.linkClick('mod')
      expect(await laid).toBeNull()
      await until(async () => (await heardOf(side)).opens.length, nth + 1)
      expect(await side.ask({ op: 'link', path: 'own/b.md', links: [], opens: [] })).toBeNull()
    }
    expect((await heardOf(side)).links).toEqual(['a', 'a', 'a', 'a', 'a'])
    await side.wait(OPEN_HOLD_MS + 200)
    expect(await side.front()).toBe('own/b.md')
    await humanOnly(side, [])
  })

  it('draws a box only for a task mark on exactly a task of the parse, refusing no other', async context => {
    const side = await make(context)
    await tasked(side, [[0, text.length], ...tasks, ...tasks, ...looks, ...tasks.map(([from, to]): [number, number] => [from, to + 1]), [tasks[0]![0], tasks[0]![1] - 1]])
    await until(() => side.boxes(), [false, true, false])
    await tasked(side, [tasks[2]!])
    await until(() => side.boxes(), [false])
    await tasked(side, looks)
    await until(() => side.boxes(), [])
  })

  it('turns a box on a plain click, told to the worker as a change of one character, and on no click with Ctrl or Cmd', async context => {
    const side = await make(context)
    await tasked(side, tasks)
    await until(() => side.boxes(), [false, true, false])
    await side.boxClick(0, 'mod')
    await side.boxClick(1, 'plain')
    await until(() => side.boxes(), [false, false, false])
    await side.boxClick(2, 'plain')
    await until(() => side.boxes(), [false, false, true])
    await side.boxClick(2, 'plain')
    await side.boxClick(0, 'plain')
    await until(() => side.boxes(), [true, false, false])
    expect(await side.ask({ op: 'read', path: 'own/t.md' })).toBe(text.replace('- [ ] one', '- [x] one').replace('[X]', '[ ]'))
    const turned = (at: number, to: string) => [at, [1, to], text.length - at - 1]
    const at = tasks.map(([, to]) => to - 3)
    await until(async () => (await heardOf(side)).changes, [turned(at[1]!, ' '), turned(at[2]!, 'x'), turned(at[2]!, ' '), turned(at[0]!, 'x')])
    expect((await heardOf(side)).links).toEqual([])
  })

  it('draws a table only for a table mark on exactly a table of the parse, its cells from the text, refusing no other', async context => {
    const side = await make(context)
    const cells = [[['a', 'b'], ['c', ''], ['1', '2']], [['q']]]
    await tabled(side, [...noTables, first, quoted, first])
    await until(() => side.tables(), cells)
    await tabled(side, [quoted])
    await until(() => side.tables(), cells.slice(1))
    await tabled(side, noTables)
    await until(() => side.tables(), [])
  })

  it('shows a table\'s Markdown on a plain click until the caret leaves it, the note unchanged and nothing told to the worker', async context => {
    const side = await make(context)
    await tabled(side, [first, quoted])
    const both = [[['a', 'b'], ['c', ''], ['1', '2']], [['q']]]
    await until(() => side.tables(), both)
    await side.tableClick(0)
    await until(() => side.tables(), both.slice(1))
    await side.tableClick(0)
    await until(() => side.tables(), both.slice(0, 1))
    await side.topClick()
    await until(() => side.tables(), both)
    expect(await side.ask({ op: 'read', path: 'own/u.md' })).toBe(grids)
    expect(await heardOf(side)).toMatchObject({ changes: [], links: [] })
  })

  it('draws a picture only for an image mark on exactly an image of the parse whose file the plugin reads, refusing no other', async context => {
    const side = await make(context)
    const [[from, to]] = pictures as [[number, number]]
    await pictured(side, [...pictures, ...pictures, [from, to + 1], [from + 1, to], [0, album.length]])
    await until(() => side.images(), ['one', 'two'])
    await pictured(side, [pictures[1]!])
    await until(() => side.images(), ['two'])
    await pictured(side, [...pictures.slice(2), [from, to - 1]])
    await until(() => side.images(), [])
  })

  it('shows a picture\'s Markdown on a plain click until the caret leaves it, the note unchanged and nothing told to the worker', async context => {
    const side = await make(context)
    await pictured(side, pictures)
    await until(() => side.images(), ['one', 'two'])
    await side.imageClick(0)
    await until(() => side.images(), ['two'])
    await side.imageClick(0)
    await until(() => side.images(), ['one'])
    await side.topClick()
    await until(() => side.images(), ['one', 'two'])
    expect(await side.ask({ op: 'read', path: 'own/i.md' })).toBe(album)
    expect(await heardOf(side)).toMatchObject({ changes: [], links: [] })
  })

  // D-930, threat 106: what is typed before the input is drawn goes to the view and never the note
  it('opens a view by its shortcut with focus in its input, on the view until that is drawn, and closes it at Escape back to the note with its tree kept', async context => {
    const side = await make(context)
    await side.pressOpening(['a.md'])
    await until(() => side.front(), 'a.md')
    await side.topClick()
    await until(() => side.focusAt(), 'note')
    await side.shortcut()
    await until(() => side.focusAt(), 'view')
    expect(await side.ask({ op: 'finder', does: 'draw' })).toBeNull()
    await until(() => side.focusAt(), 'input')
    await side.escape()
    await until(() => side.focusAt(), 'note')
    await side.shortcut()
    await until(() => side.focusAt(), 'input')
    await until(async () => (await heardOf(side)).finder, ['view.shown', 'view.hidden', 'view.shown'])
  })

  // Threat 108: only hetu's own close at Escape gives the note its focus
  it('moves no focus to the note when the plugin closes the view itself, and opens it anew at the shortcut', async context => {
    const side = await make(context)
    await side.pressOpening(['a.md'])
    await until(() => side.front(), 'a.md')
    await side.topClick()
    await side.shortcut()
    expect(await side.ask({ op: 'finder', does: 'draw' })).toBeNull()
    await until(() => side.focusAt(), 'input')
    expect(await side.ask({ op: 'finder', does: 'close' })).toBeNull()
    await until(() => side.focusAt(), null)
    await side.wait(OPEN_HOLD_MS + 200)
    expect(await side.focusAt()).toBeNull()
    await side.shortcut()
    await until(() => side.focusAt(), 'view')
  })

  // a.md in front, the finder open with focus in its input, Enter standing for the row enter names and c typed
  async function finding(side: DrawerSide, enter: Enter, submit?: Enter): Promise<void> {
    await side.pressOpening(['a.md'])
    await until(() => side.front(), 'a.md')
    // Focus out of the frame, where no key for the page goes
    await side.topClick()
    await until(() => side.focusAt(), 'note')
    await side.shortcut()
    expect(await side.ask({ op: 'finder', does: 'draw', enter, ...(submit === undefined ? {} : { submit }) })).toBeNull()
    await until(() => side.focusAt(), 'input')
    await side.typeIn('c')
  }

  // D-930, threat 107
  it('opens the note on the row an input names as the human\'s at Enter, focus in the note and submit told', async context => {
    const side = await make(context)
    await finding(side, { node: 'row-c', typed: 'c' })
    await side.enterIn()
    await until(() => side.front(), 'c.md')
    await until(() => side.focusAt(), 'note')
    await until(() => side.humanPaths(), ['a.md', 'c.md'])
    await until(async () => (await heardOf(side)).box, ['input c', 'submit c'])
  })

  it('opens the row of the draw that catches up with the text after Enter', async context => {
    const side = await make(context)
    await finding(side, { node: 'row-z', typed: '' }, { node: 'row-c', typed: 'c' })
    await side.enterIn()
    await until(() => side.front(), 'c.md')
    await until(() => side.focusAt(), 'note')
    await until(() => side.humanPaths(), ['a.md', 'c.md'])
  })

  it(`opens nothing for rows that catch up past ${ENTER_WAIT_MS} ms after Enter`, async context => {
    const side = await make(context)
    await finding(side, { node: 'row-z', typed: '' })
    await side.enterIn()
    await until(async () => (await heardOf(side)).box, ['input c', 'submit c'])
    await side.wait(ENTER_WAIT_MS + 200)
    expect(await side.ask({ op: 'finder', does: 'draw', enter: { node: 'row-c', typed: 'c' } })).toBeNull()
    await side.wait(ENTER_WAIT_MS)
    expect([await side.front(), await side.humanPaths(), await side.focusAt()]).toEqual(['a.md', ['a.md'], 'input'])
  })

  it('opens a row\'s note the plugin neither lists nor reads in front at Enter and never as the human\'s', async context => {
    const side = await make(context)
    await finding(side, { node: 'row-x', typed: 'c' })
    await side.enterIn()
    await until(() => side.focusAt(), 'note')
    await side.wait(OPEN_HOLD_MS + 200)
    // The fake side names no note the probe can't reach
    expect(await side.front()).not.toBe('a.md')
    expect(await side.humanPaths()).toEqual(['a.md'])
  })

  it('carries the frame\'s posts to the worker and the worker\'s posts to the frame, in order', async context => {
    const side = await make(context)
    expect((await heardOf(side)).views).toHaveLength(1)
    await side.framePost({ n: 1 })
    await side.framePost(['two'])
    expect(await side.ask({ op: 'post', data: { back: 1 } })).toBeNull()
    await until(async () => (await heardOf(side)).messages, [{ n: 1 }, ['two']])
    await until(() => side.frameReceived(), [{ back: 1 }])
  })

  it('gives the frame a drag token for a note its luoshu.read reaches and none for one it only lists', async context => {
    const side = await make(context)
    expect(await side.dragToken('own/b.md')).toMatch(/^[0-9a-f]{32}$/)
    expect(await side.dragToken('a.md')).toBeNull()
  })
}
