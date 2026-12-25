// @ts-check
// D-556 and D-557: imports point one way between hetu's own parts, by the arrows below, with no cycle. A part with a
// header is reached from outside only through its header.ts. main.ts and wire.ts join the parts and are the one place
// that imports their implementations. Run by npm run lint:boundaries. core/test/parts.test.ts reads the tables below
// for what an import rule can't hold: each header.ts holding definitions only, every part having files and code
// loaded by a computed import() or require(), which names no file for dependency-cruiser to read

// The parts, each a folder or a file under core/ (or the repo for scripts), the longest match first. Tooling is
// everything that builds, tests or checks hetu and never ships in it
const parts = [
  { part: 'contract', under: 'core/api/' },
  { part: 'lib', under: 'core/lib/' },
  { part: 'tooling', under: 'core/sdk/build/' },
  { part: 'tooling', under: 'core/sdk/testing/' },
  { part: 'sdk', under: 'core/sdk/' },
  { part: 'tooling', under: 'core/build/' },
  { part: 'tooling', under: 'core/test/' },
  { part: 'tooling', under: 'core/vitest.config.ts' },
  { part: 'page-lib', under: 'core/frontend/lib/' },
  { part: 'preload', under: 'core/frontend/preload/' },
  { part: 'ui', under: 'core/frontend/ui/' },
  { part: 'page:editor', under: 'core/frontend/editor/' },
  { part: 'page:trusted', under: 'core/frontend/trusted/' },
  { part: 'page:workers', under: 'core/frontend/workers/' },
  { part: 'join', under: 'core/backend/main.ts' },
  { part: 'join', under: 'core/backend/wire.ts' },
  { part: 'backend-lib', under: 'core/backend/lib/' },
  { part: 'runtime', under: 'core/backend/runtime/' },
  { part: 'plugins-manager', under: 'core/backend/plugins-manager/' },
  { part: 'router', under: 'core/backend/router/' },
  { part: 'boot', under: 'core/backend/boot/' },
  { part: 'modules', under: 'core/backend/modules/' },
  { part: 'gate', under: 'core/backend/policy/gate/' },
  { part: 'grant-risk-classifier', under: 'core/backend/policy/grant-risk-classifier/' },
  { part: 'storage', under: 'core/backend/providers/storage/' },
  { part: 'luoshu', under: 'core/backend/providers/luoshu/' },
  { part: 'history', under: 'core/backend/providers/history/' },
  { part: 'exec', under: 'core/backend/providers/exec/' },
  { part: 'flood-control', under: 'core/backend/flood-control/' },
  { part: 'heartbeat', under: 'core/backend/heartbeat/' },
  { part: 'lock', under: 'core/backend/lock/' },
  { part: 'recording', under: 'core/backend/recording/' },
  { part: 'security-view', under: 'core/backend/security-view/' },
  { part: 'door', under: 'core/backend/door/' },
  { part: 'updater', under: 'core/backend/updater/' },
  { part: 'tooling', under: 'scripts/' },
]

// What each part may import besides itself. The contract imports nothing but zod. lib, the SDK and the pages' lib only
// the contract, the pages the contract and the pages' lib, the editor page the widgets with them and the widgets the
// pages' lib, the backend's lib the contract and lib. The preloads' bridge imports no part of hetu and the editor and
// trusted pages import it, their preloads the code and the pages only its type. The router the contract, the libs and the headers of flood
// control and recording, boot only the contract and the libs. The plugins manager the router, boot, the runtime, the
// core modules, the heartbeat, recording and the security view, each through its header. The runtime the router and
// boot through their headers (the runtime's types sit in its own header, so the plugins manager imports the runtime and
// not the other way). The core modules: the holder reads the modules through their headers and each module the contract
// alone or with lib (the build bounds their Node built-ins). The joins and tooling may import anything. The door, which
// runs in a utility process as a plugin's host half, imports the contract and the SDK. The updater the contract and the
// libs
const arrows = {
  contract: [],
  lib: ['contract'],
  sdk: ['contract'],
  'page-lib': ['contract'],
  preload: [],
  ui: ['page-lib'],
  'page:editor': ['contract', 'page-lib', 'ui', 'preload'],
  'page:trusted': ['contract', 'page-lib', 'preload'],
  'page:workers': ['contract', 'page-lib'],
  'backend-lib': ['contract', 'lib'],
  router: ['contract', 'lib', 'backend-lib', 'flood-control', 'recording'],
  boot: ['contract', 'lib', 'backend-lib'],
  'plugins-manager': ['contract', 'lib', 'backend-lib', 'router', 'boot', 'runtime', 'modules', 'heartbeat', 'recording', 'security-view'],
  runtime: ['contract', 'lib', 'backend-lib', 'router', 'boot'],
  modules: ['contract', 'lib', 'backend-lib', 'luoshu', 'history', 'exec', 'flood-control', 'heartbeat', 'lock', 'security-view'],
  gate: ['contract'],
  'grant-risk-classifier': ['contract'],
  storage: ['contract', 'lib'],
  luoshu: ['contract', 'lib'],
  history: ['contract', 'lib'],
  exec: ['contract', 'lib'],
  'flood-control': ['contract'],
  heartbeat: ['contract'],
  lock: ['contract', 'lib'],
  recording: ['contract', 'lib'],
  'security-view': ['contract'],
  door: ['contract', 'sdk'],
  updater: ['contract', 'lib', 'backend-lib'],
  join: ['*'],
  tooling: ['*'],
}

// The parts reached from outside only through their header.ts. The gate, the classifier and storage are in no part's
// row but the joins', which build them, so nothing else may import them and they need no header
const headers = ['router', 'plugins-manager', 'boot', 'runtime', 'modules', 'luoshu', 'history', 'exec', 'flood-control', 'heartbeat', 'lock', 'recording', 'security-view', 'updater']

// Files outside the arrows, each with its reason. The utility process's own bootstrap runs in its own process and not
// in main: it is bundled apart into utility.js and runs a utility half through the SDK's runner, so it and the check
// it alone uses import the SDK
const exceptions = {
  'core/backend/runtime/utility-child.ts': {
    may: ['sdk'], dynamic: true,
    why: 'the utility process\'s bootstrap, bundled apart into utility.js, imports a utility half\'s verified bytes and runs it with the SDK\'s runner',
  },
  'core/backend/runtime/hosts.ts': { may: ['sdk'], why: 'the check utility-child.ts alone uses on a utility half\'s default export, typed by the SDK\'s runner' },
}

const escape = (/** @type {string} */ text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// A part as one pattern: each of its folders, less any longer folder of another part inside it, and each of its files
const partPath = (/** @type {string} */ part) => {
  const unders = parts.filter(each => each.part === part).map(({ under }) => {
    if (!under.endsWith('/')) return `${escape(under)}$`
    const inside = parts.filter(other => other.part !== part && other.under.startsWith(under) && other.under !== under)
    return inside.length === 0 ? escape(under) : `${escape(under)}(?!${inside.map(other => escape(other.under.slice(under.length))).join('|')})`
  })
  return `^(?:${unders.join('|')})`
}
// A part's header.ts, the one file at the top of its folder and none in a folder below
const headerPath = (/** @type {string} */ part) => {
  const unders = parts.filter(each => each.part === part)
  if (unders.length !== 1 || !unders[0].under.endsWith('/')) throw new Error(`${part} has a header, so it is one folder`)
  return `^${escape(unders[0].under)}header\\.ts$`
}
const fileList = (/** @type {string[]} */ files) => `^(?:${files.map(escape).join('|')})$`

const ownCode = '^(?:core|scripts)/'
const anyPart = [...new Set(parts.map(each => each.part))].map(partPath)
const excepted = Object.keys(exceptions)
const joinsAndTooling = ['join', 'tooling'].map(partPath)

// The arrows hold no cycle, or a part could reach itself through another one file at a time. Checked as the config
// loads, so a cycle fails the run
const cycle = (() => {
  const state = new Map()
  /** @returns {string[] | null} */
  const visit = (/** @type {string} */ part, /** @type {string[]} */ trail) => {
    if (state.get(part) === 'done') return null
    if (state.get(part) === 'open') return [...trail.slice(trail.indexOf(part)), part]
    state.set(part, 'open')
    for (const next of arrows[part] ?? []) {
      const found = next === '*' ? null : visit(next, [...trail, part])
      if (found !== null) return found
    }
    state.set(part, 'done')
    return null
  }
  for (const part of Object.keys(arrows)) {
    const found = visit(part, [])
    if (found !== null) return found
  }
  return null
})()
if (cycle !== null) throw new Error(`the arrows hold a cycle: ${cycle.join(' -> ')}`)

// Anything but an installed package or a Node built-in, which are outside the arrows
const outsidePackagesAndBuiltins = (/** @type {string[]} */ pathNot) => ({ pathNot: [...pathNot, '(?:^|/)node_modules/'], dependencyTypesNot: /** @type {const} */ (['core']) })

// A part's row: anything outside the part and the parts it may import
const arrow = (/** @type {string} */ name, /** @type {object} */ from, /** @type {string[]} */ may, /** @type {string} */ comment) => ({
  name, comment, severity: 'error', from, to: outsidePackagesAndBuiltins(may.map(partPath)),
})

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    ...Object.entries(arrows).filter(([, may]) => !may.includes('*')).map(([part, may]) =>
      arrow(`arrows: ${part}`, { path: partPath(part), pathNot: fileList(excepted) }, [part, ...may], `${part} imports only ${[part, ...may].join(', ')}`)),
    ...Object.entries(exceptions).map(([file, { may, why }]) => {
      const part = /** @type {string} */ (parts.find(({ under }) => file.startsWith(under))?.part)
      return arrow(`arrows: ${file}`, { path: fileList([file]) }, [part, ...arrows[part], ...may], why)
    }),
    {
      name: 'ui: editor and tests alone',
      comment: 'the widgets are imported by the editor page and the tests, by no join and no other tooling',
      severity: 'error',
      from: { path: joinsAndTooling, pathNot: '^core/test/' },
      to: { path: partPath('ui') },
    },
    ...headers.map(part => ({
      name: `header: ${part}`,
      comment: `${part} is reached from outside only through its own header.ts, joins and tooling aside`,
      severity: 'error',
      from: { pathNot: [partPath(part), ...joinsAndTooling] },
      to: { path: partPath(part), pathNot: headerPath(part) },
    })),
    {
      name: 'tooling: not shipped',
      comment: 'nothing shipped imports what builds, tests or checks hetu',
      severity: 'error',
      from: { pathNot: partPath('tooling') },
      to: { path: partPath('tooling') },
    },
    {
      name: 'build: no tests',
      comment: 'what packs hetu imports no test, so a packed build stays good when only tests changed',
      severity: 'error',
      from: { path: ['^core/build/', '^core/sdk/build/'] },
      to: { path: '^core/test/' },
    },
    {
      name: 'no part: imported',
      comment: 'shipped code imports no file outside the parts',
      severity: 'error',
      from: { pathNot: partPath('tooling') },
      to: outsidePackagesAndBuiltins(anyPart),
    },
    {
      name: 'no part: importing',
      comment: 'every file of hetu\'s own belongs to a part',
      severity: 'error',
      from: { pathNot: anyPart },
      to: {},
    },
    {
      name: 'no part: alone',
      comment: 'every file of hetu\'s own belongs to a part',
      severity: 'error',
      from: { orphan: true, pathNot: anyPart },
      to: {},
    },
    {
      name: 'unresolved',
      comment: 'an import that names no file is read as no part',
      severity: 'error',
      from: {},
      to: { couldNotResolve: true },
    },
    {
      name: 'widgets: ariakit in ui alone',
      comment: 'the widget library is imported by core/frontend/ui/ alone and so by no page',
      severity: 'error',
      from: { pathNot: partPath('ui') },
      to: { path: '(?:^|node_modules/)@ariakit/' },
    },
    {
      name: 'contract: zod alone',
      comment: 'core/api imports only zod and its own files, so a Node import or a page fails',
      severity: 'error',
      from: { path: partPath('contract') },
      to: { pathNot: ['^core/api/[a-z-]+\\.ts$', '(?:^|/)node_modules/zod/index\\.js$'] },
    },
    {
      name: 'sdk: contract alone',
      comment: 'what a plugin bundles from the SDK imports only core/api and the SDK\'s own files',
      severity: 'error',
      from: { path: partPath('sdk') },
      to: { pathNot: ['^core/api/[a-z-]+\\.ts$', '^core/sdk/[a-z-]+\\.ts$'] },
    },
    {
      name: 'bundled: own files by relative path',
      comment: 'a plugin bundles the SDK and core/api outside this repo, where hetu-core/... and @hetu/sdk/... name nothing, so they name their own files by a relative path and zod by its name',
      severity: 'error',
      from: { path: [partPath('contract'), partPath('sdk')] },
      to: { dependencyTypesNot: ['local'], pathNot: '(?:^|/)node_modules/zod/' },
    },
    {
      name: 'no cycle',
      comment: 'no file of hetu\'s own reaches itself, imports of types counted',
      severity: 'error',
      from: { path: ownCode },
      to: { circular: true },
    },
  ],
  required: Object.entries(exceptions).flatMap(([file, { may }]) => may.map(part => ({
    name: `exception still needed: ${file}`,
    comment: `${file} is listed as importing ${part} and still does`,
    severity: 'error',
    module: { path: fileList([file]) },
    to: { path: partPath(part) },
  }))),
  options: {
    doNotFollow: { path: ['node_modules', '^core/dist/'] },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: {
      extensions: ['.ts', '.tsx', '.js', '.jsx', '.json'],
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default'],
    },
    reporterOptions: { text: { highlightFocused: false } },
  },
}

// Read by core/test/parts.test.ts. Not enumerable, so dependency-cruiser's check of its config does not see it
Object.defineProperty(module.exports, 'tables', { value: { parts, arrows, headers, exceptions }, enumerable: false })
