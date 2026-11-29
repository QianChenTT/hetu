import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { ListedPlugin, SecurityList } from '../api/actions.ts'
import type { Armed } from '../frontend/trusted/arming.ts'
import type { Kept } from '../frontend/trusted/tabs.tsx'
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
  renderToStaticMarkup(<WindowBody shown={{ screen: { ...screen(list(over), null, tab), ...changed }, note: null, asked: null }} armed={armed} page={page} kept={{ ...none, ...kept }} said="" />)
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
    expect(markup).toContain('<button type="button" id="tab-plugins" class="tab" data-key="tab:plugins" role="tab" aria-selected="false" aria-controls="panel" tabindex="-1">Plugins <span class="mark">1 waiting</span></button>')
    expect(markup).toContain('<button type="button" id="tab-limits" class="tab" data-key="tab:limits" role="tab" aria-selected="true" aria-controls="panel" tabindex="0">Limits</button>')
  })

  it('draws no tabs, panel, Restart or Quit in the stopped mode', () => {
    const markup = draw('plugins', { stopped: { control: 'log', why: 'failed', reason: 'log-failing', again: false } })
    expect(markup).toContain('<main id="root" class="stopped-mode"')
    for (const gone of ['role="tab', 'id="panel"', 'app-actions', 'Restart hetu']) expect(markup).not.toContain(gone)
  })

  it('greys every control of every tab in the delay since the window showed or gained focus', () => {
    const items = [{ capability: { type: 'luoshu.read' as const, paths: ['**'] }, off: false, firstUse: false }]
    for (const tab of ['start', 'plugins', 'switches', 'notes', 'identities', 'limits'] as const) {
      const over = { plugins: [plugin({ items }), gate()], identities: [{ root: 'a', field: 'f', items: [], revoked: false }] }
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
    }))).toBe('Advanced · gate off · recording failed · lock off · Confirm off for this window · verification skipped · dev mode for search, mcp · 1 unsigned build trusted')
  })

  it('leaves the plugins any command is on for above the fold', () => {
    const markup = panel(draw('switches', { switches: { devMode: [], execAnyCommand: ['git'], skipVerification: false, allowUnsigned: [], confirmOff: false } }))
    expect(markup).toContain('any command: git')
    expect(markup.indexOf('any command: git')).toBeLessThan(markup.indexOf('<details'))
  })
})

describe('what was typed and not yet sent', () => {
  it('is drawn in its own field, a link’s in place of its suggestion', () => {
    const start = (kept: Partial<Kept>) => draw('start', { startupDue: true, plugins: [gate()] }, past, kept, { startup: screen(list({ startupDue: true }), null, 'start', 1).startup })
    const field = (markup: string, key: string) => new RegExp(`<input[^>]*data-key="${key}"[^>]*>`).exec(markup)![0]
    expect(field(start({}), 'link:startup')).toContain('value="https://github.com/QianChenTT/hetu-plugins"')
    expect(field(start({ drafts: { 'link:startup': '' } }), 'link:startup')).toContain('value=""')
    expect(field(draw('plugins', {}, past, { drafts: { 'link:list': 'https://a' } }), 'link:list')).toContain('value="https://a"')
    const limits = draw('limits', {}, past, { drafts: { 'limit:readyMs': '20000', 'who:readyMs': 'gate', 'who:heartbeatMs': 'gone' } })
    const row = (constant: string) => limits.slice(limits.indexOf(`aria-label="New value for ${constant}"`), limits.indexOf('</select>', limits.indexOf(`aria-label="New value for ${constant}"`)))
    expect(row('readyMs')).toContain('value="20000"')
    expect(row('readyMs')).toContain('<option value="gate" selected="">gate')
    // A plugin that went leaves all plugins picked
    expect(row('heartbeatMs')).toContain('<option value="" selected="">all plugins')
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
describe('the Notes folder tab', () => {
  const pick = { id: 'r1', kind: 'luoshu.pick' as const, plugin: null, text: 'Use the folder', notes: [], type: null, root: null, field: null }
  it('says a new folder waits for a Confirm only while one does', () => {
    const line = '<p>A new folder waits for your Confirm</p>'
    expect(panel(draw('notes', { luoshu: 'C:/notes' }))).not.toContain(line)
    expect(panel(draw('notes'))).not.toContain(line)
    expect(panel(draw('notes', { requests: [pick] }))).toContain(line)
  })
})

