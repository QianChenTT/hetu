import { describe, expect, it } from 'vitest'
import { capabilityTypes } from '../api/capabilities.ts'
import { RESERVED_KEYS } from '../api/keys.ts'
import {
  API_VERSION, apiChanges, apiMadeFor, folderManifest, installManifest, MAX_LIST, MAX_MANIFEST_BYTES, supportsApi,
  typesRemovedAfter, viewSizeOf,
} from '../api/manifest.ts'

const raw = (text: string) => JSON.parse(text)
const many = (n: number, make: (i: number) => string) => Array.from({ length: n }, (_, i) => make(i))

// A full manifest example
const search = {
  id: 'search',
  name: 'Search',
  version: '1.2.0',
  api: '^2',
  entries: { worker: 'dist/worker.js', frames: { panel: 'dist/panel.html' } },
  requires: ['luoshu'],
  provides: { actions: { query: {} }, topics: ['indexed'] },
  capabilities: [
    { type: 'luoshu.read', paths: ['**'] },
    { type: 'events.subscribe', topics: ['luoshu.changed', 'luoshu.outside'] },
    { type: 'ui.view' },
  ],
}
const minimal = { id: 'hello', name: 'Hello', version: '0.1.0', api: '^2', entries: { worker: 'worker.js' } }
const leases = {
  id: 'leases',
  name: 'Leases',
  version: '1.0.0',
  api: '^2',
  entries: { host: 'host.js' },
  provides: { actions: { acquire: {}, renew: {}, release: {}, list: {} } },
  capabilities: [{ type: 'guard.hook' }],
  guards: ['luoshu.write'],
  node: ['fs', 'fs/promises', 'node_modules_free'],
}
const sized = (size: unknown) => ({ ...minimal, views: { tree: { title: 'Tree', kind: 'view', size } } })
const both = [['folder', folderManifest], ['install', installManifest]] as const

describe('a manifest', () => {
  it.each(both)('parses the full example from the %s', (_from, schema) => {
    expect(schema.parse(search)).toEqual(search)
  })

  it.each(both)('takes the least a plugin needs from the %s', (_from, schema) => {
    expect(schema.parse(minimal)).toEqual(minimal)
  })

  it('takes a core plugin with a host half, guards and Node built-ins', () => {
    expect(installManifest.parse(leases)).toEqual(leases)
  })

  it('leaves reserved ids to the plugins manager', () => {
    expect(folderManifest.safeParse({ ...minimal, id: 'luoshu' }).success).toBe(true)
    expect(installManifest.safeParse({ ...minimal, id: 'gate' }).success).toBe(true)
  })

  it('parses an api range outside this core, which the plugins manager refuses with api', () => {
    expect(API_VERSION).toBe(6)
    expect(supportsApi('^6')).toBe(true)
    expect(supportsApi('^5')).toBe(true)
    expect(supportsApi('^4')).toBe(true)
    expect(supportsApi('^3')).toBe(true)
    expect(supportsApi('^1')).toBe(false)
    expect(supportsApi('^7')).toBe(false)
    expect(supportsApi('^0')).toBe(false)
    // A prefix of this version is another version
    expect(supportsApi('^10')).toBe(false)
    expect(supportsApi('^12')).toBe(false)
    expect(folderManifest.safeParse({ ...minimal, api: '^1' }).success).toBe(true)
    expect(folderManifest.safeParse({ ...minimal, api: '^999999' }).success).toBe(true)
  })

  // D-930, threat rows 106 and 109: the one key hetu opens a plugin's view with takes no key of hetu's, the editor's or
  // typing, and is asked for with the grants it needs
  describe('a view\'s shortcut', () => {
    const quick = (opens: unknown, over: object = {}, view: object = {}) => ({
      ...minimal, api: '^6', capabilities: [{ type: 'ui.view' }, { type: 'ui.command' }],
      views: { list: { title: 'Quick open', kind: 'view', opens, ...view } }, ...over,
    })
    const opens = { key: 'Mod-p', focus: 'query' }
    const taken = (manifest: unknown) => both.map(([, schema]) => schema.safeParse(manifest).success)

    it.each(['Mod-p', 'Mod-2', 'Mod-F1', 'Mod-F12'])('takes %s and the input it focuses', key => {
      expect(taken(quick({ key, focus: 'query' }))).toEqual([true, true])
    })

    it.each([
      'p', 'F1', 'Mod', 'Mod-P', 'Mod-pp', 'Mod-F0', 'Mod-F13', 'Mod-Enter', 'Mod-.', 'Alt-p', 'Mod-Alt-p', 'Mod-Shift-p', 'Shift-p', 'Ctrl-p', 'Cmd-p', 'Meta-p',
      ...RESERVED_KEYS,
    ])('refuses %s', key => {
      expect(taken(quick({ key, focus: 'query' }))).toEqual([false, false])
    })

    it('keeps Mod-1 for hetu', () => {
      expect(RESERVED_KEYS).toContain('Mod-1')
    })

    it('keeps the tabs\' own keys for hetu', () => {
      expect(taken(quick({ key: 'Mod-w', focus: 'query' }))).toEqual([false, false])
      for (const key of ['Mod-w', 'Mod-Shift-t', 'Ctrl-Tab', 'Ctrl-Shift-Tab']) expect(RESERVED_KEYS).toContain(key)
    })

    it('refuses one with no input named, a name no node has or a field more', () => {
      for (const bad of [{ key: 'Mod-p' }, { ...opens, focus: '' }, { ...opens, focus: 'a b' }, { ...opens, more: 1 }]) expect(taken(quick(bad))).toEqual([false, false])
    })

    it('refuses a second one, one on a status row item and one on a frame', () => {
      const second = { title: 'Other', kind: 'view', opens: { key: 'Mod-j', focus: 'query' } }
      expect(taken(quick(opens, { views: { list: { title: 'List', kind: 'view', opens }, other: second } }))).toEqual([false, false])
      expect(taken(quick(opens, {}, { kind: 'item' }))).toEqual([false, false])
      expect(taken(quick(opens, { entries: { worker: 'worker.js', frames: { panel: 'p.html' } } }, { frame: 'panel' }))).toEqual([false, false])
    })

    it.each(['ui.view', 'ui.command'])('refuses one with no %s asked for', type => {
      expect(taken(quick(opens, { capabilities: [{ type: 'ui.view' }, { type: 'ui.command' }].filter(asked => asked.type !== type) }))).toEqual([false, false])
    })
  })

  describe('an older major', () => {
    // Version 2 changed the ui verbs, version 3 only added ui.edit, version 4 reshaped history and dropped log.read
    const changes = {
      2: { added: ['ui.view'], removed: ['ui.panel'], reshaped: [], actionsChanged: true },
      3: { added: ['ui.edit'], removed: [], reshaped: [], actionsChanged: false },
      4: { added: [], removed: ['log.read'], reshaped: ['history'], actionsChanged: false },
    }

    it('loads when every major since only added, naming only types it had', () => {
      expect(supportsApi('^2', ['luoshu.read', 'storage'], 3, changes)).toBe(true)
      expect(supportsApi('^3', ['luoshu.read', 'ui.edit'], 3, changes)).toBe(true)
    })

    it('is refused naming a type a later major added, which needs that major', () => {
      expect(supportsApi('^2', ['luoshu.read', 'ui.edit'], 3, changes)).toBe(false)
    })

    it('is refused naming a type a later major removed or reshaped, and loads without it', () => {
      expect(supportsApi('^3', ['history'], 4, changes)).toBe(false)
      expect(supportsApi('^3', ['log.read'], 4, changes)).toBe(false)
      expect(supportsApi('^2', ['history'], 4, changes)).toBe(false)
      expect(supportsApi('^3', ['luoshu.read'], 4, changes)).toBe(true)
      expect(supportsApi('^2', ['luoshu.read'], 4, changes)).toBe(true)
    })

    it('is refused once a later major changed an action, a verb or an event, whatever it names', () => {
      expect(supportsApi('^1', [], 3, changes)).toBe(false)
      expect(supportsApi('^1', [], 2, changes)).toBe(false)
    })

    it('is refused past a major with no record, newer than the core, or 0', () => {
      expect(supportsApi('^2', [], 3, { 2: changes[2] })).toBe(false)
      expect(supportsApi('^4', [], 3, changes)).toBe(false)
      expect(supportsApi('^0', [], 3, changes)).toBe(false)
    })

    it('ends at version 1 in the record core/api keeps, since version 2 changed the ui verbs', () => {
      expect(apiChanges[2].actionsChanged).toBe(true)
      expect(supportsApi('^1')).toBe(false)
      expect(supportsApi(`^${API_VERSION}`, ['luoshu.read'])).toBe(true)
    })

    // Version 3 added ui.edit, ui.read, luoshu.remove and luoshu.move. editor.edit and editor.open only ask for more,
    // which an older plugin meets as a refusal
    it('keeps version 2 under version 3, which only added, unless the manifest names a type version 3 added', () => {
      expect(apiChanges[3]).toEqual({ added: ['ui.edit', 'ui.read'], removed: [], reshaped: [], actionsChanged: false })
      expect(supportsApi('^2', ['luoshu.read', 'luoshu.write', 'ui.view'])).toBe(true)
      expect(supportsApi('^2', ['luoshu.read', 'ui.edit'])).toBe(false)
      expect(supportsApi('^2', ['ui.read'])).toBe(false)
      expect(supportsApi('^3', ['ui.edit', 'ui.read'])).toBe(true)
    })

    // The lock actions came with lock.set. leases.* had no provider, so an older plugin calling one met a refusal before.
    // A note write, remove or move may answer locked, which an older plugin meets as a refusal and never a wider reach
    it('keeps version 3 under version 4, which added lock.set and the locked refusal, unless the manifest names lock.set', () => {
      expect(apiChanges[4]).toEqual({ added: ['lock.set'], removed: [], reshaped: [], actionsChanged: false, refusals: ['locked'] })
      expect(supportsApi('^3', ['luoshu.write', 'ui.edit'])).toBe(true)
      expect(supportsApi('^3', ['lock.set'])).toBe(false)
      expect(supportsApi('^4', ['lock.set'])).toBe(true)
    })

    // door.handle came with the role's action and ui.keystream took the place of ui.keys. editor.keys served only
    // ui.keys holders, so nothing a plugin naming neither called changed
    it('keeps version 4 under version 5 unless the manifest names door.handle, ui.keystream or ui.keys', () => {
      expect(apiChanges[5]).toEqual({ added: ['door.handle', 'ui.keystream'], removed: ['ui.keys'], reshaped: [], actionsChanged: false })
      expect(supportsApi('^4', ['luoshu.read', 'lock.set'])).toBe(true)
      expect(supportsApi('^4', ['door.handle'])).toBe(false)
      expect(supportsApi('^4', ['ui.keystream'])).toBe(false)
      expect(supportsApi('^4', ['ui.view', 'ui.keys'])).toBe(false)
      expect(supportsApi('^5', ['door.handle', 'ui.keystream'])).toBe(true)
    })

    // ui.layout went with layout.draw and the layout topics, which reached only ui.layout holders, so a plugin naming
    // no ui.layout loses nothing
    it('keeps version 5 under version 6 unless the manifest names ui.layout', () => {
      expect(apiChanges[6]).toEqual({ added: [], removed: ['ui.layout'], reshaped: [], actionsChanged: false })
      expect(supportsApi('^5', ['ui.view', 'ui.keystream', 'door.handle'])).toBe(true)
      expect(supportsApi('^5', ['ui.view', 'ui.layout'])).toBe(false)
      expect(supportsApi('^4', ['ui.layout'])).toBe(false)
    })
  })

  const refused: [string, object][] = [
    ['a dotted id', { ...minimal, id: 'my.plugin' }],
    ['a Windows device name', { ...minimal, id: 'aux' }],
    ['an uppercase id', { ...minimal, id: 'Hello' }],
    ['an id over 64 characters', { ...minimal, id: 'a'.repeat(65) }],
    ['an empty name', { ...minimal, name: '' }],
    ['a name with a control character', { ...minimal, name: 'Hello\nApproved by hetu' }],
    // Shown on the approval screen, where the override would reverse every letter after it
    ['a name with a right to left override', { ...minimal, name: 'Hello\u202edetavirp' }],
    ['a name with a bidi isolate', { ...minimal, name: 'Hello\u2068x\u2069' }],
    ['a version with two parts', { ...minimal, version: '1.2' }],
    ['a version with a leading zero', { ...minimal, version: '01.2.0' }],
    ['a prerelease version', { ...minimal, version: '1.2.0-beta' }],
    ['a version with a v', { ...minimal, version: 'v1.2.0' }],
    ['an api with no caret', { ...minimal, api: '1' }],
    ['an api range', { ...minimal, api: '>=1 <3' }],
    ['an api with a minor version', { ...minimal, api: '^1.0' }],
    ['an api with a leading zero', { ...minimal, api: '^01' }],
    ['an api major over six digits', { ...minimal, api: '^1000000' }],
    ['no entry', { ...minimal, entries: {} }],
    ['no entries field', { id: 'hello', name: 'Hello', version: '0.1.0', api: '^2' }],
    ['an empty frames map, which gives nothing to run', { ...minimal, entries: { frames: {} } }],
    ['an entry leaving the folder', { ...minimal, entries: { worker: '../worker.js' } }],
    ['a frame path leaving the folder', { ...minimal, entries: { frames: { panel: '../panel.html' } } }],
    ['an absolute frame path', { ...minimal, entries: { frames: { panel: '/panel.html' } } }],
    ['an absolute entry', { ...minimal, entries: { worker: '/worker.js' } }],
    ['an entry on a drive', { ...minimal, entries: { worker: 'C:/worker.js' } }],
    ['an entry with a backslash', { ...minimal, entries: { worker: 'dist\\worker.js' } }],
    ['an entry with an empty segment', { ...minimal, entries: { worker: 'dist//worker.js' } }],
    ['an unknown entry', { ...minimal, entries: { worker: 'w.js', service: 's.js' } }],
    ['a frame named after another half', { ...minimal, entries: { frames: { worker: 'w.html' } } }],
    ['a frame named host', { ...minimal, entries: { frames: { host: 'h.html' } } }],
    ['a frame named page', { ...minimal, entries: { frames: { page: 'p.html' } } }],
    ['a frame name that is not a name', { ...minimal, entries: { frames: { 'my panel': 'p.html' } } }],
    ['a dotted requirement', { ...minimal, requires: ['my.plugin'] }],
    ['a requirement with a version range', { ...minimal, requires: { luoshu: '^1' } }],
    ['an action name that is not a name', { ...minimal, provides: { actions: { 'search.query': {} } } }],
    ['an action open to a dotted caller', { ...minimal, provides: { actions: { handle: { from: ['my.http'] } } } }],
    ['an action with an unknown field', { ...minimal, provides: { actions: { handle: { to: ['x'] } } } }],
    ['a topic given with its namespace', { ...minimal, provides: { topics: ['search.indexed'] } }],
    ['an unknown provides field', { ...minimal, provides: { verbs: ['x'] } }],
    ['an unknown capability type', { ...minimal, capabilities: [{ type: 'watchdog.control' }] }],
    ['a scope outside the grammar', { ...minimal, capabilities: [{ type: 'luoshu.read', paths: ['notes/../**'] }] }],
    // Never the class, the signer, the tier or a second id
    ['a class', { ...minimal, class: 0 }],
    ['a signer', { ...minimal, signer: 'github.com/someone' }],
    ['a tier', { ...minimal, tier: 'host' }],
    ['a $schema', { ...minimal, $schema: 'https://example.com/schema.json' }],
    ['uses with version ranges, out of v1', { ...minimal, uses: { git: '^1' } }],
    ['a view with no title', { ...minimal, views: { tree: { kind: 'view' } } }],
    ['a view of an unknown kind', { ...minimal, views: { tree: { title: 'Tree', kind: 'panel' } } }],
    ['a view title with a right to left override', { ...minimal, views: { tree: { title: `Tree${String.fromCodePoint(0x202e)}`, kind: 'view' } } }],
    ['a view title past 64 characters', { ...minimal, views: { tree: { title: 'x'.repeat(65), kind: 'view' } } }],
    ['a view name that is not a name', { ...minimal, views: { 'my tree': { title: 'Tree', kind: 'view' } } }],
    ['a view with an unknown field', { ...minimal, views: { tree: { title: 'Tree', kind: 'view', html: '<b>' } } }],
    ['a view whose frame is no frame entry', { ...minimal, views: { tree: { title: 'Tree', kind: 'view', frame: 'panel' } } }],
    ['a view icon that is a script', { ...minimal, views: { tree: { title: 'Tree', kind: 'view', icon: 'dist/icon.js' } } }],
    ['a view icon leaving the folder', { ...minimal, views: { tree: { title: 'Tree', kind: 'view', icon: '../icon.svg' } } }],
    ['a view minimum past its maximum', { ...minimal, views: { tree: { title: 'Tree', kind: 'view', size: { min: 400, max: 200 } } } }],
    ['a view size past 4096', { ...minimal, views: { tree: { title: 'Tree', kind: 'view', size: { preferred: 5000 } } } }],
    ['a view width past 4096', sized({ width: { max: 4097 } })],
    ['a view height past 4096', sized({ height: { max: 4097 } })],
    ['a view width under 0', sized({ width: { min: -1 } })],
    ['a view height that is not whole', sized({ height: { min: 1.5 } })],
    ['a view width with its minimum past its preferred', sized({ width: { min: 300, preferred: 200 } })],
    ['a view height with its preferred past its maximum', sized({ height: { preferred: 300, max: 200 } })],
    ['a view height with its minimum past its maximum', sized({ width: { min: 1 }, height: { min: 300, max: 200 } })],
    ['a view size of one range and a width', sized({ min: 100, width: { min: 100 } })],
    ['a view size of one range and a height', sized({ min: 100, height: { min: 100 } })],
    ['a view size on a third axis', sized({ depth: { min: 100 } })],
    ['a view width with an unknown field', sized({ width: { least: 100 } })],
    ['a view width that is a number', sized({ width: 100 })],
    ['a view on an unknown side', { ...minimal, views: { tree: { title: 'Tree', kind: 'view', side: 'top' } } }],
    ['a view on two sides', { ...minimal, views: { tree: { title: 'Tree', kind: 'view', side: ['left', 'right'] } } }],
    ['a view whose small is false', { ...minimal, views: { tree: { title: 'Tree', kind: 'view', small: false } } }],
    ['a view whose small is a word', { ...minimal, views: { tree: { title: 'Tree', kind: 'view', small: 'yes' } } }],
    ['a side on a status row item', { ...minimal, views: { words: { title: 'Words', kind: 'item', side: 'left' } } }],
    ['small on a status row item', { ...minimal, views: { words: { title: 'Words', kind: 'item', small: true } } }],
    ['a view size that is not whole', { ...minimal, views: { tree: { title: 'Tree', kind: 'view', size: { min: 1.5 } } } }],
    ['a priority past 100', { ...minimal, views: { tree: { title: 'Tree', kind: 'view', priority: 101 } } }],
    ['17 views', { ...minimal, views: Object.fromEntries(many(17, i => `v${i}`).map(name => [name, { title: name, kind: 'item' }])) }],
    ['a theme token outside the list', { ...minimal, theme: { tokens: { 'color-link': '#000000' } } }],
    ['a theme color with a url', { ...minimal, theme: { tokens: { 'color-bg': 'url(x)' } } }],
    ['a theme color past its grammar', { ...minimal, theme: { tokens: { 'color-bg': '#00000000' } } }],
    ['a theme font with a quote', { ...minimal, theme: { tokens: { 'font-ui': 'Inter", x' } } }],
    ['a theme with an unknown field', { ...minimal, theme: { tokens: {}, css: 'a{}' } }],
    ['a theme font size past 24px', { ...minimal, theme: { tokens: { 'font-size': '25px' } } }],
  ]

  it.each(refused)('refuses %s from the folder and from the install', (_name, value) => {
    expect(folderManifest.safeParse(value).success).toBe(false)
    expect(installManifest.safeParse(value).success).toBe(false)
  })

  it('refuses a manifest that is not an object', () => {
    for (const value of [null, [], 'search', 5]) {
      expect(folderManifest.safeParse(value).success).toBe(false)
    }
  })
})

describe("a view's size, side and small form", () => {
  const range = { min: 160, preferred: 260, max: 400 }

  it.each(both)('are taken from the %s as declared, each on its own', (_from, schema) => {
    for (const size of [{ width: range, height: { min: 120, preferred: 200 } }, { width: range }, { height: range }, { width: {} }, {}, range, { width: { max: 4096 } }]) {
      expect(schema.parse(sized(size))).toEqual(sized(size))
    }
    for (const said of [{ side: 'left' }, { side: 'right' }, { side: 'under' }, { small: true }, { side: 'under', small: true, size: { height: range } }]) {
      const manifest = { ...minimal, views: { tree: { title: 'Tree', kind: 'view', ...said } } }
      expect(schema.parse(manifest)).toEqual(manifest)
    }
  })

  it('reads one range as the width and never as a height', () => {
    expect(viewSizeOf(range)).toEqual({ width: range })
    expect(viewSizeOf({ min: 0 })).toEqual({ width: { min: 0 } })
    expect(viewSizeOf({ width: range, height: { min: 120 } })).toEqual({ width: range, height: { min: 120 } })
    expect(viewSizeOf({ height: range })).toEqual({ height: range })
    expect(viewSizeOf({})).toEqual({})
    expect(viewSizeOf(undefined)).toEqual({})
  })

  // The author reads these from the SDK's manifest check
  it('says what is wrong with a size', () => {
    const said = (size: unknown) => folderManifest.safeParse(sized(size)).error?.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`)
    expect(said({ min: 2, max: 1 })).toEqual(['views.tree.size: min, preferred and max out of order'])
    expect(said({ height: { min: 2, max: 1 } })).toEqual(['views.tree.size.height: min, preferred and max out of order'])
    expect(said({ min: 1, width: { min: 1 } })).toEqual(['views.tree.size: one range beside a width or a height'])
    // Past the bound the words are zod's, so the field named is what counts
    const named = (size: unknown) => folderManifest.safeParse(sized(size)).error?.issues.map(issue => issue.path.join('.'))
    expect(named({ preferred: 5000 })).toEqual(['views.tree.size.preferred'])
    expect(named({ width: { max: 5000 } })).toEqual(['views.tree.size.width.max'])
  })
})

// A view in the words of an older range, one range for its size and no side or small
describe('a view declared on an older api range', () => {
  const older: [string, string][] = [['^3', 'ui.view'], ['^5', 'door.handle'], ['^6', 'history']]

  it.each(older)('is taken on %s as written', (api, type) => {
    const manifest = { ...minimal, api, views: { tree: { title: 'Tree', kind: 'view', size: { min: 160, preferred: 240 } } } }
    expect(folderManifest.parse(manifest)).toEqual(manifest)
    expect(supportsApi(api, [type])).toBe(true)
  })
})

// A manifest written before a major that removed a type may still name it. The schema has no place for the type, so
// the read sets such items aside and refuses the manifest api rather than invalid
describe('the types removed since a range', () => {
  it('names each type a major after the range removed, oldest first', () => {
    expect(typesRemovedAfter('^5')).toEqual(['ui.layout'])
    expect(typesRemovedAfter('^4')).toEqual(['ui.keys', 'ui.layout'])
    expect(typesRemovedAfter('^1')).toEqual(['ui.panel', 'ui.statusBar', 'ui.keys', 'ui.layout'])
  })

  it('names none for this major, a newer one, 0 or a range that does not parse', () => {
    expect(typesRemovedAfter(`^${API_VERSION}`)).toEqual([])
    expect(typesRemovedAfter(`^${API_VERSION + 1}`)).toEqual([])
    expect(typesRemovedAfter('^0')).toEqual([])
    expect(typesRemovedAfter('5')).toEqual([])
    expect(typesRemovedAfter('^5.0')).toEqual([])
  })

  it('reads the record it is given', () => {
    const changes = { 2: { added: [], removed: ['a'], reshaped: [], actionsChanged: false }, 3: { added: [], removed: ['b'], reshaped: [], actionsChanged: false } }
    expect(typesRemovedAfter('^1', 3, changes)).toEqual(['a', 'b'])
    expect(typesRemovedAfter('^2', 3, changes)).toEqual(['b'])
  })
})

// An api refusal says which side of this hetu the manifest's major is on
describe('the hetu a range was made for', () => {
  it('is older below this major, 0 included, and newer above it', () => {
    expect(apiMadeFor(`^${API_VERSION - 1}`)).toBe('older')
    expect(apiMadeFor('^1')).toBe('older')
    expect(apiMadeFor('^0')).toBe('older')
    expect(apiMadeFor(`^${API_VERSION + 1}`)).toBe('newer')
    expect(apiMadeFor('^5', 4)).toBe('newer')
  })

  it('is neither for this major or a range that does not parse', () => {
    expect(apiMadeFor(`^${API_VERSION}`)).toBe(null)
    expect(apiMadeFor('5')).toBe(null)
    expect(apiMadeFor('^5.0')).toBe(null)
  })
})

describe('views and a theme', () => {
  const drawn = {
    ...minimal,
    entries: { worker: 'dist/worker.js', frames: { board: 'dist/board.html' } },
    capabilities: [{ type: 'ui.view' }],
    views: {
      tree: { title: 'Notes', kind: 'view', icon: 'dist/tree.svg', size: { min: 160, preferred: 240, max: 480 }, priority: 40 },
      board: { title: 'Board', kind: 'view', frame: 'board' },
      words: { title: 'Words', kind: 'item', icon: 'dist/words.png', size: { min: 60 } },
    },
    theme: { tokens: { 'color-bg': '#fafafa', 'color-editor-fg': '#222', 'font-ui': 'Inter, system-ui', 'font-size': '14px', radius: '4px', space: '8px' } },
  }

  it.each(both)('takes views and a theme from the %s', (_from, schema) => {
    expect(schema.parse(drawn)).toEqual(drawn)
  })

  it.each(both)('comes out of the %s with a views map of no prototype', (_from, schema) => {
    const parsed = schema.parse({ ...minimal, views: raw('{"toString":{"title":"x","kind":"view"}}') })
    expect(Object.getPrototypeOf(parsed.views)).toBe(null)
  })
})

describe('install-only fields and types', () => {
  it.each([
    ['a host entry', { ...minimal, entries: { host: 'host.js' } }],
    ['guards', { ...minimal, capabilities: [{ type: 'guard.hook' }], guards: ['luoshu.write'] }],
    ['Node built-ins', { ...minimal, node: ['fs'] }],
    ['guard.hook', { ...minimal, capabilities: [{ type: 'guard.hook' }] }],
  ])('refuses %s from the plugin folder and takes it from the install', (_name, value) => {
    expect(folderManifest.safeParse(value).success).toBe(false)
    expect(installManifest.safeParse(value).success).toBe(true)
  })

  // No plugin's code runs in the editor page, hidden marks included, which runs as a worker
  it('refuses a page entry from the install and the plugin folder alike', () => {
    const value = { ...minimal, entries: { worker: 'w.js', page: 'page.js' } }
    expect(folderManifest.safeParse(value).success).toBe(false)
    expect(installManifest.safeParse(value).success).toBe(false)
  })

  it('refuses guards without guard.hook', () => {
    expect(installManifest.safeParse({ ...leases, capabilities: [] }).success).toBe(false)
    expect(installManifest.safeParse({ ...leases, capabilities: undefined }).success).toBe(false)
  })

  it('refuses a guard on an action no guard may hook', () => {
    expect(installManifest.safeParse({ ...leases, guards: ['luoshu.read'] }).success).toBe(false)
  })

  // Host halves run with Node in main, so their entries keep to the plugin's own folder like any other
  it.each([
    ['a host entry leaving the folder', { host: '../host.js' }],
    ['an absolute host entry', { host: '/host.js' }],
  ])('refuses %s from the install', (_name, entries) => {
    expect(installManifest.safeParse({ ...minimal, entries }).success).toBe(false)
  })

  it.each(['node:fs', 'FS', 'fs/', '../fs', ''])('refuses the Node built-in %j', name => {
    expect(installManifest.safeParse({ ...leases, node: [name] }).success).toBe(false)
  })
})

describe('size caps', () => {
  it.each([
    ['requires', (n: number) => ({ ...minimal, requires: many(n, i => `p${i}`) })],
    ['frames', (n: number) => ({ ...minimal, entries: { frames: Object.fromEntries(many(n, i => `f${i}`).map(name => [name, `${name}.html`])) } })],
    ['actions', (n: number) => ({ ...minimal, provides: { actions: Object.fromEntries(many(n, i => `a${i}`).map(name => [name, {}])) } })],
    ['callers of one action', (n: number) => ({ ...minimal, provides: { actions: { handle: { from: many(n, i => `p${i}`) } } } })],
    ['topics', (n: number) => ({ ...minimal, provides: { topics: many(n, i => `t${i}`) } })],
  ])(`takes ${MAX_LIST} %s and refuses one more`, (_name, make) => {
    expect(folderManifest.safeParse(make(MAX_LIST)).success).toBe(true)
    expect(folderManifest.safeParse(make(MAX_LIST + 1)).success).toBe(false)
  })

  it('caps the scopes per type across entries', () => {
    const half = () => many(32, i => `notes/${i}/**`)
    expect(folderManifest.safeParse({ ...minimal, capabilities: [{ type: 'luoshu.read', paths: half() }, { type: 'luoshu.read', paths: half() }] }).success).toBe(true)
    expect(folderManifest.safeParse({
      ...minimal, capabilities: [{ type: 'luoshu.read', paths: half() }, { type: 'luoshu.read', paths: [...half(), '**'] }],
    }).success).toBe(false)
  })

  it('refuses a value reached twice, which no JSON file holds', () => {
    const paths = ['notes/**']
    expect(folderManifest.safeParse({ ...minimal, capabilities: [{ type: 'luoshu.read', paths }, { type: 'luoshu.write', paths }] }).success).toBe(false)
  })

  it.each(both)(`refuses a manifest past ${MAX_MANIFEST_BYTES} bytes from the %s whose every list is within its own cap`, (_from, schema) => {
    const long = (prefix: string) => many(64, i => `${prefix}/${String(i).padStart(3, '0')}/${'x'.repeat(480)}`)
    const big = {
      ...minimal,
      capabilities: [
        { type: 'luoshu.read', paths: long('read') },
        { type: 'luoshu.write', paths: long('write') },
        { type: 'history', access: 'read', paths: long('history') },
      ],
    }
    expect(JSON.stringify(big).length).toBeGreaterThan(MAX_MANIFEST_BYTES)
    expect(schema.safeParse(big).success).toBe(false)
    expect(schema.safeParse({ ...big, capabilities: big.capabilities.slice(0, 1) }).success).toBe(true)
  })
})

// The plugins manager looks names up in these maps, so an action or frame the author never declared must find nothing
describe('the parsed maps', () => {
  const declared = { ...minimal, entries: { frames: { panel: 'p.html' } }, provides: { actions: { query: { from: ['mcp-http-handler'] } } } }

  it.each(both)('come out of the %s with no prototype', (_from, schema) => {
    const parsed = schema.parse(declared)
    for (const map of [parsed.provides!.actions!, parsed.entries.frames!] as Record<string, unknown>[]) {
      expect(Object.getPrototypeOf(map)).toBeNull()
      expect(map.toString).toBeUndefined()
      expect(map.constructor).toBeUndefined()
      expect('hasOwnProperty' in map).toBe(false)
    }
    expect(parsed.provides!.actions!.query).toEqual({ from: ['mcp-http-handler'] })
    expect(parsed.entries.frames!.panel).toBe('p.html')
  })

  it.each(both)('keep an action from the %s named like a member of Object as only that action', (_from, schema) => {
    const parsed = schema.parse({ ...minimal, provides: { actions: { hasOwnProperty: { from: ['mcp-http-handler'] }, toString: {} } } })
    const actions = parsed.provides!.actions! as Record<string, unknown>
    expect(Object.keys(actions)).toEqual(['hasOwnProperty', 'toString'])
    expect(actions.hasOwnProperty).toEqual({ from: ['mcp-http-handler'] })
    expect(actions.valueOf).toBeUndefined()
  })
})

describe('keys that reach Object', () => {
  const minimalText = JSON.stringify(minimal)
  it.each([
    ['__proto__ at the top', minimalText.replace('{"id"', '{"__proto__":{"class":0},"id"')],
    ['__proto__ in the entries', minimalText.replace('{"worker"', '{"__proto__":{"host":"x.js"},"worker"')],
    ['__proto__ as a frame name', minimalText.replace('{"worker":"worker.js"}', '{"frames":{"__proto__":"x.html"}}')],
    ['constructor as a frame name', minimalText.replace('{"worker":"worker.js"}', '{"frames":{"constructor":"x.html"}}')],
    ['prototype as a frame name', minimalText.replace('{"worker":"worker.js"}', '{"frames":{"prototype":"x.html"}}')],
    ['__proto__ as an action', minimalText.replace(/}$/, ',"provides":{"actions":{"__proto__":{}}}}')],
    ['constructor as an action', minimalText.replace(/}$/, ',"provides":{"actions":{"constructor":{}}}}')],
    ['prototype as an action', minimalText.replace(/}$/, ',"provides":{"actions":{"prototype":{}}}}')],
    ['__proto__ inside an action', minimalText.replace(/}$/, ',"provides":{"actions":{"handle":{"__proto__":{"from":["x"]}}}}}')],
    ['__proto__ inside a capability', minimalText.replace(/}$/, ',"capabilities":[{"type":"storage","__proto__":{}}]}')],
    ['constructor inside a capability', minimalText.replace(/}$/, ',"capabilities":[{"type":"ui.view","constructor":1}]}')],
  ])('refuses %s', (_name, text) => {
    expect(folderManifest.safeParse(raw(text)).success).toBe(false)
    expect(installManifest.safeParse(raw(text)).success).toBe(false)
  })
})
