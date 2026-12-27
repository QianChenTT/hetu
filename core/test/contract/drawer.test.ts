import { describe, vi } from 'vitest'
import { fakeCore, FakeDrawer } from '../../sdk/testing/index.ts'
import { until } from '../until.ts'
import { drawerCases, type MakeDrawer, notes } from './drawer.cases.ts'
import { openNext } from './drawer-probe-next.ts'
import { type Ask, probe, probeManifest } from './drawer-probe.ts'

// FakeDrawer on the drawer's cases, the probe's worker under the fake core and its frame played by the fake's own
// FakeFrame. Date is a fake clock the press credit reads, moved on for time passing. The real drawer runs the same
// cases on the driven build in tier0/drawer.real.test.ts
const fake: MakeDrawer = async context => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const drawer = new FakeDrawer()
  const core = fakeCore({ manifest: probeManifest, drawer, notes })
  context.onTestFinished(async () => {
    await core.close()
    vi.useRealTimers()
  })
  // The note in front holds focus once clicked, which FakeDrawer doesn't say
  let inNote = false
  // Nor that focus went into the frame with a press there, where the driven build's side refuses to send the page a key
  let inFrame = false
  const pageKey = () => {
    if (inFrame) throw new Error('a key for the page while focus is in the frame')
  }
  let ask: ((ask: Ask) => Promise<unknown>) | null = null
  await core.start(probe(given => {
    ask = given
  }))
  const frame = drawer.mountFrame(drawer.instances().find(each => each.view === 'pad')!.instance)
  const finder = () => drawer.instances().find(each => each.view === 'finder')!.instance
  const instances = async () => await ask!({ op: 'instances' }) as { instance: string, path: string }[]
  const wait = async (ms: number) => void vi.setSystemTime(Date.now() + ms)
  const press = async (where: 'frame' | 'elsewhere', holdMs = 0) => {
    inFrame = where === 'frame'
    if (where === 'elsewhere') return drawer.pressedElsewhere()
    frame.pressed()
    await wait(holdMs)
    frame.released()
  }
  return {
    press,
    // The frame's click handler runs once the press let go, its keydown handler only where Enter reaches it
    pressOpening: async (paths, holdMs = 0) => {
      await press('frame', holdMs)
      for (const path of paths) frame.open(path)
    },
    // The fake frame runs no script, so the probe's is played here once the worker's answer reached it
    pressPosting: async data => {
      await press('frame')
      const before = frame.received.length
      frame.post(data)
      await until(() => frame.received.length > before)
      openNext(frame.received[before], path => frame.open(path))
    },
    enterOpening: async paths => {
      if (frame.keyed()) for (const path of paths) frame.open(path)
    },
    // The order the hold is for: the ask first, then the press or the release
    lateClick: async (paths, holdMs = 0) => {
      if (holdMs > 0) {
        frame.pressed()
        await wait(holdMs)
      }
      for (const path of paths) frame.open(path)
      if (holdMs === 0) frame.pressed()
      frame.released()
    },
    linkClick: async how => {
      const { instance } = (await instances()).find(each => each.path === 'own/b.md')!
      if (how === 'plain') return drawer.pressedElsewhere()
      // As a click waits for the link drawn
      while ((drawer.marks.get(`${instance} links`) ?? []).length === 0) await new Promise(resolve => setTimeout(resolve, 1))
      const { from, to } = drawer.marks.get(`${instance} links`)![0] as { from: number, to: number }
      drawer.clickLink(instance, Math.floor((from + to) / 2))
    },
    boxes: async () => drawer.boxes(drawer.front()!).map(box => box.checked),
    // A click with Ctrl or Cmd goes to the text as a press does
    boxClick: async (nth, how) => {
      if (how === 'mod') return drawer.pressedElsewhere()
      const instance = drawer.front()!
      drawer.clickBox(instance, drawer.boxes(instance)[nth]!.from)
    },
    tables: async () => drawer.tables(drawer.front()!).map(table => table.rows),
    tableClick: async nth => {
      const instance = drawer.front()!
      drawer.clickTable(instance, drawer.tables(instance)[nth]!.from)
    },
    images: async () => drawer.images(drawer.front()!).map(image => image.alt),
    imageClick: async nth => {
      const instance = drawer.front()!
      drawer.clickImage(instance, drawer.images(instance)[nth]!.from)
    },
    topClick: async () => {
      drawer.pressedElsewhere()
      drawer.placeCaret(drawer.front()!, 0)
      ;[inNote, inFrame] = [true, false]
    },
    shortcut: async () => {
      pageKey()
      if (drawer.shortcut('Mod-p')) inNote = false
    },
    escape: async () => {
      pageKey()
      if (drawer.escape()) inNote = true
    },
    typeIn: async text => {
      pageKey()
      drawer.typeIn(finder(), 'query', text)
    },
    // Focus goes to the note once it left the finder
    enterIn: async () => {
      pageKey()
      drawer.enterIn(finder(), 'query')
      inNote = true
    },
    focusAt: async () => drawer.focusInView() ?? (inNote ? 'note' : null),
    front: async () => (await instances()).find(each => each.instance === drawer.front())?.path ?? null,
    // Every note the human opened reaches the probe too, through its own ui.read
    humanPaths: async () => (await instances()).filter(each => drawer.isHuman(each.instance)).map(each => each.path).sort(),
    enter: async () => void frame.keyed(),
    frameOpen: async path => void frame.open(path),
    framePost: async data => void frame.post(data),
    frameReceived: async () => [...frame.received],
    dragToken: async path => frame.dragToken(path),
    ask: given => ask!(given),
    wait,
  }
}

describe('FakeDrawer', () => drawerCases(fake))
