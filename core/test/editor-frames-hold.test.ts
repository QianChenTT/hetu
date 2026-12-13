import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FRAME_ASKS_PER_SECOND, OPEN_GRACE_MS, OPEN_HOLD_MS, OpenHold, OPENS_WAITING_PER_FRAME } from '../api/ui-limits.ts'
import { Frames } from '../frontend/editor/frames.ts'
import type { CoreLink } from '../frontend/editor/link.ts'

// A frame's open asked before main's push of the press behind it reached the page: held for the push, then opened as
// the human's or in the background

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('an open waiting for the press behind it', () => {
  // The hold on a clock and timers of the test's own. at(ms) runs every timer due by then, late(ms) moves the clock
  // past them with none run, as on a page busy that long
  function made() {
    let now = 0
    let timers: { at: number, run: () => void }[] = []
    const opened: string[] = []
    const hold = new OpenHold(() => now, (run, ms) => {
      const timer = { at: now + ms, run }
      timers.push(timer)
      return () => {
        timers = timers.filter(each => each !== timer)
      }
    })
    const at = (ms: number) => {
      for (const timer of timers.filter(each => each.at <= ms)) {
        if (!timers.includes(timer)) continue
        now = Math.max(now, timer.at)
        timers = timers.filter(each => each !== timer)
        timer.run()
      }
      now = ms
    }
    const late = (ms: number) => {
      now = ms
    }
    const ask = (path: string, owner = 'kanban', frame = `${owner}-1`) => hold.open(owner, frame, (human, waited) => void opened.push(`${path} ${human ? 'human' : 'background'}${waited ? ' waited' : ''}`))
    return { hold, opened, at, late, ask, timers: () => timers.length }
  }

  it('is held 50 ms, a number of its own beside the grace', () => {
    expect(OPEN_HOLD_MS).toBe(50)
    expect(OPEN_GRACE_MS).toBe(500)
  })

  it('takes a press that comes within the hold as if it came first, at its last moment too', () => {
    const { hold, opened, at, ask, timers } = made()
    ask('a.md')
    expect(opened).toEqual([])
    at(5)
    hold.pressed('kanban')
    expect(opened).toEqual(['a.md human waited'])
    expect(timers()).toBe(0)
    ask('b.md')
    at(5 + OPEN_HOLD_MS)
    hold.pressed('kanban')
    expect(opened).toEqual(['a.md human waited', 'b.md human waited'])
  })

  it('opens in the background once the hold ends with no press, and not before', () => {
    const { opened, at, ask } = made()
    ask('a.md')
    at(OPEN_HOLD_MS)
    expect(opened).toEqual([])
    at(OPEN_HOLD_MS + 1)
    expect(opened).toEqual(['a.md background waited'])
  })

  it('gives nothing to an ask whose hold ended, even with its timer still to run, and leaves the press to the next open', () => {
    const { hold, opened, late, at, ask } = made()
    ask('a.md')
    late(OPEN_HOLD_MS + 1)
    hold.pressed('kanban')
    expect(opened).toEqual(['a.md background waited'])
    ask('b.md')
    expect(opened).toEqual(['a.md background waited', 'b.md human'])
    at(1000)
    expect(opened).toHaveLength(2)
  })

  it('opens an ask already credited at once, with no wait', () => {
    const { hold, opened, ask, timers } = made()
    hold.pressed('kanban')
    ask('a.md')
    expect(opened).toEqual(['a.md human'])
    expect(timers()).toBe(0)
  })

  it('gives one press to the earliest waiting ask alone, the others in the background in their order', () => {
    const { hold, opened, at, ask } = made()
    for (const path of ['a.md', 'b.md', 'c.md']) ask(path)
    hold.pressed('kanban')
    expect(opened).toEqual(['a.md human waited'])
    hold.released('kanban')
    at(OPEN_HOLD_MS + 1)
    expect(opened).toEqual(['a.md human waited', 'b.md background waited', 'c.md background waited'])
    ask('d.md')
    at(1000)
    expect(opened.at(-1)).toBe('d.md background waited')
  })

  it('gives the earliest waiting ask of all the plugin\'s frames the press, as one press credits the plugin', () => {
    const { hold, opened, at, ask } = made()
    ask('a.md', 'kanban', 'kanban-2')
    ask('b.md', 'kanban', 'kanban-1')
    hold.pressed('kanban')
    expect(opened).toEqual(['a.md human waited'])
    at(1000)
    expect(opened).toEqual(['a.md human waited', 'b.md background waited'])
  })

  it('gives nothing for a press elsewhere or in another plugin\'s frame, which ends no wait either', () => {
    const { hold, opened, at, ask } = made()
    ask('a.md')
    ask('b.md')
    at(10)
    hold.pressed(null)
    hold.pressed('board')
    hold.released('board')
    hold.keyed('board')
    expect(opened).toEqual([])
    at(20)
    hold.pressed('kanban')
    expect(opened).toEqual(['a.md human waited'])
    at(1000)
    expect(opened).toEqual(['a.md human waited', 'b.md background waited'])
  })

  it('holds up no ask of another plugin, whose press opens its own at once', () => {
    const { hold, opened, ask } = made()
    ask('a.md')
    hold.pressed('board')
    ask('b.md', 'board')
    expect(opened).toEqual(['b.md human'])
    hold.pressed('kanban')
    expect(opened).toEqual(['b.md human', 'a.md human waited'])
  })

  it('takes the release of a long press that comes after the ask, once for the press', () => {
    const { hold, opened, at, ask } = made()
    hold.pressed('kanban')
    at(800)
    ask('a.md')
    ask('b.md')
    expect(opened).toEqual([])
    at(805)
    hold.released('kanban')
    expect(opened).toEqual(['a.md human waited'])
    at(1600)
    expect(opened).toEqual(['a.md human waited', 'b.md background waited'])
  })

  it('takes no release whose press landed elsewhere or was used', () => {
    const { hold, opened, at, ask } = made()
    hold.pressed(null)
    ask('a.md')
    hold.released('kanban')
    expect(opened).toEqual([])
    at(100)
    hold.pressed('kanban')
    ask('b.md')
    ask('c.md')
    hold.released('kanban')
    at(1000)
    expect(opened).toEqual(['a.md background waited', 'b.md human', 'c.md background waited'])
  })

  it('takes an Enter that comes after the ask', () => {
    const { hold, opened, ask } = made()
    ask('a.md')
    hold.keyed('kanban')
    expect(opened).toEqual(['a.md human waited'])
  })

  it('opens what waited past its hold before a later ask of the frame, credited or not', () => {
    const credited = made()
    credited.ask('a.md')
    credited.late(OPEN_HOLD_MS + 10)
    credited.hold.pressed('kanban')
    credited.ask('b.md')
    expect(credited.opened).toEqual(['a.md background waited', 'b.md human'])
    const { opened, at, late, ask } = made()
    ask('c.md')
    at(10)
    ask('d.md')
    late(70)
    ask('e.md')
    expect(opened).toEqual(['c.md background waited', 'd.md background waited'])
  })

  it('opens nothing for a frame that went, and leaves the press to the next ask waiting', () => {
    const { hold, opened, at, ask, timers } = made()
    ask('a.md', 'kanban', 'kanban-1')
    ask('b.md', 'kanban', 'kanban-2')
    hold.drop('kanban-1')
    expect(timers()).toBe(1)
    hold.pressed('kanban')
    at(1000)
    expect(opened).toEqual(['b.md human waited'])
  })

  it('holds as many asks of one frame as it may ask in a second, its oldest then opening early, another frame\'s kept', () => {
    const { hold, opened, at, ask, timers } = made()
    expect(OPENS_WAITING_PER_FRAME).toBe(FRAME_ASKS_PER_SECOND)
    ask('other.md', 'board')
    for (let i = 0; i < OPENS_WAITING_PER_FRAME; i++) ask(`${i}.md`)
    expect(opened).toEqual([])
    ask('one-more.md')
    ask('two-more.md')
    expect(opened).toEqual(['0.md background waited', '1.md background waited'])
    expect(timers()).toBe(OPENS_WAITING_PER_FRAME + 1)
    hold.pressed('kanban')
    expect(opened.at(-1)).toBe('2.md human waited')
    at(1000)
    expect(opened).toHaveLength(OPENS_WAITING_PER_FRAME + 3)
    expect(opened.at(-1)).toBe('two-more.md background waited')
  })
})

describe('a frame\'s open on the page', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] })
  })

  // Frames on a page of stand-in elements, each 100 wide: the frame placed nth lies under the points n * 100 to
  // n * 100 + 99. Each frame's side of its port is the one the page posted on its load
  async function page(placed: { owner: string, instance: string }[]) {
    type Stub = { onload: () => void, port: MessagePort, removed: boolean }
    const stubs: Stub[] = []
    const elements: object[] = []
    vi.stubGlobal('document', {
      activeElement: null,
      elementFromPoint: (x: number) => (stubs[Math.floor(x / 100)]?.removed === false ? elements[Math.floor(x / 100)] : null),
      createElement: () => {
        const stub = { removed: false } as Stub
        stubs.push(stub)
        elements.push({
          style: {}, dataset: {}, setAttribute: () => {}, remove: () => { stub.removed = true }, getBoundingClientRect: () => ({ left: 0, top: 0, width: 1, height: 1 }),
          addEventListener: (_type: string, run: () => void) => { stub.onload = run },
          contentWindow: { postMessage: (_data: unknown, _to: string, ports: MessagePort[]) => { stub.port = ports[0]! } },
        })
        return elements.at(-1)
      },
    })
    const url = (nth: number) => `hetu://kanban.views/${String(nth).padStart(32, '0')}/board.html`
    let urls = 0
    const link = {
      call: async (action: string) => ({ ok: true, result: action === 'editor.frame' ? { url: url(urls++) } : null }),
    } as unknown as CoreLink
    const gone = new Set<string>()
    const opened: string[] = []
    // A layer that holds none of the frames appended, so main is told of no box
    const emptyLayer = { children: [], parentElement: null, getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 }) }
    const frames = new Frames(link, { append: () => {}, ...emptyLayer } as unknown as HTMLElement, () => {}, instance => gone.has(instance))
    // Each check asked as a waiting open is made the human's, refused for a note in refused
    const checked: string[] = []
    const refused = new Set<string>()
    frames.reaches = async (owner, path) => {
      checked.push(`${owner} ${path}`)
      return !refused.has(path)
    }
    frames.onOpen = (owner, path, human) => void opened.push(`${owner} ${path} ${human ? 'human' : 'background'}`)
    const settle = () => new Promise(resolve => setImmediate(() => setImmediate(resolve)))
    const place = async (owner: string, instance: string) => {
      frames.place(owner, instance, 'board', { left: 0, top: 0, width: 100, height: 100 })
      await settle()
      stubs.at(-1)!.onload()
    }
    for (const each of placed) await place(each.owner, each.instance)
    const ask = async (nth: number, path: string) => {
      stubs[nth]!.port.postMessage({ v: 1, kind: 'open', path })
      await settle()
      await settle()
    }
    const pushed = async (press: object) => {
      frames.pushed(press)
      await settle()
    }
    const down = (nth: number) => pushed({ down: true, x: nth * 100 + 5, y: 5 })
    const up = (nth: number) => pushed({ down: false, x: nth * 100 + 5, y: 5 })
    return { frames, opened, checked, refused, gone, pushed, settle, ask, down, up, place, url, close: () => stubs.forEach(stub => stub.port.close()) }
  }
  const one = [{ owner: 'kanban', instance: 'v1' }]
  const two = [...one, { owner: 'board', instance: 'v2' }]

  it('tells the page a press or a counted Enter in any frame and no release or press elsewhere', async () => {
    const { frames, pushed, down, up, url, close } = await page(two)
    let told = 0
    frames.onPress = () => void told++
    await down(7)
    await up(0)
    await pushed({ key: true, url: url(0) })
    expect(told).toBe(0)
    await down(1)
    expect(told).toBe(1)
    Object.assign(document, { activeElement: document.elementFromPoint(105, 5) })
    frames.focusMoved()
    vi.advanceTimersByTime(1)
    await pushed({ key: true, url: url(1) })
    expect(told).toBe(2)
    close()
  })

  it('opens as the human\'s on main\'s push that came after it, and in the background 51 ms on with none', async () => {
    const { opened, ask, down, up, close } = await page(one)
    await ask(0, 'a.md')
    expect(opened).toEqual([])
    vi.advanceTimersByTime(5)
    await down(0)
    await up(0)
    expect(opened).toEqual(['kanban a.md human'])
    await ask(0, 'b.md')
    vi.advanceTimersByTime(OPEN_HOLD_MS)
    expect(opened).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(opened).toEqual(['kanban a.md human', 'kanban b.md background'])
    close()
  })

  it('opens with no wait and no check of its own an ask that came after the press', async () => {
    const { opened, checked, ask, down, close } = await page(one)
    await down(0)
    await ask(0, 'a.md')
    expect(opened).toEqual(['kanban a.md human'])
    expect(checked).toEqual([])
    close()
  })

  it('gives nothing for a press in another plugin\'s frame or on the page, nor 60 ms late', async () => {
    const { opened, ask, down, close } = await page(two)
    await ask(0, 'a.md')
    await down(1)
    await down(7)
    expect(opened).toEqual([])
    vi.advanceTimersByTime(60)
    await down(0)
    expect(opened).toEqual(['kanban a.md background'])
    close()
  })

  it('takes a long press\'s release pushed after the ask', async () => {
    const { opened, ask, down, up, close } = await page(one)
    await down(0)
    vi.advanceTimersByTime(800)
    await ask(0, 'a.md')
    expect(opened).toEqual([])
    await up(0)
    expect(opened).toEqual(['kanban a.md human'])
    close()
  })

  it('takes an Enter pushed after the ask in the frame holding focus', async () => {
    const { frames, opened, ask, down, pushed, url, close } = await page(one)
    await down(0)
    Object.assign(document, { activeElement: document.elementFromPoint(5, 5) })
    frames.focusMoved()
    vi.advanceTimersByTime(OPEN_GRACE_MS + 100)
    await ask(0, 'a.md')
    expect(opened).toEqual([])
    await pushed({ key: true, url: url(0) })
    expect(opened).toEqual(['kanban a.md human'])
    frames.clear()
    close()
  })

  it('opens nothing once its frame was removed or navigated, its view closed or the page\'s plugins went', async () => {
    for (const navigated of [false, true]) {
      const removed = await page(one)
      await removed.ask(0, 'a.md')
      removed.frames.remove('v1', navigated)
      vi.advanceTimersByTime(1000)
      expect(removed.opened).toEqual([])
      removed.close()
    }
    // The view closed or its plugin down before the layout pass that removes the frame
    for (const press of [true, false]) {
      const closed = await page(one)
      await closed.ask(0, 'a.md')
      closed.gone.add('v1')
      if (press) await closed.down(0)
      vi.advanceTimersByTime(1000)
      expect(closed.opened).toEqual([])
      closed.close()
    }
    const cleared = await page(two)
    await cleared.ask(0, 'a.md')
    await cleared.ask(1, 'b.md')
    cleared.frames.clear()
    vi.advanceTimersByTime(1000)
    expect(cleared.opened).toEqual([])
    cleared.close()
  })

  it('asks as the open is made the human\'s, not when it was asked, whether its plugin still reaches the note, and opens nothing when not', async () => {
    const { opened, checked, refused, ask, down, close } = await page(one)
    await ask(0, 'a.md')
    expect(checked).toEqual([])
    refused.add('a.md')
    await down(0)
    expect(checked).toEqual(['kanban a.md'])
    vi.advanceTimersByTime(1000)
    expect(opened).toEqual([])
    close()
  })

  it('opens nothing when its frame goes while that is asked', async () => {
    const { frames, opened, ask, settle, close } = await page(one)
    await ask(0, 'a.md')
    frames.pushed({ down: true, x: 5, y: 5 })
    frames.remove('v1', false)
    await settle()
    expect(opened).toEqual([])
    close()
  })

  it('opens nothing of a removed frame once its view has another, which keeps its press', async () => {
    const { frames, opened, ask, down, place, close } = await page(one)
    await ask(0, 'a.md')
    frames.remove('v1', false)
    await place('kanban', 'v1')
    await down(1)
    expect(opened).toEqual([])
    await ask(1, 'b.md')
    expect(opened).toEqual(['kanban b.md human'])
    vi.advanceTimersByTime(1000)
    expect(opened).toHaveLength(1)
    close()
  })

  it('opens another frame\'s credited ask while one waits', async () => {
    const { opened, ask, down, close } = await page(two)
    await ask(0, 'a.md')
    await down(1)
    await ask(1, 'b.md')
    expect(opened).toEqual(['board b.md human'])
    vi.advanceTimersByTime(OPEN_HOLD_MS + 1)
    expect(opened).toEqual(['board b.md human', 'kanban a.md background'])
    close()
  })
})
