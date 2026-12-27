import { describe, expect, it } from 'vitest'
import type { HeldRequest, ListedPlugin, SecurityList } from '../api/actions.ts'
import { APPROVE_LINE, SUGGESTED_LINK } from '../frontend/trusted/startup.ts'
import { screen, TrustedPage, type Screen } from '../frontend/trusted/view.ts'

const calm = (over: Partial<SecurityList> = {}): SecurityList => ({
  plugins: [],
  switches: { devMode: [], execAnyCommand: [], skipVerification: false, allowUnsigned: [], confirmOff: false },
  limits: { all: {}, plugins: {} },
  luoshu: null,
  requests: [],
  identities: [],
  stopped: null,
  scanned: true,
  // As the core decides it at start: due with no plugin in the plugin folder and hetu not stopped
  startupDue: over.stopped == null && !(over.plugins ?? []).some(one => one.from === 'folder'),
  ...over,
})

const plugin = (over: Partial<ListedPlugin>): ListedPlugin => ({
  id: 'search', from: 'folder', place: 'sandboxed', state: 'ready', reason: null, security: false, on: true, items: [], class: 1,
  madeFor: null, ...over,
})
const pick: HeldRequest = { id: 'r1', kind: 'luoshu.pick', plugin: null, text: 't', notes: [], type: null, root: null, field: null }
const found = (id: string) => plugin({ id, state: 'found', reason: 'new', on: false, class: null })

describe('the startup screen', () => {
  it('opens on four steps at first start, none done, with the release link as a suggestion', () => {
    const startup = screen(calm()).startup
    expect(startup?.steps.map(step => [step.title, step.done])).toEqual([
      ['Pick the notes folder', null], ['Install your first plugin', null], ['Approve it', null], ['What a grant is', null],
    ])
    expect(startup?.steps.map(step => step.offers)).toEqual(['folder', 'install', null, null])
    // hetu's own reach, not a plugin's, which its grants say
    expect(startup?.steps[0].lines).toEqual(['hetu works on the notes in one folder you pick, and hetu itself reaches nothing outside it'])
    expect(startup?.suggested).toBe('https://github.com/QianChenTT/hetu-plugins')
    expect(SUGGESTED_LINK).toBe(startup?.suggested)
  })

  // Before the scan the guide can't say whether a plugin is installed, so it asks for none and goes no further
  it('says hetu is still looking at the plugins on the install step until the plugin folder is scanned', () => {
    const early = calm({ scanned: false, startupDue: false, luoshu: 'C:/notes' })
    const startup = screen(early, null, 'start', 1).startup!
    expect(startup.steps[1]).toMatchObject({ done: null, offers: null })
    expect(startup.held).toBe('hetu is still looking at the plugins')
    expect(startup.steps[0]).toMatchObject({ done: 'Notes folder: C:/notes', offers: 'folder' })
    // A list read mid-scan may name an approved plugin and not yet one that waits
    expect(screen({ ...early, plugins: [plugin({})] }, null, 'start', 2).startup!.steps[2]!.done).toBeNull()
    expect(screen(early).tabs).toEqual(screen({ ...early, scanned: true }).tabs)
  })

  // The approve step has no control: one line after the install says where the plugin installed is approved
  it('says in one line after the install where the human approves the plugin installed, offering no Approve', () => {
    const startup = screen(calm({ plugins: [found('tags')] })).startup
    expect(startup?.steps[2]).toEqual({ title: 'Approve it', lines: [APPROVE_LINE], done: null, offers: null })
    expect(APPROVE_LINE).toBe('Approve what you installed in its Confirm at the top of this window, or with Approve in the Plugins tab for a plugin copied in by hand')
    expect(startup?.steps[1].lines.join(' ')).not.toMatch(/layout/i)
  })

  it('says what each step has done so far', () => {
    const startup = screen(calm({ luoshu: '/Users/someone/notes', plugins: [found('tags'), plugin({ id: 'search' }), plugin({ id: 'gate', from: 'core', place: 'core', class: null })] })).startup
    expect(startup?.steps.map(step => step.done)).toEqual(['Notes folder: /Users/someone/notes', '2 plugins in the plugin folder', null, null])
    const one = screen(calm({ plugins: [found('tags')] })).startup
    expect(one?.steps.map(step => step.done)).toEqual([null, '1 plugin in the plugin folder', null, null])
  })

  // Approved: on, classed or holding an item. A plugin of hetu's own counts for nothing
  it('marks Approve it done once a folder plugin is approved and none waits for Approve', () => {
    const third = (...plugins: ListedPlugin[]) => screen(calm({ plugins })).startup?.steps[2].done
    const bare = { on: false, class: null, items: [] }
    const storage = { capability: { type: 'storage' as const }, off: false, firstUse: false }
    expect(third(plugin({}))).toBe('1 plugin approved')
    expect(third(plugin({}), plugin({ id: 'tags' }))).toBe('2 plugins approved')
    expect(third(plugin({}), found('tags'))).toBeNull()
    expect(third(found('tags'))).toBeNull()
    expect(third(plugin({ ...bare, on: true, state: 'starting' }))).toBe('1 plugin approved')
    expect(third(plugin({ ...bare, class: 0, state: 'off' }))).toBe('1 plugin approved')
    expect(third(plugin({ ...bare, items: [storage], state: 'off' }))).toBe('1 plugin approved')
    expect(third(plugin({ ...bare, state: 'refused', reason: 'invalid' }))).toBeNull()
    // A refused plugin never runs, so it is approved for nothing, whatever it was classed or granted before
    expect(third(plugin({ ...bare, class: 2, state: 'refused', reason: 'tampered' }))).toBeNull()
    expect(third(plugin({}), plugin({ ...bare, id: 'bad', state: 'refused', reason: 'invalid' }))).toBe('1 plugin approved')
    expect(third(plugin({ id: 'gate', from: 'core', place: 'core', class: null }), plugin({ id: 'door', from: 'door', class: null }))).toBeNull()
  })

  it('counts no refused plugin as approved, items or not', () => {
    const storage = { capability: { type: 'storage' as const }, off: false, firstUse: false }
    const refused = (over: Partial<ListedPlugin>) => plugin({ state: 'refused', reason: 'tampered', ...over })
    for (const one of [refused({ items: [storage] }), refused({ items: [] }), refused({ on: false, class: null, items: [storage] })]) {
      expect(screen(calm({ plugins: [one] })).startup?.steps[2].done).toBeNull()
      expect(screen(calm({ plugins: [one, plugin({ id: 'tags' })] })).startup?.steps[2].done).toBe('1 plugin approved')
    }
  })

  it('never marks the last step done', () => {
    expect(screen(calm({ luoshu: '/notes', plugins: [plugin({})] })).startup?.steps[3].done).toBeNull()
  })

  it('holds Next on the first step with why until a folder is confirmed and on no other step', () => {
    const held = (over: Partial<SecurityList>, at: number) => screen(calm(over), null, null, at).startup?.held
    const why = 'Pick a folder and confirm it to go on'
    expect(held({}, 0)).toBe(why)
    expect(held({ requests: [pick] }, 0)).toBe(why)
    expect(held({ luoshu: '/notes' }, 0)).toBeNull()
    expect(held({ luoshu: '/notes', requests: [pick] }, 0)).toBeNull()
    for (const at of [2, 3]) expect(held({}, at)).toBeNull()
    expect(held({}, 1)).toBe('Install a plugin to go on')
  })

  it('says the folder picked waits for its Confirm only while it does', () => {
    const line = 'The folder you picked waits for your Confirm'
    const first = (over: Partial<SecurityList>) => screen(calm(over)).startup!.steps[0].lines
    expect(first({})).not.toContain(line)
    expect(first({ requests: [{ ...pick, kind: 'confirmOff' }] })).not.toContain(line)
    expect(first({ requests: [pick] }).at(-1)).toBe(line)
    expect(first({ luoshu: '/notes' })).not.toContain(line)
  })

  // Only the first request's Confirm is above, and of two folders waiting the one picked last is the later request
  it('never points at the Confirm above when another request or an older folder is first', () => {
    const last = (...requests: SecurityList['requests']) => screen(calm({ requests })).startup!.steps[0].lines.at(-1)
    const other = { ...pick, id: 'r0', kind: 'confirmOff' } as SecurityList['requests'][number]
    const older = { ...pick, id: 'r0' }
    const behind = 'The folder you picked waits for your Confirm, behind what waits first'
    expect(last(other, pick)).toBe(behind)
    expect(last(older, pick)).toBe(behind)
    expect(last(other, older, pick)).toBe(behind)
    expect(last(pick, other)).toBe('The folder you picked waits for your Confirm')
  })

  // The core decides at start whether the flow is due and ends it once a plugin is installed, so the screen draws what
  // the list says and never counts the plugin folder for it
  it('is due as the list says, whatever the plugin folder holds', () => {
    expect(screen(calm()).startup?.due).toBe(true)
    expect(screen(calm({ plugins: [found('tags')] })).startup?.due).toBe(false)
    expect(screen(calm({ startupDue: false })).startup?.due).toBe(false)
    expect(screen(calm({ startupDue: false })).tab).toBe('plugins')
  })

  it('draws nothing while hetu is stopped', () => {
    expect(screen(calm({ stopped: { control: 'log', why: 'failed', reason: 'log-failing', again: false } })).startup).toBeNull()
  })

  it('opens at the first step not done, and stays at the step the human went to', () => {
    expect(screen(calm()).startup?.at).toBe(0)
    expect(screen(calm({ luoshu: '/Users/someone/notes' })).startup?.at).toBe(1)
    expect(screen(calm({ luoshu: '/notes', plugins: [found('tags')] })).startup?.at).toBe(2)
    // Every step but the last, which is reading, is done
    expect(screen(calm({ luoshu: '/notes', plugins: [plugin({ id: 'tags' })] })).startup?.at).toBe(3)
    expect(screen(calm({ luoshu: '/notes' }), null, null, 0).startup?.at).toBe(0)
  })

  it('opens on the Get started tab while it is due, else on Plugins, a tab the human picks drawn instead', () => {
    expect(screen(calm()).tab).toBe('start')
    expect(screen(calm({ luoshu: '/notes', plugins: [plugin({ id: 'search' })] })).tab).toBe('plugins')
    expect(screen(calm(), null, 'limits').tab).toBe('limits')
    expect(screen(calm()).tabs[0]).toMatchObject({ id: 'start', label: 'Get started' })
  })

  // After it ends the guide is still there on its tab, every step drawn as before
  it('draws the guide on its tab once it ended', () => {
    const ended = screen(calm({ luoshu: '/notes', plugins: [plugin({ id: 'search' })] }), null, 'start')
    expect(ended.tab).toBe('start')
    expect(ended.startup?.due).toBe(false)
    expect(ended.startup?.steps.map(step => step.title)).toEqual(['Pick the notes folder', 'Install your first plugin', 'Approve it', 'What a grant is'])
  })
})

describe('the startup screen on the page', () => {
  function started(list: SecurityList) {
    const sent: Record<string, unknown>[] = []
    let listener: ((message: unknown) => void) | null = null
    const drawn: Screen[] = []
    const page = new TrustedPage({ send: message => sent.push(message as Record<string, unknown>), listen: next => { listener = next } })
    page.subscribe(() => drawn.push(page.snapshot()!.screen))
    page.start()
    listener!({ v: 1, kind: 'reply', id: sent[1].id, ok: true, result: list })
    return { page, drawn, sent, hears: (message: unknown) => listener!(message) }
  }

  it('goes a step at a time with Next and Back, asking the core for nothing', () => {
    const { page, drawn, sent } = started(calm())
    const before = sent.length
    expect(drawn.at(-1)?.startup?.at).toBe(0)
    page.guideTo(1)
    expect(drawn.at(-1)?.startup?.at).toBe(1)
    page.guideTo(3)
    page.guideTo(4)
    expect(drawn.at(-1)?.startup?.at).toBe(3)
    page.guideTo(-1)
    expect(drawn.at(-1)?.startup?.at).toBe(0)
    expect(sent.length).toBe(before)
  })

  it('goes to any step by its name with no folder and stays on the first once its folder is confirmed', () => {
    const { page, drawn, sent, hears } = started(calm())
    page.guideTo(2)
    expect(drawn.at(-1)?.startup?.at).toBe(2)
    page.guideTo(0)
    expect(drawn.at(-1)?.startup).toMatchObject({ at: 0, held: 'Pick a folder and confirm it to go on' })
    hears({ v: 1, kind: 'event', topic: 'core.security', seq: 2 })
    hears({ v: 1, kind: 'reply', id: sent.at(-1)!.id, ok: true, result: calm({ luoshu: '/notes' }) })
    expect(drawn.at(-1)?.startup).toMatchObject({ at: 0, held: null })
  })

  it('stays on the step it was drawn at when a step is done, as after an install, until the human moves', () => {
    const { page, drawn, sent, hears } = started(calm({ luoshu: '/notes' }))
    expect(drawn.at(-1)?.startup?.at).toBe(1)
    hears({ v: 1, kind: 'event', topic: 'core.security', seq: 2 })
    hears({ v: 1, kind: 'reply', id: sent.at(-1)!.id, ok: true, result: calm({ luoshu: '/notes', plugins: [plugin({ id: 'tags' })] }) })
    expect(drawn.at(-1)?.startup?.at).toBe(1)
    page.guideTo(2)
    expect(drawn.at(-1)?.startup?.at).toBe(2)
  })

  // An install refused or failed puts nothing in the plugin folder, so the flow stays due and Next still goes on to the
  // last step
  it('stays due after an install refused or failed and reaches its last step with Next', () => {
    const { page, drawn, sent, hears } = started(calm({ luoshu: '/notes' }))
    page.installer.pick('zip')
    hears({ v: 1, kind: 'reply', id: sent.at(-1)!.id, ok: false, refusal: { code: 'invalid' } })
    hears({ v: 1, kind: 'reply', id: sent.at(-1)!.id, ok: true, result: calm({ luoshu: '/notes' }) })
    expect(drawn.at(-1)?.startup?.due).toBe(true)
    for (let at = 1; at <= 3; at++) {
      page.guideTo(at)
      expect(drawn.at(-1)?.startup?.held).toBe(at === 1 ? 'Install a plugin to go on' : null)
      expect(drawn.at(-1)?.startup?.at).toBe(at)
      expect(drawn.at(-1)?.tab).toBe('start')
    }
    expect(drawn.at(-1)?.startup?.steps.length).toBe(4)
  })

  it('has no way out of the guide while it is due', () => {
    const { page, drawn, sent } = started(calm())
    const before = sent.length
    page.leaveGuide()
    expect(drawn.at(-1)?.tab).toBe('start')
    expect(sent.length).toBe(before)
  })

  it('leaves for the Plugins tab once it ended, and the Get started tab shows it again', () => {
    const { page, drawn, sent, hears } = started(calm())
    hears({ v: 1, kind: 'event', topic: 'core.security', seq: 2 })
    hears({ v: 1, kind: 'reply', id: sent.at(-1)!.id, ok: true, result: calm({ plugins: [plugin({ id: 'tags' })] }) })
    expect(drawn.at(-1)?.tab).toBe('start')
    expect(drawn.at(-1)?.startup?.due).toBe(false)
    page.leaveGuide()
    expect(drawn.at(-1)?.tab).toBe('plugins')
    page.pickTab('start')
    expect(drawn.at(-1)?.tab).toBe('start')
    expect(drawn.at(-1)?.startup).not.toBeNull()
  })

  it('stays on the guide when a plugin is installed and approved while it shows', () => {
    const { drawn, sent, hears } = started(calm())
    expect(drawn.at(-1)?.tab).toBe('start')
    hears({ v: 1, kind: 'event', topic: 'core.security', seq: 2 })
    hears({ v: 1, kind: 'reply', id: sent.at(-1)!.id, ok: true, result: calm({ plugins: [plugin({ id: 'tags' })] }) })
    expect(drawn.at(-1)?.tab).toBe('start')
  })

  // Every plugin removed after the flow ended leaves the folder empty. The flow comes back only at the next start
  it('stays ended when the plugin folder is empty again, leaving for Plugins as before', () => {
    const { page, drawn, sent, hears } = started(calm())
    hears({ v: 1, kind: 'event', topic: 'core.security', seq: 2 })
    hears({ v: 1, kind: 'reply', id: sent.at(-1)!.id, ok: true, result: calm({ plugins: [plugin({ id: 'tags' })] }) })
    hears({ v: 1, kind: 'event', topic: 'core.security', seq: 3 })
    hears({ v: 1, kind: 'reply', id: sent.at(-1)!.id, ok: true, result: calm({ startupDue: false }) })
    expect(drawn.at(-1)?.startup?.due).toBe(false)
    page.leaveGuide()
    expect(drawn.at(-1)?.tab).toBe('plugins')
  })

  it('opens on Plugins once it ended and shows the guide again from its tab', () => {
    const { page, drawn } = started(calm({ plugins: [plugin({ id: 'tags' })] }))
    expect(drawn.at(-1)?.tab).toBe('plugins')
    page.pickTab('start')
    expect(drawn.at(-1)?.startup?.steps.length).toBe(4)
  })
})
