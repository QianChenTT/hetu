import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HeldRequest, ListedPlugin, SecurityList } from '../api/actions.ts'
import type { Change } from '../api/changes.ts'
import { describeChange } from '../api/describe.ts'
import { confirmPlace, saidIn, type Shown, type Tab, TrustedPage } from '../frontend/trusted/view.ts'
import { sizeOf } from '../frontend/trusted/words.ts'

// Where the Confirm of a press in the plugin list stands, whichever of the core's event and its answer comes first

const read = { type: 'luoshu.read' as const, paths: ['**'] }
const exec = { type: 'exec' as const, commands: [['git', 'pull']], env: [] }
const plugin = (over: Partial<ListedPlugin>): ListedPlugin => ({
  id: 'search', from: 'folder', place: 'sandboxed', state: 'ready', reason: null, security: false, on: true, items: [], class: 1, madeFor: null, ...over,
})
const plugins = [
  plugin({ id: 'git', items: [{ capability: exec, off: false, firstUse: false }, { capability: read, off: true, firstUse: false }] }),
  plugin({ id: 'heartbeat', from: 'core', place: 'core', class: null }),
  plugin({ id: 'new-one', state: 'found', reason: 'new', on: false, class: null }),
  plugin({ id: 'search', state: 'off', reason: 'off', on: false }),
]
const list = (requests: HeldRequest[], rows = plugins): SecurityList => ({
  plugins: rows, switches: { devMode: [], execAnyCommand: [], skipVerification: false, allowUnsigned: [], confirmOff: false },
  limits: { all: {}, plugins: {} }, luoshu: null, requests, identities: [], stopped: null, scanned: true, startupDue: false,
})
const held = (id: string, change: Change): HeldRequest =>
  ({ id, kind: change.kind, plugin: 'plugin' in change ? change.plugin : null, ...describeChange(change), type: null, root: null, field: null })

type Message = { kind?: string, id?: number, action?: string }

// The core as the page hears it: each list it asks for waits until it is answered
function made(first: HeldRequest[] = [], tab: Tab = 'plugins') {
  let hears: (message: unknown) => void = () => {}
  const sent: Message[] = []
  const page = new TrustedPage({ send: message => void sent.push(message as Message), listen: next => void (hears = next) })
  const drawn: Shown[] = []
  page.subscribe(() => drawn.push(page.snapshot()!))
  const answer = (one: Message, result: unknown) => hears({ v: 1, kind: 'reply', id: one.id, ok: true, result })
  const lists = (now: SecurityList) => {
    for (const one of sent.splice(0).filter(each => each.action === 'security.list')) answer(one, now)
  }
  page.start()
  lists(list(first))
  page.pickTab(tab)
  drawn.length = 0
  return {
    page, drawn, lists, answer, refuse: (one: Message, code: string) => hears({ v: 1, kind: 'reply', id: one.id, ok: false, refusal: { code } }), event: () => hears({ v: 1, kind: 'event', topic: 'core.status', seq: 1 }),
    take: (action: string) => sent.splice(sent.findIndex(one => one.action === action), 1)[0]!,
  }
}

const presses: [string, Change, string][] = [
  ['approve', { kind: 'plugin.approve', plugin: 'new-one' }, 'folder:new-one main'],
  ['switch on', { kind: 'plugin.on', plugin: 'search' }, 'folder:search main'],
  ['grant on', { kind: 'item.on', plugin: 'git', capability: read }, `folder:git item ${JSON.stringify([['paths', ['**']], ['type', 'luoshu.read']])}`],
  ['any command', { kind: 'exec.anyCommand', plugin: 'git', on: true }, 'folder:git any'],
  ['reset', { kind: 'plugin.reset', plugin: 'git' }, 'folder:git reset'],
  ['remove', { kind: 'plugin.remove', plugin: 'git' }, 'folder:git remove'],
  ['heartbeat off', { kind: 'plugin.off', plugin: 'heartbeat' }, 'core:heartbeat main'],
]
const above = (drawn: Shown[]) => drawn.filter(shown => shown.screen.request !== null && confirmPlace(shown) === null)

describe.each(presses)('a press in a row for %s', (_, change, from) => {
  const mine = held('r1', change)
  // What ships with hetu has its rows in the Switches tab
  const tab: Tab = from.startsWith('core:') ? 'switches' : 'plugins'

  it('never draws its request above the tabs, the event read before the answer', () => {
    const { page, drawn, lists, answer, event, take } = made([], tab)
    page.ask(change, undefined, from)
    const ask = take('security.request')
    event()
    lists(list([mine]))
    expect(drawn.filter(shown => shown.screen.request !== null)).toEqual([])
    answer(ask, { held: 'r1' })
    lists(list([mine]))
    expect(above(drawn)).toEqual([])
    expect(confirmPlace(page.snapshot()!)).toBe(from)
  })

  it('never draws its request above the tabs, the answer before the event', () => {
    const { page, drawn, lists, answer, event, take } = made([], tab)
    page.ask(change, undefined, from)
    answer(take('security.request'), { held: 'r1' })
    event()
    lists(list([mine]))
    expect(above(drawn)).toEqual([])
    expect(confirmPlace(page.snapshot()!)).toBe(from)
  })

  it('never draws its request above the tabs, the event’s list read around the answer', () => {
    const { page, drawn, lists, answer, event, take } = made([], tab)
    page.ask(change, undefined, from)
    const ask = take('security.request')
    event()
    const early = take('security.list')
    answer(ask, { held: 'r1' })
    answer(early, list([mine]))
    lists(list([mine]))
    expect(above(drawn)).toEqual([])
    expect(confirmPlace(page.snapshot()!)).toBe(from)
  })

  it('keeps its Confirm in place while it applies, its row gone or not, then its answer there', () => {
    const { page, drawn, lists, answer, event, take } = made([], tab)
    page.ask(change, undefined, from)
    answer(take('security.request'), { held: 'r1' })
    lists(list([mine]))
    page.confirm('r1')
    const confirm = take('security.confirm')
    event()
    lists(list([mine], plugins.filter(one => !('plugin' in change) || one.id !== change.plugin)))
    event()
    lists(list([], plugins.filter(one => !('plugin' in change) || one.id !== change.plugin)))
    expect(saidIn(page.snapshot()!)).toEqual([{ place: from, note: null, denied: null }])
    answer(confirm, null)
    lists(list([], plugins))
    expect(above(drawn)).toEqual([])
    // Quiet, since what changed says it, but read out
    expect(saidIn(page.snapshot()!)).toEqual([{ place: from, note: expect.any(String), denied: null, quiet: true }])
  })
})

describe('a request the press did not raise', () => {
  const change: Change = { kind: 'plugin.remove', plugin: 'git' }
  const other = held('r0', { kind: 'plugin.approve', plugin: 'new-one' })
  afterEach(() => void vi.useRealTimers())

  it('is drawn above the tabs at once while a press waits for its answer', () => {
    const { page, drawn, lists, answer, event, take } = made()
    page.ask(change, undefined, 'folder:git remove')
    const ask = take('security.request')
    event()
    lists(list([other, held('r1', change)]))
    expect(drawn.at(-1)!.screen.request!.id).toBe('r0')
    answer(ask, { held: 'r1' })
    lists(list([other, held('r1', change)]))
    expect(confirmPlace(page.snapshot()!)).toBeNull()
    // The row says it waits behind another request, so the press leaves no note of its own
    expect(page.snapshot()!.said).toEqual([])
  })

  it('stays above the tabs when it was there before the press and is found by it only with the answer', () => {
    const { page, drawn, lists, answer, event, take } = made([other])
    expect(page.snapshot()!.screen.request!.id).toBe('r0')
    page.ask({ kind: 'plugin.approve', plugin: 'new-one' }, undefined, 'folder:new-one main')
    const ask = take('security.request')
    event()
    lists(list([other]))
    expect(drawn.filter(shown => shown.screen.request === null)).toEqual([])
    expect(confirmPlace(page.snapshot()!)).toBeNull()
    answer(ask, { held: 'r0' })
    lists(list([other]))
    expect(confirmPlace(page.snapshot()!)).toBe('folder:new-one main')
  })

  // One kind for one plugin asked by another window, which the core answered with another request
  it('never stands in the row unless the core answered the press with it', () => {
    const { page, lists, answer, event, take } = made()
    page.ask(change, undefined, 'folder:git remove')
    const ask = take('security.request')
    event()
    lists(list([held('r9', change), held('r1', change)]))
    answer(ask, { held: 'r1' })
    lists(list([held('r9', change), held('r1', change)]))
    expect(page.snapshot()!.screen.request!.id).toBe('r9')
    expect(confirmPlace(page.snapshot()!)).toBeNull()
  })

  it('is drawn when the press was refused or goes unanswered for too long', () => {
    vi.useFakeTimers()
    const { page, lists, event, take } = made()
    page.ask(change, undefined, 'folder:git remove')
    take('security.request')
    event()
    lists(list([held('r1', change)]))
    expect(page.snapshot()!.screen.request).toBeNull()
    vi.advanceTimersByTime(2000)
    expect(page.snapshot()!.screen.request!.id).toBe('r1')
    expect(confirmPlace(page.snapshot()!)).toBeNull()
  })
})

describe('a press whose answer is late', () => {
  afterEach(() => vi.useRealTimers())

  it('stands as a card the size of the Confirm it will likely raise, and leaves nothing once it applied', () => {
    vi.useFakeTimers()
    const { page, answer, lists, take } = made()
    const change: Change = { kind: 'plugin.remove', plugin: 'git' }
    page.ask(change, undefined, 'folder:git remove')
    const ask = take('security.request')
    vi.advanceTimersByTime(300)
    const card = page.snapshot()!.said!.find(one => one.place === 'folder:git remove')
    expect(card).toMatchObject({ note: null, denied: null, size: sizeOf(change) })
    expect(card!.size).toBeGreaterThan(0)
    answer(ask, { applied: true })
    lists(list([]))
    expect(page.snapshot()!.said!.find(one => one.place === 'folder:git remove')?.size).toBeUndefined()
  })
})

describe('a limit set from Limits with confirmOff on', () => {
  it('is taken once it applied though a refused script ask stands above the tabs, with no note left there', () => {
    const { page, answer, lists, refuse, take } = made([], 'limits')
    page.ask({ kind: 'skipVerification', on: true })
    refuse(take('security.request'), 'throttled')
    lists(list([]))
    expect(page.snapshot()!.refused).toBe(true)
    let taken = false
    page.ask({ kind: 'limit.set', constant: 'readyMs', value: 20_000, plugin: null }, () => { taken = true })
    answer(take('security.request'), { applied: true })
    lists(list([]))
    expect(taken).toBe(true)
    expect(page.snapshot()!.note).toBeNull()
    expect(page.snapshot()!.refused).toBe(false)
  })
})

describe('the notes folder pick', () => {
  afterEach(() => vi.useRealTimers())

  it('is not drawn above the tabs when the dialog was open longer than a press waits, and the Confirm stands in the tab', () => {
    vi.useFakeTimers()
    const { page, drawn, lists, answer, event, take } = made([], 'notes')
    const change: Change = { kind: 'luoshu.pick', folder: 'C:\notes' }
    page.pickFolder()
    const dialog = take('app.pickFolder')
    vi.advanceTimersByTime(5000)
    event()
    lists(list([held('r1', change)]))
    answer(dialog, { held: 'r1' })
    lists(list([held('r1', change)]))
    expect(above(drawn)).toEqual([])
    expect(confirmPlace(page.snapshot()!)).toBe('folder pick')
  })
})

describe('a Cancel of a request that shows a refusal', () => {
  it('takes the refusal away with the press, so the window closes up in one step and not when the core answers', () => {
    const { page, lists, refuse, take } = made()
    const change: Change = { kind: 'plugin.off', plugin: 'heartbeat' }
    lists(list([held('r1', change)]))
    page.confirm('r1')
    refuse(take('security.confirm'), 'stale')
    lists(list([held('r1', change)]))
    expect(page.snapshot()!.refused).toBe(true)
    page.cancel('r1')
    expect(page.snapshot()!.note).toBeNull()
    expect(page.snapshot()!.refused).toBe(false)
  })
})

describe('an answer in the list', () => {
  it('stays through a press elsewhere, so nothing above that press moves, and goes with the tab picked again', () => {
    const { page, lists, answer, take } = made()
    page.stop('git', 'folder:git stop')
    answer(take('core.stop'), null)
    lists(list([]))
    page.ask({ kind: 'plugin.off', plugin: 'search' }, undefined, 'folder:search main')
    answer(take('security.request'), { applied: true })
    lists(list([]))
    expect(saidIn(page.snapshot()!).map(({ place, note, quiet }) => [place, note, quiet])).toEqual([['folder:git stop', 'Stopped', true], ['folder:search main', 'Switched off', true]])
    page.pickTab('plugins')
    expect(saidIn(page.snapshot()!)).toEqual([])
  })
})
