import { expect, it, type TestContext } from 'vitest'
import { OPEN_GRACE_MS, OPEN_HOLD_MS } from '../../api/ui-limits.ts'
import type { Ask, Heard } from './drawer-probe.ts'

// The drawer as the probe plugin meets it: what its frame asks, what its worker asks and hears, each answer read
// through the plugin's own port. The probe lists the notes at the top and in own/, reads own/ and reads the others
// through ui.read, so a.md, c.md and z.md reach it only once the human opened them and hidden/x.md, which it neither
// lists nor reads, never. A side starts with notes, the probe running and its frame loaded
export const notes = { 'Welcome.md': 'welcome', 'a.md': 'alpha', 'c.md': 'gamma', 'z.md': 'zeta', 'own/b.md': 'beta', 'own/d.md': 'delta', 'own/e.md': 'epsilon', 'hidden/x.md': 'hidden' }

export type DrawerSide = {
  // The human pressed in the probe's frame, holding the press holdMs before the release, or anywhere else on the page
  press(where: 'frame' | 'elsewhere', holdMs?: number): Promise<void>
  // The human clicked the probe's link in the note on screen, with Ctrl, Cmd on macOS, or plainly
  linkClick(how: 'mod' | 'plain'): Promise<void>
  // The notes the human opened, as a plugin reading them through ui.read alone reaches them
  humanPaths(): Promise<string[]>
  // The human pressed Enter wherever focus is
  enter(): Promise<void>
  // The human clicked in the probe's frame, whose click asks to open each path, with the ask and the press, or the
  // release of one held holdMs, reaching the page so close that either may come first
  lateClick(paths: string[], holdMs?: number): Promise<void>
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

// What reached the probe once the steps before had their turn: a fresh press and an open of z.md, asked after them
// on the same port, must reach it too, so an earlier open that reached nothing was taken and not still on its way. An open still waiting for its press is
// given time to end first, so the fresh press is never that one's
async function reached(side: DrawerSide, wanted: string[]): Promise<void> {
  await side.wait(OPEN_HOLD_MS + 200)
  await side.press('frame')
  await side.frameOpen('z.md')
  await until(() => paths(side), [...wanted, 'z.md'].sort())
}

// own/b.md open in the background and on screen, since no note is current, with the probe's links of ids over its text,
// a click on one opening each path
async function linked(side: DrawerSide, ids: string[], opens: string[]): Promise<void> {
  expect(await side.ask({ op: 'open', path: 'own/b.md' })).toBeNull()
  await until(() => paths(side), ['own/b.md'])
  await side.ask({ op: 'link', path: 'own/b.md', ids, opens })
}

// The notes the human opened once the steps before had their turn, a fresh press and an open of z.md told after them
async function humanOnly(side: DrawerSide, wanted: string[]): Promise<void> {
  await side.wait(OPEN_HOLD_MS + 200)
  await side.press('frame')
  await side.frameOpen('z.md')
  await until(() => side.humanPaths(), [...wanted, 'z.md'].sort())
}

export function drawerCases(make: MakeDrawer): void {
  // X1: the open a frame asks right after the human's press is theirs, so ui.read reaches the note
  it('counts the frame\'s open right after a press in it as the human\'s, the note then reached through ui.read, and nothing at the start', async context => {
    const side = await make(context)
    expect(await paths(side)).toEqual([])
    expect(await side.ask({ op: 'read', path: 'Welcome.md' })).toBeNull()
    await side.press('frame')
    await side.frameOpen('a.md')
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
    await side.press('frame')
    expect(await side.ask({ op: 'open', path: 'own/b.md' })).toBeNull()
    await side.frameOpen('a.md')
    await until(() => paths(side), ['a.md', 'own/b.md'])
    await side.press('frame')
    expect(await side.ask({ op: 'open', path: 'c.md' })).toEqual(refused('not-granted'))
    await reached(side, ['a.md', 'own/b.md'])
  })

  it('counts no human open of a note the plugin neither lists nor reads', async context => {
    const side = await make(context)
    await side.press('frame')
    await side.frameOpen('hidden/x.md')
    await reached(side, [])
  })

  it('counts one open for each press', async context => {
    const side = await make(context)
    await side.press('frame')
    await side.frameOpen('a.md')
    await side.frameOpen('c.md')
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
    await side.press('frame', OPEN_GRACE_MS + 300)
    await side.frameOpen('c.md')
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
    await side.press('frame')
    await side.frameOpen('c.md')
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
    await side.enter()
    await side.frameOpen('a.md')
    await until(() => paths(side), ['a.md'])
    await side.press('elsewhere')
    await side.enter()
    await side.frameOpen('c.md')
    await reached(side, ['a.md'])
  })

  // The human's own click on the plugin's link mark gives its worker one open
  it('counts the worker\'s editor.open right after a Ctrl or Cmd click on its link mark as the human\'s, once each click', async context => {
    const side = await make(context)
    await linked(side, ['a'], ['own/d.md', 'own/e.md'])
    await side.linkClick('mod')
    await until(() => side.humanPaths(), ['own/d.md'])
    await until(async () => (await heardOf(side)).opens, [null, null])
    expect((await heardOf(side)).links).toEqual(['a'])
    await humanOnly(side, ['own/d.md'])
  })

  it('counts a link click for no open past the grace, after a press elsewhere or in the frame nor any of the frame\'s own', async context => {
    const side = await make(context)
    await linked(side, ['a'], [])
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
    await humanOnly(side, [])
  })

  it('counts a link click for no open on a tie, a plain click or once an open was refused, which it only lists', async context => {
    const side = await make(context)
    await linked(side, ['a', 'b'], ['own/d.md'])
    await side.linkClick('mod')
    await side.ask({ op: 'open', path: 'own/d.md' })
    await side.ask({ op: 'link', path: 'own/b.md', ids: ['a'], opens: ['a.md', 'own/e.md'] })
    await side.linkClick('plain')
    await side.ask({ op: 'open', path: 'own/d.md' })
    expect((await heardOf(side)).links).toEqual([])
    await side.linkClick('mod')
    await until(async () => (await heardOf(side)).opens, ['not-granted', null])
    await humanOnly(side, [])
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
