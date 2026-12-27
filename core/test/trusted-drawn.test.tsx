import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DelaysLeft, DrawnWord, HeldRequest, ListedPlugin, SecurityList } from '../api/actions.ts'
import { FIRST_IN_LINE_MS, INPUT_DELAY_MS } from '../api/trusted.ts'
import { SeenCount, TICK_MS } from '../backend/runtime/seen-count.ts'
import { type Armed, Arming } from '../frontend/trusted/arming.ts'
import type { Kept } from '../frontend/trusted/drawing.tsx'
import { ASK_MS, DrawnWords, NO_ANSWER_MS, UNHEARD } from '../frontend/trusted/drawn.ts'
import { Held } from '../frontend/trusted/held.ts'
import { FOLDER_PLACE, placedKey, screen, type Shown, STOPPED_PLACE, SWITCH_PLACE, type Tab, TrustedPage } from '../frontend/trusted/view.ts'
import { drawnOf, listenToInput, WindowBody } from '../frontend/trusted/window.tsx'
import { handClock } from './hand-clock.ts'

// What the trusted page tells main of its drawing and when main's answer lets its Confirm go (EP-88)

afterEach(() => void vi.unstubAllGlobals())

// Two frames of 16 ms
const FRAMES = 32

// Main answers nothing until the test says so
function silent() {
  const time = handClock()
  const said: (DrawnWord & { at: number, answer: (left: DelaysLeft | null) => void })[] = []
  const words = new DrawnWords({ say: (word, answer) => void said.push({ ...word, at: time.clock(), answer }), frames: act => time.later(act, FRAMES), later: time.later, clock: time.clock }, true)
  const painted = () => said.filter(word => word.painted)
  return { ...time, words, said, painted }
}

// Main as it is, its answers and its words to the page TRIP ms on their way. focused is whether the window got focus as
// it showed
const TRIP = 2
function withMain(focused = true) {
  const time = handClock()
  const said: DrawnWord[] = []
  // What the main under test may be kept from: its own timers and what is said to it wait
  let busy = false
  let line: (() => void)[] = []
  const inMain = (act: () => void) => () => void (busy ? line.push(act) : act())
  const main = new SeenCount({
    clock: time.clock, later: (act, ms) => time.later(inMain(act), ms), tell: () => void time.later(() => words.anew(), TRIP),
  })
  const words: DrawnWords = new DrawnWords({
    say: (word, answer) => {
      said.push(word)
      time.later(inMain(() => {
        const left = main.drew(word)
        time.later(() => answer(left), TRIP)
      }), TRIP)
    },
    frames: act => time.later(act, FRAMES), later: time.later, clock: time.clock,
  }, focused)
  const free = () => {
    busy = false
    const waited = line
    line = []
    for (const act of waited) act()
  }
  // Turns of ms each with a moment between, as a plugin that floods main makes them
  const turns = (ms: number, count: number) => {
    for (let i = 0; i < count; i++) {
      busy = true
      time.pass(ms)
      free()
    }
  }
  main.first('a')
  if (focused) main.gainedFocus()
  else main.newShowing()
  // Until Confirm goes live, null for never in ms
  const live = (ms: number) => {
    const from = time.clock()
    while (time.clock() - from < ms) {
      if (words.snapshot().confirm) return time.clock() - from
      time.pass(1)
    }
    return null
  }
  return { ...time, main, words, said, live, turns, stick: () => { busy = true }, free }
}

describe('what the page says to main', () => {
  it('says a new drawing at once as not painted and two frames later as painted, and the same one no second time', () => {
    const { words, said, pass } = silent()
    words.place('k1', 'a')
    pass(FRAMES - 1)
    expect(said).toMatchObject([{ showing: 0, draw: 1, request: 'a', painted: false, at: 0 }])
    pass(1)
    expect(said.slice(1)).toMatchObject([{ showing: 0, draw: 1, request: 'a', painted: true, at: FRAMES }])
    words.place('k1', 'a')
    pass(100)
    expect(said).toHaveLength(2)
    words.place('k2', null)
    pass(FRAMES)
    expect(said.slice(2)).toMatchObject([{ draw: 2, request: null, painted: false }, { draw: 2, request: null, painted: true }])
  })

  it('says a drawing replaced before its frames as not painted alone', () => {
    const { words, said, pass } = silent()
    words.place('k1', 'a')
    pass(FRAMES - 1)
    words.place('k2', 'b')
    pass(FRAMES)
    expect(said.map(({ draw, painted }) => [draw, painted])).toEqual([[1, false], [2, false], [2, true]])
  })

  it('learns main’s number from an answer that names another, and says its word again two frames later', () => {
    const { words, painted, pass, clock } = silent()
    words.place('k1', 'a')
    pass(FRAMES)
    painted()[0]!.answer({ showing: 4, input: 200, confirm: 1000 })
    pass(FRAMES - 1)
    expect(painted()).toHaveLength(1)
    pass(1)
    expect(painted()[1]).toMatchObject({ showing: 4, draw: 1, at: clock() })
  })

  it('says nothing before a drawing and nothing once it went', () => {
    const { words, said, pass, waiting } = silent()
    words.anew()
    words.gainedFocus()
    pass(5000)
    expect(said).toEqual([])
    words.place('k1', 'a')
    pass(FRAMES)
    words.stop()
    said.at(-1)!.answer({ showing: 0, input: 0, confirm: 0 })
    words.anew()
    pass(5000)
    expect([said.length, waiting(), words.snapshot()]).toEqual([2, 0, UNHEARD])
  })

  // A drag has main tell of many showings
  it('has one word on its way at a time, one more after its answer however often main counted anew', () => {
    const { words, painted, pass } = silent()
    words.place('k1', 'a')
    pass(FRAMES)
    for (let i = 0; i < 20; i++) words.anew()
    expect(painted()).toHaveLength(1)
    painted()[0]!.answer({ showing: 0, input: 0, confirm: 0 })
    expect(painted()).toHaveLength(2)
    // The first answer may be from before main counted anew
    expect(words.snapshot().confirm).toBe(false)
    painted()[1]!.answer({ showing: 0, input: 0, confirm: 0 })
    expect(words.snapshot()).toEqual({ input: true, confirm: true, says: null })
  })

  it('says a refused word again after 100 ms, as one with no answer', () => {
    const { words, painted, pass } = silent()
    words.place('k1', 'a')
    pass(FRAMES)
    for (let i = 0; i < 19; i++) {
      painted().at(-1)!.answer(null)
      pass(ASK_MS)
    }
    expect(painted()).toHaveLength(20)
    expect(words.snapshot().says).toBeNull()
    painted().at(-1)!.answer(null)
    pass(ASK_MS)
    expect(words.snapshot()).toEqual({ input: false, confirm: false, says: 'silent' })
  })

  it('asks no more while the window is without focus and at once when it is back', () => {
    const { words, painted, pass } = silent()
    words.place('k1', 'a')
    pass(FRAMES)
    painted()[0]!.answer({ showing: 0, input: 0, confirm: 5 })
    words.lostFocus()
    pass(10_000)
    expect(painted()).toHaveLength(1)
    words.gainedFocus()
    expect(painted()).toHaveLength(2)
    painted()[1]!.answer({ showing: 0, input: 0, confirm: 5 })
    // Main’s count is behind, so asked again, no sooner than 100 ms after the last
    pass(ASK_MS - 1)
    expect(painted()).toHaveLength(2)
    pass(1)
    expect(painted()).toHaveLength(3)
  })
})

describe('when main’s answer lets Confirm go', () => {
  it('goes live once main says nothing is left of both, what waits for the input delay alone before it', () => {
    const { words, painted, pass } = silent()
    words.place('k1', 'a')
    pass(FRAMES)
    const answers: [number, number, boolean, boolean][] = [[200, 1000, false, false], [0, 800, true, false], [0, 1, true, false], [0, 0, true, true]]
    for (const [input, confirm, first, second] of answers) {
      painted().at(-1)!.answer({ showing: 0, input, confirm })
      expect(words.snapshot(), `${input} and ${confirm} left`).toEqual({ input: first, confirm: second, says: null })
      pass(Math.max(ASK_MS, input === 0 ? confirm : input))
    }
  })

  it('never goes live with no request on the page, nor on an answer to an older word or to another drawing', () => {
    const { words, said, painted, pass } = silent()
    const over = { showing: 0, input: 0, confirm: 0 }
    words.place('k1', null)
    pass(FRAMES)
    painted()[0]!.answer(over)
    expect(words.snapshot()).toMatchObject({ input: true, confirm: false })
    words.place('k2', 'a')
    expect(words.snapshot()).toEqual(UNHEARD)
    said.find(word => word.draw === 2 && !word.painted)!.answer(over)
    pass(FRAMES)
    painted()[0]!.answer(over)
    expect(words.snapshot()).toEqual(UNHEARD)
    painted()[1]!.answer(null)
    pass(ASK_MS)
    painted()[1]!.answer(over)
    expect(words.snapshot()).toEqual(UNHEARD)
    painted()[2]!.answer(over)
    expect(words.snapshot().confirm).toBe(true)
  })

  it('goes grey at once when main counts anew, when the window gains focus and when something else is drawn', () => {
    for (const act of [(words: DrawnWords) => words.anew(), (words: DrawnWords) => words.gainedFocus(), (words: DrawnWords) => words.place('k2', 'b')]) {
      const { words, painted, pass } = silent()
      words.place('k1', 'a')
      pass(FRAMES)
      painted()[0]!.answer({ showing: 0, input: 0, confirm: 0 })
      expect(words.snapshot().confirm).toBe(true)
      act(words)
      expect(words.snapshot()).toEqual(UNHEARD)
    }
  })

  it('says main never answered after 2 s, which only an answer to the newest word ends, however late', () => {
    const { words, painted, pass } = silent()
    words.place('k1', 'a')
    pass(FRAMES + NO_ANSWER_MS - 1)
    expect(words.snapshot().says).toBeNull()
    pass(1)
    expect(words.snapshot()).toEqual({ input: false, confirm: false, says: 'silent' })
    // The same word was said again by then
    words.gainedFocus()
    expect(painted()).toHaveLength(3)
    for (const older of painted().slice(0, 2)) older.answer({ showing: 0, input: 0, confirm: 0 })
    expect(words.snapshot()).toEqual({ input: false, confirm: false, says: 'silent' })
    pass(5000)
    painted()[2]!.answer({ showing: 0, input: 0, confirm: 0 })
    expect(words.snapshot()).toEqual({ input: true, confirm: true, says: null })
  })

  // A word the router drops gets no reply
  it('says a word with no reply again every 2 s while focused, its line there until an answer to any of them comes', () => {
    for (const answered of [0, 1, 3]) {
      const { words, painted, pass, waiting } = silent()
      words.place('k1', 'a')
      pass(FRAMES + NO_ANSWER_MS - 1)
      expect(painted()).toHaveLength(1)
      pass(1)
      for (let i = 0; i < 2; i++) {
        pass(NO_ANSWER_MS - 1)
        expect(painted()).toHaveLength(2 + i)
        pass(1)
        expect(words.snapshot()).toEqual({ input: false, confirm: false, says: 'silent' })
      }
      expect(painted().map(({ at, showing, draw, request }) => [at, showing, draw, request])).toEqual([0, 1, 2, 3].map(i => [FRAMES + i * NO_ANSWER_MS, 0, 1, 'a']))
      painted()[answered]!.answer({ showing: 0, input: 0, confirm: 0 })
      expect(words.snapshot(), `the answer to word ${answered + 1}`).toEqual({ input: true, confirm: true, says: null })
      expect(waiting()).toBe(0)
      pass(10_000)
      expect(painted()).toHaveLength(4)
    }
  })

  it('waits for the two frames of a new number and says no word before them as main’s 2 s end', () => {
    const { words, said, painted, pass } = silent()
    words.place('k1', 'a')
    pass(FRAMES + NO_ANSWER_MS - 1)
    said[0]!.answer({ showing: 5, input: 200, confirm: 1000 })
    pass(FRAMES - 1)
    expect(painted()).toHaveLength(1)
    pass(1)
    expect(painted().slice(1)).toMatchObject([{ showing: 5, draw: 1 }])
  })

  it('takes one answer to a word said more than once, so one that comes later ends nothing', () => {
    const { words, painted, pass } = silent()
    words.place('k1', 'a')
    pass(FRAMES + NO_ANSWER_MS)
    painted()[0]!.answer({ showing: 3, input: 200, confirm: 1000 })
    painted()[1]!.answer({ showing: 3, input: 0, confirm: 0 })
    expect(words.snapshot()).toEqual(UNHEARD)
    pass(FRAMES)
    expect(painted()).toHaveLength(3)
    expect(painted()[2]).toMatchObject({ showing: 3 })
  })

  it('goes live on no answer to a word main counted anew after, said more than once or not', () => {
    const { words, painted, pass } = silent()
    words.place('k1', 'a')
    pass(FRAMES)
    words.anew()
    pass(NO_ANSWER_MS)
    expect(painted()).toHaveLength(2)
    painted()[0]!.answer({ showing: 0, input: 0, confirm: 0 })
    expect(words.snapshot()).toEqual(UNHEARD)
    expect(painted()).toHaveLength(3)
    painted()[1]!.answer({ showing: 0, input: 0, confirm: 0 })
    expect(words.snapshot()).toEqual(UNHEARD)
    painted()[2]!.answer({ showing: 0, input: 0, confirm: 0 })
    expect(words.snapshot().confirm).toBe(true)
  })

  it('says no word again while the window is without focus, and one as it is back', () => {
    for (const leaves of [100, NO_ANSWER_MS + 100]) {
      const { words, painted, pass, waiting } = silent()
      words.place('k1', 'a')
      pass(FRAMES + leaves)
      const said = painted().length
      words.lostFocus()
      pass(20_000)
      expect([painted().length, waiting()]).toEqual([said, 0])
      expect(words.snapshot().says).toBe('silent')
      words.gainedFocus()
      expect(painted()).toHaveLength(said + 1)
    }
  })
})

describe('the page with main’s own count', () => {
  it('goes live about 1 s after its drawing is painted, with few words said', () => {
    const { words, said, live } = withMain()
    words.place('k1', 'a')
    const at = live(5000)!
    // Two frames, two trips to learn the number, two frames more, the second, then the last trip there and back
    expect(at).toBeGreaterThanOrEqual(FRAMES + FIRST_IN_LINE_MS)
    expect(at).toBeLessThan(2 * FRAMES + FIRST_IN_LINE_MS + 6 * TRIP + TICK_MS)
    expect(said.length).toBeLessThanOrEqual(5)
  })

  // Contract run 9 and D-878: coming back costs the 200 ms alone
  it('comes back live 200 ms after a drag ended or the focus came back, not another second', () => {
    const { main, words, live, pass } = withMain()
    words.place('k1', 'a')
    live(5000)
    for (let i = 0; i < 30; i++) {
      main.newShowing()
      pass(10)
      expect(words.snapshot().confirm).toBe(false)
    }
    expect(live(5000)).toBeLessThan(INPUT_DELAY_MS + 2 * FRAMES + 10 * TRIP + TICK_MS + ASK_MS)
    main.lostFocus()
    words.lostFocus()
    pass(3000)
    main.gainedFocus()
    words.gainedFocus()
    const back = live(5000)!
    expect(back).toBeGreaterThanOrEqual(INPUT_DELAY_MS)
    expect(back).toBeLessThan(INPUT_DELAY_MS + 2 * FRAMES + 10 * TRIP + ASK_MS)
  })

  // Contract run 7
  it('stays grey by main’s count while a plugin keeps main busy, says so, and goes live once main counted the second', () => {
    const { words, turns, live } = withMain()
    words.place('k1', 'a')
    turns(500, 6)
    expect(words.snapshot()).toMatchObject({ confirm: false, says: 'busy' })
    expect(live(5000)).not.toBeNull()
    expect(words.snapshot().says).toBeNull()
  })

  it('says main never answers while it is stuck, and goes live after it is free', () => {
    const { words, pass, stick, free, live } = withMain()
    words.place('k1', 'a')
    pass(300)
    stick()
    pass(5000)
    expect(words.snapshot()).toEqual({ input: false, confirm: false, says: 'silent' })
    free()
    expect(live(5000)).toBeGreaterThan(500)
  })

  // The person clicked elsewhere while it loaded, or the OS refused it the focus
  it('says no line and stops asking in a window that never got focus, and goes live a second after it does', () => {
    const { main, words, said, pass, live, waiting } = withMain(false)
    words.place('k1', 'a')
    pass(1000)
    const first = said.length
    for (let i = 0; i < 100; i++) {
      expect(words.snapshot()).toMatchObject({ confirm: false, says: null })
      pass(100)
    }
    expect([said.length, waiting()]).toEqual([first, 0])
    main.gainedFocus()
    words.gainedFocus()
    const at = live(5000)!
    expect(at).toBeGreaterThanOrEqual(FIRST_IN_LINE_MS)
    expect(at).toBeLessThan(FIRST_IN_LINE_MS + 2 * FRAMES + 10 * TRIP + ASK_MS)
    expect(words.snapshot().says).toBeNull()
  })

  // The focus event never came, or came before the page listened, though main counts the window as focused
  it('goes live after a press or a key in a window the page never heard got focus, and asks nothing for one without focus', () => {
    for (const type of ['pointerdown', 'keydown']) {
      const { main, words, said, pass, live } = withMain(false)
      main.gainedFocus()
      words.place('k1', 'a')
      pass(10_000)
      expect(words.snapshot()).toMatchObject({ confirm: false, says: null })
      const page = new EventTarget()
      let focus = false
      vi.stubGlobal('window', page)
      vi.stubGlobal('document', { hasFocus: () => focus })
      for (const name of ['Element', 'HTMLElement', 'HTMLInputElement']) vi.stubGlobal(name, class {})
      listenToInput(new Arming(() => 0, { focusMs: 0, placedMs: 0 }, () => () => {}), new Held(), words)
      const before = said.length
      page.dispatchEvent(new Event(type))
      pass(1000)
      expect(said.length).toBe(before)
      focus = true
      page.dispatchEvent(new Event(type))
      expect(words.snapshot().confirm).toBe(false)
      expect(live(5000)).not.toBeNull()
      // Heard once, a press greys nothing
      page.dispatchEvent(new Event(type))
      expect(words.snapshot().confirm).toBe(true)
    }
  })

  it('drops the line that says main is busy as the window loses focus, and keeps the one that says it can’t tell', () => {
    const { main, words, turns, pass, stick } = withMain()
    words.place('k1', 'a')
    turns(500, 6)
    expect(words.snapshot().says).toBe('busy')
    main.lostFocus()
    words.lostFocus()
    expect(words.snapshot()).toMatchObject({ confirm: false, says: null })
    pass(5000)
    expect(words.snapshot()).toMatchObject({ confirm: false, says: null })
    stick()
    words.gainedFocus()
    pass(NO_ANSWER_MS)
    words.lostFocus()
    expect(words.snapshot().says).toBe('silent')
  })

  it('never says it is busy of a window that was only without focus', () => {
    const { main, words, pass } = withMain()
    words.place('k1', 'a')
    pass(400)
    main.lostFocus()
    words.lostFocus()
    pass(10_000)
    main.gainedFocus()
    words.gainedFocus()
    pass(300)
    expect(words.snapshot().says).toBeNull()
  })
})

describe('the drawing main hears of', () => {
  const page = new TrustedPage({ send: () => {}, listen: () => {} })
  const plugin = (over: Partial<ListedPlugin>): ListedPlugin => ({
    id: 'search', from: 'folder', place: 'sandboxed', state: 'ready', reason: null, security: false, on: true, items: [], class: 1, madeFor: null, ...over,
  })
  const asks = (over: Partial<HeldRequest> = {}): HeldRequest => ({ id: 'r1', kind: 'plugin.off', plugin: 'search', text: 'Switch search off', notes: ['n'], type: null, root: null, field: null, ...over })
  const list = (over: Partial<SecurityList> = {}): SecurityList => ({
    plugins: [plugin({})], switches: { devMode: [], execAnyCommand: [], skipVerification: false, allowUnsigned: [], confirmOff: false },
    limits: { all: {}, plugins: {} }, luoshu: null, requests: [asks()], identities: [], stopped: null, scanned: true, startupDue: false, ...over,
  })
  const shown = (tab: Tab, from: string | null, over: Partial<SecurityList> = {}): Shown =>
    ({ screen: screen(list(over), null, tab), note: null, refused: false, asked: from === null ? null : 'r1', from })
  const past: Armed = { focus: false, request: null, staging: null, confirms: true, main: { input: true, confirm: true, says: null } }
  const kept: Kept = { drafts: {}, keep: () => {}, drop: () => {}, advanced: true, fold: () => {}, list: { open: new Set(['folder:search']), install: false, visits: 0, landed: 0 } }
  const draw = (one: Shown, armed = past) => renderToStaticMarkup(<WindowBody shown={one} armed={armed} page={page} kept={kept} said="" />)
  const confirms = (one: Shown) => [...draw(one).matchAll(/>Confirm<\/button>/g)].length
  const stopped = { control: 'gate', why: 'start-failed', reason: 'state-changed', again: false } as const

  // Every place that can hold a Confirm. Drawn in window.tsx says the drawing for all of them
  const places: [string, Shown][] = [
    ['above the tabs', shown('plugins', null)],
    ['a row', shown('plugins', 'folder:search main')],
    ['the folder button', shown('notes', FOLDER_PLACE)],
    ['a switch', shown('switches', `${SWITCH_PLACE}confirm`)],
    ['the stopped choices', shown('plugins', STOPPED_PLACE, { stopped })],
  ]

  it.each(places)('names the request whose Confirm is in %s', (_name, one) => {
    expect(confirms(one)).toBe(1)
    expect(drawnOf(one).request).toBe('r1')
  })

  it('is another one at each place, and names no request where none waits', () => {
    expect(new Set(places.map(([, one]) => drawnOf(one).key)).size).toBe(places.length)
    for (const none of [shown('plugins', null, { requests: [] }), shown('plugins', null, { requests: [], stopped })]) {
      expect([confirms(none), drawnOf(none).request]).toEqual([0, null])
      expect(drawnOf(none).key).not.toBe('')
    }
  })

  it('is another one as the stopped mode comes and for each staging found', () => {
    const none = shown('plugins', null, { requests: [] })
    const found = (staged: string) => drawnOf({ ...none, screen: { ...none.screen, installing: { step: 'found', staged } as Shown['screen']['installing'] } }).key
    expect(new Set([drawnOf(none).key, drawnOf(shown('plugins', null, { requests: [], stopped })).key, found('s1'), found('s2')]).size).toBe(4)
    expect(found('s1')).toBe(found('s1'))
  })

  // The page's grey and main's count both start by this key, so one field left out would break both guards
  it('is another one once any field a Confirm draws changed', () => {
    const base = shown('plugins', null).screen.request!
    const changed: { [Field in keyof typeof base]: (typeof base)[Field] | null } = {
      id: 'r2', heading: [{ text: 'other', label: false }], notes: ['other'], type: 'gate', revoke: { kind: 'identity.revoke', root: 'a', field: 'b' }, asker: 'other',
      // Not drawn: the words come from them, as the fields above
      kind: null, plugin: null, text: null, root: null, field: null,
    }
    const keyOf = (request: typeof base) => {
      const one = shown('plugins', null)
      return drawnOf({ ...one, screen: { ...one.screen, request } }).key
    }
    const markup = (request: typeof base) => {
      const one = shown('plugins', null)
      return draw({ ...one, screen: { ...one.screen, request } })
    }
    for (const [field, value] of Object.entries(changed)) {
      if (value === null) continue
      expect(keyOf({ ...base, [field]: value }), field).not.toBe(keyOf(base))
      if (field !== 'id') expect(markup({ ...base, [field]: value }), `${field} is drawn`).not.toBe(markup(base))
    }
    // One no Confirm draws, so it needs no key
    for (const field of ['kind', 'plugin', 'root', 'field'] as const) expect(markup({ ...base, [field]: 'x' as never }), field).toBe(markup(base))
  })

  // Main refuses a Confirm before its request was seen for its second, the security view on or off
  it('greys Confirm until main’s answer and disables it until the page’s own delay passed, the security view on or off', () => {
    const view = (on: boolean) => plugin({ id: 'security-view', from: 'core', place: 'core', security: true, on, state: on ? 'ready' : 'off', class: null })
    for (const on of [true, false]) {
      const one = shown('plugins', null, { plugins: [plugin({}), view(on)] })
      const armed: Armed = { ...past, request: placedKey(one) }
      const button = (at: Armed) => /<button[^>]*>Confirm<\/button>/.exec(draw(one, at))![0]
      expect(button({ ...armed, main: { input: true, confirm: false, says: null } }), `view ${on}`).toContain('aria-disabled="true"')
      expect(button({ ...armed, confirms: false }), `view ${on}`).toMatch(/ disabled=""/)
      expect(button(armed), `view ${on}`).not.toMatch(/disabled/)
    }
  })

  // With Confirms off or the security view off main counts the press behind each ask, as it counts a Confirm's
  it('greys what asks for a change until main’s answer only while one can apply with no Confirm, and never what stops or leaves', () => {
    const grey = (over: Partial<SecurityList>, tab: Tab = 'plugins') => {
      const markup = draw(shown(tab, null, { requests: [], ...over }), { ...past, main: UNHEARD })
      return [...markup.matchAll(/<button([^>]*)>([^<]*)/g)].filter(([, marks]) => / aria-disabled="true"/.test(marks!) && !/role="tab"/.test(marks!))
        .map(([, marks, text]) => /aria-label="([^"]*)"/.exec(marks!)?.[1] ?? text)
    }
    const confirmOff = { switches: { ...list().switches, confirmOff: true } }
    const viewOff = { plugins: [plugin({}), plugin({ id: 'security-view', from: 'core', place: 'core', security: true, on: false, state: 'off', class: null })] }
    expect(grey({})).toEqual([])
    for (const off of [confirmOff, viewOff]) {
      const held = grey(off)
      expect(held).toEqual(expect.arrayContaining(['search', 'Reset search', 'Remove search']))
      for (const free of ['Stop search', 'Restart hetu', 'Quit', 'Install from a zip']) expect(held).not.toContain(free)
      expect(grey(off, 'notes')).toEqual(['Pick a folder'])
    }
    const choices = grey({ ...confirmOff, stopped })
    expect(choices).toEqual(['Start without the gate'])
  })
})
