import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { ListedPlugin, SecurityList } from '../api/actions.ts'
import { limitNames } from '../api/limits.ts'
import type { Armed } from '../frontend/trusted/arming.ts'
import type { Kept } from '../frontend/trusted/drawing.tsx'
import { screen, type Screen, type Tab, TrustedPage } from '../frontend/trusted/view.ts'
import { WindowBody } from '../frontend/trusted/window.tsx'

// What the trusted window draws of its tabs, drawn to markup with no DOM. Focus, presses and what is kept across updates
// are end to end

const page = new TrustedPage({ send: () => {}, listen: () => {} })
const plugin = (over: Partial<ListedPlugin>): ListedPlugin => ({
  id: 'search', from: 'folder', place: 'sandboxed', state: 'ready', reason: null, security: false, on: true, items: [], class: 1,
  madeFor: null, ...over,
})
const gate = (over: Partial<ListedPlugin> = {}) => plugin({ id: 'gate', from: 'core', place: 'core', security: true, class: null, ...over })
const list = (over: Partial<SecurityList> = {}): SecurityList => ({
  plugins: [plugin({}), gate()],
  switches: { devMode: [], execAnyCommand: [], skipVerification: false, allowUnsigned: [], confirmOff: false },
  limits: { all: {}, plugins: {} }, luoshu: null, requests: [], identities: [], stopped: null, startupDue: false, ...over,
})

const past: Armed = { focus: false, request: null, staging: null, confirms: true }
const none: Kept = { drafts: {}, keep: () => {}, drop: () => {}, advanced: false, fold: () => {} }
const draw = (tab: Tab, over: Partial<SecurityList> = {}, armed = past, kept: Partial<Kept> = {}, changed: Partial<Screen> = {}) =>
  renderToStaticMarkup(<WindowBody shown={{ screen: { ...screen(list(over), null, tab), ...changed }, note: null, refused: false, asked: null }} armed={armed} page={page} kept={{ ...none, ...kept }} said="" />)
const panel = (markup: string) => markup.slice(markup.indexOf('<div id="panel"'), markup.indexOf('<div class="app-actions"'))
const summary = (markup: string) => /<summary[^>]*>(.*?)<\/summary>/.exec(markup)![1]!.split(/<[^>]*>/).join('')

describe('the window around what waits', () => {
  it('holds the tabs, what waits above the panel, then Restart and Quit and the status line', () => {
    const markup = draw('plugins')
    const places = [
      '<main id="root" class="tabbed"', '<nav class="side" aria-label="Settings and hetu"', 'role="tablist"', '<div class="content"', '<div class="waiting"',
      '<div id="panel" class="panel" role="tabpanel" tabindex="-1" aria-labelledby="tab-plugins"', '<div class="app-actions"', 'Restart hetu', 'Quit',
      '</main><p id="status" class="status" role="status">',
    ]
    const at = places.map(place => markup.indexOf(place))
    expect(places.filter((_, n) => at[n] === -1)).toEqual([])
    expect(at).toEqual([...at].sort((a, b) => a - b))
  })

  it('draws each tab with its role, its mark and the panel it controls, the picked one alone in the Tab order', () => {
    const markup = draw('limits', { plugins: [plugin({ state: 'crashed' })] })
    expect(markup).toContain('<div role="tablist" aria-orientation="vertical" aria-label="Settings">')
    expect([...markup.matchAll(/<button[^>]*role="tab"[^>]*>/g)]).toHaveLength(6)
    expect(markup).toContain('<button type="button" id="tab-plugins" class="tab" data-key="tab:plugins" role="tab" aria-selected="false" aria-controls="panel" tabindex="-1">Plugins <span class="mark"><span data-status="deny">1 failed</span></span></button>')
    expect(markup).toContain('<button type="button" id="tab-limits" class="tab" data-key="tab:limits" role="tab" aria-selected="true" aria-controls="panel" tabindex="0">Limits</button>')
  })

  it('draws each count of a mark in its own hue, its text as it is', () => {
    const markup = draw('limits', { plugins: [plugin({ state: 'crashed' }), plugin({ id: 'new-one', state: 'found', reason: 'new', on: false }), gate({ state: 'off', on: false })] })
    const marks = [...markup.matchAll(/<span class="mark">(.*?)<\/span><\/button>/g)].map(match => match[1]!)
    expect(marks).toEqual(['<span data-status="warn">1 waiting</span> · <span data-status="deny">1 failed</span>', '<span data-status="warn">1 loosened</span>'])
  })

  it('draws no tabs, panel, Restart or Quit in the stopped mode', () => {
    const markup = draw('plugins', { stopped: { control: 'log', why: 'failed', reason: 'log-failing', again: false } })
    expect(markup).toContain('<main id="root" class="stopped-mode"')
    for (const gone of ['role="tab', 'id="panel"', 'app-actions', 'Restart hetu']) expect(markup).not.toContain(gone)
  })

  it('greys every control of every tab in the delay since the window showed or gained focus', () => {
    const items = [{ capability: { type: 'luoshu.read' as const, paths: ['**'] }, off: false, firstUse: false }]
    for (const tab of ['start', 'plugins', 'switches', 'notes', 'identities', 'limits'] as const) {
      const over = { plugins: [plugin({ items }), gate()], luoshu: 'C:/notes', identities: [{ root: 'a', field: 'f', items: [], revoked: false }] }
      const marked = (armed: Armed) =>
        [...draw(tab, over, armed, { advanced: true }).matchAll(/<(button|input|select|summary)([^>]*)>/g)].map(match => / aria-disabled="true"/.test(match[2]!))
      expect(new Set(marked({ ...past, focus: true })), tab).toEqual(new Set([true]))
      expect(new Set(marked(past)), tab).toEqual(new Set([false]))
      // Nothing is disabled outright, which drops the focus it has
      expect(draw(tab, over, { ...past, focus: true }, { advanced: true })).not.toContain(' disabled=')
    }
  })
})

describe('the Switches tab', () => {
  it('folds the security controls, Confirm off and Dev under Advanced, collapsed until opened', () => {
    const markup = panel(draw('switches'))
    expect(markup).toContain('<h2>Switches</h2><p>hetu recommends keeping every security plugin on</p></section><details class="advanced">')
    expect(panel(draw('switches', {}, past, { advanced: true }))).toContain('<details class="advanced" open="">')
    const folded = markup.slice(markup.indexOf('<details'))
    const lines = ['gate · ships with hetu · core · ready · security', 'Confirm off for this window: off', '<h2>Dev</h2>', 'Verification skipped: off', 'dev mode for search: off']
    for (const line of lines) expect(folded).toContain(line)
    expect(markup.slice(0, markup.indexOf('<details'))).not.toContain('<button')
  })

  it('draws the controls’ rows there and not in the plugin list, each with its switch', () => {
    expect(panel(draw('plugins'))).not.toContain('gate ·')
    expect(panel(draw('plugins'))).toContain('<div class="plugin"><p>search · plugin folder')
    expect(panel(draw('switches'))).toMatch(/<div class="plugin"><p>gate · [^<]*<\/p><button type="button"[^>]*>Switch off<\/button><\/div>/)
  })

  it('says in its summary what is off or loosened and nothing while nothing is', () => {
    expect(summary(draw('switches'))).toBe('Advanced')
    expect(summary(draw('switches', {
      plugins: [plugin({}), gate({ on: false, state: 'off', reason: 'off' }), gate({ id: 'recording', state: 'failed' }), gate({ id: 'lock', on: false, state: 'off' })],
      switches: { devMode: ['search', 'mcp'], execAnyCommand: [], skipVerification: true, allowUnsigned: ['a'.repeat(64)], confirmOff: true },
    }))).toBe('Advanced · FAILED recording failed · LOOSENED gate off · lock off · Confirm off for this window · verification skipped · dev mode for search, mcp · 1 unsigned build trusted')
  })

  it('says either word only with what is under it, each in its own hue', () => {
    const words = (over: Partial<SecurityList>) => [...draw('switches', over).matchAll(/data-status="(\w+)">([A-Z]+)</g)].map(match => `${match[1]} ${match[2]}`)
    const failed = [gate({ state: 'failed' })]
    const off = { devMode: [], execAnyCommand: [], skipVerification: true, allowUnsigned: [], confirmOff: false }
    expect(words({})).toEqual([])
    expect(words({ plugins: failed })).toEqual(['deny FAILED'])
    expect(words({ switches: off })).toEqual(['warn LOOSENED'])
    expect(words({ plugins: failed, switches: off })).toEqual(['deny FAILED', 'warn LOOSENED'])
    expect(summary(draw('switches', { plugins: failed }))).toBe('Advanced · FAILED gate failed')
  })

  it('leaves the plugins any command is on for above the fold', () => {
    const markup = panel(draw('switches', { switches: { devMode: [], execAnyCommand: ['git'], skipVerification: false, allowUnsigned: [], confirmOff: false } }))
    expect(markup).toContain('any command: git')
    expect(markup.indexOf('any command: git')).toBeLessThan(markup.indexOf('<details'))
  })
})

describe('a plugin’s controls', () => {
  // Each button with the name a screen reader reads, the text on it unless it has a label
  const named = (markup: string) => [...panel(markup).matchAll(/<button([^>]*)>([^<]*)</g)]
    .map(([, marks, text]) => ({ text: text!, name: (/aria-label="([^"]*)"/.exec(marks!)?.[1] ?? text!).replaceAll('&quot;', '"') }))
  const names = (markup: string, text: string) => named(markup).filter(each => each.text === text).map(each => each.name)
  const exec = { type: 'exec' as const, commands: [['git', 'status']], env: [] }
  const all = [
    plugin({ items: [{ capability: { type: 'luoshu.read', paths: ['a"b/**'] }, off: false, firstUse: false }, { capability: { type: 'storage' }, off: true, firstUse: false }] }),
    plugin({ id: 'git', state: 'crashed', items: [{ capability: exec, off: false, firstUse: true }] }),
    plugin({ id: 'off-one', on: false, state: 'off' }),
    plugin({ id: 'new-one', on: false, state: 'found', reason: 'new' }),
    plugin({ id: 'storage', from: 'core', place: 'core', class: null }),
    gate(),
  ]

  it('name it and for an item what the item does, each control by a name of its own', () => {
    const markup = draw('plugins', { plugins: all })
    expect(names(markup, 'Switch off')).toEqual(['Switch off search', 'Switch off search: Read the notes at "a\\"b/**"', 'Switch off git', 'Switch off storage'])
    expect(names(markup, 'Switch on')).toEqual([
      'Switch on search: Keep data of its own', 'Switch on git: Run the command ["git","status"] outside the sandbox with your rights on this computer',
      'Switch on any command for git', 'Switch on off-one',
    ])
    expect(names(markup, 'Remove')).toEqual(['Remove search', 'Remove git', 'Remove off-one', 'Remove new-one'])
    expect(names(markup, 'Stop')).toEqual(['Stop search'])
    expect(names(markup, 'Restart')).toEqual(['Restart git'])
    expect(names(markup, 'Reset')).toEqual(['Reset search', 'Reset git', 'Reset off-one'])
    expect(names(markup, 'Approve')).toEqual(['Approve new-one'])
    const every = named(markup)
    expect(new Set(every.map(each => each.name)).size).toBe(every.length)
    // What is read starts with what is drawn
    expect(every.filter(each => !each.name.startsWith(each.text))).toEqual([])
  })

  it('name it on the Switches tab, Confirm off for this window keeping its text', () => {
    const markup = draw('switches', { plugins: all, switches: { devMode: ['git'], execAnyCommand: [], skipVerification: false, allowUnsigned: [], confirmOff: false } }, past, { advanced: true })
    expect(names(markup, 'Switch off')).toEqual(['Switch off storage', 'Switch off gate', 'Switch off dev mode for git'])
    expect(names(markup, 'Switch on')).toEqual(['Switch on', 'Switch on verification skipped', 'Switch on dev mode for search', 'Switch on dev mode for off-one', 'Switch on dev mode for new-one'])
  })

  it('tell apart two rows with one id', () => {
    const markup = draw('plugins', { plugins: [plugin({ id: 'history', from: 'core', place: 'core', class: null }), plugin({ id: 'history', on: false, state: 'refused', reason: 'reserved-id' })] })
    expect(names(markup, 'Switch off')).toEqual(['Switch off history (ships with hetu)'])
    expect(names(markup, 'Switch on')).toEqual(['Switch on history (plugin folder)'])
  })

  it('tell the two apart in every control that is for one of them', () => {
    const held = { capability: exec, off: false, firstUse: false }
    const twins = [
      plugin({ id: 'recording', from: 'core', place: 'core', class: null, security: true }),
      plugin({ id: 'recording', state: 'refused', reason: 'reserved-id', items: [held] }),
    ]
    const tabs = [draw('plugins', { plugins: twins }), draw('switches', { plugins: twins }, past, { advanced: true })]
    const said = tabs.flatMap(named).map(each => each.name).filter(name => name.includes('recording'))
    expect(said).toContain('Switch on dev mode for recording (plugin folder)')
    expect(said).toContain('Switch on any command for recording (plugin folder)')
    expect(said.filter(name => !/recording \((plugin folder|ships with hetu)\)/.test(name))).toEqual([])
  })

  it('name the pair a Revoke is for with its field in quotes', () => {
    const pair = { root: 'mcp', items: [], revoked: false }
    expect(names(draw('identities', { identities: [{ ...pair, field: 'a' }, { ...pair, field: 'b under git' }] }), 'Revoke')).toEqual(['Revoke "a" under mcp', 'Revoke "b under git" under mcp'])
  })
})

describe('what was typed and not yet sent', () => {
  it('is drawn in its own field, a link’s in place of its suggestion', () => {
    const start = (kept: Partial<Kept>) => draw('start', { startupDue: true, plugins: [gate()] }, past, kept, { startup: screen(list({ startupDue: true }), null, 'start', 1).startup })
    const field = (markup: string, key: string) => new RegExp(`<input[^>]*data-key="${key}"[^>]*>`).exec(markup)![0]
    expect(field(start({}), 'link:startup')).toContain('value="https://github.com/QianChenTT/hetu-plugins"')
    expect(field(start({ drafts: { 'link:startup': '' } }), 'link:startup')).toContain('value=""')
    expect(field(draw('plugins', {}, past, { drafts: { 'link:list': 'https://a' } }), 'link:list')).toContain('value="https://a"')
    const limits = draw('limits', {}, past, { drafts: { 'limits-mode': 'customize', 'limit:readyMs': '20000', 'who:readyMs': 'gate', 'who:heartbeatMs': 'gone' } })
    const row = (constant: string) => limits.slice(limits.indexOf(`aria-label="New value for ${constant}"`), limits.indexOf('</select>', limits.indexOf(`aria-label="New value for ${constant}"`)))
    expect(row('Time to start (ms)')).toContain('value="20000"')
    expect(row('Time to start (ms)')).toContain('<option value="gate" selected="">gate')
    // A plugin that went leaves all plugins picked
    expect(row('Time between checks that it answers (ms)')).toContain('<option value="" selected="">all plugins')
  })
})

describe('the Limits tab', () => {
  it('names a limit by its words on its line and in its fields’ labels', () => {
    const markup = panel(draw('limits', { limits: { all: { readyMs: 20000 }, plugins: {} } }))
    expect(markup).toContain('<p>Time to start (ms) · fixed 10000 · all: 20000</p>')
    expect(markup).toContain('aria-label="New value for Time to start (ms)"')
    expect(markup).toContain('aria-label="Who Time to start (ms) is set for"')
    for (const name of limitNames) expect(markup).not.toContain(name)
  })
})

describe('the Limits tab choice', () => {
  const rows = 'aria-label="New value for'
  const current = (markup: string) => /<button[^>]*role="radio"[^>]*aria-checked="true"[^>]*>([^<]*)<\/button>/.exec(markup)![1]
  it('opens on Default with one line and no list while no limit is set', () => {
    const markup = panel(draw('limits'))
    expect(current(markup)).toBe('Default')
    expect(markup).toContain('Every limit runs at its default')
    expect(markup).not.toContain('Change')
  })
  it('opens on Customize with the whole list once a limit is set', () => {
    const markup = panel(draw('limits', { limits: { all: {}, plugins: { gate: { readyMs: 20000 } } } }))
    expect(current(markup)).toBe('Customize')
    expect(markup).toContain('Time to start')
    expect(markup).not.toContain('Every limit runs at its default')
  })
  it('shows the list on Customize and says what stays set when Default is picked over a value', () => {
    expect(panel(draw('limits', {}, past, { drafts: { 'limits-mode': 'customize' } }))).toContain('Time to start')
    const folded = panel(draw('limits', { limits: { all: { readyMs: 20000 }, plugins: {} } }, past, { drafts: { 'limits-mode': 'default' } }))
    expect(folded).toContain('One limit you set keeps its value')
    expect(folded).not.toContain(rows)
  })
})

describe('the Notes folder tab', () => {
  const pick = { id: 'r1', kind: 'luoshu.pick' as const, plugin: null, text: 'Use the folder', notes: [], type: null, root: null, field: null }
  it('says a new folder waits for a Confirm only while one does', () => {
    const line = '<p>A new folder waits for your Confirm</p>'
    expect(panel(draw('notes', { luoshu: 'C:/notes' }))).not.toContain(line)
    expect(panel(draw('notes'))).not.toContain(line)
    expect(panel(draw('notes', { requests: [pick] }))).toContain(line)
  })
})

describe('the startup flow’s Next', () => {
  const guide = (over: Partial<SecurityList>, at = 0) => panel(draw('start', over, past, {}, { startup: screen(list(over), null, 'start', at).startup }))
  const next = (markup: string) => /<button[^>]*>Next<\/button>/.exec(markup)![0]

  it('is greyed on the first step until a folder is confirmed, why under it and each step’s name left to press', () => {
    const none = guide({})
    expect(next(none)).toContain(' aria-disabled="true"')
    expect(next(none)).toContain(' aria-describedby="guide-held"')
    expect(next(none)).not.toContain('aria-label')
    expect(none).toContain('<p id="guide-held">Pick a folder and confirm it to go on</p>')
    expect(next(none)).not.toContain(' disabled=')
    expect(none).toContain('Next</button><button type="button">Go to Plugins</button></p><p id="guide-held">Pick a folder and confirm it to go on</p></section>')
    const greyed = none.match(/<button[^>]*aria-disabled[^>]*>[^<]*/g)!.map(each => each.slice(each.indexOf('>') + 1))
    expect(greyed).toEqual(['Next'])
  })

  it('is let go once a folder is confirmed and on every other step', () => {
    for (const markup of [guide({ luoshu: 'C:/notes' }), guide({}, 1), guide({}, 2)]) {
      expect(next(markup)).not.toContain('aria-disabled')
      expect(next(markup)).not.toContain('aria-describedby')
      expect(markup).not.toContain('confirm it to go on')
    }
  })
})

describe('every tab', () => {
  it('draws strings as text', () => {
    const planted = '<img src=x>'
    expect(draw('identities', { identities: [{ root: 'a', field: planted, items: [], revoked: false }] })).toContain('<p class="identity"><span class="label">&quot;&lt;img src=x&gt;&quot;</span> under a')
    expect(draw('notes', { luoshu: planted })).toContain('Notes folder: &lt;img src=x&gt;')
  })

  it('draws the startup flow with the step drawn marked and Back, Next and the way out as before', () => {
    const due = draw('start', { plugins: [], startupDue: true })
    expect(due).toContain('<section class="startup" aria-labelledby="startup-heading"><h2 id="startup-heading">Get started with hetu</h2><ol class="guide-steps" aria-label="Steps">')
    expect(due).toContain('<li><button type="button" data-key="guide-step:0" aria-current="step">Pick the notes folder</button></li>')
    const moves = (markup: string) => [...panel(markup).slice(panel(markup).indexOf('guide-moves')).matchAll(/<button[^>]*>([^<]*)</g)].map(match => match[1])
    expect(moves(due)).toEqual(['Next'])
    expect(moves(draw('start', {}, past, {}, { startup: screen(list(), null, 'start', 3).startup }))).toEqual(['Back', 'Done', 'Go to Plugins'])
  })
})
