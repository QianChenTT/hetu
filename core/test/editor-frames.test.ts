import { afterEach, describe, expect, it, vi } from 'vitest'
import { FRAME_ASKS_PER_SECOND, FRAME_MESSAGES_PER_SECOND, FrameInbox, frameAsks, MAX_FRAME_MESSAGE, OPEN_GRACE_MS, OpenCredit, DRAG_PREFIX, dragTokenOf, type FramePlaces } from '../api/ui-limits.ts'
import { createFrameElement, FOCUS_GRACE_MS, FOCUS_WATCH_MS, FocusGuard, FrameLoads, Frames, THEFTS_WITHIN_MS } from '../frontend/editor/frames.ts'
import type { Rect } from '../frontend/editor/drag.ts'
import type { CoreLink } from '../frontend/editor/link.ts'

describe('a frame\'s loads', () => {
  it('hands the port on the first load only and reads any later load as navigated', () => {
    const loads = new FrameLoads()
    loads.started('v1')
    expect(loads.loaded('v1')).toBe('port')
    expect(loads.loaded('v1')).toBe('navigated')
    expect(loads.loaded('v1')).toBe('navigated')
  })

  it('reads a load of a frame it no longer holds as gone and a frame started again afresh', () => {
    const loads = new FrameLoads()
    expect(loads.loaded('v1')).toBe('gone')
    loads.started('v1')
    loads.loaded('v1')
    loads.ended('v1')
    expect(loads.loaded('v1')).toBe('gone')
    loads.started('v1')
    expect(loads.loaded('v1')).toBe('port')
  })
})

describe('what a frame sends', () => {
  it('takes JSON text of plain data within the cap', () => {
    const inbox = new FrameInbox(() => 0)
    expect(inbox.take(JSON.stringify({ cards: [1, 2] }))).toEqual({ ok: true, data: { cards: [1, 2] } })
  })

  it('drops anything but text, text that is no JSON, a key reaching Object and text past the cap', () => {
    const inbox = new FrameInbox(() => 0)
    expect(inbox.take({ cards: 1 })).toEqual({ ok: false })
    expect(inbox.take('not json')).toEqual({ ok: false })
    expect(inbox.take('{"__proto__":{"x":1}}')).toEqual({ ok: false })
    expect(inbox.take(JSON.stringify('x'.repeat(MAX_FRAME_MESSAGE)))).toEqual({ ok: false })
  })

  it(`drops messages past ${FRAME_MESSAGES_PER_SECOND} a second and takes them again in the next`, () => {
    let now = 0
    const inbox = new FrameInbox(() => now)
    for (let i = 0; i < FRAME_MESSAGES_PER_SECOND; i++) expect(inbox.take('1').ok).toBe(true)
    expect(inbox.take('1').ok).toBe(false)
    now = 1000
    expect(inbox.take('1').ok).toBe(true)
  })
})

describe('focus going into a frame', () => {
  it('lets it in once after a press in that frame and keeps it while focus stays there', () => {
    const guard = new FocusGuard(() => 0)
    guard.allow('v1')
    expect(guard.entered('v1')).toBe(true)
    expect(guard.entered('v1')).toBe(true)
    guard.left()
    expect(guard.entered('v1')).toBe(false)
  })

  it('lets a frame in when the press that put focus there reaches the page after the move, however late', () => {
    let now = 0
    const guard = new FocusGuard(() => now)
    expect(guard.judge('v1')).toBe('wait')
    now = 10_000
    expect(guard.judge('v1')).toBe('wait')
    guard.allow('v1')
    expect(guard.judge('v1')).toBe('in')
    expect(guard.letIn()).toBe('v1')
    expect(guard.judge('v1')).toBe('in')
  })

  it('takes a move with no press behind it as the frame\'s own once main\'s presses are all heard and holds it no second time', () => {
    const guard = new FocusGuard(() => 0)
    expect(guard.judge('v1')).toBe('wait')
    expect(guard.judge('v1')).toBe('wait')
    guard.settled()
    expect(guard.judge('v1')).toBe('taken')
    expect(guard.letIn()).toBe(null)
    expect(guard.judge('v1')).toBe('taken')
    // A press arriving after it is a press of its own, which lets the frame in
    guard.allow('v1')
    expect(guard.judge('v1')).toBe('in')
    guard.left()
    expect(guard.judge('v2')).toBe('wait')
  })

  it('takes whichever frame holds focus once the presses are heard, so frames taking turns are taken', () => {
    const guard = new FocusGuard(() => 0)
    expect(guard.judge('v1')).toBe('wait')
    expect(guard.judge('v2')).toBe('wait')
    guard.settled()
    expect(guard.judge('v2')).toBe('taken')
    expect(guard.judge('v1')).toBe('taken')
  })

  it('holds afresh once focus left every frame or a frame was let in', () => {
    const guard = new FocusGuard(() => 0)
    expect(guard.judge('v1')).toBe('wait')
    guard.settled()
    guard.left()
    expect(guard.judge('v2')).toBe('wait')
    guard.settled()
    guard.allow('v1')
    expect(guard.judge('v1')).toBe('in')
    expect(guard.judge('v2')).toBe('wait')
    guard.settled()
    expect(guard.judge('v2')).toBe('taken')
  })

  it('keeps a press in another frame for that frame while a frame on hold is judged before focus reaches it', () => {
    let now = 0
    const guard = new FocusGuard(() => now)
    expect(guard.judge('v1')).toBe('wait')
    now = 10
    guard.allow('v3')
    expect(guard.judge('v1')).toBe('wait')
    expect(guard.entered('v1')).toBe(false)
    now = 20
    expect(guard.judge('v3')).toBe('in')
  })

  it('judges a frame taking focus again each time it was pulled back, holding it each time', () => {
    const guard = new FocusGuard(() => 0)
    for (let round = 0; round < 3; round++) {
      expect(guard.judge('v1')).toBe('wait')
      guard.settled()
      expect(guard.judge('v1')).toBe('taken')
      guard.left()
    }
  })

  it('takes a move at once with no hold when main dropped a key headed for it, which comes after any press main pushed', () => {
    const guard = new FocusGuard(() => 0)
    expect(guard.judge('v1', true)).toBe('taken')
    guard.allow('v1')
    expect(guard.judge('v1', true)).toBe('in')
  })

  it('takes a move into a frame with no press, or after a press elsewhere, as the frame\'s own', () => {
    const guard = new FocusGuard(() => 0)
    expect(guard.entered('v1')).toBe(false)
    guard.allow('v2')
    expect(guard.entered('v1')).toBe(false)
    guard.allow('v1')
    guard.allow(null)
    expect(guard.entered('v1')).toBe(false)
  })

  it('takes a frame that held focus as taking it on its own after a press elsewhere, whether or not the page saw focus leave', () => {
    const guard = new FocusGuard(() => 0)
    guard.allow('v1')
    expect(guard.entered('v1')).toBe(true)
    guard.allow(null)
    expect(guard.entered('v1')).toBe(false)
    guard.allow('v1')
    expect(guard.entered('v1')).toBe(true)
    guard.allow('v2')
    expect(guard.entered('v1')).toBe(false)
  })

  it('uses a press credit once, so a second press in the frame holding focus lets nothing in after focus is back in the page', () => {
    const guard = new FocusGuard(() => 0)
    guard.allow('v1')
    expect(guard.entered('v1')).toBe(true)
    guard.allow('v1')
    expect(guard.entered('v1')).toBe(true)
    guard.left()
    expect(guard.entered('v1')).toBe(false)
    guard.allow('v1')
    guard.left()
    expect(guard.entered('v1')).toBe(false)
  })

  it('takes a move from one frame into another with no press as the other\'s own', () => {
    const guard = new FocusGuard(() => 0)
    guard.allow('v1')
    expect(guard.entered('v1')).toBe(true)
    expect(guard.entered('v2')).toBe(false)
  })

  it('lets the core\'s own move in as it lets a press in', () => {
    const guard = new FocusGuard(() => 0)
    guard.left()
    guard.allow('v1')
    expect(guard.entered('v1')).toBe(true)
  })

  it(`counts a press only within ${FOCUS_GRACE_MS} ms, so a frame that kept focus from moving on a press can't take it later`, () => {
    let now = 0
    const guard = new FocusGuard(() => now)
    guard.allow('v1')
    now = FOCUS_GRACE_MS + 1
    expect(guard.entered('v1')).toBe(false)
    guard.allow('v1')
    now += FOCUS_GRACE_MS
    expect(guard.entered('v1')).toBe(true)
  })
})

describe('a view frame\'s element', () => {
  // A document making one element that writes down each attribute and its src in the order they are set
  function made() {
    const steps: string[] = []
    const element = {
      setAttribute: (name: string, value: string) => steps.push(`${name}=${value}`),
      set src(url: string) { steps.push(`src=${url}`) },
    } as unknown as HTMLIFrameElement
    const page = { createElement: (tag: string) => (steps.push(`<${tag}>`), element) } as unknown as Document
    return { page, steps }
  }

  it('is sandboxed to scripts with no referrer and denied focus with no activation before its src is set', () => {
    const { page, steps } = made()
    createFrameElement(page, 'hetu://kanban.views/t/board.html')
    expect(steps).toEqual([
      '<iframe>', 'sandbox=allow-scripts', 'referrerpolicy=no-referrer', "allow=focus-without-user-activation 'none'",
      'src=hetu://kanban.views/t/board.html',
    ])
  })
})

describe('the theme the frames are offered', () => {
  // A link that answers each editor.theme with the next answer given, ok when none is left
  function linked(answers: boolean[]) {
    const sent: unknown[] = []
    const link = {
      call: async (action: string, args?: unknown) => {
        if (action === 'editor.theme') sent.push(args)
        return answers.shift() ?? true ? { ok: true, result: null } : { ok: false, refusal: { code: 'invalid' } }
      },
    } as unknown as CoreLink
    return { link, sent }
  }
  const settle = () => new Promise(resolve => setTimeout(resolve, 0))

  it('sends main a theme again after a refusal and not after an answer', async () => {
    const { link, sent } = linked([false])
    const frames = new Frames(link, { children: [], parentElement: null, getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 }) } as unknown as HTMLElement, () => {}, () => false)
    const theme = { '--hetu-color-bg': '#ffffff' }
    frames.theme(theme)
    await settle()
    frames.theme(theme)
    await settle()
    frames.theme(theme)
    await settle()
    expect(sent).toEqual([{ variables: theme }, { variables: theme }])
    frames.theme({ '--hetu-color-bg': '#202020' })
    await settle()
    expect(sent).toHaveLength(3)
  })
})

describe('a frame removed for navigating', () => {
  // Frames over a link that refuses every frame, so a place that mounts shows only as a call for the frame, and no page
  // is needed. Which instances are gone is the test's to say
  function placed() {
    const asked: string[] = []
    const closed = new Set<string>()
    const link = {
      call: async (action: string) => {
        if (action === 'editor.frame') asked.push(action)
        return { ok: false, refusal: { code: 'invalid' } }
      },
    } as unknown as CoreLink
    // A layer holding nothing, as no frame loads
    const host = { children: [], parentElement: null, getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 }) }
    const frames = new Frames(link, host as unknown as HTMLElement, () => {}, instance => closed.has(instance))
    const box = { left: 0, top: 0, width: 10, height: 10 }
    return { frames, asked, closed, box }
  }

  it('is not mounted again by place until its view is gone and forget has run', () => {
    const { frames, asked, closed, box } = placed()
    frames.place('kanban', 'v1', 'board', box)
    expect(asked).toHaveLength(1)
    frames.remove('v1', true)
    frames.place('kanban', 'v1', 'board', box)
    expect(asked).toHaveLength(1)
    frames.forget(new Set(), false)
    frames.place('kanban', 'v1', 'board', box)
    expect(asked).toHaveLength(1)
    closed.add('v1')
    frames.forget(new Set(), false)
    frames.place('kanban', 'v1', 'board', box)
    expect(asked).toHaveLength(2)
  })

  it('is mounted again by place after clear', () => {
    const { frames, asked, box } = placed()
    frames.place('kanban', 'v1', 'board', box)
    frames.remove('v1', true)
    frames.place('kanban', 'v1', 'board', box)
    expect(asked).toHaveLength(1)
    frames.clear()
    frames.place('kanban', 'v1', 'board', box)
    expect(asked).toHaveLength(2)
  })
})

describe('the frame focus is in', () => {
  it('holds only a frame it let in, until focus leaves it or a press lands elsewhere', () => {
    const guard = new FocusGuard(() => 0)
    expect(guard.holding('v1')).toBe(false)
    expect(guard.entered('v1')).toBe(false)
    expect(guard.holding('v1')).toBe(false)
    guard.allow('v1')
    expect(guard.holding('v1')).toBe(false)
    expect(guard.entered('v1')).toBe(true)
    expect(guard.holding('v1')).toBe(true)
    expect(guard.holding('v2')).toBe(false)
    guard.allow(null)
    expect(guard.holding('v1')).toBe(false)
    guard.allow('v1')
    guard.entered('v1')
    guard.left()
    expect(guard.holding('v1')).toBe(false)
  })

  it('names the frame it let in for main, none before it entered and none once a press lands elsewhere or focus left', () => {
    const guard = new FocusGuard(() => 0)
    expect(guard.letIn()).toBe(null)
    guard.allow('v1')
    expect(guard.letIn()).toBe(null)
    guard.entered('v1')
    expect(guard.letIn()).toBe('v1')
    guard.allow('v1')
    expect(guard.letIn()).toBe('v1')
    guard.allow('v2')
    expect(guard.letIn()).toBe(null)
    guard.entered('v2')
    expect(guard.letIn()).toBe('v2')
    guard.entered('v1')
    expect(guard.letIn()).toBe(null)
    guard.allow('v1')
    guard.entered('v1')
    guard.left()
    expect(guard.letIn()).toBe(null)
  })
})

describe('a press on its way to its frame', () => {
  it(`is awaited for ${FOCUS_GRACE_MS} ms, until the frame is in, a press lands elsewhere or focus left`, () => {
    let now = 0
    const guard = new FocusGuard(() => now)
    expect(guard.awaited()).toBe(null)
    guard.allow('v1')
    now = FOCUS_GRACE_MS
    expect(guard.awaited()).toBe('v1')
    now++
    expect(guard.awaited()).toBe(null)
    guard.allow('v1')
    guard.entered('v1')
    expect(guard.awaited()).toBe(null)
    guard.allow('v2')
    guard.allow(null)
    expect(guard.awaited()).toBe(null)
    guard.allow('v2')
    guard.left()
    expect(guard.awaited()).toBe(null)
  })

  it('stays with the page moving focus itself, for that frame alone, once and no longer than it had, and the frame let in goes', () => {
    let now = 0
    const guard = new FocusGuard(() => now)
    guard.allow('v1')
    guard.entered('v1')
    guard.allow('v2')
    guard.left(true)
    expect(guard.letIn()).toBe(null)
    expect(guard.entered('v1')).toBe(false)
    expect(guard.entered('v2')).toBe(true)
    guard.left(true)
    expect(guard.entered('v2')).toBe(false)
    guard.allow('v2')
    guard.left(true)
    now = FOCUS_GRACE_MS + 1
    expect(guard.entered('v2')).toBe(false)
  })
})

const url = `hetu://kanban.views/${'0'.repeat(32)}/board.html`
// A page with a note and one frame, let in by a press and told to main
async function letIn(box: Rect | null = null) {
  vi.useFakeTimers()
  // The layer holding the frame, the page's whole size, and nothing else drawn
  const children: object[] = []
  let load: (() => void) | undefined
  const element = { dataset: {}, style: {}, hidden: false, children: [], setAttribute: () => {}, addEventListener: (_type: string, run: () => void) => void (load ??= run), contentWindow: { postMessage: () => {} }, focus: () => move(element, null), blur: () => void (page.activeElement = body), remove: () => void children.splice(children.indexOf(element), 1), getBoundingClientRect: () => ({ left: 10, top: 20, width: 300, height: 400 }) }
  // The next frame placed after it
  const second = { ...element, focus: () => move(second, null), blur: () => void (page.activeElement = body), remove: () => void children.splice(children.indexOf(second), 1) }
  const made = [element, second]
  const body = {}
  const note = {}
  const title = {}
  // What a press lands on, the frame unless a test points elsewhere
  const under = { at: element as object }
  const page = { body, activeElement: body as object | null, createElement: (): object | undefined => made.shift(), elementFromPoint: () => under.at }
  vi.stubGlobal('document', page)
  vi.stubGlobal('getComputedStyle', (of: { hidden?: boolean }) => ({ display: of.hidden === true ? 'none' : 'block', position: 'absolute', pointerEvents: 'auto', visibility: 'visible', overflowX: 'hidden', overflowY: 'hidden', contain: 'paint', zIndex: '1' }))
  const link = { call: async () => ({ ok: true, result: { url } }) } as unknown as CoreLink
  vi.stubGlobal('MessageChannel', class {
    port1 = { postMessage: () => {}, close: () => {} }
    port2 = {}
  })
  // How the page used the human's activation up, once each time
  const used: unknown[] = []
  vi.stubGlobal('location', { origin: 'hetu://editor' })
  vi.stubGlobal('window', { postMessage: (_data: unknown, options: unknown) => void used.push(options) })
  const view = { innerWidth: 1000, innerHeight: 600, addEventListener: () => {} }
  const host = { append: (child: object) => void children.push(child), children, parentElement: null, ownerDocument: { defaultView: view, body: { children: [] } }, getBoundingClientRect: () => ({ left: 0, top: 0, width: 2000, height: 2000 }) }
  // The views that closed
  const shut = new Set<string>()
  const frames = new Frames(link, host as unknown as HTMLElement, () => {}, instance => shut.has(instance))
  const told: (string | null)[] = []
  // Each word to main with the number of the last press the page heard
  const seen: number[] = []
  // And how many shortcuts main took out of a frame
  const moved: number[] = []
  frames.onLetIn = (at, heard, moves) => {
    told.push(at)
    seen.push(heard)
    moved.push(moves)
  }
  // Each ask of main for its last press, and where focus was as each frame was told to have taken it on its own
  const asked: number[] = []
  frames.onAsk = ask => void asked.push(ask)
  const at = () => new Map<object | null, string>([[body, 'body'], [note, 'note'], [title, 'title'], [element, 'frame'], [second, 'second']]).get(page.activeElement) ?? 'elsewhere'
  const thefts: string[] = []
  frames.onTheft = () => void thefts.push(at())
  // The page with no note shown has neither to give focus to
  const shows = { note: true }
  frames.onBack = to => {
    if (shows.note) move(to === 'note' ? note : title, 'back')
  }
  // What the human did so far, each press in a frame among it
  const human = { acts: 0 }
  frames.acts = () => human.acts
  frames.onPress = () => void human.acts++
  const placed: FramePlaces[] = []
  frames.onPlaced = places => void placed.push(places)
  frames.place('kanban', 'v1', 'board', box)
  await vi.advanceTimersByTimeAsync(0)
  load!()
  let presses = 0
  const press = (on: object = element) => {
    under.at = on
    frames.pushed({ down: true, x: 1, y: 1, n: ++presses })
  }
  function move(to: object | null, by: 'human' | 'rest' | 'back' | null = 'human'): void {
    page.activeElement = to
    frames.focusMoved(by)
  }
  press()
  move(element)
  vi.advanceTimersByTime(0)
  expect(told).toEqual([url])
  // Main's answer to the page's last ask, the last press it pushed the one named, by default the last of all
  const answer = (n = presses) => frames.answered({ ask: asked.at(-1), n })
  const settle = () => vi.advanceTimersByTime(0)
  return { frames, page, under, told, seen, moved, placed, view, move, press, element, second, body, note, title, shows, shut, at, asked, thefts, human, answer, settle, used }
}

describe('what main is told as focus moves', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('is that no frame is let in once main took a shortcut out of it, and nothing but a new press lets it in again', async () => {
    const { frames, told, moved, move, press, element, note } = await letIn()
    // A press of before, whose focus is still on its way, goes with it
    press()
    told.length = moved.length = 0
    frames.shortcutTaken(1)
    expect([told, moved]).toEqual([[null], [1]])
    // The frame still holding focus isn't let in, nor one that takes it again
    vi.advanceTimersByTime(100)
    move(note)
    move(element)
    vi.advanceTimersByTime(100)
    expect(told).toEqual([null])
    move(note)
    press()
    move(element)
    vi.advanceTimersByTime(0)
    expect([told, moved]).toEqual([[null, url], [1, 1]])
  })

  it('tells main before any timer runs that focus landed on an element of the page, with a look at it already waiting or not', async () => {
    const { told, move, press, element, note } = await letIn()
    move(note)
    expect(told).toEqual([url, null])
    vi.advanceTimersByTime(0)
    press()
    move(element)
    vi.advanceTimersByTime(0)
    expect(told).toEqual([url, null, url])
    move(element)
    move(note)
    expect(told).toEqual([url, null, url, null])
  })

  it('never lets the frame back in when it takes focus back before the look at focus runs', async () => {
    const { told, move, element, note } = await letIn()
    move(note)
    move(element)
    vi.advanceTimersByTime(1000)
    expect(told).toEqual([url, null])
  })

  it.each(['the body alone', 'nothing'])('tells nothing at once with focus on %s, only once it is looked at', async where => {
    const { told, move, body } = await letIn()
    move(where === 'nothing' ? null : body)
    expect(told).toEqual([url])
    vi.advanceTimersByTime(0)
    expect(told).toEqual([url, null])
  })

  it('changes nothing with focus still in the frame, then or once it is looked at', async () => {
    const { told, move, element } = await letIn()
    move(element)
    expect(told).toEqual([url])
    vi.advanceTimersByTime(1000)
    expect(told).toEqual([url])
  })

  it('keeps the frame let in when focus passes over the body alone and is back in it before the look', async () => {
    const { told, move, element, body } = await letIn()
    move(body)
    move(element)
    vi.advanceTimersByTime(1000)
    expect(told).toEqual([url])
  })

  it('tells main the frame let in again after each press in it, with the number of that press, and nothing more while focus stays (D-909)', async () => {
    const { told, seen, press, move, element } = await letIn()
    press()
    expect(told).toEqual([url, url])
    move(element)
    vi.advanceTimersByTime(1000)
    expect(told).toEqual([url, url])
    press()
    press()
    expect(told).toEqual([url, url, url, url])
    expect(seen).toEqual([1, 2, 3, 4])
  })

  it('tells main nothing on a press in a frame with none let in, until focus reaches it (D-909)', async () => {
    const { told, seen, press, move, note, element } = await letIn()
    move(note)
    press()
    expect(told).toEqual([url, null])
    move(element)
    vi.advanceTimersByTime(0)
    expect(told).toEqual([url, null, url])
    expect(seen).toEqual([1, 1, 2])
  })

  it('tells main none let in at once on a press on the page itself, a press on the page with none let in telling nothing (D-909)', async () => {
    const { told, seen, press, note } = await letIn()
    press(note)
    expect(told).toEqual([url, null])
    expect(seen).toEqual([1, 2])
    press(note)
    expect(told).toEqual([url, null])
  })

  // A view put away stands scaled in the queue. The page moves focus on only once everything is laid, and to nothing where it was
  // in no frame, so the frame's hold ends as it is stood
  it('tells main none let in as a let-in frame is stood to wait, before focus moves', async () => {
    const { frames, told, at } = await letIn()
    frames.showWaiting('v1', { left: 0, top: 0, width: 60, height: 80 }, 1)
    expect([told, at()]).toEqual([[url, null], 'frame'])
  })

  it('lets a frame back from its wait take no focus by a press of before it, whose focus never came', async () => {
    const { frames, told, press, move, note, element } = await letIn()
    move(note)
    // Its plugin keeps the press from moving focus, and the person puts the view away and back by keys, all within the grace
    press()
    frames.showWaiting('v1', { left: 0, top: 0, width: 60, height: 80 }, 1)
    frames.place('kanban', 'v1', 'board', null)
    move(element)
    vi.advanceTimersByTime(100)
    expect(told).toEqual([url, null])
  })

  it('takes the number of a press from main\'s push of its press down only, and none from a release or Enter (D-909)', async () => {
    const { frames, seen, press, element } = await letIn()
    frames.pushed({ down: false, x: 1, y: 1, n: 9 })
    frames.pushed({ key: true, url, n: 9 })
    press(element)
    expect(seen).toEqual([1, 2])
  })
})

describe('a frame holding focus with no press seen', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  // The page's note has focus and the press before it is long spent
  const inNote = async () => {
    const made = await letIn()
    made.press(made.note)
    made.move(made.note)
    vi.advanceTimersByTime(FOCUS_GRACE_MS + 1)
    return made
  }

  it('is asked of main as focus lands, before any timer runs, and taken as main answers it pushed no press unheard', async () => {
    const { move, element, asked, thefts, answer, settle } = await inNote()
    move(element)
    expect(asked).toEqual([1])
    settle()
    vi.advanceTimersByTime(100)
    expect(thefts).toEqual([])
    answer()
    expect(thefts).toEqual(['note'])
  })

  it('is let in by a press main pushed before its answer, however late both come, up to its silence', async () => {
    const { told, move, press, element, thefts, answer, settle } = await inNote()
    move(element)
    settle()
    vi.advanceTimersByTime(400)
    press()
    answer()
    expect(thefts).toEqual([])
    expect(told.at(-1)).toBe(url)
    vi.advanceTimersByTime(5000)
    expect(thefts).toEqual([])
  })

  it('stays out while main names a press the page didn\'t hear, and is let in as it hears it', async () => {
    const { frames, told, move, press, element, asked, thefts, settle } = await inNote()
    move(element)
    settle()
    frames.answered({ ask: asked.at(-1), n: 3 })
    expect(thefts).toEqual([])
    press()
    expect(thefts).toEqual([])
    expect(told.at(-1)).toBe(url)
  })

  it('is taken when that press landed elsewhere', async () => {
    const { frames, move, press, element, note, asked, thefts, settle } = await inNote()
    move(element)
    settle()
    frames.answered({ ask: asked.at(-1), n: 3 })
    press(note)
    expect(thefts).toEqual(['note'])
  })

  it('is asked for again when it left the page\'s note and came back before main answered, since a press may have come between', async () => {
    const { frames, told, move, press, element, note, asked, thefts, answer, settle } = await inNote()
    move(element)
    move(note)
    move(element)
    settle()
    frames.answered({ ask: 1, n: 2 })
    expect(thefts).toEqual([])
    expect(asked).toEqual([1, 2])
    press()
    answer()
    expect(thefts).toEqual([])
    expect(told.at(-1)).toBe(url)
  })

  it('loses focus to the title after 50 ms with no answer, and is told as having taken it once main was silent for 500 ms, the note focused then', async () => {
    const { told, move, element, thefts, at } = await inNote()
    move(element)
    vi.advanceTimersByTime(49)
    expect(at()).toBe('frame')
    vi.advanceTimersByTime(1)
    expect(at()).toBe('title')
    vi.advanceTimersByTime(449)
    expect(at()).toBe('title')
    expect(thefts).toEqual([])
    vi.advanceTimersByTime(1)
    expect(thefts).toEqual(['note'])
    expect(told.at(-1)).toBe(null)
    vi.advanceTimersByTime(5000)
    expect(thefts).toEqual(['note'])
  })

  // What a view its shortcut opened holds ends with title and outlives wait
  it('rests on the title for the wait alone, and for good when the human pressed in it last', async () => {
    for (const [pressed, moves] of [[false, ['wait', 'note']], [true, ['title']]] as const) {
      const { frames, move, press, element, answer } = await inNote()
      const told: string[] = []
      const back = frames.onBack
      frames.onBack = to => {
        told.push(to)
        back?.(to)
      }
      if (pressed) press()
      // Past the time a press may bring focus into it
      vi.advanceTimersByTime(FOCUS_GRACE_MS + 1)
      move(element)
      vi.advanceTimersByTime(50)
      answer()
      expect(told).toEqual(moves)
    }
  })

  it.each([60, 80, 300, 450])('gets focus back on the press behind it, heard %i ms late, and keeps it with nothing told', async late => {
    const { told, move, press, element, thefts, at, answer } = await inNote()
    move(element)
    vi.advanceTimersByTime(late)
    expect(at()).toBe('title')
    press()
    expect(at()).toBe('frame')
    answer()
    vi.advanceTimersByTime(5000)
    expect(at()).toBe('frame')
    expect(told.at(-1)).toBe(url)
    expect(thefts).toEqual([])
  })

  it('loses focus again at once each time it takes it back with main late, told once', async () => {
    const { move, element, thefts, at, answer } = await inNote()
    move(element)
    vi.advanceTimersByTime(50)
    for (let again = 0; again < 20; again++) {
      vi.advanceTimersByTime(10)
      move(element)
      vi.advanceTimersByTime(0)
      expect(at()).toBe('title')
    }
    answer()
    expect(thefts).toEqual(['note'])
  })

  it('is told once when it holds focus again as the wait ends', async () => {
    const { move, element, thefts, answer, settle } = await inNote()
    move(element)
    vi.advanceTimersByTime(50)
    move(element)
    answer()
    settle()
    vi.advanceTimersByTime(1000)
    expect(thefts).toEqual(['note'])
  })

  it('lets go of focus to the page itself after 50 ms with no note shown, and is told and given it back the same', async () => {
    const taken = await inNote()
    taken.shows.note = false
    taken.move(taken.element)
    vi.advanceTimersByTime(50)
    expect(taken.at()).toBe('body')
    vi.advanceTimersByTime(100)
    taken.answer()
    expect(taken.thefts).toEqual(['body'])
    const pressed = await inNote()
    pressed.shows.note = false
    pressed.move(pressed.element)
    vi.advanceTimersByTime(300)
    pressed.press()
    pressed.answer()
    vi.advanceTimersByTime(1000)
    expect(pressed.at()).toBe('frame')
    expect(pressed.thefts).toEqual([])
  })

  it('is told all the same once the human moved focus in the page, which stays where they put it, or its view closed', async () => {
    const moved = await inNote()
    moved.move(moved.element)
    vi.advanceTimersByTime(50)
    const field = {}
    moved.move(field)
    vi.advanceTimersByTime(100)
    moved.answer()
    vi.advanceTimersByTime(1000)
    expect(moved.thefts).toEqual(['elsewhere'])
    const closed = await inNote()
    closed.move(closed.element)
    vi.advanceTimersByTime(50)
    closed.frames.remove('v1', false)
    closed.answer()
    expect(closed.thefts).toEqual(['note'])
  })

  it('is not given focus back by a press heard once the human moved focus in the page', async () => {
    const { move, press, element, note, thefts, at, answer } = await inNote()
    move(element)
    vi.advanceTimersByTime(50)
    move(note)
    press()
    answer()
    vi.advanceTimersByTime(1000)
    expect(at()).toBe('note')
    expect(thefts).toEqual([])
  })

  it('gets focus back on its press though another frame took focus meanwhile, which is told alone', async () => {
    const made = await inNote()
    made.frames.place('board', 'w1', 'board', null)
    await vi.advanceTimersByTimeAsync(0)
    made.move(made.element)
    vi.advanceTimersByTime(50)
    made.move(made.second)
    vi.advanceTimersByTime(1)
    expect(made.at()).toBe('title')
    vi.advanceTimersByTime(100)
    made.press()
    expect(made.at()).toBe('frame')
    vi.advanceTimersByTime(0)
    made.answer()
    vi.advanceTimersByTime(1000)
    expect(made.at()).toBe('frame')
    expect(made.thefts).toEqual(['frame'])
  })

  it('leaves focus with the frame pressed last when presses in two frames are both heard late', async () => {
    const made = await inNote()
    made.frames.place('board', 'w1', 'board', null)
    await vi.advanceTimersByTimeAsync(0)
    made.move(made.element)
    vi.advanceTimersByTime(50)
    made.move(made.second)
    vi.advanceTimersByTime(1)
    made.press()
    expect(made.at()).toBe('frame')
    made.press(made.second)
    expect(made.at()).toBe('second')
    vi.advanceTimersByTime(1000)
    expect(made.at()).toBe('second')
    expect(made.thefts).toEqual([])
  })

  it('is told once when main drops a key headed for it as it takes focus again with main late', async () => {
    const { frames, move, element, thefts, answer } = await inNote()
    move(element)
    vi.advanceTimersByTime(50)
    move(element)
    frames.keyDropped()
    expect(thefts).toEqual(['note'])
    answer()
    vi.advanceTimersByTime(1000)
    expect(thefts).toEqual(['note'])
  })

  it('costs the human nothing when they press in another frame while it is pulled back, whose focus comes after', async () => {
    const made = await inNote()
    made.frames.place('board', 'w1', 'board', { left: 0, top: 0, width: 1, height: 1 })
    await vi.advanceTimersByTimeAsync(0)
    made.move(made.element)
    made.press(made.second)
    made.answer()
    expect(made.thefts).toEqual(['title'])
    vi.advanceTimersByTime(10)
    made.move(made.second)
    vi.advanceTimersByTime(1000)
    expect(made.at()).toBe('second')
    expect(made.thefts).toEqual(['title'])
  })

  it('has main asked again for another frame that took focus since, whose press comes after the answer', async () => {
    const made = await inNote()
    made.frames.place('board', 'w1', 'board', null)
    await vi.advanceTimersByTimeAsync(0)
    made.move(made.element)
    made.move(made.second, null)
    made.answer()
    expect(made.thefts).toEqual([])
    expect(made.at()).toBe('second')
    made.press(made.second)
    made.answer()
    vi.advanceTimersByTime(1000)
    expect(made.at()).toBe('second')
    expect(made.thefts).toEqual([])
  })

  // Main's words each come late ms late. A frame takes focus at 0, a press lands in another at 60 and the first takes
  // focus again at 70, each parked on the title from 50 ms on
  it.each([80, 300, 450])('has its press named before it is judged, with main %i ms late on the ask made for a frame that took focus before the press and takes it again after, which is told alone', async late => {
    const made = await inNote()
    made.frames.place('board', 'w1', 'board', null)
    await vi.advanceTimersByTimeAsync(0)
    let pushed = 1
    let heard: object = made.element
    made.frames.onAsk = ask => {
      const n = pushed
      setTimeout(() => made.frames.answered({ ask, n }), late)
    }
    const thieves: string[] = []
    made.frames.onTheft = at => void thieves.push(at)
    const urls = made.frames as unknown as { mounted: Map<string, { url: string }> }
    urls.mounted.get('w1')!.url = 'second'
    // letIn pressed once and inNote once more
    pushed = 2
    made.move(made.element)
    vi.advanceTimersByTime(60)
    pushed = 3
    heard = made.second
    setTimeout(() => made.press(heard), late)
    made.move(made.second)
    vi.advanceTimersByTime(10)
    made.move(made.element)
    vi.advanceTimersByTime(3000)
    expect(thieves).toEqual([url])
    expect(made.at()).toBe('second')
  })

  // The page hears nothing as focus goes from one frame to another
  it.each(['a press in the first', 'the answer for the first'])('is asked for when it took focus unheard from another frame, once %s is heard, and loses it', async heard => {
    const made = await inNote()
    made.frames.place('board', 'w1', 'board', null)
    await vi.advanceTimersByTimeAsync(0)
    made.move(made.element)
    made.settle()
    made.page.activeElement = made.second
    if (heard === 'a press in the first') made.press()
    made.answer()
    expect(made.asked).toEqual([1, 2])
    made.answer()
    // With the press the last thing the human did, focus rests on the title and the note gets no key meant for that frame
    const end = heard === 'a press in the first' ? 'title' : 'note'
    expect(made.thefts).toEqual([end])
    expect(made.at()).toBe(end)
  })

  it('is not asked for as the human presses in another frame, whose press the page hears before focus leaves this one', async () => {
    const made = await letIn()
    made.frames.place('board', 'w1', 'board', null)
    await vi.advanceTimersByTimeAsync(0)
    made.press(made.second)
    vi.advanceTimersByTime(10)
    expect(made.asked).toEqual([])
    expect(made.at()).toBe('frame')
    made.move(made.second)
    vi.advanceTimersByTime(1000)
    expect(made.at()).toBe('second')
    expect(made.thefts).toEqual([])
  })

  it('keeps the credit of a second press in it for the focus that press brings, another frame having taken focus between unheard', async () => {
    const made = await letIn()
    made.frames.place('board', 'w1', 'board', null)
    await vi.advanceTimersByTimeAsync(0)
    made.press()
    made.page.activeElement = made.second
    // The page's next look sees it there
    vi.advanceTimersByTime(FOCUS_WATCH_MS)
    expect(made.asked).toEqual([1])
    made.page.activeElement = made.element
    made.answer()
    vi.advanceTimersByTime(1000)
    expect(made.at()).toBe('frame')
    expect(made.thefts).toEqual([])
  })

  it('loses focus as it takes it again once the human moved on from the wait it was told in, another frame gone from that wait unseen', async () => {
    const made = await inNote()
    made.frames.place('board', 'w1', 'board', null)
    await vi.advanceTimersByTimeAsync(0)
    made.move(made.element)
    vi.advanceTimersByTime(50)
    // Another takes focus and loses it before the page looks at it, so it waits and is never parked
    made.move(made.second, null)
    made.move(made.title, 'back')
    vi.advanceTimersByTime(1)
    made.answer()
    expect(made.thefts).toEqual(['title'])
    made.move(made.note)
    vi.advanceTimersByTime(100)
    made.move(made.element)
    vi.advanceTimersByTime(FOCUS_WATCH_MS)
    expect(made.at()).toBe('title')
    vi.advanceTimersByTime(1000)
    expect(made.at()).toBe('note')
    expect(made.thefts).toEqual(['title', 'note'])
  })

  // Each takes focus from the other with the page hearing nothing, just before main's answer to the ask made for the
  // other, so a wait begun again for each would never come to its first look
  it.each([4, 30, 49])('loses focus within 50 ms with another frame taking turns with it unheard, paced to main\'s answers %i ms apart', async apart => {
    const made = await inNote()
    made.frames.place('board', 'w1', 'board', null)
    await vi.advanceTimersByTimeAsync(0)
    made.move(made.element)
    let held = 0
    let longest = 0
    for (let ms = 1; ms <= 2000; ms++) {
      if (ms % apart === 0) {
        if (made.at() === 'frame') made.page.activeElement = made.second
        else if (made.at() === 'second') made.page.activeElement = made.element
        made.answer()
      }
      vi.advanceTimersByTime(1)
      held = made.at() === 'frame' || made.at() === 'second' ? held + 1 : 0
      longest = Math.max(longest, held)
      // Both take focus again as the page took it back
      if (held === 0) made.move(made.element)
    }
    expect(longest).toBeLessThanOrEqual(FOCUS_WATCH_MS)
    expect(made.thefts.length).toBeGreaterThan(0)
  })

  // Two frames that grab focus from the note, from each other unheard and again as they lose it, the human pressing in
  // the note between, over main answering at every pace or never. Each run is drawn from its number, so a red one runs
  // again the same
  it('never keeps focus past 50 ms with no press in it, whatever two frames do and however main answers, in 1,000 drawn runs', async () => {
    const made = await inNote()
    made.frames.place('board', 'w1', 'board', null)
    await vi.advanceTimersByTimeAsync(0)
    const both: object[] = [made.element, made.second]
    for (let run = 1; run <= 1000; run++) {
      let drawn = run * 7919
      const draw = (below: number) => {
        drawn = (drawn * 1103515245 + 12345) & 0x7fffffff
        return (drawn >> 8) % below
      }
      const late = [1, 4, 20, 40, 49, 60, 300, 600][draw(8)]!
      const lost = draw(4) === 0
      const eager = draw(2) === 0
      const turns = [3, 10, 25, late][draw(4)]!
      made.frames.onAsk = ask => {
        if (!lost || draw(5) > 0) setTimeout(() => made.frames.answered({ ask, n: 0 }), late)
      }
      let held = 0
      let longest = 0
      for (let ms = 1; ms <= 600; ms++) {
        const holds = made.at() === 'frame' || made.at() === 'second'
        if (holds && ms % turns === 0 && draw(3) > 0) made.page.activeElement = both[made.at() === 'frame' ? 1 : 0]!
        else if (!holds && (eager || draw(20) === 0)) made.move(both[draw(2)]!)
        else if (draw(60) === 0) made.move(made.note)
        vi.advanceTimersByTime(1)
        held = made.at() === 'frame' || made.at() === 'second' ? held + 1 : 0
        longest = Math.max(longest, held)
      }
      expect(longest, `run ${run}, answers ${late} ms late`).toBeLessThanOrEqual(FOCUS_WATCH_MS)
      made.move(made.note)
      vi.advanceTimersByTime(2000)
      expect(made.at(), `run ${run} at its end`).toBe('note')
    }
  })

  it('is told no later for another frame that takes focus while main is silent, each told once 500 ms after it took it, the note focused with the last', async () => {
    const made = await inNote()
    made.frames.place('board', 'w1', 'board', null)
    await vi.advanceTimersByTimeAsync(0)
    made.move(made.element)
    vi.advanceTimersByTime(110)
    made.move(made.second)
    vi.advanceTimersByTime(389)
    expect(made.thefts).toEqual([])
    vi.advanceTimersByTime(1)
    expect(made.thefts).toEqual(['title'])
    // Told already, so taking focus again puts nothing off
    made.move(made.element)
    vi.advanceTimersByTime(99)
    expect(made.thefts).toEqual(['title'])
    vi.advanceTimersByTime(1)
    expect(made.thefts).toEqual(['title', 'note'])
    vi.advanceTimersByTime(3000)
    expect(made.thefts).toEqual(['title', 'note'])
    expect(made.at()).toBe('note')
  })

  it('is not given focus back by its press once the human pressed in the page, on the title it rests on too', async () => {
    const { frames, move, press, element, title, thefts, at, answer } = await inNote()
    move(element)
    vi.advanceTimersByTime(50)
    frames.pagePressed()
    press()
    press(title)
    answer()
    vi.advanceTimersByTime(1000)
    expect(at()).toBe('title')
    expect(thefts).toEqual([])
  })

  it('is told once while it keeps focus all the same, and is out once it lets go', async () => {
    const { move, element, thefts, shows, at } = await inNote()
    shows.note = false
    const { blur } = element
    element.blur = () => {}
    move(element)
    vi.advanceTimersByTime(3000)
    expect(at()).toBe('frame')
    expect(thefts).toEqual(['frame'])
    // Looked at again every 50 ms, so it is out as soon as it can be
    element.blur = blur
    vi.advanceTimersByTime(50)
    expect(at()).toBe('body')
    expect(thefts).toEqual(['frame'])
  })

  it('is taken at once, with no answer, on a key main dropped', async () => {
    const { frames, move, element, thefts, human } = await inNote()
    move(element)
    human.acts++
    frames.keyDropped()
    expect(thefts).toEqual(['note'])
  })

  it('asks main nothing for a frame a press or the core lets in, nor again while it keeps focus', async () => {
    const { frames, move, press, element, asked, settle } = await inNote()
    press()
    move(element)
    settle()
    frames.focusFrame('v1')
    vi.advanceTimersByTime(1000)
    expect(asked).toEqual([])
  })
})

describe('a frame caught taking focus twice (EP-13.160)', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  // The note has focus and the press before it is long spent
  const caught = async () => {
    const made = await letIn()
    made.press(made.note)
    made.move(made.note)
    vi.advanceTimersByTime(FOCUS_GRACE_MS + 1)
    // Taken with main answering at once, or silent for all of the wait
    const steal = (from: object, main: 'answers' | 'silent') => {
      made.move(from)
      made.settle()
      if (main === 'answers') made.answer()
      else vi.advanceTimersByTime(FOCUS_GRACE_MS)
      made.settle()
      expect(made.at()).toBe('note')
    }
    return { ...made, steal }
  }
  const once = [{ targetOrigin: 'hetu://editor', delegate: 'fullscreen' }]

  it.each([['answers', 'answers'], ['silent', 'silent'], ['answers', 'silent'], ['silent', 'answers']] as const)('loses the activation it does it with the second time and not the first, main %s then %s', async (first, second) => {
    const { element, used, thefts, steal } = await caught()
    steal(element, first)
    expect(used).toEqual([])
    vi.advanceTimersByTime(1000)
    steal(element, second)
    expect(used).toEqual(once)
    expect(thefts).toHaveLength(2)
  })

  it.each([[THEFTS_WITHIN_MS, 1], [THEFTS_WITHIN_MS + 1, 0]])('counts a theft %i ms after the last, using it up %i times', async (apart, times) => {
    const { element, used, steal } = await caught()
    steal(element, 'answers')
    vi.advanceTimersByTime(apart)
    steal(element, 'answers')
    expect(used).toHaveLength(times)
  })

  it('counts each theft from the last one and not from the first', async () => {
    const { element, used, steal } = await caught()
    steal(element, 'answers')
    vi.advanceTimersByTime(THEFTS_WITHIN_MS + 1)
    steal(element, 'answers')
    expect(used).toEqual([])
    vi.advanceTimersByTime(1000)
    steal(element, 'answers')
    expect(used).toEqual(once)
  })

  it('counts a grab made as it loses focus, before the page looked again', async () => {
    const { element, move, answer, settle, thefts, used } = await caught()
    move(element)
    settle()
    answer()
    expect(thefts).toHaveLength(1)
    expect(used).toEqual([])
    move(element)
    settle()
    answer()
    expect(used).toEqual(once)
  })

  it('loses it again at once when it takes focus soon after the human pressed in it again', async () => {
    const { element, note, press, move, used, steal } = await caught()
    steal(element, 'answers')
    steal(element, 'answers')
    press()
    move(element)
    vi.advanceTimersByTime(FOCUS_GRACE_MS + 1)
    expect(used).toHaveLength(1)
    press(note)
    move(note)
    vi.advanceTimersByTime(FOCUS_GRACE_MS + 1)
    steal(element, 'answers')
    expect(used).toHaveLength(2)
  })

  it('is counted for itself alone, one theft each by two frames using nothing up', async () => {
    const { frames, element, second, used, steal } = await caught()
    frames.place('gitgraph', 'v2', 'graph', null)
    await vi.advanceTimersByTimeAsync(0)
    steal(element, 'answers')
    steal(second, 'answers')
    expect(used).toEqual([])
    steal(second, 'answers')
    expect(used).toEqual(once)
  })

  it('is never one the human keeps pressing in, main late or not', async () => {
    const { element, note, press, move, answer, used, thefts } = await caught()
    for (const late of [0, 30, 300, 0, 300]) {
      move(element)
      vi.advanceTimersByTime(late)
      press()
      answer()
      vi.advanceTimersByTime(100)
      press(note)
      move(note)
      vi.advanceTimersByTime(100)
    }
    expect(thefts).toEqual([])
    expect(used).toEqual([])
  })
})

describe('focus that comes too late for the press in its frame', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  // The human pressed in the frame, which took no focus from it for 600 ms
  const pressedLong = async () => {
    const made = await letIn()
    made.move(made.note)
    made.press()
    vi.advanceTimersByTime(600)
    return made
  }
  const lands = ({ move, element, settle, answer }: Awaited<ReturnType<typeof letIn>>) => {
    move(element)
    settle()
    answer()
  }

  it('is told as late with nothing done since the press, main hearing of no frame let in', async () => {
    const made = await pressedLong()
    lands(made)
    expect(made.thefts).toEqual(['title'])
    expect(made.told.at(-1)).toBe(null)
  })

  it('stays on the title from 50 ms on with main late, whatever is typed there meanwhile', async () => {
    const made = await pressedLong()
    made.move(made.element)
    vi.advanceTimersByTime(50)
    expect(made.at()).toBe('title')
    made.human.acts++
    vi.advanceTimersByTime(100)
    made.move(made.element)
    vi.advanceTimersByTime(1)
    made.answer()
    vi.advanceTimersByTime(1000)
    expect(made.thefts).toEqual(['title'])
    expect(made.at()).toBe('title')
  })

  it('keeps no later theft on the title once a press gave focus back', async () => {
    const made = await pressedLong()
    made.move(made.element)
    vi.advanceTimersByTime(50)
    made.press()
    vi.advanceTimersByTime(1)
    expect(made.at()).toBe('frame')
    made.move(made.body)
    vi.advanceTimersByTime(600)
    made.move(made.element)
    vi.advanceTimersByTime(100)
    // The first is to the ask made for the wait before, which has main asked again
    made.answer()
    made.answer()
    expect(made.thefts).toEqual(['note'])
  })

  it('is told as late with the first key after it dropped, which came after focus did', async () => {
    const made = await pressedLong()
    made.move(made.element)
    made.human.acts++
    made.frames.keyDropped()
    expect(made.thefts).toEqual(['title'])
  })

  it('is no late one once the human typed or moved focus since', async () => {
    const made = await pressedLong()
    made.human.acts++
    lands(made)
    expect(made.thefts).toEqual(['note'])
  })

  it('is no late one once the human pressed elsewhere since', async () => {
    const made = await pressedLong()
    made.press(made.note)
    lands(made)
    expect(made.thefts).toEqual(['note'])
  })

  it('rests on the title in a frame beside the one pressed, whose press brought it no focus', async () => {
    const made = await pressedLong()
    made.frames.place('board', 'w1', 'board', null)
    await vi.advanceTimersByTimeAsync(0)
    lands({ ...made, element: made.second })
    expect(made.thefts).toEqual(['title'])
  })

  it('is no late one once the press brought focus in, which the frame gave up and took again', async () => {
    const made = await letIn()
    vi.advanceTimersByTime(600)
    made.move(made.body)
    made.settle()
    lands(made)
    expect(made.thefts).toEqual(['note'])
  })
})

describe('focus taken from the frame the human pressed last (EP-23.58)', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  type Made = Awaited<ReturnType<typeof letIn>>
  // The first frame was pressed, then the note, long enough ago for both to be spent
  const twoFrames = async (): Promise<Made> => {
    const made = await letIn({ left: 0, top: 0, width: 300, height: 400 })
    made.frames.place('board', 'w1', 'board', { left: 300, top: 0, width: 300, height: 400 })
    await vi.advanceTimersByTimeAsync(0)
    made.press(made.note)
    made.move(made.note)
    vi.advanceTimersByTime(FOCUS_GRACE_MS + 1)
    return made
  }
  // Then the second frame, which got focus by that press and was let in
  const inSecond = async (): Promise<Made> => {
    const made = await twoFrames()
    made.press(made.second)
    made.move(made.second, null)
    made.settle()
    expect(made.told.at(-1)).toBe(url)
    return made
  }
  // The first frame takes focus with the page hearing nothing, and main answers as the page looks
  const steals = (made: Made) => {
    made.page.activeElement = made.element
    vi.advanceTimersByTime(FOCUS_WATCH_MS)
    made.answer()
  }
  // The same from the page's own document, which the page hears
  const takes = (made: Made) => {
    made.move(made.element, null)
    made.settle()
    made.answer()
  }
  const ends = (made: Made, at: 'title' | 'note', thefts: string[] = [at]) => {
    vi.advanceTimersByTime(1000)
    expect(made.at()).toBe(at)
    expect(made.thefts).toEqual(thefts)
    expect(made.told.at(-1)).toBe(null)
  }

  it.each([0, 20, 150, 4000, 600_000])('goes to the title %i ms after its press and stays there, no frame let in, the frame that took it told once', async after => {
    const made = await inSecond()
    vi.advanceTimersByTime(after)
    steals(made)
    expect(made.at()).toBe('title')
    ends(made, 'title')
  })

  // hetu's window made smaller leaves the view pressed no room, so it waits with nothing done by the human
  it('goes to the title too once the view pressed waits for room, whose own frame gets nothing either', async () => {
    // The frames here are plain objects, which lack what a frame that waits is drawn with
    const waits = async () => {
      vi.stubGlobal('HTMLElement', class {})
      const made = await inSecond()
      Object.assign(made.second, { classList: { add() {}, remove() {} } })
      made.frames.showWaiting('w1', { left: 0, top: 0, width: 60, height: 80 }, 1)
      expect(made.told.at(-1)).toBe(null)
      return made
    }
    const made = await waits()
    steals(made)
    ends(made, 'title')
    // Focus still in the frame that waits, as one that asks for it has it
    const own = await waits()
    vi.advanceTimersByTime(FOCUS_WATCH_MS)
    own.answer()
    vi.advanceTimersByTime(1000)
    expect([own.at(), own.told.at(-1)]).toEqual(['title', null])
    // The page rests focus on the title or on a control of the queue's as the view goes, and never in the note
    const rested = await waits()
    rested.move(rested.title, 'rest')
    vi.advanceTimersByTime(100)
    takes(rested)
    ends(rested, 'title')
    // Once the human typed since, what comes next is no longer meant for that view
    const typed = await waits()
    typed.move(typed.note, 'rest')
    typed.human.acts++
    vi.advanceTimersByTime(100)
    takes(typed)
    ends(typed, 'note')
  })

  // hetu made smaller hides the view at once, with no picture of it on the way, and the page rests focus on the title
  it.each([['has no room', false], ['was closed by its plugin', true]])('goes to the title once the view pressed %s in the grid, and to the note in the columns as before', async (_what, closes) => {
    for (const grid of [true, false]) {
      const made = await inSecond()
      if (closes) made.shut.add('w1')
      made.frames.forget(new Set(['v1']), grid)
      made.move(made.title, 'rest')
      vi.advanceTimersByTime(100)
      takes(made)
      ends(made, grid ? 'title' : 'note')
    }
  })

  it('goes to the title each time it is taken, whatever was typed there meanwhile, the second using the activation up', async () => {
    const made = await inSecond()
    steals(made)
    expect(made.used).toHaveLength(0)
    made.human.acts += 3
    steals(made)
    expect(made.used).toHaveLength(1)
    ends(made, 'title', ['title', 'title'])
  })

  it.each([60, 300, 450, 900])('goes to the title with main %i ms late, whatever is typed there meanwhile', async late => {
    const made = await inSecond()
    made.page.activeElement = made.element
    vi.advanceTimersByTime(2 * FOCUS_WATCH_MS)
    expect(made.at()).toBe('title')
    made.human.acts++
    vi.advanceTimersByTime(late)
    made.answer()
    ends(made, 'title')
  })

  it('goes to the title with the frame that took it holding it again as the answer comes, a key typed on the title before', async () => {
    const made = await inSecond()
    made.page.activeElement = made.element
    vi.advanceTimersByTime(2 * FOCUS_WATCH_MS)
    made.human.acts++
    made.page.activeElement = made.element
    made.answer()
    ends(made, 'title')
  })

  it('goes to the title once main dropped a key headed for the frame that took it', async () => {
    const made = await inSecond()
    made.page.activeElement = made.element
    // As the page counts each key main dropped
    made.human.acts++
    made.frames.keyDropped()
    expect(made.at()).toBe('title')
    ends(made, 'title')
  })

  it('goes to the title when the frame pressed takes it back by itself, from the frame that took it or from the title', async () => {
    const made = await inSecond()
    made.page.activeElement = made.element
    vi.advanceTimersByTime(FOCUS_WATCH_MS)
    made.page.activeElement = made.second
    made.answer()
    made.answer()
    ends(made, 'title', made.thefts)
    const again = await inSecond()
    steals(again)
    again.move(again.second, null)
    again.settle()
    again.answer()
    ends(again, 'title', ['title', 'title'])
  })

  it('goes to the title after a second press in the frame as it held focus', async () => {
    const made = await inSecond()
    vi.advanceTimersByTime(1000)
    made.press(made.second)
    steals(made)
    ends(made, 'title')
  })

  it.each([
    ['its view closed', ({ frames }: Made) => frames.remove('w1', false)],
    ['its view hidden', ({ frames }: Made) => frames.place('board', 'w1', 'board', null)],
    ['focus on nothing, as when the frame that took it closed at once', ({ move, body, settle }: Made) => {
      move(body, null)
      settle()
    }],
  ])('goes to the title with %s, the human having done nothing', async (_what, does) => {
    const made = await inSecond()
    does(made)
    takes(made)
    ends(made, 'title')
  })

  // The page counts the key as an act, by main's word of it
  const since: [string, (made: Made) => void][] = [
    ['typed a key in it', ({ human }) => void human.acts++],
    ['pressed in the page, which main has yet to push', ({ frames }) => frames.pagePressed()],
    ['pressed in the page', ({ press, note }) => press(note)],
    ['moved focus to the note', ({ move, note }) => move(note)],
  ]
  it.each(since)('goes to the note as before once the human %s', async (_what, does) => {
    const made = await inSecond()
    does(made)
    steals(made)
    ends(made, 'note')
  })

  it('goes to the note as before once the page itself moved focus there from the frame', async () => {
    const made = await inSecond()
    made.move(made.note, 'rest')
    steals(made)
    ends(made, 'note')
  })

  it.each([['moved focus to the note', 'human'], ['had the page move it there', 'rest']] as const)('goes to the note as before once the human %s from the title', async (_what, by) => {
    const made = await inSecond()
    steals(made)
    made.move(made.note, by)
    steals(made)
    ends(made, 'note', ['title', 'note'])
  })

  it('goes to the note as before once the human pressed on the title it rested on', async () => {
    const made = await inSecond()
    steals(made)
    made.frames.pagePressed()
    steals(made)
    ends(made, 'note', ['title', 'note'])
  })

  it('goes to the note as before when a third frame takes it once the core moved focus into another frame than the one pressed', async () => {
    const made = await inSecond()
    const third = { ...made.second }
    made.page.createElement = () => third
    made.frames.place('graph', 'v2', 'graph', { left: 600, top: 0, width: 300, height: 400 })
    await vi.advanceTimersByTimeAsync(0)
    made.frames.focusFrame('v1')
    made.settle()
    made.page.activeElement = third
    vi.advanceTimersByTime(FOCUS_WATCH_MS)
    made.answer()
    ends(made, 'note')
  })

  it('goes to the note as before after a key typed in the frame its press gave focus back to from the title', async () => {
    const made = await twoFrames()
    made.move(made.element, null)
    vi.advanceTimersByTime(FOCUS_WATCH_MS)
    made.press(made.second)
    made.move(made.second, null)
    vi.advanceTimersByTime(1)
    expect(made.told.at(-1)).toBe(url)
    made.human.acts++
    made.answer()
    vi.advanceTimersByTime(0)
    steals(made)
    ends(made, 'note', ['second', 'note'])
  })

  // The page stands still as the press brings focus in, so it never sees it there
  it.each([0, 60, 300])('goes to the title when the page never saw it in the frame pressed, that press and the answer %i ms late', async late => {
    const made = await twoFrames()
    made.move(made.element, null)
    vi.advanceTimersByTime(2 * FOCUS_WATCH_MS)
    expect(made.at()).toBe('title')
    made.move(made.element, null)
    vi.advanceTimersByTime(late)
    made.press(made.second)
    made.human.acts++
    made.answer()
    ends(made, 'title')
  })

  it('goes on from the note to the title when the press is heard after the page gave the focus back, even with a key typed between', async () => {
    const made = await twoFrames()
    // Answered on the ask made before the press, whose push comes after
    takes(made)
    expect(made.at()).toBe('note')
    vi.advanceTimersByTime(80)
    made.human.acts++
    // The window's own blur comes late and says of no move
    made.frames.focusMoved()
    made.press(made.second)
    expect(made.at()).toBe('title')
    ends(made, 'title', ['note'])
  })

  it('goes on to the title when main was silent and the press is heard only after', async () => {
    const made = await twoFrames()
    made.move(made.element, null)
    vi.advanceTimersByTime(600)
    expect(made.at()).toBe('note')
    vi.advanceTimersByTime(300)
    made.press(made.second)
    ends(made, 'title', ['note'])
  })

  it('goes to the title and is recorded again when the frame took it from the note once more before the press in the other is heard', async () => {
    const made = await twoFrames()
    takes(made)
    made.settle()
    made.move(made.element, null)
    made.press(made.second)
    expect(made.at()).toBe('frame')
    made.settle()
    made.answer()
    ends(made, 'title', ['note', 'title'])
  })

  it('stays in the note on a press heard once the human pressed there since, or 5 s after the page gave it back', async () => {
    const back = async () => {
      const made = await twoFrames()
      takes(made)
      expect(made.at()).toBe('note')
      return made
    }
    const pressed = await back()
    pressed.frames.pagePressed()
    pressed.press(pressed.second)
    expect(pressed.at()).toBe('note')
    const later = await back()
    vi.advanceTimersByTime(THEFTS_WITHIN_MS + 1)
    later.press(later.second)
    expect(later.at()).toBe('note')
  })

  it('stays with the frame a press in time brought it into just after the page gave it back to the note', async () => {
    const made = await twoFrames()
    takes(made)
    made.press(made.second)
    vi.advanceTimersByTime(10)
    made.move(made.second, null)
    vi.advanceTimersByTime(1000)
    expect(made.at()).toBe('second')
    expect(made.told.at(-1)).toBe(url)
    expect(made.thefts).toEqual(['note'])
  })
})

describe("focus the page rests on its own title as a press is on its way to a frame", () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  const shown = { left: 0, top: 0, width: 1, height: 1 }

  it.each(['before the look at focus', 'after it'])('lets the frame on screen in when focus reaches it %s', async when => {
    const { told, frames, move, press, element, note } = await letIn(shown)
    move(note)
    vi.advanceTimersByTime(0)
    press()
    expect(frames.pressOnItsWay()).toBe(true)
    move({}, 'rest')
    if (when === 'after it') vi.advanceTimersByTime(0)
    move(element)
    vi.advanceTimersByTime(1000)
    expect(told).toEqual([url, null, url])
  })

  it('lets it in on a press pushed after the move and before the look at it', async () => {
    const { told, move, press, element } = await letIn(shown)
    move({}, 'rest')
    press()
    vi.advanceTimersByTime(0)
    move(element)
    vi.advanceTimersByTime(1000)
    expect(told).toEqual([url, null, url])
  })

  // Each first press lands in the frame let in, which main is told again with the press's number, so a word main set
  // aside as older than the press comes right (D-909)
  it("lets it in no more than with no press once focus moved on in the page, 500 ms passed or the frame isn't on screen", async () => {
    const moved = await letIn(shown)
    moved.press()
    moved.move({}, 'rest')
    moved.move(moved.note)
    moved.move(moved.element)
    vi.advanceTimersByTime(1000)
    expect(moved.told).toEqual([url, url, null])
    const late = await letIn(shown)
    late.press()
    late.move({}, 'rest')
    vi.advanceTimersByTime(FOCUS_GRACE_MS + 1)
    late.move(late.element)
    vi.advanceTimersByTime(1000)
    expect(late.told).toEqual([url, url, null])
    const hidden = await letIn()
    hidden.press()
    expect(hidden.frames.pressOnItsWay()).toBe(false)
    hidden.move({}, 'rest')
    hidden.move(hidden.element)
    vi.advanceTimersByTime(1000)
    expect(hidden.told).toEqual([url, url, null])
  })

  it('takes a frame that had no press as its own move, as before', async () => {
    const { told, move, element } = await letIn(shown)
    move({}, 'rest')
    move(element)
    vi.advanceTimersByTime(1000)
    expect(told).toEqual([url, null])
  })
})

// Main's word of a press comes after the focus it brought, so a tab closing meanwhile has to leave focus to the frame
describe("a press in a frame main's word of is still to come", () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  const inNote = async () => {
    const made = await letIn({ left: 0, top: 0, width: 1, height: 1 })
    made.press(made.note)
    made.move(made.note)
    vi.advanceTimersByTime(FOCUS_GRACE_MS + 1)
    expect(made.frames.pressOnItsWay()).toBe(false)
    return made
  }

  it('is on its way from the focus it brought until main names it, focus on the title from the first look on', async () => {
    const { frames, move, press, element, at, answer, thefts } = await inNote()
    move(element)
    expect(frames.pressOnItsWay()).toBe(true)
    vi.advanceTimersByTime(50)
    expect(at()).toBe('title')
    expect(frames.pressOnItsWay()).toBe(true)
    vi.advanceTimersByTime(200)
    expect(frames.pressOnItsWay()).toBe(true)
    press()
    answer()
    vi.advanceTimersByTime(0)
    expect(at()).toBe('frame')
    expect(frames.pressOnItsWay()).toBe(false)
    expect(thefts).toEqual([])
  })

  it.each(['before the first look', 'after it'])('is no longer once main answers %s that it pushed none', async when => {
    const { frames, move, element, at, answer, thefts } = await inNote()
    move(element)
    if (when === 'after it') vi.advanceTimersByTime(100)
    expect(frames.pressOnItsWay()).toBe(true)
    answer()
    expect(frames.pressOnItsWay()).toBe(false)
    expect([at(), thefts]).toEqual(['note', ['note']])
  })

  it('is no longer after ten looks with main silent, 550 ms at most', async () => {
    const { frames, move, element, at } = await inNote()
    move(element)
    vi.advanceTimersByTime(499)
    expect(frames.pressOnItsWay()).toBe(true)
    vi.advanceTimersByTime(51)
    expect(frames.pressOnItsWay()).toBe(false)
    expect(at()).toBe('note')
  })

  it.each(['moved focus in the page', 'pressed in it'])('is no longer once the human %s', async how => {
    const { frames, move, element, note } = await inNote()
    move(element)
    vi.advanceTimersByTime(50)
    if (how === 'pressed in it') frames.pagePressed()
    else move(note)
    expect(frames.pressOnItsWay()).toBe(false)
  })

  it('stays on its way over focus the page moves by itself, as a close does, and still takes focus as main names it', async () => {
    const { frames, move, press, element, note, at, thefts } = await inNote()
    move(element)
    vi.advanceTimersByTime(50)
    move(note, 'rest')
    expect(frames.pressOnItsWay()).toBe(true)
    press()
    vi.advanceTimersByTime(0)
    expect([at(), thefts]).toEqual(['frame', []])
  })
})

describe("an open from a frame counted as the human's", () => {
  it('takes one open of the plugin pressed in, then none until the next press', () => {
    const credit = new OpenCredit(() => 0)
    expect(credit.use('kanban')).toBe(false)
    credit.pressed('kanban')
    expect(credit.use('kanban')).toBe(true)
    expect(credit.use('kanban')).toBe(false)
    credit.pressed('kanban')
    expect(credit.use('kanban')).toBe(true)
  })

  it("takes no open of a plugin after a press elsewhere or in another plugin's frame", () => {
    const credit = new OpenCredit(() => 0)
    credit.pressed('kanban')
    credit.pressed(null)
    expect(credit.use('kanban')).toBe(false)
    credit.pressed('kanban')
    credit.pressed('board')
    expect(credit.use('kanban')).toBe(false)
    expect(credit.use('board')).toBe(true)
  })

  it(`counts a press within ${OPEN_GRACE_MS} ms, or the release of a press not yet used, so a long press still opens once`, () => {
    let now = 0
    const credit = new OpenCredit(() => now)
    credit.pressed('kanban')
    now = OPEN_GRACE_MS + 1
    expect(credit.use('kanban')).toBe(false)
    credit.pressed('kanban')
    now += 2000
    credit.released('kanban')
    now += OPEN_GRACE_MS
    expect(credit.use('kanban')).toBe(true)
    credit.released('kanban')
    expect(credit.use('kanban')).toBe(false)
  })

  it("counts a release only after a press in the same plugin's frame", () => {
    const credit = new OpenCredit(() => 0)
    credit.released('kanban')
    expect(credit.use('kanban')).toBe(false)
    credit.pressed(null)
    credit.released('kanban')
    expect(credit.use('kanban')).toBe(false)
    credit.pressed('board')
    credit.released('kanban')
    expect(credit.use('kanban')).toBe(false)
  })

  it('takes no open of a plugin once a frame of its went, as on a stop or restart, but leaves another plugin\'s', () => {
    const credit = new OpenCredit(() => 0)
    credit.pressed('kanban')
    credit.forget('kanban')
    expect(credit.use('kanban')).toBe(false)
    credit.pressed('board')
    credit.forget('kanban')
    expect(credit.use('board')).toBe(true)
  })

  it("takes Enter in the plugin's frame as a press, one open each", () => {
    const credit = new OpenCredit(() => 0)
    credit.keyed('kanban')
    expect(credit.use('board')).toBe(false)
    expect(credit.use('kanban')).toBe(true)
    expect(credit.use('kanban')).toBe(false)
  })
})

describe('what a frame asks of the page', () => {
  it('takes an open and a numbered drag token ask for a path, as objects', () => {
    const asks = frameAsks(() => 0)
    expect(asks({ v: 1, kind: 'open', path: 'a.md' })).toEqual({ ask: { kind: 'open', path: 'a.md' }, ok: true })
    expect(asks({ v: 1, kind: 'drag-token', ask: 3, path: 'b/c.md' })).toEqual({ ask: { kind: 'drag-token', ask: 3, path: 'b/c.md' }, ok: true })
  })

  it('takes nothing else: text, another version or kind, no path, an empty or long one, an ask not a whole number', () => {
    const asks = frameAsks(() => 0)
    for (const message of [
      JSON.stringify({ v: 1, kind: 'open', path: 'a.md' }), null, 1, { v: 2, kind: 'open', path: 'a.md' }, { v: 1, kind: 'close', path: 'a.md' },
      { v: 1, kind: 'open' }, { v: 1, kind: 'open', path: '' }, { v: 1, kind: 'open', path: 'a'.repeat(513) }, { v: 1, kind: 'open', path: 1 },
      { v: 1, kind: 'drag-token', path: 'a.md' }, { v: 1, kind: 'drag-token', ask: 1.5, path: 'a.md' }, { v: 1, kind: 'drag-token', ask: -1, path: 'a.md' },
    ]) expect(asks(message)).toBeNull()
  })

  it('takes no path the note path check refuses, as the worker\'s editor.open', () => {
    const asks = frameAsks(() => 0)
    for (const path of ['a\\b.md', 'c:x.md', 'a\u0001.md', '\ud800.md', 'a//b.md']) {
      expect(asks({ v: 1, kind: 'open', path })).toBeNull()
      expect(asks({ v: 1, kind: 'drag-token', ask: 1, path })).toBeNull()
    }
    expect(asks({ v: 1, kind: 'open', path: 'notes/a b.md' })?.ok).toBe(true)
  })

  it(`answers asks past ${FRAME_ASKS_PER_SECOND} a second as not ok and takes them again in the next`, () => {
    let now = 0
    const asks = frameAsks(() => now)
    for (let i = 0; i < FRAME_ASKS_PER_SECOND; i++) expect(asks({ v: 1, kind: 'open', path: 'a.md' })?.ok).toBe(true)
    expect(asks({ v: 1, kind: 'drag-token', ask: 1, path: 'a.md' })).toEqual({ ask: { kind: 'drag-token', ask: 1, path: 'a.md' }, ok: false })
    now = 1000
    expect(asks({ v: 1, kind: 'open', path: 'a.md' })?.ok).toBe(true)
  })
})

describe('a note dragged out of a frame', () => {
  it('carries its token after the prefix, read back only from text holding exactly that', () => {
    const token = '0123456789abcdef0123456789abcdef'
    expect(dragTokenOf(`${DRAG_PREFIX}${token}`)).toBe(token)
    for (const text of ['', token, `${DRAG_PREFIX}`, `${DRAG_PREFIX}${token}0`, `${DRAG_PREFIX}${token.toUpperCase()}`, ` ${DRAG_PREFIX}${token}`, `hetu-note:${token}`, `${DRAG_PREFIX}${token}\n`]) {
      expect(dragTokenOf(text)).toBeNull()
    }
  })
})

describe('where the frames sit, as main is told (D-909)', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  const shown = { left: 0, top: 0, width: 1, height: 1 }

  it('tells main each frame on screen by its URL and box, with the page\'s size, once it is loaded and as the layout places it', async () => {
    const { placed } = await letIn(shown)
    expect(placed).toEqual([{ width: 1000, height: 600, boxes: [{ url, left: 10, top: 20, width: 300, height: 400 }] }])
  })

  it('tells main again only when that changed: a frame hidden, a page of another size, the frame gone', async () => {
    const { frames, placed, view } = await letIn(shown)
    frames.placed()
    expect(placed).toHaveLength(1)
    frames.place('kanban', 'v1', 'board', null)
    frames.placed()
    expect(placed.at(-1)).toEqual({ width: 1000, height: 600, boxes: [] })
    frames.place('kanban', 'v1', 'board', shown)
    frames.placed()
    view.innerWidth = 1200
    frames.placed()
    expect(placed.at(-1)).toEqual({ width: 1200, height: 600, boxes: [{ url, left: 10, top: 20, width: 300, height: 400 }] })
    frames.remove('v1', false)
    expect(placed.at(-1)).toEqual({ width: 1200, height: 600, boxes: [] })
    expect(placed).toHaveLength(5)
  })

  it('tells main of a change over the frames at once, with no wait for a frame to be drawn', async () => {
    const { frames, placed, view } = await letIn(shown)
    const raf = vi.fn()
    vi.stubGlobal('requestAnimationFrame', raf)
    view.innerWidth = 1200
    frames.overChanged()
    expect(placed.at(-1)).toEqual({ width: 1200, height: 600, boxes: [{ url, left: 10, top: 20, width: 300, height: 400 }] })
    expect(raf).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('tells main of no frame hidden by the layout or not yet loaded', async () => {
    const { placed } = await letIn()
    expect(placed).toEqual([{ width: 1000, height: 600, boxes: [] }])
  })
})
