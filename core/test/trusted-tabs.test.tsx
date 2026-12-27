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
  limits: { all: {}, plugins: {} }, luoshu: null, requests: [], identities: [], stopped: null, scanned: true, startupDue: false, ...over,
})

const past: Armed = { focus: false, request: null, staging: null, confirms: true, main: { input: true, confirm: true, says: null } }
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
    // Identities is a tab only while a program is connected or a request for one waits
    expect([...markup.matchAll(/<button[^>]*role="tab"[^>]*>/g)]).toHaveLength(5)
    expect([...draw('limits', { identities: [{ root: 'a', field: 'f', items: [], revoked: false }] }).matchAll(/<button[^>]*role="tab"[^>]*>/g)]).toHaveLength(6)
    expect(markup).toContain('<button type="button" id="tab-plugins" class="tab" data-key="tab:plugins" role="tab" aria-selected="false" aria-controls="panel" aria-label="Plugins, 1 failed" tabindex="-1"><span class="tab-name">Plugins</span><span class="mark"><span data-status="deny">1 failed</span></span></button>')
    expect(markup).toContain('<button type="button" id="tab-limits" class="tab" data-key="tab:limits" role="tab" aria-selected="true" aria-controls="panel" aria-label="Limits" tabindex="0"><span class="tab-name">Limits</span><span class="mark"></span></button>')
  })

  it('draws each count of a mark in its own hue, its text as it is', () => {
    const markup = draw('limits', { plugins: [plugin({ state: 'crashed' }), plugin({ id: 'new-one', state: 'found', reason: 'new', on: false }), gate({ state: 'off', on: false })] })
    const marks = [...markup.matchAll(/<span class="mark">(.*?)<\/span><\/button>/g)].map(match => match[1]!).filter(mark => mark !== '')
    // The most severe count by its word and the rest as +N, so a mark never changes height. What else waits is said in the tab
    expect(marks).toEqual(['<span data-status="deny">1 failed</span><span class="more">+1</span>', '<span data-status="warn">1 loosened</span>'])
    expect(markup).toContain('aria-label="Plugins, 1 waiting · 1 failed"')
  })

  it('draws no tabs, panel, Restart or Quit in the stopped mode', () => {
    const markup = draw('plugins', { stopped: { control: 'log', why: 'failed', reason: 'log-failing', again: false } })
    expect(markup).toContain('<main id="root" class="stopped-mode"')
    for (const gone of ['role="tab', 'id="panel"', 'app-actions', 'Restart hetu']) expect(markup).not.toContain(gone)
  })

  it('says in dev mode\'s list that hetu is still looking at the plugins until the plugin folder is scanned', () => {
    const open = (scanned: boolean) => draw('switches', { plugins: [gate()], scanned }, past, { advanced: true, drafts: { devpick: '1' } })
    expect([open(false).includes('hetu is still looking at the plugins'), open(false).includes('No other plugin loads')]).toEqual([true, false])
    expect([open(true).includes('hetu is still looking at the plugins'), open(true).includes('No other plugin loads')]).toEqual([false, true])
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
    expect(markup).toContain('<details class="advanced"><summary>Advanced</summary>')
    expect(panel(draw('switches', {}, past, { advanced: true }))).toContain('<details class="advanced" open="">')
    const folded = markup.slice(markup.indexOf('<details'))
    const lines = ['<h3>Security controls</h3>', 'data-row="core:gate"', '<h3>Confirms and checks</h3>', '<span>Ask for a Confirm in this window</span>', '<span>Check plugin files</span>', '<h3>Dev</h3>', 'Unsigned builds trusted: 0']
    for (const line of lines) expect(folded).toContain(line)
    expect(markup.slice(0, markup.indexOf('<details'))).not.toContain('<button')
  })

  it('draws the controls’ rows there and not in the plugin list, each with its switch', () => {
    expect(panel(draw('plugins'))).not.toContain('data-row="core:gate"')
    expect(panel(draw('plugins'))).toContain('data-row="folder:search"')
    expect(panel(draw('switches'))).toMatch(/data-row="core:gate">.*?role="switch" aria-checked="true"[^>]*aria-label="gate"><\/button>/)
    // The parts that ship with hetu and are no security control stand above the fold, a switch each
    const parts = panel(draw('switches', { plugins: [plugin({}), plugin({ id: 'storage', from: 'core', place: 'core', class: null }), gate()] }))
    expect(parts.slice(0, parts.indexOf('<details'))).toMatch(/<h3>Parts of hetu<\/h3>.*data-row="core:storage".*role="switch" aria-checked="true"[^>]*aria-label="storage"/)
    expect(parts).not.toContain('data-row="folder:search"')
  })

  it('says in its summary what is off or loosened and nothing while nothing is', () => {
    expect(summary(draw('switches'))).toBe('Advanced')
    expect(summary(draw('switches', {
      plugins: [plugin({}), gate({ on: false, state: 'off', reason: 'off' }), gate({ id: 'recording', state: 'failed' }), gate({ id: 'lock', on: false, state: 'off' })],
      switches: { devMode: ['search', 'mcp'], execAnyCommand: [], skipVerification: true, allowUnsigned: ['a'.repeat(64)], confirmOff: true },
    }))).toBe('Advanced · FAILED recording failed · LOOSENED gate off · lock off · Confirms off in this window · verification skipped · dev mode for search, mcp · 1 unsigned build trusted')
  })

  it('says either word only with what is under it, each in its own hue', () => {
    // The words of the summary alone, since a control's own state is drawn in the rows below it
    const words = (over: Partial<SecurityList>) => [...(/<summary[^>]*>(.*?)<\/summary>/.exec(draw('switches', over))![1]!).matchAll(/data-status="(\w+)">([A-Z]+)</g)].map(match => `${match[1]} ${match[2]}`)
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
    expect(markup).toContain('<h3>Any command</h3><p>Any command is on for git</p>')
    expect(markup.indexOf('Any command is on for git')).toBeLessThan(markup.indexOf('<details'))
  })
})

describe('a plugin’s controls', () => {
  // Each button of the panel with what a screen reader reads: its label, else the text on it. A switch is drawn with no text
  const named = (markup: string) => [...panel(markup).matchAll(/<button([^>]*)>([^<]*)</g)].map(([, marks, text]) => ({
    text: text!, name: (/aria-label="([^"]*)"/.exec(marks!)?.[1] ?? text!).replaceAll('&quot;', '"'), kind: marks!.includes('role="switch"') ? 'switch' : 'button', on: marks!.includes('aria-checked="true"'),
  }))
  const names = (markup: string, text: string) => named(markup).filter(each => each.text === text).map(each => each.name)
  const switches = (markup: string) => named(markup).filter(each => each.kind === 'switch').map(each => [each.name, each.on] as const)
  // A row opened shows its items, its switches and its actions
  const opened = (...rows: string[]): Partial<Kept> => ({ list: { open: new Set(rows), install: false, visits: 0, landed: 0 } })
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
    const markup = draw('plugins', { plugins: all }, past, opened('folder:search', 'folder:git', 'folder:off-one', 'folder:new-one'))
    // A switch says its state by being checked, so its name is what it is for
    expect(switches(markup)).toEqual([
      ['git: Run this command outside the sandbox with your rights on this computer (git status)', false], ['any command for git', false], ['git', true], ['off-one', false],
      ['search', true], ['search: Read the notes at "a\\"b/**"', true], ['search: Keep data of its own', false],
    ])
    expect(names(markup, 'Remove')).toEqual(['Remove new-one', 'Remove git', 'Remove off-one', 'Remove search'])
    expect(names(markup, 'Stop')).toEqual(['Stop search'])
    expect(names(markup, 'Restart')).toEqual(['Restart git'])
    expect(names(markup, 'Reset')).toEqual(['Reset git', 'Reset off-one', 'Reset search'])
    expect(names(markup, 'Approve')).toEqual(['Approve new-one'])
    const every = named(markup)
    expect(new Set(every.map(each => `${each.kind} ${each.name}`)).size).toBe(every.length)
    // What is read starts with what is drawn
    expect(every.filter(each => !each.name.startsWith(each.text))).toEqual([])
  })

  it('name it on the Switches tab, Confirm off for this window keeping its text', () => {
    const parts = [...all, plugin({ id: 'parts-one', from: 'core', place: 'core', class: null })]
    const markup = draw('switches', { plugins: parts, switches: { devMode: ['git'], execAnyCommand: [], skipVerification: false, allowUnsigned: [], confirmOff: false } }, past, { advanced: true, drafts: { devpick: '1' } })
    const said = switches(markup)
    expect(said.map(([name]) => name).slice(0, 3)).toEqual(['parts-one', 'storage', 'gate'])
    // Each switch keeps the words drawn beside it as its name
    expect(said).toContainEqual(['Ask for a Confirm in this window', true])
    expect(said).toContainEqual(['Check plugin files', true])
    expect(said.filter(([name]) => name.startsWith('Dev mode for')).map(([name, on]) => [name.split(' ').slice(0, 4).join(' '), on])).toEqual([
      ['Dev mode for git', true], ['Dev mode for search', false], ['Dev mode for off-one', false],
    ])
    // A plugin that waits for Approve loads nothing, so Dev mode isn't offered for new-one
  })

  it('name each switch once, by what it switches', () => {
    const off = { devMode: ['git'], execAnyCommand: [], skipVerification: true, allowUnsigned: [], confirmOff: true }
    const said = switches(draw('switches', { plugins: all, switches: off }, past, { advanced: true }))
    // A setting loosened reads unchecked: Check plugin files and Confirm are off, Dev mode for git is on
    expect(said).toContainEqual(['Dev mode for git', true])
    expect(said).toContainEqual(['Check plugin files', false])
    expect(said).toContainEqual(['Ask for a Confirm in this window', false])
    expect(said).toContainEqual(['storage', true])
    const calm = switches(draw('switches', { plugins: all, switches: { ...off, devMode: [], skipVerification: false, confirmOff: false } }, past, { advanced: true }))
    expect(calm).toContainEqual(['Check plugin files', true])
    expect(calm).toContainEqual(['Ask for a Confirm in this window', true])
    // No name says three words of itself twice over
    const doubled = (name: string) => /\b(\w+ \w+ \w+)\b.*\b\1\b/i.test(name)
    expect(doubled('Dev mode for git dev mode for git')).toBe(true)
    expect(said.map(([name]) => name).filter(doubled)).toEqual([])
  })

  it('names the command of a grant that runs one, so two on one plugin read apart', () => {
    const two = plugin({ id: 'git', items: [{ capability: exec, off: false, firstUse: false }, { capability: { ...exec, commands: [['git', 'log']] }, off: false, firstUse: false }] })
    const markup = draw('plugins', { plugins: [two] }, past, opened('folder:git'))
    const grants = switches(markup).map(([name]) => name).filter(name => name.startsWith('git: Run'))
    expect(grants).toHaveLength(2)
    expect(grants[0]).toContain('git status')
    expect(grants[1]).toContain('git log')
    const every = named(markup)
    expect(new Set(every.map(each => `${each.kind} ${each.name}`)).size).toBe(every.length)
  })

  it('tell apart two rows with one id', () => {
    const twins = [plugin({ id: 'history', from: 'core', place: 'core', class: null }), plugin({ id: 'history', on: false, state: 'refused', reason: 'reserved-id' })]
    // The part is on the Switches tab and the refused plugin of the folder, which offers Remove alone, on Plugins
    expect(switches(draw('switches', { plugins: twins }))).toEqual([['history (ships with hetu)', true], ['Ask for a Confirm in this window', true], ['Check plugin files', true]])
    expect(names(draw('plugins', { plugins: twins }, past, opened('folder:history')), 'Remove')).toEqual(['Remove history (plugin folder)'])
  })

  it('tell the two apart in every control that is for one of them', () => {
    const held = { capability: exec, off: false, firstUse: false }
    const twins = [
      plugin({ id: 'recording', from: 'core', place: 'core', class: null, security: true }),
      plugin({ id: 'recording', state: 'refused', reason: 'reserved-id', items: [held] }),
    ]
    const tabs = [draw('plugins', { plugins: twins }, past, opened('folder:recording')), draw('switches', { plugins: twins }, past, { advanced: true, drafts: { devpick: '1' } })]
    const said = tabs.flatMap(named).map(each => each.name).filter(name => name.includes('recording'))
    expect(said).toContain('recording (ships with hetu)')
    expect(said).toContain('Remove recording (plugin folder)')
    expect(said).toContain('any command for recording (plugin folder)')
    // A plugin refused never loads, so Dev mode isn't offered for it and is for no other plugin of that name either
    expect(said.filter(name => name.toLowerCase().includes('dev mode'))).toEqual([])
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
    expect(field(draw('plugins', {}, past, { drafts: { 'link:list': 'https://a' }, list: { open: new Set(), install: true, visits: 0, landed: 0 } }), 'link:list')).toContain('value="https://a"')
    // A limit's field and who it is for open with Change. The value is in seconds, so a typed 20000 stays as typed
    const drafts = { 'limits-mode': 'customize', 'open:readyMs': '1', 'open:heartbeatMs': '1', 'limit:readyMs': '20000', 'who:readyMs': 'search', 'who:heartbeatMs': 'gone' }
    const limits = draw('limits', {}, past, { drafts })
    const row = (name: string) => limits.slice(limits.indexOf(`aria-label="New value for ${name}"`), limits.indexOf('</select>', limits.indexOf(`aria-label="New value for ${name}"`)))
    expect(row('Time to start')).toContain('value="20000"')
    expect(row('Time to start')).toContain('<option value="search" selected="">search')
    // A plugin that went leaves all plugins picked
    expect(row('Time between checks that it answers')).toContain('<option value="" selected="">all plugins')
  })
})

describe('the Limits tab', () => {
  it('names a limit by its words on its line and in its fields’ labels', () => {
    const set = { limits: { all: { readyMs: 40000 }, plugins: {} } }
    const markup = panel(draw('limits', set))
    expect(markup).toContain('<span>Time to start <span class="state" data-status="warn">LOOSENED</span></span><span class="limit-now">40 s</span><span class="limit-default muted">30 s</span>')
    expect(markup).toContain('aria-label="Change Time to start"')
    const editing = panel(draw('limits', set, past, { drafts: { 'open:readyMs': '1' } }))
    expect(editing).toContain('aria-label="New value for Time to start"')
    expect(editing).toContain('aria-label="Who Time to start is set for"')
    // A limit's name in the code is a key of the page and is never said: not in what is drawn and not in what is read
    const said = [...editing.matchAll(/aria-label="([^"]*)"/g)].map(match => match[1]).join(' ') + editing.replace(/<[^>]*>/g, ' ')
    for (const name of limitNames) expect(said).not.toContain(name)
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
    expect(none).toContain('<p id="guide-held" class="muted guide-line">Pick a folder and confirm it to go on</p>')
    expect(next(none)).not.toContain(' disabled=')
    expect(none).toContain('<button type="button">Go to Plugins</button><button type="button" data-key="guide-next" aria-describedby="guide-held" aria-disabled="true">Next</button></span></div><p id="guide-held"')
    // Back is greyed on the first step as well, since there is nothing before it. Each step's name stays to press
    const greyed = none.match(/<button[^>]*aria-disabled[^>]*>[^<]*/g)!.map(each => each.slice(each.indexOf('>') + 1))
    expect(greyed).toEqual(['Back', 'Next'])
    expect(none.match(/<button[^>]*data-key="guide-step:\d"[^>]*>/g)).toHaveLength(4)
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
    expect(draw('identities', { identities: [{ root: 'a', field: planted, items: [], revoked: false }] })).toContain('<span class="label name">&quot;&lt;img src=x&gt;&quot;</span>')
    expect(draw('identities', { identities: [{ root: 'a', field: planted, items: [], revoked: false }] })).toContain('aria-label="Revoke &quot;&lt;img src=x&gt;&quot; under a"')
    expect(draw('notes', { luoshu: planted })).toContain('<span class="label">&lt;img src=x&gt;</span>')
    expect(draw('notes', { luoshu: planted })).not.toContain(planted)
  })

  it('draws the startup flow with the step drawn marked and Back, Next and the way out as before', () => {
    const due = draw('start', { plugins: [], startupDue: true })
    expect(due).toContain('<section class="startup" aria-label="Get started with hetu"><ol class="guide-steps" aria-label="Steps">')
    expect(due).toContain('<li><button type="button" data-key="guide-step:0" aria-current="step">Pick the notes folder</button></li>')
    const moves = (markup: string) => [...panel(markup).slice(panel(markup).indexOf('guide-moves')).matchAll(/<button[^>]*>([^<]*)</g)].map(match => match[1])
    expect(moves(due)).toEqual(['Back', 'Next'])
    expect(moves(draw('start', {}, past, {}, { startup: screen(list(), null, 'start', 3).startup }))).toEqual(['Back', 'Go to Plugins', 'Done'])
  })
})
