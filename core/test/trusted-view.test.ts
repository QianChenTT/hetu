import { describe, expect, it } from 'vitest'
import { readFile } from 'node:fs/promises'
import type { HeldRequest, ListedPlugin, SecurityList } from '../api/actions.ts'
import type { Capability } from '../api/capabilities.ts'
import { describeChange } from '../api/describe.ts'
import { limitNames, defaultLimits } from '../api/limits.ts'
import { connectChange } from '../backend/plugins-manager/connects.ts'
import { limitGroups } from '../frontend/trusted/limit-words.ts'
import type { PluginRow } from '../frontend/trusted/rows.ts'
import { choiceChange, confirmRefusal, limitChange, newlySaid, type Said, screen, topNote, TrustedPage, type Screen, type Shown } from '../frontend/trusted/view.ts'

const plugin = (over: Partial<ListedPlugin>): ListedPlugin => ({
  id: 'search', from: 'folder', place: 'sandboxed', state: 'ready', reason: null, security: false, on: true, items: [], class: 1,
  madeFor: null, ...over,
})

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

// The body of the first rule in a stylesheet whose selector starts a line as written, empty for none
function ruleIn(css: string, selector: string): string {
  return css.match(new RegExp(`(?:^|\\n)${selector.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}[^{]*\\{([^}]*)\\}`))?.[1] ?? ''
}

describe('what the trusted window draws', () => {
  it('shows the oldest request first and counts the ones behind it', () => {
    const drawn = screen(calm({
      requests: [
        { id: 'r1', kind: 'plugin.off', plugin: 'gate', text: 'Switch gate off', notes: ['n'], type: 'gate', root: null, field: null },
        { id: 'r2', kind: 'confirmOff', plugin: null, text: 'Apply changes made in this window without a Confirm', notes: [], type: null, root: null, field: null },
      ],
    }))
    expect(drawn.request).toMatchObject({ id: 'r1', text: 'Switch gate off', type: 'gate' })
    expect(drawn.behind).toBe(1)
  })

  it('names a plugin by its id with where it runs, its state and why, and a plugin-folder plugin’s class', () => {
    const drawn = screen(calm({
      plugins: [
        plugin({ id: 'gate', from: 'core', place: 'core', security: true, class: null }),
        plugin({ id: 'history', from: 'core', place: 'core', state: 'failed', reason: 'start-failed', class: null }),
        plugin({ state: 'crashed', reason: 'flood' }),
        plugin({ id: 'tool', class: null }),
        plugin({ id: 'writer', class: 4 }),
      ],
    }))
    const said = (rows: PluginRow[]) => rows.map(row => [row.name, row.word.text, row.why, row.risk, row.facts])
    expect(said(drawn.controls)).toEqual([['gate', 'on', null, null, 'Ships with hetu, runs in hetu’s core']])
    expect(said(drawn.parts)).toEqual([['history', 'failed', 'It stopped while starting', null, 'Ships with hetu, runs in hetu’s core']])
    const from = 'From the plugin folder, runs sandboxed'
    expect(said(drawn.plugins)).toEqual([
      ['search', 'failed', 'It sent far more messages than its limit, so hetu cut it off. Raise its message limit in the Limits tab, then restart it', 'class 1, Reader', from],
      ['tool', 'on', null, 'class unknown, counted as 4', from],
      ['writer', 'on', null, 'class 4, Powerful', from],
    ])
  })

  // An api refusal says which side of this hetu the plugin was made for, so an older one reads as needing its author
  // and a newer one as needing an update of hetu
  it('names an api refusal by the hetu the plugin was made for', () => {
    const drawn = screen(calm({
      plugins: [
        plugin({ id: 'later', state: 'refused', reason: 'api', madeFor: 'newer' }),
        plugin({ id: 'odd', state: 'refused', reason: 'api' }),
        plugin({ id: 'tiles', state: 'refused', reason: 'api', madeFor: 'older' }),
      ],
    }))
    expect(drawn.plugins.map(row => [row.name, row.word.text, row.why, row.risk])).toEqual([
      ['later', 'refused', 'Made for a newer hetu. Update hetu, or remove it', null],
      ['odd', 'refused', 'It needs a hetu API this hetu doesn’t have', null],
      ['tiles', 'refused', 'Made for an older hetu. Ask its maker for an update, or remove it', null],
    ])
  })

  it('offers each plugin what fits its state: approve, switch, stop, restart, recover and remove', () => {
    const actions = (over: Partial<ListedPlugin>) => {
      const { plugins, parts, controls } = screen(calm({ plugins: [plugin(over)] }))
      return [...plugins, ...parts, ...controls][0].actions
    }
    expect(actions({ state: 'found', reason: 'new', on: false })).toEqual(['approve', 'remove'])
    expect(actions({})).toEqual(['switch-off', 'stop', 'reset', 'remove'])
    expect(actions({ state: 'unresponsive' })).toEqual(['switch-off', 'restart', 'stop', 'reset', 'remove'])
    expect(actions({ state: 'crashed' })).toEqual(['switch-off', 'restart', 'reset', 'remove'])
    expect(actions({ on: false, state: 'off' })).toEqual(['switch-on', 'reset', 'remove'])
    expect(actions({ id: 'layout' })).toEqual(['switch-off', 'stop', 'reset', 'remove'])
    // A core module has its switch alone, failed or not: nothing restarts it and Recover doesn't reset it
    expect(actions({ from: 'core', place: 'core', id: 'luoshu', class: null })).toEqual(['switch-off'])
    expect(actions({ from: 'core', place: 'core', id: 'luoshu', state: 'failed', reason: 'start-failed', class: null })).toEqual(['switch-off'])
    expect(actions({ from: 'core', place: 'core', id: 'gate', state: 'off', on: false, security: true, class: null })).toEqual(['switch-on'])
  })

  it('offers Stop and Restart only on a sandboxed or utility plugin, as core.stop takes them', () => {
    const offered = (place: ListedPlugin['place']) => {
      const [row] = screen(calm({ plugins: [plugin({ place, state: 'unresponsive' })] })).plugins
      return row.actions.filter(action => action === 'restart' || action === 'stop')
    }
    expect(offered('sandboxed')).toEqual(['restart', 'stop'])
    expect(offered('utility')).toEqual(['restart', 'stop'])
    expect(offered('host')).toEqual([])
    expect(offered('core')).toEqual([])
  })

  it('puts every limit the core has in one group', () => {
    const names = limitGroups.flatMap(group => group.names)
    expect(new Set(names).size).toBe(names.length)
    expect([...names].sort()).toEqual([...limitNames].sort())
  })

  // A utility half stops and restarts within a run, so a human who freed the port it failed on brings it back here
  it('offers a utility half Stop while it runs and Restart once it stopped, crashed or failed, drawing why', () => {
    const http = (over: Partial<ListedPlugin>) => plugin({ id: 'mcp-http-handler', from: 'door', place: 'utility', class: null, ...over })
    const actions = (over: Partial<ListedPlugin>) => screen(calm({ plugins: [http(over)] })).parts[0].actions
    expect(actions({})).toEqual(['switch-off', 'stop', 'reset'])
    expect(actions({ state: 'starting' })).toEqual(['switch-off', 'stop', 'reset'])
    expect(actions({ state: 'failed', reason: 'port-taken' })).toEqual(['switch-off', 'restart', 'reset'])
    expect(actions({ state: 'crashed', reason: 'unresponsive' })).toEqual(['switch-off', 'restart', 'reset'])
    expect(actions({ state: 'stopped', reason: 'human' })).toEqual(['switch-off', 'restart', 'reset'])
    expect(actions({ on: false, state: 'off' })).toEqual(['switch-on', 'reset'])
    const drawn = screen(calm({ plugins: [http({ state: 'failed', reason: 'port-taken' })] }))
    expect(drawn.parts[0]).toMatchObject({
      id: 'mcp-http-handler', word: { text: 'failed' }, facts: 'Ships with hetu, runs in a process of its own',
      why: 'Another program holds its port. Close the program that holds its port, then restart it',
    })
  })

  it('lists a plugin’s items with their switches and says when one switched off is still reached through another', () => {
    const drawn = screen(calm({
      plugins: [plugin({
        items: [
          { capability: { type: 'luoshu.read', paths: ['**'] }, off: false, firstUse: false },
          { capability: { type: 'luoshu.read', paths: ['notes/**'] }, off: true, firstUse: false },
          { capability: { type: 'storage' }, off: false, firstUse: true },
        ],
      })],
    }))
    expect(drawn.plugins[0].items).toMatchObject([
      { sentence: 'Read all your notes', state: 'on', says: [], on: true },
      { sentence: 'Read the notes at "notes/**"', state: 'off', says: ['another grant of this kind still on may cover the same'], on: false },
      { sentence: 'Keep data of its own', state: 'asks', says: ['on allows it from now'], on: false },
    ])
  })

  // What switching a read off keeps is said where it was pressed, so the row says nothing of it. The gate off lapses each
  // item's switch, so each says its switch binds nothing
  it('says nothing of what a read keeps at rest, and that no switch binds while the gate is off', () => {
    const item = (off: boolean, capability: Capability, gateOn = true, firstUse = false) => screen(calm({
      plugins: [
        plugin({ items: [{ capability, off, firstUse }] }),
        plugin({ id: 'gate', from: 'core', place: 'core', security: true, class: null, on: gateOn }),
      ],
    })).plugins[0].items[0]
    const paths = ['**']
    const reads: Capability[] = [
      { type: 'luoshu.read', paths }, { type: 'luoshu.list', paths }, { type: 'ui.read', paths }, { type: 'history', access: 'read', paths }, { type: 'log.read' },
    ]
    for (const capability of reads) {
      const unchecked = ['not checked while the gate is off']
      expect(item(false, capability)).toMatchObject({ state: 'on', says: [] })
      expect(item(true, capability)).toMatchObject({ state: 'off', says: [] })
      expect(item(false, capability, false)).toMatchObject({ state: 'on', says: unchecked })
      expect(item(true, capability, false)).toMatchObject({ state: 'off', says: unchecked })
      expect(item(false, capability, true, true)).toMatchObject({ state: 'asks', says: ['on allows it from now'] })
    }
    const others: Capability[] = [
      { type: 'ui.keystream' }, { type: 'luoshu.write', paths }, { type: 'ui.edit', paths }, { type: 'history', access: 'commit', paths }, { type: 'storage' },
      { type: 'events.subscribe', topics: ['luoshu.changed'] },
    ]
    for (const capability of others) for (const off of [false, true]) expect(item(off, capability).says).toEqual([])
  })

  it('names a row by its id, with where it is from when another row has that id', () => {
    const names = (plugins: ListedPlugin[]) => screen(calm({ plugins })).parts.concat(screen(calm({ plugins })).plugins).map(row => row.name)
    const history = plugin({ id: 'history', from: 'core', place: 'core', class: null })
    expect(names([history, plugin({})])).toEqual(['history', 'search'])
    expect(names([history, plugin({ id: 'history', state: 'refused', reason: 'reserved-id' })])).toEqual(['history (ships with hetu)', 'history (plugin folder)'])
    // One among the controls counts too
    expect(names([{ ...history, security: true }, plugin({ id: 'history' })])).toEqual(['history (plugin folder)'])
  })

  it('gives each switch for all of hetu its state and the change its button asks for', () => {
    expect(screen(calm()).protection).toEqual({ on: true, change: { kind: 'confirmOff', on: true } })
    expect(screen(calm()).switches).toEqual([])
    const drawn = screen(calm({
      switches: { devMode: ['search'], execAnyCommand: ['git'], skipVerification: true, allowUnsigned: ['a'.repeat(64)], confirmOff: true },
    }))
    expect(drawn.protection).toEqual({ on: false, change: { kind: 'confirmOff', on: false } })
    expect(drawn.switches).toEqual([{ line: 'Any command is on for git', change: null }])
  })

  // Dev mode is a group of settings, not a part of its own: which plugins load unhashed, the hash checks skipped and the
  // unsigned builds trusted
  it('draws a Dev group with each folder plugin\'s dev mode, the hash checks skipped and the unsigned builds trusted', () => {
    expect(screen(calm({ plugins: [plugin({ id: 'search' }), plugin({ id: 'gate', from: 'core', place: 'core', security: true, class: null })] })).dev).toEqual({
      verification: { line: 'Verification skipped', change: { kind: 'skipVerification', on: true } },
      on: [],
      offered: [{ line: 'Dev mode for search', change: { kind: 'devMode', plugin: 'search', on: true }, name: 'search' }],
      unsigned: 0,
    })
    const drawn = screen(calm({
      plugins: [plugin({ id: 'search' })],
      switches: { devMode: ['search'], execAnyCommand: [], skipVerification: true, allowUnsigned: ['a'.repeat(64)], confirmOff: false },
    }))
    expect(drawn.dev).toEqual({
      verification: { line: 'Verification skipped', change: { kind: 'skipVerification', on: false } },
      on: [{ line: 'Dev mode for search', change: { kind: 'devMode', plugin: 'search', on: false }, name: 'search' }],
      offered: [],
      unsigned: 1,
    })
  })

  // With the security view off nothing asks for a control's typed word, so no control's switch can be pressed off
  it('draws each security control locked while the security view is off, and the view itself with its switch', () => {
    const drawn = screen(calm({
      plugins: [
        plugin({ id: 'gate', from: 'core', place: 'core', security: true, class: null }),
        plugin({ id: 'security-view', from: 'core', place: 'core', security: true, class: null, on: false, state: 'off', reason: 'off' }),
        plugin({ id: 'storage', from: 'core', place: 'core', class: null }),
      ],
    }))
    expect(drawn.controls.map(row => [row.id, row.actions])).toEqual([['gate', []], ['security-view', ['switch-on']]])
    expect(drawn.parts.map(row => [row.id, row.actions])).toEqual([['storage', ['switch-off']]])
    expect(drawn.controls.map(row => [row.id, row.locked])).toEqual([['gate', true], ['security-view', false]])
    const on = screen(calm({ plugins: [plugin({ id: 'gate', from: 'core', place: 'core', security: true, class: null })] }))
    expect(on.controls[0].actions).toEqual(['switch-off'])
  })

  it('counts a part of hetu that failed on the Switches tab and the plugins alone on the Plugins tab', () => {
    const drawn = screen(calm({
      plugins: [
        plugin({ id: 'history', from: 'core', place: 'core', state: 'failed', reason: 'start-failed', class: null }),
        plugin({ id: 'storage', from: 'core', place: 'core', class: null }),
        plugin({ id: 'search', state: 'crashed', reason: 'flood' }),
        plugin({ id: 'new-one', on: false, state: 'found', reason: 'new' }),
      ],
    }))
    expect(drawn.parts.map(row => row.id)).toEqual(['history', 'storage'])
    expect(drawn.plugins.map(row => row.id)).toEqual(['search', 'new-one'])
    expect(drawn.tabs.find(tab => tab.id === 'plugins')?.mark).toBe('1 waiting · 1 failed')
    expect(drawn.tabs.find(tab => tab.id === 'switches')?.mark).toBe('1 failed')
  })

  it('says the macOS install is not protected from programs running as the human', () => {
    expect(screen(calm()).installNote).toBe('On macOS, programs running as you can change hetu’s install')
  })

  it('names the notes folder, or says none is picked', () => {
    expect(screen(calm()).luoshu).toBe('none picked')
    expect(screen(calm({ luoshu: '/Users/someone/notes' })).luoshu).toBe('/Users/someone/notes')
  })

  it('says a new folder waits only while one does, behind other requests too', () => {
    const asks = (id: string, kind: HeldRequest['kind']): HeldRequest => ({ id, kind, plugin: null, text: 't', notes: [], type: null, root: null, field: null })
    expect(screen(calm()).folderWaits).toBe(false)
    expect(screen(calm({ luoshu: '/a', requests: [asks('r1', 'confirmOff')] })).folderWaits).toBe(false)
    expect(screen(calm({ requests: [asks('r1', 'confirmOff'), asks('r2', 'luoshu.pick')] })).folderWaits).toBe(true)
  })

  it('gives a plugin holding exec its any command switch, its dev mode drawn in the Dev group', () => {
    const exec = { type: 'exec', commands: [['git', 'status']], env: [] } as unknown as ListedPlugin['items'][number]['capability']
    const drawn = screen(calm({
      plugins: [
        plugin({ id: 'search' }),
        plugin({ id: 'git', items: [{ capability: exec, off: false, firstUse: false }] }),
        plugin({ id: 'gate', from: 'core', place: 'core', security: true, class: null }),
      ],
      switches: { devMode: ['search'], execAnyCommand: [], skipVerification: false, allowUnsigned: [], confirmOff: false },
    }))
    expect(drawn.plugins.map(row => row.switches)).toEqual([
      [],
      [{ line: 'Any command: off', change: { kind: 'exec.anyCommand', plugin: 'git', on: true }, name: 'git', says: 'git can run anything you can run' }],
    ])
  })

  it('lists each limit with the fixed value and the values set for all and for each plugin', () => {
    const drawn = screen(calm({ limits: { all: { readyMs: 40000 }, plugins: { search: { readyMs: 5000, callsInFlight: 8 } } } }))
    expect([...drawn.limits.map(limit => limit.constant)].sort()).toEqual([...limitNames].sort())
    expect(drawn.limits.find(limit => limit.constant === 'readyMs')).toEqual({
      constant: 'readyMs', label: 'Time to start', group: 'Starting and stopping', unit: 'ms', fixed: defaultLimits.readyMs, fixedText: '30 s', all: 40000, allText: '40 s',
      plugins: [{ plugin: 'search', value: 5000, text: '5 s' }], raised: true,
    })
    expect(drawn.limits.find(limit => limit.constant === 'callsInFlight')).toEqual({
      constant: 'callsInFlight', label: 'Calls under way at once', group: 'Calls', unit: 'count', fixed: defaultLimits.callsInFlight, fixedText: '64', all: null, allText: null,
      plugins: [{ plugin: 'search', value: 8, text: '8' }], raised: false,
    })
  })

  it('names each limit by words of its own and never by its constant', () => {
    const labels = screen(calm()).limits.map(limit => limit.label)
    expect(new Set(labels).size).toBe(limitNames.length)
    for (const label of labels) expect(label).not.toMatch(/[a-z][A-Z]/)
  })

  it('turns what the human typed for a limit into its change, or nothing for what isn’t a positive whole number', () => {
    expect(limitChange('readyMs', '20 s', null)).toEqual({ kind: 'limit.set', constant: 'readyMs', value: 20000, plugin: null })
    expect(limitChange('argumentBytes', '2 MB', null)).toEqual({ kind: 'limit.set', constant: 'argumentBytes', value: 2097152, plugin: null })
    // A size or a time without its unit would read two ways
    expect(limitChange('readyMs', '20000', null)).toBeNull()
    expect(limitChange('callsInFlight', ' 8 ', 'search')).toEqual({ kind: 'limit.set', constant: 'callsInFlight', value: 8, plugin: 'search' })
    for (const typed of ['', '0', '-5', '1.5', '1e3', 'ten', '99999999999999999999']) expect(limitChange('callsInFlight', typed, null)).toBeNull()
  })

  it('draws the field in an ask\'s heading as a part of its own and every other heading whole', () => {
    const asked: Omit<HeldRequest, 'text' | 'root' | 'field'> = { id: 'r1', kind: 'identity.ask', plugin: 'mcp', notes: [], type: null }
    const label = `https://claude.ai/${'a'.repeat(200)}#12`
    expect(screen(calm({ requests: [{ ...asked, text: `Give "${label}" under mcp-http-handler what it asks for through mcp`, root: 'mcp-http-handler', field: label }] })).request!.heading).toEqual([
      { text: 'Give ', label: false }, { text: `"${label}"`, label: true }, { text: ' under mcp-http-handler what it asks for through mcp', label: false },
    ])
    expect(screen(calm({ requests: [{ ...asked, kind: 'plugin.off', plugin: 'gate', text: 'Switch gate off', root: null, field: null }] })).request!.heading)
      .toEqual([{ text: 'Switch gate off', label: false }])
    // A field the text doesn't hold leaves the text whole, so nothing is drawn twice or out of order
    expect(screen(calm({ requests: [{ ...asked, text: 'Give "a#1" under mcp-http-handler what it asks for through mcp', root: 'mcp-http-handler', field: 'b#1' }] })).request!.heading)
      .toEqual([{ text: 'Give "a#1" under mcp-http-handler what it asks for through mcp', label: false }])
  })

  it('gives an ask for a pair\'s items a third button that revokes the pair its heading shows and gives any other request none', () => {
    const asked: HeldRequest = {
      id: 'r1', kind: 'identity.ask', plugin: 'mcp', notes: [], type: null, text: 'Give "client#2" under mcp-http-handler what it asks for through mcp', root: 'mcp-http-handler', field: 'client#2',
    }
    const drawn = screen(calm({ requests: [asked], identities: [{ root: 'mcp-http-handler', field: 'client#1', items: [{ type: 'luoshu.read', paths: ['**'] }], revoked: false }] }))
    expect(drawn.request!.heading.find(part => part.label)!.text).toBe('"client#2"')
    expect(drawn.request!.revoke).toEqual({ kind: 'identity.revoke', root: 'mcp-http-handler', field: 'client#2' })
    expect(screen(calm({ requests: [{ ...asked, kind: 'plugin.off', plugin: 'gate', text: 'Switch gate off', root: null, field: null }] })).request!.revoke).toBeNull()
  })

  it('draws a connect from the core\'s words, the label it gets apart at the heading\'s end, with Confirm and Cancel alone', () => {
    const label = 'https://claude.ai/oauth/claude-code-client-metadata#3'
    const connect = describeChange(connectChange({ client: label.slice(0, -2), name: 'Claude Code', redirect: 'http://localhost:33418/callback', field: label }, 'mcp-http-handler')!)
    const held: HeldRequest = { id: 'r1', kind: 'consent.ask', plugin: 'mcp-http-handler', notes: connect.notes, type: null, text: connect.text, root: 'mcp-http-handler', field: label }
    const drawn = screen(calm({ requests: [held] })).request!
    expect(drawn.heading).toEqual([
      { text: 'Connect the client from "claude.ai" named "Claude Code", which returns to "localhost:33418", through mcp-http-handler as ', label: false },
      { text: JSON.stringify(label), label: true },
    ])
    expect(drawn.notes).toEqual(connect.notes)
    expect(drawn.revoke).toBeNull()
  })

  it('draws a connect with no redirect as a program on this computer, the label still apart at the heading\'s end', () => {
    const connect = describeChange(connectChange({ client: 'claude-code', name: 'Claude Code', redirect: null, field: 'claude-code#1' }, 'mcp-http-handler')!)
    const held: HeldRequest = { id: 'r1', kind: 'consent.ask', plugin: 'mcp-http-handler', notes: connect.notes, type: null, text: connect.text, root: 'mcp-http-handler', field: 'claude-code#1' }
    expect(screen(calm({ requests: [held] })).request!.heading).toEqual([
      { text: 'Connect the client "claude-code" named "Claude Code", a program on this computer reaching hetu over the local pipe, through mcp-http-handler as ', label: false },
      { text: '"claude-code#1"', label: true },
    ])
  })

  it('draws apart the label at a connect\'s end and not a name that reads as the label', () => {
    const connect = describeChange(connectChange({ client: 'client', name: 'client#3', redirect: 'http://127.0.0.1:5000/cb', field: 'client#3' }, 'mcp-http-handler')!)
    const held: HeldRequest = { id: 'r1', kind: 'consent.ask', plugin: 'mcp-http-handler', notes: [], type: null, text: connect.text, root: 'mcp-http-handler', field: 'client#3' }
    expect(screen(calm({ requests: [held] })).request!.heading).toEqual([
      { text: 'Connect the client "client" named "client#3", which returns to "127.0.0.1:5000", through mcp-http-handler as ', label: false },
      { text: '"client#3"', label: true },
    ])
  })

  it('finds a stylesheet rule by its selector as written, a backslash and every other metacharacter in it taken as text', () => {
    expect(ruleIn('.a:b { x: 1; }\n', '.a\\:b')).toBe('')
    expect(ruleIn('.a\\:b { x: 1; }\n', '.a\\:b')).toBe(' x: 1; ')
    expect(ruleIn('.aab { x: 1; }\n', '.a+b')).toBe('')
    expect(ruleIn('.a+b { x: 1; }\n', '.a+b')).toBe(' x: 1; ')
    expect(ruleIn('xlabel { x: 1; }\n', '.label')).toBe('')
  })

  // The page's own stylesheet, which the trusted window's policy lets load from its own origin and nothing else
  it('draws a label in a fixed-width face the system has and wraps it and the lines holding it anywhere', async () => {
    const css = await readFile(new URL('../frontend/trusted/trusted.css', import.meta.url), 'utf8')
    const rule = (selector: string) => ruleIn(css, selector)
    expect(rule('.label')).toMatch(/font-family:[^;]*\bmonospace;/)
    expect(rule('.label')).toMatch(/overflow-wrap: anywhere;/)
    expect(css).toMatch(/\.request h1,\s*\.entry-head > \.name \{\s*overflow-wrap: anywhere;/)
    expect(css).not.toMatch(/@font-face|url\(/)
  })

  it('quotes each target, topic and variable in a plugin\'s items and a pair\'s', () => {
    const items: Capability[] = [
      { type: 'plugin.call', targets: ['notes'] }, { type: 'events.subscribe', topics: ['notes.saved'] }, { type: 'exec', commands: [['git', 'status']], env: ['HOME'] },
    ]
    const drawn = screen(calm({
      plugins: [plugin({ items: items.map(capability => ({ capability, off: false, firstUse: false })) })],
      identities: [{ root: 'mcp-http-handler', field: 'client#1', items: [items[0]], revoked: false }],
    }))
    // A command is a line of its own as it is typed, the sentence above it
    expect(drawn.plugins[0].items.map(item => [item.sentence, item.state])).toEqual([
      ['Run this command outside the sandbox with your rights on this computer, with HOME from your environment', 'on'],
      ['Call the plugin "notes"', 'on'], ['Hear the events "notes.saved"', 'on'],
    ])
    expect(drawn.plugins[0].items[0].commands).toEqual(['git status'])
    expect(drawn.identities.rows[0].grants).toContain('Call the plugin "notes"')
  })

  it('lists each pair by its field in quotes under its root plugin with its items and a Revoke, a revoked one with no button, then what the list holds', () => {
    const drawn = screen(calm({
      identities: [
        { root: 'mcp-http-handler', field: 'client#1', items: [{ type: 'luoshu.read', paths: ['inbox/**'] }, { type: 'luoshu.write', paths: ['say "hi"/**'] }], revoked: false },
        { root: 'mcp-http-handler', field: 'https://claude.ai/oauth/claude-code-client-metadata#3', items: [], revoked: true },
      ],
    }))
    expect(drawn.identities).toEqual({
      rows: [
        {
          label: '"client#1"', state: 'on', via: 'connects through the plugin mcp-http-handler',
          grants: ['Read the notes at "inbox/**"', 'Create, change, move and delete the notes at "say \\"hi\\"/**"'],
          change: { kind: 'identity.revoke', root: 'mcp-http-handler', field: 'client#1' },
        },
        { label: '"https://claude.ai/oauth/claude-code-client-metadata#3"', state: 'revoked', via: 'connects through the plugin mcp-http-handler', grants: [], change: null },
      ],
      about: 'Programs connected to hetu this run, what each may do and its Revoke. Both last until hetu quits',
      empty: 'Nothing is connected to hetu this run',
    })
    expect(screen(calm()).identities.rows).toEqual([])
  })

  it('has no word agent in what the trusted window draws of its own', () => {
    const drawn = screen(calm({ identities: [{ root: 'beta', field: 'f', items: [], revoked: true }] }))
    const words = JSON.stringify(drawn.identities)
    expect(words).not.toMatch(/\bagents?\b/i)
  })

  describe('the stopped mode', () => {
    it('offers Try again, Start with it switched off and Quit for a control that judges yes or no and failed at start', () => {
      const drawn = screen(calm({ stopped: { control: 'gate', why: 'start-failed', reason: 'state-changed', again: false } }))
      expect(drawn.stopped).toEqual({
        control: 'gate',
        lines: [
          'The gate didn’t start, so hetu stopped',
          'The gate checks every call a plugin makes against what it was granted',
        ],
        choices: ['retry', 'switch-off', 'quit'],
        says: {
          retry: 'starts hetu again, for a failure that has passed',
          'switch-off': 'starts hetu without the gate, so every plugin can then do everything its grants name with nothing checked, until you switch the gate on. Asks you to type gate',
          quit: 'closes hetu',
        },
      })
      expect(choiceChange('gate', 'switch-off')).toEqual({ kind: 'plugin.off', plugin: 'gate' })
      expect(choiceChange('gate', 'retry')).toBe(null)
    })

    it('turns each choice into the change it asks for', () => {
      expect(choiceChange('log', 'switch-off')).toEqual({ kind: 'plugin.off', plugin: 'recording' })
      expect(choiceChange('log', 'quit')).toBe(null)
      expect(choiceChange('gate', 'quit')).toBe(null)
    })

    it('offers to stop recording for a log that can’t write, and nothing to recover', () => {
      const drawn = screen(calm({ stopped: { control: 'log', why: 'failed', reason: 'log-failing', again: true } }))
      expect(drawn.stopped).toEqual({
        control: 'log',
        lines: [
          'The event log can’t write, so hetu stopped',
          'The event log records every change of what plugins may do',
          'The event log also failed before, so hetu didn’t start again on its own',
          'Free space or fix the data folder’s permissions, then press Try again',
        ],
        choices: ['retry', 'switch-off', 'quit'],
        says: {
          retry: 'starts hetu again, once you freed space or fixed the folder',
          'switch-off': 'starts hetu without the log, so nothing is recorded until you switch recording on. Asks you to type recording',
          quit: 'closes hetu',
        },
      })
    })
  })
})

describe('what the status line says', () => {
  const asks = (id: string, text: string) => ({ id, kind: 'plugin.off' as const, plugin: 'gate', text, notes: [], type: null, root: null, field: null })
  const shown = (requests: HeldRequest[], note: string | null = null): Shown => ({ screen: screen(calm({ requests })), note, refused: false, asked: null })

  it('is a request once it is there, the next one too, and nothing for one already said', () => {
    const one = shown([asks('r1', 'Switch gate off'), asks('r2', 'Switch lock off')])
    expect(newlySaid(null, null)).toBeNull()
    expect(newlySaid(shown([]), null)).toBeNull()
    expect(newlySaid(one, shown([]))).toBe('Waiting for your Confirm: Switch gate off')
    expect(newlySaid(shown([asks('r1', 'Switch gate off')]), one)).toBeNull()
    expect(newlySaid(shown([asks('r2', 'Switch lock off')]), one)).toBe('Waiting for your Confirm: Switch lock off')
    // One changed under its id is a new one
    expect(newlySaid(shown([{ ...asks('r1', 'Switch gate off'), notes: ['more'] }]), one)).toBe('Waiting for your Confirm: Switch gate off')
  })

  it('is never a note, which is read aloud where it is drawn, and is a request with a note beside it', () => {
    expect(newlySaid(shown([], 'a note'), shown([]))).toBeNull()
    expect(newlySaid(shown([asks('r1', 'Switch gate off')], 'a note'), shown([]))).toBe('Waiting for your Confirm: Switch gate off')
    expect(newlySaid(shown([asks('r1', 'Switch gate off')], 'a note'), shown([], 'a note'))).toBe('Waiting for your Confirm: Switch gate off')
  })

  // D-858: the word drawn before a note beside Install is heard with it, a plain note alone
  it('is a note beside Install with the word it is drawn under', () => {
    const beside = (said: Omit<Said, 'place'>): Shown => ({ ...shown([]), screen: screen(calm(), null, 'plugins'), said: [{ place: 'install', ...said }] })
    expect(newlySaid(beside({ note: 'It is too big', denied: 'REFUSED' }), shown([]))).toBe('REFUSED It is too big')
    expect(newlySaid(beside({ note: 'GitHub could not be reached', denied: 'FAILED' }), shown([]))).toBe('FAILED GitHub could not be reached')
    expect(newlySaid(beside({ note: 'The download was stopped', denied: null }), shown([]))).toBe('The download was stopped')
  })

  // A refusal the page has no words for starts with Refused itself, so the line doesn't say it twice
  it('is a refusal the page has no words for with no second word', () => {
    const at = (place: string, said: Omit<Said, 'place'>): Shown => ({ ...shown([]), screen: screen(calm(), null, 'plugins'), said: [{ place, ...said }] })
    expect(newlySaid(at('install', { note: 'Refused: odd', denied: 'REFUSED' }), shown([]))).toBe('Refused: odd')
    expect(newlySaid(at('core:gate main', { note: 'Refused: odd', denied: 'REFUSED' }), shown([]))).toBe('gate: Refused: odd')
    expect(newlySaid(at('core:gate main', { note: 'That request is gone', denied: 'REFUSED' }), shown([]))).toBe('gate: refused, That request is gone')
  })

  it('is what Install found, once', () => {
    const installing = { step: 'assets' as const, heading: 'Pick a zip', assets: [] }
    const box: Shown = { screen: { ...screen(calm()), installing }, note: null, refused: false, asked: null }
    expect(newlySaid(box, shown([]))).toBe('Pick a zip')
    expect(newlySaid(box, box)).toBeNull()
  })
})

// The bridge the preload gives the page: what the page sent, and messages from the core to it
function bridge() {
  const sent: Record<string, unknown>[] = []
  let listener: ((message: unknown) => void) | null = null
  return {
    sent,
    bridge: { send: (message: unknown) => sent.push(message as Record<string, unknown>), listen: (next: (message: unknown) => void) => { listener = next } },
    hears: (message: unknown) => listener?.(message),
  }
}

const replyTo = (message: Record<string, unknown>, result: unknown) => ({ v: 1, kind: 'reply', id: message.id, ok: true, result })
const refuse = (message: Record<string, unknown>, code: string) => ({ v: 1, kind: 'reply', id: message.id, ok: false, refusal: { code, action: message.action } })

// What the box of a request waiting above the tabs says was refused: a Confirm's refusal and never a note of the
// Install controls, which refused no Confirm though its tab was left before it came
describe('the refusal said in the box of a request above the tabs', () => {
  const asks = { id: 'r1', kind: 'plugin.off' as const, plugin: 'gate', text: 't', notes: [], type: null, root: null, field: null }
  const waiting = (over: Partial<Shown>): Shown => ({ screen: screen(calm({ requests: [asks] }), null, 'switches'), note: null, refused: false, asked: null, ...over })
  it('is the page’s own refusal or an undrawn answer’s and never an Install note’s', () => {
    expect(confirmRefusal(waiting({ note: 'That request is gone', refused: true }))).toBe('That request is gone')
    expect(confirmRefusal(waiting({ said: [{ place: 'identity:0', note: 'That request is gone', denied: 'REFUSED' }] }))).toBe('That request is gone')
    expect(confirmRefusal(waiting({ said: [{ place: 'install', note: 'GitHub could not be reached', denied: 'FAILED' }] }))).toBeNull()
    expect(confirmRefusal(waiting({ said: [{ place: 'install', note: 'It is too big', denied: 'REFUSED' }] }))).toBeNull()
    expect(confirmRefusal(waiting({ note: 'a note' }))).toBeNull()
    expect(confirmRefusal({ ...waiting({ note: 'That request is gone', refused: true }), screen: screen(calm(), null, 'switches') })).toBeNull()
  })
})

describe('the trusted page', () => {
  function started(list = calm()) {
    const made = bridge()
    const drawn: Shown[] = []
    const page = new TrustedPage(made.bridge)
    page.subscribe(() => drawn.push(page.snapshot()!))
    page.start()
    made.hears(replyTo(made.sent[1], list))
    return { ...made, page, drawn }
  }

  it('hears core.status and core.security, reads the list and draws it, then reads it again on each event, acking it', () => {
    const { sent, drawn, hears } = started()
    expect(sent.slice(0, 2).map(message => [message.action, message.args])).toEqual([
      ['events.subscribe', { topics: ['core.status', 'core.security', 'core.showing'] }], ['security.list', undefined],
    ])
    expect(drawn).toHaveLength(1)
    hears({ v: 1, kind: 'event', topic: 'core.security', seq: 3 })
    expect(sent.slice(2)).toEqual([{ v: 1, kind: 'ack', seq: 3 }, expect.objectContaining({ action: 'security.list' })])
  })

  it('says a word as app.drawn and hands on main\'s answer, none for a refusal (EP-88)', () => {
    const { sent, page, hears } = started()
    const word = { showing: 0, draw: 1, request: 'r1', painted: true }
    const answers: unknown[] = []
    for (let i = 0; i < 2; i++) page.wordLink.say(word, left => answers.push(left))
    const [first, second] = sent.slice(-2)
    expect([first!.action, first!.args]).toEqual(['app.drawn', word])
    hears(replyTo(first!, { showing: 3, input: 200, confirm: 1000 }))
    hears({ v: 1, kind: 'reply', id: second!.id, ok: false, refusal: { code: 'throttled', action: 'app.drawn' } })
    expect(answers).toEqual([{ showing: 3, input: 200, confirm: 1000 }, null])
  })

  // A lost push would else leave Confirm live on the page and refused by main until something is drawn
  it('hears that main counts anew by core.showing, by a drop that names it and by each press refused as too soon, and reads no list for it (EP-88)', () => {
    const { sent, page, hears } = started()
    let anew = 0
    page.wordLink.onAnew(() => anew++)
    const before = sent.length
    hears({ v: 1, kind: 'event', topic: 'core.showing', seq: 5 })
    expect(sent.slice(before)).toEqual([{ v: 1, kind: 'ack', seq: 5 }])
    hears({ v: 1, kind: 'event', topic: 'events.dropped', topics: ['core.showing'] })
    expect([anew, sent.length]).toEqual([2, before + 1])
    const refuse = (code: string) => hears({ v: 1, kind: 'reply', id: sent.at(-1)!.id, ok: false, refusal: { code, action: '' } })
    page.confirm('r1')
    refuse('throttled')
    expect(anew).toBe(3)
    page.ask({ kind: 'plugin.off', plugin: 'gate' })
    refuse('throttled')
    page.pickFolder()
    refuse('throttled')
    expect(anew).toBe(5)
    page.confirm('r1')
    refuse('stale')
    expect(anew).toBe(5)
  })

  // A press let on just before the log failed: its answer finds the stopped page, wherever it was pressed (EP-29.22)
  it.each(['folder:search main', null])('says hetu stopped before the change was made, pressed at %s', from => {
    const said = (reason?: string) => {
      const { sent, page, hears } = started()
      page.ask({ kind: 'devMode', plugin: 'search', on: false }, undefined, from)
      hears({ v: 1, kind: 'reply', id: sent.at(-1)!.id, ok: false, refusal: { code: 'not-granted', ...(reason === undefined ? {} : { reason }), action: '' } })
      hears(replyTo(sent.at(-1)!, calm({ stopped: { control: 'log', why: 'failed', reason: 'write', again: false } })))
      return topNote(page.snapshot()!)
    }
    expect(said('hetu-stopped')).toMatchObject({ note: 'hetu stopped before this change was made, so nothing changed', denied: 'REFUSED' })
    expect(said().note).not.toContain('hetu stopped')
  })

  it('says the same for a Confirm hetu stopped before', () => {
    const { sent, page, hears } = started()
    page.confirm('r1')
    hears({ v: 1, kind: 'reply', id: sent.at(-1)!.id, ok: false, refusal: { code: 'not-granted', reason: 'hetu-stopped', action: '' } })
    hears(replyTo(sent.at(-1)!, calm()))
    expect(page.snapshot()).toMatchObject({ note: 'hetu stopped before this change was made, so nothing changed', refused: true })
  })

  // EP-21.10: two security.list reads in flight, the older one answered last
  it('keeps the newer list when the older read is answered after it', () => {
    const { sent, page, hears } = started()
    const before = sent.length
    hears({ v: 1, kind: 'event', topic: 'core.security', seq: 1 })
    hears({ v: 1, kind: 'event', topic: 'core.security', seq: 2 })
    const reads = sent.slice(before).filter(message => message.action === 'security.list')
    expect(reads).toHaveLength(2)
    const older = calm({ plugins: [plugin({ id: 'older' })] })
    const newer = calm({ plugins: [plugin({ id: 'newer' })] })
    hears(replyTo(reads[1]!, newer))
    hears(replyTo(reads[0]!, older))
    expect(page.snapshot()!.screen.plugins.map(row => row.id)).toEqual(['newer'])
  })

  // EP-21.10: a read whose reply is ignored still ends the press that waited on it
  it('ends the press of an ignored list reply, so the request it raised is drawn on the next list', () => {
    const { sent, page, hears } = started()
    page.ask({ kind: 'plugin.off', plugin: 'gate' }, () => {}, 'plugin:0')
    const asked = sent.at(-1)!
    hears(replyTo(asked, { held: 'r1' }))
    const older = sent.at(-1)!
    expect(older.action).toBe('security.list')
    hears({ v: 1, kind: 'event', topic: 'core.security', seq: 1 })
    const newer = sent.at(-1)!
    expect(newer.action).toBe('security.list')
    const held = calm({ requests: [{ id: 'r1', kind: 'plugin.off', plugin: 'gate', text: 't', notes: [], type: null, root: null, field: null }] })
    hears(replyTo(newer, held))
    expect(page.snapshot()!.screen.request).toBeNull()
    hears(replyTo(older, calm()))
    expect(page.snapshot()!.screen.request?.id).toBe('r1')
  })

  // EP-21.10: an ignored reply still keeps that its press raised the request
  it('keeps a request as asked in this window when its press\'s own list reply is ignored', () => {
    const { sent, page, hears } = started()
    page.ask({ kind: 'plugin.off', plugin: 'gate' }, () => {}, 'plugin:0')
    hears(replyTo(sent.at(-1)!, { held: 'r1' }))
    const older = sent.at(-1)!
    expect(older.action).toBe('security.list')
    hears({ v: 1, kind: 'event', topic: 'core.security', seq: 1 })
    const newer = sent.at(-1)!
    const held = calm({ requests: [{ id: 'r1', kind: 'plugin.off', plugin: 'gate', text: 't', notes: [], type: null, root: null, field: null }] })
    hears(replyTo(newer, held))
    hears(replyTo(older, held))
    expect(page.snapshot()!.screen.request?.asker).toBe('Asked by you, in this window')
  })

  // The window's own bar hears core.window, which main sends this window alone (D-904)
  it('hands core.window to its bar, acked, and a drop of core.window\'s events as a word with no maximized', () => {
    const { sent, page, hears } = started()
    const heard: { maximized?: unknown }[] = []
    page.barLink.on('core.window', event => void heard.push(event))
    hears({ v: 1, kind: 'event', topic: 'core.window', seq: 4, maximized: true })
    expect(sent.slice(2)).toEqual([{ v: 1, kind: 'ack', seq: 4 }])
    hears({ v: 1, kind: 'event', topic: 'events.dropped', topics: ['core.window'] })
    hears({ v: 1, kind: 'event', topic: 'events.dropped', topics: ['plugin.other'] })
    hears({ v: 1, kind: 'event', topic: 'events.dropped', topics: 'core.window' })
    expect(heard).toEqual([{ maximized: true }, {}])
    expect(sent).toHaveLength(3)
  })

  // The list is stale after a lost word, so a drop is read like the word itself
  it.each([['core.status'], ['core.security'], ['core.security', 'core.status']])(
    'reads the list once when a drop names %s', (...topics) => {
      const { sent, hears } = started()
      hears({ v: 1, kind: 'event', topic: 'events.dropped', topics })
      expect(sent.slice(2)).toEqual([expect.objectContaining({ action: 'security.list' })])
    })

  it('hands a drop naming core.window and core.security to the bar and reads the list once', () => {
    const { sent, page, hears } = started()
    const heard: { maximized?: unknown }[] = []
    page.barLink.on('core.window', event => void heard.push(event))
    hears({ v: 1, kind: 'event', topic: 'events.dropped', topics: ['core.window', 'core.security'] })
    expect(heard).toEqual([{}])
    expect(sent.slice(2)).toHaveLength(1)
  })

  it('does nothing for a drop with no topics list or none of the three', () => {
    const { sent, hears } = started()
    hears({ v: 1, kind: 'event', topic: 'events.dropped' })
    hears({ v: 1, kind: 'event', topic: 'events.dropped', topics: 'core.status' })
    hears({ v: 1, kind: 'event', topic: 'events.dropped', topics: [7, null] })
    hears({ v: 1, kind: 'event', topic: 'events.dropped', topics: ['plugin.other'] })
    expect(sent).toHaveLength(2)
  })

  // The page draws again only for a new object, so an event that changed nothing redraws nothing
  it('shows the same object until something changed, the same screen under a new note, and tells its listeners only then', () => {
    const { sent, page, drawn, hears } = started()
    const first = page.snapshot()!
    const read = (list: SecurityList) => {
      hears({ v: 1, kind: 'event', topic: 'core.security', seq: 3 })
      hears(replyTo(sent.at(-1)!, list))
    }
    read(calm())
    expect(page.snapshot()).toBe(first)
    expect(drawn).toEqual([first])
    page.say('a note')
    hears(replyTo(sent.at(-1)!, calm()))
    expect(page.snapshot()).not.toBe(first)
    expect(page.snapshot()!.screen).toBe(first.screen)
    read(calm({ luoshu: 'C:/notes' }))
    expect(page.snapshot()!.screen).not.toBe(first.screen)
    expect(drawn).toHaveLength(3)
  })

  it('shows nothing before the first list and tells a listener that left nothing', () => {
    const made = bridge()
    const page = new TrustedPage(made.bridge)
    let told = 0
    const leave = page.subscribe(() => told++)
    expect(page.snapshot()).toBeNull()
    page.start()
    leave()
    leave()
    made.hears(replyTo(made.sent[1]!, calm()))
    expect(page.snapshot()).not.toBeNull()
    expect(told).toBe(0)
  })

  it('confirms a request with what was typed and reads the list again', () => {
    const { sent, page, hears } = started()
    // The drawing its Confirm stands in, as the page last told main
    page.wordLink.say({ showing: 1, draw: 4, request: 'r1', painted: false }, () => {})
    page.wordLink.say({ showing: 1, draw: 5, request: 'r1', painted: true }, () => {})
    page.confirm('r1', 'gate')
    expect(sent[4]).toMatchObject({ action: 'security.confirm', args: { requestId: 'r1', draw: 5, typed: 'gate' } })
    hears(replyTo(sent[4], null))
    expect(sent[5]).toMatchObject({ action: 'security.list' })
  })

  it('says why a Confirm counted for nothing', () => {
    const { sent, page, hears, drawn } = started()
    for (const [code, note] of [
      ['throttled', 'Too soon after the window showed or this request came first in line, or no click or key press came with it. Read the change, then confirm'],
      ['invalid', 'What you typed doesn’t match'],
      ['stale', 'The settings changed since this was asked. Ask again'],
      ['failed', 'hetu couldn’t record or apply the change, so nothing changed. Try again in a moment'],
      ['not-found', 'That request is gone'],
      ['forbidden', 'Refused: forbidden'],
    ]) {
      page.confirm('r1')
      const confirm = sent.at(-1)!
      hears(refuse(confirm, code))
      hears(replyTo(sent.at(-1)!, calm()))
      expect(drawn.at(-1)).toMatchObject({ note, refused: true })
    }
    // An answer with nothing refused takes it back
    page.cancel('r1')
    hears(replyTo(sent.at(-1)!, null))
    hears(replyTo(sent.at(-1)!, calm()))
    expect(drawn.at(-1)).toMatchObject({ note: null, refused: false })
  })

  it('draws a note of the page’s own, such as a limit that isn’t a number, with the list it reads again', () => {
    const { sent, page, hears, drawn } = started()
    page.confirm('r1')
    hears(refuse(sent.at(-1)!, 'stale'))
    hears(replyTo(sent.at(-1)!, calm()))
    page.say('Type a whole number from 1 up')
    expect(sent.at(-1)).toMatchObject({ action: 'security.list' })
    hears(replyTo(sent.at(-1)!, calm()))
    expect(drawn.at(-1)).toMatchObject({ note: 'Type a whole number from 1 up', refused: false })
  })

  // Main asks for the folder its dialog picked, since closing the dialog restarts the window's input delay and a request
  // the page sent then would count for nothing
  it('picks a folder through main’s dialog, which asks for it as luoshu.pick, and sends no request of its own', () => {
    const { sent, page, hears } = started()
    page.pickFolder()
    expect(sent.at(-1)).toMatchObject({ action: 'app.pickFolder' })
    hears(replyTo(sent.at(-1)!, null))
    expect(sent.at(-1)).toMatchObject({ action: 'app.pickFolder' })
    page.pickFolder()
    hears(replyTo(sent.at(-1)!, { held: 'r1' }))
    expect(sent.map(message => message.action)).not.toContain('security.request')
    expect(sent.at(-1)).toMatchObject({ action: 'security.list' })
  })

  it('starts hetu again once a folder picked in the stopped mode applied at once', () => {
    const { sent, page, hears } = started(calm({ stopped: { control: 'log', why: 'failed', reason: 'log-failing', again: false } }))
    page.pickFolder()
    hears(replyTo(sent.at(-1)!, { applied: true }))
    expect(sent.map(message => message.action)).toContain('app.relaunch')
  })

  // A request answers throttled both inside the input delay and when its sender's places are full
  it('says a refused request came too soon while the delay since the window gained focus runs, else that too many wait', () => {
    let inDelay = true
    const made = bridge()
    const drawn: Shown[] = []
    const page = new TrustedPage(made.bridge, () => inDelay)
    page.subscribe(() => drawn.push(page.snapshot()!))
    page.start()
    made.hears(replyTo(made.sent[1], calm()))
    for (const [delayRuns, note] of [
      [true, 'Too soon after the window showed or gained focus. Wait a moment, then ask again'],
      [false, 'Too many requests are waiting or no click or key press came with this one. Answer or cancel some, then ask again'],
    ] as const) {
      inDelay = delayRuns
      page.ask({ kind: 'skipVerification', on: true })
      made.hears(refuse(made.sent.at(-1)!, 'throttled'))
      made.hears(replyTo(made.sent.at(-1)!, calm()))
      expect(drawn.at(-1)).toMatchObject({ note, refused: true })
    }
  })

  it('draws one tab at a time, Plugins first once a plugin is installed, and keeps the tab picked across answers', () => {
    const { page, hears, sent, drawn } = started(calm({ plugins: [plugin({ id: 'search' })] }))
    expect(drawn.at(-1)?.screen.tab).toBe('plugins')
    expect(drawn.at(-1)?.screen.tabs.map(tab => tab.label)).toEqual(['Get started', 'Plugins', 'Switches', 'Notes folder', 'Limits'])
    const before = sent.length
    page.pickTab('limits')
    expect(drawn.at(-1)?.screen.tab).toBe('limits')
    // Picking a tab asks the core for nothing
    expect(sent.length).toBe(before)
    hears({ v: 1, kind: 'event', topic: 'core.security', seq: 4 })
    hears(replyTo(sent.at(-1)!, calm({ plugins: [plugin({ id: 'search' })] })))
    expect(drawn.at(-1)?.screen.tab).toBe('limits')
  })

  it('marks the Plugins tab with how many plugins wait for the human and how many failed, each by its own word', () => {
    const marks = (list: SecurityList) => screen(list).tabs.map(tab => tab.mark)
    expect(marks(calm())).toEqual([null, null, null, null, null])
    const waiting = calm({
      plugins: [
        plugin({ id: 'new-one', state: 'found', reason: 'new', on: false }),
        plugin({ id: 'broke', state: 'crashed', reason: 'flood' }),
        plugin({ id: 'fine' }),
      ],
    })
    expect(marks(waiting)).toEqual([null, '1 waiting · 1 failed', null, null, null])
    // Nothing waits for an Approve, so nothing says waiting
    const failed = (['crashed', 'failed', 'unresponsive'] as const).map(state => plugin({ id: state, state }))
    expect(marks(calm({ plugins: [...failed, plugin({ id: 'off', state: 'off', on: false }), plugin({ id: 'stopped', state: 'stopped', reason: 'human' })] })).at(1)).toBe('2 failed · 1 no reply')
    expect(marks(calm({ plugins: [plugin({ id: 'a', state: 'failed' }), plugin({ id: 'new-one', state: 'found', reason: 'new', on: false })] })).at(1)).toBe('1 waiting · 1 failed')
  })

  it('marks the Switches tab with the security controls off or not ready, the Plugins tab with the rest', () => {
    const control = (over: Partial<ListedPlugin>) => plugin({ from: 'core', place: 'core', security: true, class: null, ...over })
    const drawn = screen(calm({ plugins: [plugin({ state: 'crashed' }), control({ id: 'recording', state: 'failed' }), control({ id: 'gate' }), control({ id: 'lock', state: 'off', on: false })] }))
    expect(drawn.tabs.map(tab => tab.mark)).toEqual([null, '1 failed', '1 failed · 1 loosened', null, null])
    expect(drawn.loosened).toEqual({ failed: ['recording failed'], loosened: ['lock off'] })
  })

  it('counts on the Switches tab\'s mark all its Advanced summary says is loosened but the unsigned builds trusted', () => {
    const drawn = (switches: Partial<SecurityList['switches']>, plugins: ListedPlugin[] = []) => screen(calm({ plugins, switches: { ...calm().switches, ...switches } }))
    const mark = (switches: Partial<SecurityList['switches']>) => drawn(switches).tabs.find(tab => tab.id === 'switches')!.mark
    expect(mark({})).toBeNull()
    expect(mark({ confirmOff: true })).toBe('1 loosened')
    expect(mark({ skipVerification: true })).toBe('1 loosened')
    expect(mark({ devMode: ['a', 'b'] })).toBe('1 loosened')
    const unsigned = drawn({ allowUnsigned: ['a'.repeat(64)] })
    expect(unsigned.tabs.map(tab => tab.mark)).toEqual([null, null, null, null, null])
    expect(unsigned.loosened).toEqual({ failed: [], loosened: ['1 unsigned build trusted'] })
    const all = drawn({ confirmOff: true, skipVerification: true, devMode: ['a'], allowUnsigned: ['b'] }, [plugin({ id: 'gate', from: 'core', place: 'core', security: true, class: null, state: 'crashed' })])
    expect(all.loosened).toEqual({ failed: ['gate crashed'], loosened: ['Confirms off in this window', 'verification skipped', 'dev mode for a', '1 unsigned build trusted'] })
    expect(all.tabs.map(tab => tab.mark)).toEqual([null, null, '1 failed · 3 loosened', null, null])
    // One switched off says off, whatever its last state
    expect(drawn({}, [plugin({ id: 'gate', security: true, on: false, state: 'failed' })]).tabs.map(tab => tab.mark)).toEqual([null, null, '1 loosened', null, null])
    // A control still starting guards nothing yet
    expect(drawn({}, [plugin({ id: 'gate', security: true, state: 'starting' })]).tabs.map(tab => tab.mark)).toEqual([null, null, '1 loosened', null, null])
  })

  it('keeps every plugin with its security controls to set a limit for', () => {
    expect(screen(calm({ plugins: [plugin({ id: 'a' }), plugin({ id: 'gate', security: true }), plugin({ id: 'z' })] })).limitFor).toEqual(['a', 'gate', 'z'])
  })

  // The window may scroll to a request its own ask raised and never to one a plugin picked the time of
  it('tells a request its own ask raised by the core\'s answer, once its list is read and only while it is first in line', () => {
    const asks = (id: string) => ({ id, kind: 'limit.set' as const, plugin: null, text: id, notes: [], type: null, root: null, field: null })
    const { page, hears, sent, drawn } = started()
    const event = (requests: HeldRequest[]) => {
      hears({ v: 1, kind: 'event', topic: 'core.security', seq: 4 })
      hears(replyTo(sent.at(-1)!, calm({ requests })))
    }
    const change = limitChange('readyMs', '20 s', null)!
    // Drawn by its event before the answer came, then told apart by the answer
    page.ask(change)
    const asked = sent.at(-1)!
    event([asks('r1')])
    expect(drawn.at(-1)!.asked).toBeNull()
    hears(replyTo(asked, { held: 'r1' }))
    hears(replyTo(sent.at(-1)!, calm({ requests: [asks('r1')] })))
    expect(drawn.at(-1)!.asked).toBe('r1')
    // A plugin's, after it
    event([asks('p1')])
    expect(drawn.at(-1)!.screen.request!.id).toBe('p1')
    expect(drawn.at(-1)!.asked).not.toBe('p1')
    // Behind a plugin's, whose end the plugin picks
    page.ask(change)
    hears(replyTo(sent.at(-1)!, { held: 'r2' }))
    hears(replyTo(sent.at(-1)!, calm({ requests: [asks('p1'), asks('r2')] })))
    expect(drawn.at(-1)!.asked).toBeNull()
    event([asks('r2')])
    expect(drawn.at(-1)!.screen.request!.id).toBe('r2')
    expect(drawn.at(-1)!.asked).toBeNull()
    // A folder picked in main's dialog and an install ask too
    page.pickFolder()
    hears(replyTo(sent.at(-1)!, { held: 'r3' }))
    hears(replyTo(sent.at(-1)!, calm({ requests: [asks('r3')] })))
    expect(drawn.at(-1)!.asked).toBe('r3')
  })

  it('says an ask was taken, held or applied, and not one refused', () => {
    const { page, hears, sent } = started()
    let taken = 0
    const ask = () => {
      page.ask(limitChange('readyMs', '20 s', null)!, () => taken++)
      return sent.at(-1)!
    }
    hears(refuse(ask(), 'throttled'))
    expect(taken).toBe(0)
    hears(replyTo(ask(), { held: 'r1' }))
    hears(replyTo(ask(), { applied: true }))
    expect(taken).toBe(2)
  })

  // A list the screen can't be built from leaves no window with an old request armed
  it('is broken for good once building its screen throws, telling who listens', () => {
    const { page, hears, sent } = started()
    let told = 0
    page.broken.subscribe(() => told++)
    expect(page.broken.snapshot()).toBe(false)
    hears({ v: 1, kind: 'event', topic: 'core.security', seq: 4 })
    expect(() => hears(replyTo(sent.at(-1)!, { ...calm(), plugins: null }))).not.toThrow()
    expect([page.broken.snapshot(), told]).toEqual([true, 1])
    hears({ v: 1, kind: 'event', topic: 'core.security', seq: 5 })
    hears(replyTo(sent.at(-1)!, calm()))
    expect([page.broken.snapshot(), told]).toEqual([true, 1])
  })

  it('is broken once reading the list throws, nothing and one with no requests included', () => {
    for (const list of [null, undefined, 7, { ...calm(), requests: undefined }]) {
      const { page, hears, sent } = started()
      hears({ v: 1, kind: 'event', topic: 'core.security', seq: 4 })
      expect(() => hears(replyTo(sent.at(-1)!, list))).not.toThrow()
      expect(page.broken.snapshot(), JSON.stringify(list)).toBe(true)
    }
  })

  it('is broken once going to a step of the guide or away from it throws', () => {
    for (const go of [(page: TrustedPage) => page.guideTo(1), (page: TrustedPage) => page.leaveGuide()]) {
      const list = calm()
      const { page } = started(list)
      Object.defineProperty(list, 'startupDue', { get: () => { throw new Error('planted') } })
      expect(() => go(page)).not.toThrow()
      expect(page.broken.snapshot()).toBe(true)
    }
  })

  it('keeps what it shows when the list is refused', () => {
    const { page, hears, sent } = started()
    const before = page.snapshot()
    hears({ v: 1, kind: 'event', topic: 'core.security', seq: 4 })
    hears({ v: 1, kind: 'reply', id: sent.at(-1)!.id, ok: false, refusal: { code: 'failed' } })
    expect(page.snapshot()).toBe(before)
    expect(page.broken.snapshot()).toBe(false)
  })

  // A request waiting for its Confirm is drawn above whichever tab is picked, so none sits unseen on a tab not shown
  it('draws a request waiting for its Confirm whatever tab is picked', () => {
    const { page, hears, sent, drawn } = started()
    page.pickTab('identities')
    hears({ v: 1, kind: 'event', topic: 'core.security', seq: 4 })
    hears(replyTo(sent.at(-1)!, calm({ identities: [{ root: 'mcp-http-handler', field: 'client#1', items: [], revoked: false }], requests: [{ id: 'r1', kind: 'plugin.off', plugin: 'gate', text: 'Switch gate off', notes: [], type: 'gate', root: null, field: null }] })))
    expect(drawn.at(-1)?.screen.tab).toBe('identities')
    expect(drawn.at(-1)?.screen.request).not.toBeNull()
  })

  it('shows the Identities tab only while a program is connected or a request for one waits, and while the human stays on it with a pair listed', () => {
    const labels = (list: SecurityList, tab: Parameters<typeof screen>[2] = null) => screen(list, null, tab).tabs.map(each => each.label)
    const pair = { root: 'mcp-http-handler', field: 'client#1', items: [], revoked: false }
    expect(labels(calm())).not.toContain('Identities')
    expect(labels(calm({ identities: [pair] }))).toContain('Identities')
    const asked = { id: 'r2', kind: 'identity.ask', plugin: null, text: 'A program asks to connect', notes: [], type: null, root: 'mcp-http-handler', field: 'client#2' } as unknown as SecurityList['requests'][number]
    expect(labels(calm({ requests: [asked] }))).toContain('Identities')
    const revoked = calm({ identities: [{ ...pair, revoked: true }] })
    expect(labels(revoked)).not.toContain('Identities')
    expect(labels(revoked, 'identities')).toContain('Identities')
    expect(screen(calm(), null, 'identities').tab).not.toBe('identities')
  })

  it('asks for a limit as a request, which waits for the Confirm', () => {
    const { sent, page } = started()
    page.ask(limitChange('readyMs', '20 s', 'search')!)
    expect(sent.at(-1)).toMatchObject({ action: 'security.request', args: { change: { kind: 'limit.set', constant: 'readyMs', value: 20000, plugin: 'search' } } })
  })

  // With confirmOff on a choice applied through the request and hetu stayed stopped
  it('starts hetu again once a choice in the stopped mode applied at once', () => {
    const { sent, page, hears } = started(calm({ stopped: { control: 'log', why: 'failed', reason: 'log-failing', again: false } }))
    page.ask({ kind: 'plugin.off', plugin: 'recording' })
    hears(replyTo(sent[2], { applied: true }))
    expect(sent.map(message => message.action)).toContain('app.relaunch')
  })

  it('starts nothing again for a choice that waits for its Confirm', () => {
    const { sent, page, hears } = started(calm({ stopped: { control: 'log', why: 'failed', reason: 'log-failing', again: false } }))
    page.ask({ kind: 'plugin.off', plugin: 'recording' })
    hears(replyTo(sent[2], { held: 'r1' }))
    expect(sent.map(message => message.action)).not.toContain('app.relaunch')
  })

  it('says when too many requests wait, apart from a Confirm sent too soon', () => {
    const { sent, page, hears, drawn } = started()
    page.ask({ kind: 'confirmOff', on: true })
    hears(refuse(sent[2], 'throttled'))
    hears(replyTo(sent.at(-1)!, calm()))
    expect(drawn.at(-1)?.note).toBe('Too many requests are waiting or no click or key press came with this one. Answer or cancel some, then ask again')
  })

  it('starts hetu again once a choice in the stopped mode applied', () => {
    const { sent, page, hears } = started(calm({ stopped: { control: 'log', why: 'failed', reason: 'log-failing', again: false } }))
    page.confirm('r1', 'gate')
    hears(replyTo(sent[2], null))
    expect(sent.map(message => message.action)).toContain('app.relaunch')
  })

  it('asks for a change, stops and restarts a plugin, and quits', () => {
    const { sent, page } = started()
    page.ask({ kind: 'plugin.off', plugin: 'gate' })
    page.stop('search')
    page.restart('search')
    page.cancel('r1')
    page.quit()
    expect(sent.slice(2).map(message => [message.action, message.args])).toEqual([
      ['security.request', { change: { kind: 'plugin.off', plugin: 'gate' } }],
      ['core.stop', { plugin: 'search' }],
      ['core.restart', { plugin: 'search' }],
      ['security.cancel', { requestId: 'r1' }],
      ['app.quit', undefined],
    ])
  })
})
