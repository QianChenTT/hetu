import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { builtinModules } from 'node:module'
import path from 'node:path'
import { parse } from 'acorn'
import { simple } from 'acorn-walk'
import { build, type BuildOptions, type Plugin } from 'esbuild'
import * as z from 'zod'

// Electron 45's Chromium
const TARGET = 'chrome156'
const builtins = new Set(builtinModules)

function isBuiltin(specifier: string): boolean {
  return specifier.startsWith('node:') || builtins.has(specifier) || builtins.has(specifier.split('/')[0])
}

// Fails the build for any Node built-in a worker or a view reaches, from its own code or from a dependency's. A worker
// has no Node, so the import would only fail later in hetu
export const refuseNodeImports: Plugin = {
  name: 'hetu-refuse-node-imports',
  setup(builder) {
    builder.onResolve({ filter: /.*/ }, args => (args.kind !== 'entry-point' && isBuiltin(args.path)
      ? { errors: [{ text: `${args.path} is a Node built-in, which a worker or a view can't import` }] }
      : undefined))
  },
}

// What a plugin imports as @hetu/sdk is this SDK and no other copy. esbuild would take the nearest node_modules, so a
// node_modules/@hetu/sdk in the plugin's package, or in a dependency's, would replace it in the shipped worker. This
// takes every name that starts with @hetu not followed by a letter, a digit, _ or -, in any case, before esbuild's own
// resolution, which a tsconfig's paths, a dependency's browser field, a junction and NODE_PATH would otherwise steer.
// That covers a / or \ after it, since esbuild on Windows resolves @hetu\sdk as the scoped package, a case variant,
// since a case-insensitive disk finds @HETU/sdk's folder too, and a trailing dot or space or a bare @hetu, since
// Windows drops trailing dots and spaces from a path part and opens @hetu./sdk as the @hetu folder. @hetu-x/y and
// @hetux/y are other packages and stay outside it. Only the exact @hetu/sdk, once \ is turned to /, and each subpath the
// SDK's package.json exports resolve to the file in this folder. Every other name is refused, @hetu/api among them:
// nothing imports it by name, the SDK reaches the API by relative path
const sdkFolder = path.join(import.meta.dirname, '..')
const sdkExports = (JSON.parse(readFileSync(path.join(sdkFolder, 'package.json'), 'utf8')) as { exports: Record<string, string> }).exports

export const pinSdk: Plugin = {
  name: 'hetu-pin-sdk',
  setup(builder) {
    // esbuild's filter is Go's regexp, which has no lookahead, so the next character is checked here
    builder.onResolve({ filter: /^@hetu/i }, args => {
      if (/^@hetu[\w-]/i.test(args.path)) return undefined
      const name = args.path.replaceAll('\\', '/')
      const exact = /^@hetu\/sdk(\/|$)/.test(name)
      const key = '.' + name.slice('@hetu/sdk'.length)
      return exact && Object.hasOwn(sdkExports, key)
        ? { path: path.join(sdkFolder, sdkExports[key]) }
        : { errors: [{ text: `${args.path} can't be imported, the @hetu scope holds only @hetu/sdk and what it exports` }] }
    })
  },
}

// A path part as Windows opens it, its trailing dots and spaces dropped. A loop, since a regex for it backtracks on a
// long run of spaces
function windowsPart(part: string): string {
  let end = part.length
  while (end > 0 && (part[end - 1] === '.' || part[end - 1] === ' ')) end--
  return part.slice(0, end)
}

// The inputs, as the metafile names them from root, that sit in a node_modules/@hetu folder in any case, once trailing
// dots and spaces are stripped from each path part as Windows does when it opens a path: a package that took hetu's
// scope, from a plugin's package or a dependency's. The SDK reaches hetu's own files by their real paths,
// so none of its inputs does, except when hetu's own folder is itself under such a folder (a copy install, preserved
// symlinks), so an input under the SDK folder itself is never listed. Nothing else is exempt: the SDK's ../api, which in
// a copy install sits at node_modules/@hetu/api outside the SDK folder, is still listed. This catches a path into a planted
// node_modules/@hetu/sdk, which pinSdk doesn't see since it isn't a name. A package outside the scope that carries the
// SDK's code is for the allowlist, not this check
export function inputsInHetuScope(inputs: readonly string[], root: string): string[] {
  return inputs
    .filter(input => /(^|\/)node_modules\/@hetu\//i.test(input.split(/[\\/]/).map(windowsPart).join('/')))
    .filter(input => !path.resolve(root, input).startsWith(sdkFolder + path.sep))
    .map(input => `${input} is a package in hetu's own scope`)
}

// A file as one form, whichever way an input names it: its real path, which resolves 8.3 names, junctions and symlinks
// and drops the trailing dots and spaces of a part, lower-cased on Windows where the disk ignores case
function realForm(file: string): string {
  const real = realpathSync.native(file).replace(/^\\\\\?\\(?=[a-z]:)/i, '')
  return process.platform === 'win32' ? real.toLowerCase() : real
}

// The part of a real path below a folder, or null when it isn't in it
function below(real: string, folder: string): string | null {
  return real.startsWith(folder + path.sep) ? real.slice(folder.length + 1) : null
}

const inNodeModules = (rest: string) => rest.split(path.sep).includes('node_modules')

// The nearest package-lock.json in a folder or above it, as the folder that holds it. A lock inside a node_modules is
// never used: whoever can write there can write a lock that blesses its own files
function lockFolder(from: string): string | null {
  for (let dir = path.resolve(from); ; dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, 'package-lock.json'))) return inNodeModules(dir) ? null : dir
    if (path.dirname(dir) === dir) return null
  }
}

// The part of a lock this reads, by a schema as hetu's other input from outside is. zod runs here in Node, in the build
// tool beside check-manifest, and never in a plugin's bundle. Each entry is parsed on its own, so an entry of another
// shape allows nothing for itself and the rest of the lock still counts
const lockSchema = z.object({ packages: z.record(z.string(), z.unknown()) })
const entrySchema = z.object({
  integrity: z.string().optional(),
  resolved: z.string().optional(),
  link: z.boolean().optional(),
})

// A package name part, or a scope part: not empty, not . or .., nothing that is a separator or a drive mark
const namePart = /^(?!\.{1,2}$)[^\\/:*?"<>|\0]+$/
// An SRI hash as npm writes integrity: one algorithm, base64
const sri = /^sha(256|384|512)-[A-Za-z0-9+/]+={0,2}$/

// The package a path below a lock's folder belongs to, as its key: the deepest node_modules/<name> or
// node_modules/@scope/<name> on it, or null when it has none
function packageKey(parts: readonly string[]): string | null {
  const at = parts.lastIndexOf('node_modules')
  if (at < 0 || at + 1 >= parts.length) return null
  const length = parts[at + 1].startsWith('@') ? 2 : 1
  return parts.length < at + 1 + length ? null : parts.slice(0, at + 1 + length).join('/')
}

// Whether a lock key is node_modules/<package>, nested any depth, each package a name or @scope/name and nothing else
// between the node_modules parts. A key with an empty, . or .. part, or one not starting at node_modules, is no package
function isPackageKey(key: string): boolean {
  const parts = key.split('/')
  let i = 0
  while (i < parts.length) {
    if (parts[i] !== 'node_modules' || i + 1 >= parts.length) return false
    const scoped = parts[i + 1].startsWith('@')
    const names = scoped ? parts.slice(i + 1, i + 3) : parts.slice(i + 1, i + 2)
    if (names.length !== (scoped ? 2 : 1) || !names.every(part => namePart.test(part))) return false
    i += 1 + names.length
  }
  return true
}

// The keys of the packages a lock records as installed from an https URL with a hash: a package key whose entry has an
// integrity that is an SRI hash and a resolved that is an https URL (any host, a registry or a tarball), and isn't a link.
// This proves the lock says npm installed that package from that URL with that hash. A well-formed entry forged in a lock
// its attacker can write passes: the lock is trusted as far as git review of it goes. It does not prove the files in the folder are those bytes: the
// build doesn't recheck them, and an overwritten file inside an allowed package isn't caught here, since npm ci restores
// the folder from the lock. A key not in the set allows nothing, a package nested under a locked one included, which
// needs its own entry. Keys are as realForm writes a path, lower-cased on Windows
function lockedPackageKeys(folder: string): Set<string> {
  let packages: Record<string, unknown>
  try {
    packages = lockSchema.parse(JSON.parse(readFileSync(path.join(folder, 'package-lock.json'), 'utf8'))).packages
  } catch {
    return new Set()
  }
  return new Set(Object.entries(packages)
    .filter(([key, value]) => {
      const entry = entrySchema.safeParse(value)
      return isPackageKey(key) && entry.success && entry.data.link !== true && sri.test(entry.data.integrity ?? '') && /^https:\/\/\S+$/.test(entry.data.resolved ?? '')
    })
    .map(([key]) => (process.platform === 'win32' ? key.toLowerCase() : key)))
}

// hetu's own source an SDK bundle holds, from a metafile of a worker and a view on the SDK: the SDK's own folder and
// core/api, which the SDK reaches by relative path (frozen, limits, measure, rate, ui-limits and version). Nothing else of
// hetu's source is imported, so nothing else is allowed
const hetuSource = [sdkFolder, path.join(sdkFolder, '..', 'api')]
const hetuLock = lockFolder(import.meta.dirname)

// The extra folders of the plugin's own source that its build names, relative to the plugin's folder (a plugin repo's
// shared code beside its plugins), as real paths. The build script is reviewed code, so it names its own extra folders,
// but each must exist, sit outside any node_modules, sit inside the folder of the nearest package-lock.json at or above
// the plugin's folder (inside the plugin's folder when there is none), and not hold the plugin's folder, so a source
// can't reach past the repo the plugin is built in
export function checkSources(root: string, sources: readonly string[]): string[] {
  const pluginRoot = realForm(root)
  const bound = lockFolder(pluginRoot) ?? pluginRoot
  return sources.map(source => {
    let real: string
    try {
      real = realForm(path.resolve(root, source))
    } catch {
      throw new Error(`the source folder ${source} doesn't exist`)
    }
    if (inNodeModules(real)) throw new Error(`the source folder ${source} is inside a node_modules`)
    if (real !== bound && below(real, bound) === null) throw new Error(`the source folder ${source} is outside ${bound}, the folder of the nearest package-lock.json`)
    if (real === pluginRoot || below(pluginRoot, real) !== null) throw new Error(`the source folder ${source} holds the plugin's folder`)
    return real
  })
}

// Every input a plugin's bundles hold must be, by its real path, in one of three places. The plugin's own folder and each
// source folder its build names (checkSources), outside any node_modules in them. hetu's own source (hetuSource), outside
// any node_modules in it. Or a package a package-lock.json records as installed from a registry with a hash
// (lockedPackageKeys), in hetu's own lock or the nearest one at or above the plugin's folder: the deepest
// node_modules/<name> on the input's path below that lock's folder must be a key of it. Anything else is refused by the
// form of its path alone, so a spelling of a name, a relative path, an 8.3 name, a junction or a symlink gets nowhere.
// What the lock proves and doesn't is in lockedPackageKeys
export function refusedInputs(inputs: readonly string[], root: string, sources: readonly string[] = []): string[] {
  const pluginRoot = realForm(root)
  const own = [pluginRoot, ...sources]
  const hetuFolders = hetuSource.filter(existsSync).map(realForm)
  const locks = [...new Set([hetuLock, lockFolder(pluginRoot)].filter((dir): dir is string => dir !== null))]
    .map(dir => ({ base: realForm(dir), keys: lockedPackageKeys(dir) }))
  return [...new Set(inputs)].flatMap(input => {
    const file = path.resolve(root, input.replace(/^hetu-worker:/, ''))
    let real: string
    try {
      real = realForm(file)
    } catch {
      return [`${input} isn't a file that can be found, so it can't be allowed`]
    }
    const inOwn = own.some(folder => below(real, folder) !== null)
    for (const folder of [...own, ...hetuFolders]) {
      const rest = below(real, folder)
      if (rest !== null && !inNodeModules(rest)) return []
    }
    for (const lock of locks) {
      const rest = below(real, lock.base)
      const key = rest === null ? null : packageKey(rest.split(path.sep))
      if (key !== null && lock.keys.has(key)) return []
    }
    return [`${input} (${real}) is ${inOwn
      ? 'in a node_modules inside the plugin\'s folder or a source folder its build names, which no package-lock.json records as installed from a registry with a hash'
      : 'outside the plugin\'s folder, hetu\'s SDK and the packages a package-lock.json records as installed from a registry with a hash'}`]
  })
}

const WORKER = 'hetu-worker:'
const sdkWorker = path.join(import.meta.dirname, '..', 'worker.ts')

// A worker entry is the plugin's own module with runInWorker around it, so the bundle starts itself on the port the
// worker host page hands it and the plugin's code only exports definePlugin. The wrapper's path is the source's,
// relative to the plugin's folder with / between parts, since esbuild writes it into the bundle's comments and metafile
const runsInWorker = (root: string): Plugin => ({
  name: 'hetu-runs-in-worker',
  setup(builder) {
    builder.onResolve({ filter: /^hetu-worker:/ }, args => ({
      path: path.relative(root, path.resolve(root, args.path.slice(WORKER.length))).split(path.sep).join('/'),
      namespace: 'hetu-worker',
    }))
    builder.onLoad({ filter: /.*/, namespace: 'hetu-worker' }, args => ({
      contents: `import plugin from ${JSON.stringify(path.resolve(root, args.path))}\nimport { runInWorker } from ${JSON.stringify(sdkWorker)}\nrunInWorker(plugin)\n`,
      resolveDir: root,
      loader: 'ts',
    }))
  },
})

// One classic script per entry, each output path from its source, both relative to the plugin's folder. A worker
// starts from a data: URL and a view from its own token path, so nothing is split or loaded later. Each output named in
// workers starts itself in its worker
export function bundleOptions(root: string, entries: Record<string, string>, workers: readonly string[] = []): BuildOptions {
  return {
    absWorkingDir: root,
    entryPoints: Object.entries(entries).map(([output, source]) => ({
      in: workers.includes(output) ? `${WORKER}${source}` : source,
      out: output.replace(/\.js$/, ''),
    })),
    outdir: root,
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: TARGET,
    legalComments: 'none',
    charset: 'utf8',
    metafile: true,
    logLevel: 'silent',
    plugins: [pinSdk, runsInWorker(root), refuseNodeImports],
  }
}

export type BuiltOutput = { path: string, text: string, bytes: number, inputs: string[] }

// Builds each entry and checks each bundle with checkBundle. Throws with every problem found, writes nothing then
export async function buildPlugin(
  root: string,
  options: { entries: Record<string, string>, workers?: readonly string[], write?: boolean, sources?: readonly string[] },
): Promise<BuiltOutput[]> {
  const sources = checkSources(root, options.sources ?? [])
  const result = await build({ ...bundleOptions(root, options.entries, options.workers), write: false })
  const outputs = (result.outputFiles ?? []).map(file => {
    const relative = path.relative(root, file.path).split(path.sep).join('/')
    const meta = Object.entries(result.metafile?.outputs ?? {}).find(([name]) => path.resolve(root, name) === file.path)?.[1]
    return { path: relative, text: file.text, bytes: file.contents.byteLength, inputs: Object.keys(meta?.inputs ?? {}) }
  })
  const problems = outputs.flatMap(output => checkBundle(output.text).map(problem => `${output.path}:${problem}`))
  if (problems.length > 0) throw new Error(`the bundle holds code a plugin may not run:\n${problems.join('\n')}`)
  const scoped = [...new Set(outputs.flatMap(output => inputsInHetuScope(output.inputs, root)))]
  if (scoped.length > 0) throw new Error(`the bundle holds a package that is not hetu's own:\n${scoped.join('\n')}`)
  const refused = refusedInputs(outputs.flatMap(output => output.inputs), root, sources)
  if (refused.length > 0) throw new Error(`the bundle holds inputs a plugin build doesn't allow:\n${refused.join('\n')}`)
  if (options.write !== false) {
    for (const output of outputs) {
      const file = path.join(root, output.path)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, output.text)
    }
  }
  return outputs
}

type Node = { type: string, loc?: { start: { line: number, column: number } }, [key: string]: unknown }

// An identifier with that name, or that name read off window, self or globalThis
function named(node: Node, name: string): boolean {
  if (node.type === 'Identifier') return node.name === name
  if (node.type !== 'MemberExpression' || node.computed === true) return false
  const { object, property } = node as unknown as { object: Node, property: Node }
  return property.type === 'Identifier' && property.name === name && object.type === 'Identifier'
    && ['window', 'self', 'globalThis'].includes(object.name as string)
}

// Code a bundle may not hold, one line:column problem each: eval, Function as a constructor or a call, a timer given
// a string. A worker's CSP refuses all of them, so they only fail later in hetu
export function checkBundle(code: string): string[] {
  const problems: string[] = []
  const at = (node: Node) => `${node.loc!.start.line}:${node.loc!.start.column + 1}`
  const tree = parse(code, { ecmaVersion: 'latest', sourceType: 'script', locations: true })
  simple(tree, {
    CallExpression(found) {
      const node = found as unknown as Node
      const callee = node.callee as Node
      const [first] = node.arguments as Node[]
      if (named(callee, 'eval')) problems.push(`${at(node)} eval`)
      else if (named(callee, 'Function')) problems.push(`${at(node)} Function called to make code`)
      else if ((named(callee, 'setTimeout') || named(callee, 'setInterval')) && first?.type === 'Literal' && typeof first.value === 'string') {
        problems.push(`${at(node)} a timer given a string`)
      }
    },
    NewExpression(found) {
      const node = found as unknown as Node
      if (named(node.callee as Node, 'Function')) problems.push(`${at(node)} new Function`)
    },
  })
  return problems
}

// The ways a host half's bundle reaches Node's built-ins or Electron past its imports: process.getBuiltinModule, a
// module's createRequire, process.mainModule's require and process's native bindings. A lint for the plain forms, which
// a computed name gets past, so what a host half reaches is bounded by its review as install code, not by this check
const pastImports = new Set(['getBuiltinModule', 'createRequire', 'mainModule', 'dlopen', '_linkedBinding'])

export function checkHostReach(code: string): string[] {
  const problems: string[] = []
  const tree = parse(code, { ecmaVersion: 'latest', sourceType: 'module', locations: true })
  simple(tree, {
    MemberExpression(found) {
      const node = found as unknown as Node
      const { object, property } = node as unknown as { object: Node, property: Node }
      const name = node.computed === true
        ? (property.type === 'Literal' && typeof property.value === 'string' ? property.value : null)
        : (property.type === 'Identifier' ? property.name as string : null)
      if (name === null) return
      const onProcess = object.type === 'Identifier' && object.name === 'process'
      if (pastImports.has(name) || (name === 'binding' && onProcess)) {
        problems.push(`${node.loc!.start.line}:${node.loc!.start.column + 1} ${name}`)
      }
    },
  })
  return problems
}

// The Node built-ins a host half imports that its manifest's node list doesn't name, from its own code or its
// dependencies'. node names built-ins with or without node:
export async function checkHostImports(entry: string, node: readonly string[]): Promise<string[]> {
  const allowed = new Set(node.map(name => name.replace(/^node:/, '').split('/')[0]))
  const result = await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', write: false, metafile: true, logLevel: 'silent' })
  const problems = new Set<string>()
  for (const input of Object.values(result.metafile.inputs)) {
    for (const item of input.imports) {
      if (item.external !== true || !isBuiltin(item.path)) continue
      if (!allowed.has(item.path.replace(/^node:/, '').split('/')[0])) problems.add(`${item.path} isn't in the manifest's node list`)
    }
  }
  return [...problems].sort()
}

// The require a CommonJS dependency calls once bundled: esbuild's ESM output turns a require of a built-in into a stub
// that throws unless a require is in scope, and a module loaded from a data: URL has none. This one is a default import
// of each built-in the bundle names and a require that answers those names alone, with or without node:, so the bundle
// reaches no built-in its imports don't already name. It holds no createRequire, no getBuiltinModule and no other way
// past an import, so checkHostReach still reads the whole text
export function requireBanner(builtins: readonly string[]): string {
  const names = [...new Set(builtins.map(name => name.replace(/^node:/, '')))].sort()
  const imports = names.map((name, i) => `import __hetu_builtin_${i} from ${JSON.stringify(`node:${name}`)};`)
  const table = names.map((name, i) => `[${JSON.stringify(name)}, __hetu_builtin_${i}]`).join(', ')
  return `${imports.join('\n')}
const __hetu_builtins = new Map([${table}]);
const require = (name) => {
  const key = String(name).replace(/^node:/, "");
  if (!__hetu_builtins.has(key)) throw new Error(String(name) + " is not among the built-ins this host half imports");
  return __hetu_builtins.get(key);
};
`
}

// A host half as one ES module for Node. The runtime imports it from a data: URL, which can't import by a relative path,
// so everything is bundled but Node's built-ins, and each of those must be in the manifest's node list. Anything else
// left to load at run time is refused, an Electron import among them, and so are the plain ways past an import that
// checkHostReach finds. A bundle with a CommonJS dependency that requires a built-in starts with requireBanner. The node
// list bounds a host half's imports, its review bounds the rest
export async function buildHost(root: string, entry: string, node: readonly string[]): Promise<{ text: string, imports: string[] }> {
  const result = await build({
    absWorkingDir: root,
    entryPoints: [path.join(root, entry)],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24.22',
    // The npm package would bundle as the path to Electron's binary, so an import of it is refused below instead
    external: ['electron'],
    legalComments: 'none',
    charset: 'utf8',
    write: false,
    metafile: true,
    logLevel: 'silent',
  })
  const allowed = new Set(node.map(name => name.replace(/^node:/, '').split('/')[0]))
  const imports = new Set<string>()
  const problems = new Set<string>()
  let required = false
  for (const output of Object.values(result.metafile.outputs)) {
    for (const item of output.imports) {
      if (!item.external) continue
      imports.add(item.path)
      if (item.kind === 'require-call') required = true
      if (!isBuiltin(item.path)) problems.add(`${item.path} would load at run time`)
      else if (!allowed.has(item.path.replace(/^node:/, '').split('/')[0])) problems.add(`${item.path} isn't in the manifest's node list`)
    }
  }
  const bundled = result.outputFiles[0].text
  const text = required ? requireBanner([...imports]) + bundled : bundled
  for (const problem of checkHostReach(text)) problems.add(`${problem}, past the node list`)
  if (problems.size > 0) throw new Error(`the host half can't ship as built:\n${[...problems].sort().join('\n')}`)
  return { text, imports: [...imports].sort() }
}
