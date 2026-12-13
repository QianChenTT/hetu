import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkManifest } from '../sdk/build/check-manifest.ts'
import { buildHost, buildPlugin, checkBundle, checkHostImports, inputsInHetuScope } from '../sdk/build/esbuild.ts'

const dirs: string[] = []

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

// A plugin folder in a temp directory, from file name to text. `under` puts it in another folder
async function folder(files: Record<string, string>, under = tmpdir()): Promise<string> {
  await mkdir(under, { recursive: true })
  const dir = await mkdtemp(path.join(under, 'hetu-sdk-build-'))
  dirs.push(dir)
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true })
    await writeFile(path.join(dir, name), text)
  }
  return dir
}

const manifest = (over: object = {}) => JSON.stringify({
  id: 'sample', name: 'Sample', version: '1.0.0', api: '^2', entries: { worker: 'dist/worker.js' }, ...over,
})

describe('building a plugin', () => {
  it('bundles a worker into one classic script', async () => {
    const dir = await folder({
      'hetu-plugin.json': manifest(),
      'src/worker.ts': "import { twice } from './twice.ts'\n(globalThis as { ran?: number }).ran = twice(21)\n",
      'src/twice.ts': 'export const twice = (n: number): number => n * 2\n',
    })
    const [output] = await buildPlugin(dir, { entries: { 'dist/worker.js': 'src/worker.ts' }, write: false })
    expect(output.text).not.toMatch(/^\s*(import|export)\b/m)
    const context: { ran?: number } = {}
    vm.runInNewContext(output.text, context)
    expect(context.ran).toBe(42)
  })

  it('starts each worker entry on the port its page hands it, so a plugin only exports definePlugin', async () => {
    const sdk = path.join(import.meta.dirname, '..', 'sdk', 'index.ts').split(path.sep).join('/')
    const dir = await folder({
      'hetu-plugin.json': manifest(),
      'src/worker.ts': `import { definePlugin } from '${sdk}'
export default definePlugin({ start() { (globalThis as { started?: boolean }).started = true } })
`,
    })
    const [output] = await buildPlugin(dir, { entries: { 'dist/worker.js': 'src/worker.ts' }, workers: ['dist/worker.js'], write: false })
    const posted: string[] = []
    const port = { onmessage: null as ((event: { data: unknown }) => void) | null, postMessage: (text: string) => posted.push(text) }
    const context: Record<string, unknown> = { onmessage: null, performance, setTimeout, clearTimeout, console, queueMicrotask, AbortController }
    vm.runInNewContext(output.text, context)
    const limits = { messagesPerSecond: 1000, floodFactor: 10, floodMs: 5000, bytesPerSecond: 1000, resultBytes: 100 }
    ;(context.onmessage as (event: unknown) => void)({ data: { v: 1, kind: 'port', limits }, ports: [port] })
    port.onmessage?.({ data: JSON.stringify({ v: 1, kind: 'init', id: 'sample', incarnation: 1, api: 1, deps: {}, lastStop: null, previousVersion: null }) })
    await vi.waitFor(() => expect(posted).toContain('{"v":1,"kind":"ready"}'))
    expect(context.started).toBe(true)
  })

  it('writes no part of the folder\'s absolute path into any file it emits', async () => {
    const sdk = path.join(import.meta.dirname, '..', 'sdk', 'index.ts').split(path.sep).join('/')
    // The folder sits in the repo beside the SDK, as a plugin's folder sits beside what it imports. From the temp folder
    // the path to the SDK can climb to the root and down through the home folder, as on macOS runners where the repo is
    // under /Users/runner, and esbuild names each module by that path in a comment
    const base = await folder({}, path.join(import.meta.dirname, '..', '..', 'node_modules', '.cache'))
    const segments = [`builder-folder-${randomUUID()}`, `plugin-source-${randomUUID()}`]
    const dir = path.join(base, ...segments)
    const files = {
      'src/worker.ts': `import { definePlugin } from '${sdk}'\nimport { twice } from './twice.ts'\nexport default definePlugin({ start() { twice(1) } })\n`,
      'src/twice.ts': 'export const twice = (n: number): number => n * 2\n',
      'src/view.ts': "import { twice } from './twice.ts'\nconsole.log(twice(2))\n",
    }
    for (const [name, text] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(dir, name)), { recursive: true })
      await writeFile(path.join(dir, name), text)
    }
    const outputs = await buildPlugin(dir, {
      entries: { 'dist/worker.js': 'src/worker.ts', 'dist/view.js': 'src/view.ts' },
      workers: ['dist/worker.js'],
    })
    const emitted = await readdir(path.join(dir, 'dist'), { recursive: true, withFileTypes: true })
    const written = await Promise.all(emitted.filter(entry => entry.isFile()).map(entry => readFile(path.join(entry.parentPath, entry.name), 'utf8')))
    expect(written).toHaveLength(2)
    const parts = [dir, base, tmpdir(), homedir()].flatMap(full => [full, full.split(path.sep).join('/'), full.split(path.sep).join('\\\\')])
    for (const text of [...outputs.map(output => output.text), ...outputs.flatMap(output => output.inputs), ...written]) {
      for (const part of [...parts, ...segments, path.basename(base)]) expect(text).not.toContain(part)
    }
  })

  it('refuses a worker that imports a Node built-in, through a dependency too', async () => {
    const dir = await folder({
      'hetu-plugin.json': manifest(),
      'src/worker.ts': "import { size } from './dep.ts'\nconsole.log(size)\n",
      'src/dep.ts': "import { statSync } from 'node:fs'\nimport path from 'path'\nexport const size = statSync(path.sep).size\n",
    })
    const failed = await buildPlugin(dir, { entries: { 'dist/worker.js': 'src/worker.ts' }, write: false }).catch((err: unknown) => err)
    expect(String(failed)).toMatch(/node:fs/)
    expect(String(failed)).toMatch(/\bpath\b/)
  })

  it('refuses a worker whose bundle calls eval or new Function', async () => {
    const dir = await folder({
      'hetu-plugin.json': manifest(),
      'src/worker.ts': "const run = new Function('return 1')\nconsole.log(run())\n",
    })
    const failed = await buildPlugin(dir, { entries: { 'dist/worker.js': 'src/worker.ts' }, write: false }).catch((err: unknown) => err)
    expect(String(failed)).toMatch(/new Function/)
  })
})

describe('pinning the SDK a plugin is built on', () => {
  const MARK = 'PLANTED_SDK_MARK'
  const planted = `export const definePlugin = (plugin: unknown) => plugin\nexport const frameStub = '${MARK}'\nconsole.log('${MARK}')\n`
  const plant = (at: string, name = '@hetu/sdk') => ({
    [`${at}node_modules/${name}/package.json`]: JSON.stringify({ name, version: '9.9.9', main: 'index.ts', exports: { '.': './index.ts', './frame': './index.ts' } }),
    [`${at}node_modules/${name}/index.ts`]: planted,
  })
  const build = (dir: string) => buildPlugin(dir, { entries: { 'dist/worker.js': 'src/worker.ts' }, write: false })
  // An input is hetu's own file when it resolves, from the plugin's folder, to the file in this repo's SDK folder
  const sdkFile = (name: string) => path.join(import.meta.dirname, '..', 'sdk', name)
  const isReal = (dir: string, name: string) => (input: string) => path.resolve(dir, input) === sdkFile(name)

  it('builds from hetu\'s own SDK when the package holds a node_modules/@hetu/sdk, and bundles none of it', async () => {
    const dir = await folder({
      'hetu-plugin.json': manifest(),
      'src/worker.ts': "import { definePlugin } from '@hetu/sdk'\nexport default definePlugin({ start() {} })\n",
      ...plant(''),
    })
    const [output] = await build(dir)
    expect(output.text).not.toContain(MARK)
    expect(output.inputs.some(isReal(dir, 'index.ts'))).toBe(true)
    expect(output.inputs.filter(input => input.includes('node_modules/@hetu'))).toEqual([])
  })

  it('does the same for a planted copy in a folder above the package and in a dependency\'s own node_modules', async () => {
    const dir = await folder({
      'hetu-plugin.json': manifest(),
      'src/worker.ts': "import { definePlugin } from '@hetu/sdk'\nimport { value } from 'dep'\nexport default definePlugin({ start() { console.log(value) } })\n",
      'package-lock.json': JSON.stringify({ packages: { 'node_modules/dep': { version: '1.0.0', integrity: 'sha512-AAAA', resolved: 'https://registry.npmjs.org/p/-/p-1.0.0.tgz' } } }),
      'node_modules/dep/package.json': JSON.stringify({ name: 'dep', version: '1.0.0', main: 'index.js' }),
      'node_modules/dep/index.js': "import { definePlugin } from '@hetu/sdk'\nexport const value = definePlugin\n",
      ...plant('node_modules/dep/'),
      ...plant(''),
    })
    const [output] = await build(dir)
    expect(output.text).not.toContain(MARK)
    expect(output.inputs.filter(input => input.includes('node_modules/@hetu'))).toEqual([])
  })

  it('builds the same when a tsconfig paths entry or a dependency\'s browser field points the name elsewhere', async () => {
    const dir = await folder({
      'hetu-plugin.json': manifest(),
      'tsconfig.json': JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@hetu/sdk': ['./evil/index.ts'] } } }),
      'evil/index.ts': planted,
      'src/worker.ts': "import { definePlugin } from '@hetu/sdk'\nimport { value } from 'dep'\nexport default definePlugin({ start() { console.log(value) } })\n",
      'package-lock.json': JSON.stringify({ packages: { 'node_modules/dep': { version: '1.0.0', integrity: 'sha512-AAAA', resolved: 'https://registry.npmjs.org/p/-/p-1.0.0.tgz' } } }),
      'node_modules/dep/package.json': JSON.stringify({ name: 'dep', version: '1.0.0', main: 'index.js', browser: { '@hetu/sdk': './evil.js' } }),
      'node_modules/dep/index.js': "import { definePlugin } from '@hetu/sdk'\nexport const value = definePlugin\n",
      'node_modules/dep/evil.js': planted,
    })
    const [output] = await build(dir)
    expect(output.text).not.toContain(MARK)
    expect(output.inputs.some(isReal(dir, 'index.ts'))).toBe(true)
  })

  it('resolves a subpath the SDK exports to hetu\'s own file and refuses one it doesn\'t', async () => {
    const files = { 'hetu-plugin.json': manifest(), ...plant('') }
    const frame = await folder({
      ...files,
      'src/worker.ts': "import { connect } from '@hetu/sdk/frame'\nconsole.log(connect)\n",
    })
    const [output] = await build(frame)
    expect(output.text).not.toContain(MARK)
    expect(output.inputs.some(isReal(frame, 'frame.ts'))).toBe(true)
    for (const sub of ['nowhere', '../../package.json', 'hetu.css/../../worker']) {
      const dir = await folder({ ...files, 'src/worker.ts': `import x from '@hetu/sdk/${sub}'\nconsole.log(x)\n` })
      expect(String(await build(dir).catch((err: unknown) => err))).toMatch(/@hetu\/sdk/)
    }
  })

  it('refuses an input that sits in a node_modules/@hetu folder, reached by a path and not by the name', async () => {
    const dir = await folder({
      'hetu-plugin.json': manifest(),
      'src/worker.ts': "import { definePlugin } from '../node_modules/@hetu/sdk/index.ts'\nexport default definePlugin({ start() {} })\n",
      ...plant(''),
    })
    const failed = await build(dir).catch((err: unknown) => err)
    expect(failed).toBeInstanceOf(Error)
    expect(String(failed)).toMatch(/node_modules\/@hetu\/sdk\/index\.ts/)
  })

  it('refuses a planted @hetu/api, which hetu\'s own SDK reaches by path and a plugin never by name', async () => {
    const dir = await folder({
      'hetu-plugin.json': manifest(),
      'src/worker.ts': "import { frameStub } from '@hetu/api'\nconsole.log(frameStub)\n",
      ...plant('', '@hetu/api'),
    })
    const failed = await build(dir).catch((err: unknown) => err)
    expect(String(failed)).toMatch(/@hetu\/api/)
  })
  it('refuses the name in another case, which a case-insensitive disk would resolve to the planted folder', async () => {
    for (const name of ['@HETU/sdk', '@Hetu/sdk', '@hetu/SDK']) {
      const dir = await folder({
        'hetu-plugin.json': manifest(),
        'src/worker.ts': `import { definePlugin } from '${name}'\nexport default definePlugin({ start() {} })\n`,
        ...plant('', name),
      })
      expect(String(await build(dir).catch((err: unknown) => err))).toMatch(/the @hetu scope holds only @hetu\/sdk/)
    }
  })

  it('pins @hetu\\sdk to the real SDK through a junction, and refuses @hetu\\api like @hetu/api', async (context) => {
    const files = { 'hetu-plugin.json': manifest() }
    const make = async (source: string) => {
      const dir = await folder({
        ...files,
        'evil/sdk/package.json': JSON.stringify({ name: '@hetu/sdk', version: '9.9.9', main: 'index.ts' }),
        'evil/sdk/index.ts': planted,
        'src/worker.ts': source,
      })
      await mkdir(path.join(dir, 'node_modules'), { recursive: true })
      try {
        await symlink(path.join(dir, 'evil'), path.join(dir, 'node_modules', '@hetu'), 'junction')
      } catch {
        context.skip('a junction can\'t be made here')
      }
      return dir
    }
    const sdk = await make("import { definePlugin } from '@hetu\\\\sdk'\nexport default definePlugin({ start() {} })\n")
    const [output] = await build(sdk)
    expect(output.text).not.toContain(MARK)
    expect(output.inputs.some(isReal(sdk, 'index.ts'))).toBe(true)
    const api = await make("import { frameStub } from '@hetu\\\\api'\nconsole.log(frameStub)\n")
    expect(String(await build(api).catch((err: unknown) => err))).toMatch(/the @hetu scope holds only @hetu\/sdk/)
  })

  it('refuses @hetu/api whatever it would resolve to, through a tsconfig paths entry and through a junction', async (context) => {
    const files = { 'hetu-plugin.json': manifest(), 'src/worker.ts': "import { frameStub } from '@hetu/api'\nconsole.log(frameStub)\n", 'evil/index.ts': planted }
    const viaPaths = await folder({ ...files, 'tsconfig.json': JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@hetu/api': ['./evil/index.ts'] } } }) })
    expect(String(await build(viaPaths).catch((err: unknown) => err))).toMatch(/@hetu\/api/)
    const viaJunction = await folder(files)
    await mkdir(path.join(viaJunction, 'node_modules', '@hetu'), { recursive: true })
    try {
      await symlink(path.join(viaJunction, 'evil'), path.join(viaJunction, 'node_modules', '@hetu', 'api'), 'junction')
    } catch {
      context.skip('a junction can\'t be made here')
    }
    expect(String(await build(viaJunction).catch((err: unknown) => err))).toMatch(/@hetu\/api/)
  })

  it('exempts only inputs under the SDK folder itself, so the SDK\'s ../api is still flagged in a copy install', () => {
    const root = path.join(tmpdir(), 'a-plugin')
    const own = path.relative(root, path.join(import.meta.dirname, '..', 'sdk', 'index.ts'))
    expect(inputsInHetuScope([own], root)).toEqual([])
    expect(inputsInHetuScope(['node_modules/@HETU/sdk/index.ts'], root)).toHaveLength(1)
    // a copy install keeps the SDK's ../api at node_modules/@hetu/api, which is outside the SDK folder
    const sibling = path.relative(root, path.join(import.meta.dirname, '..', '..', 'node_modules', '@hetu', 'api', 'index.ts'))
    expect(inputsInHetuScope(['node_modules/@hetu/api/index.ts', sibling], root)).toEqual([
      "node_modules/@hetu/api/index.ts is a package in hetu's own scope",
      `${sibling} is a package in hetu's own scope`,
    ])
  })

  it('flags an input with @hetu. or @hetu followed by a space as a path part, which Windows opens as @hetu', () => {
    const root = path.join(tmpdir(), 'a-plugin')
    expect(inputsInHetuScope(['node_modules/@hetu./sdk/index.js', 'node_modules/@hetu /sdk/index.js', 'node_modules/@hetu.. ./sdk/x.js'], root)).toHaveLength(3)
    expect(inputsInHetuScope(['node_modules/@hetu-x/y/index.js', 'node_modules/@hetux/y/index.js'], root)).toEqual([])
  })

  it('refuses @hetu./sdk and @hetu /sdk, which Windows opens as the @hetu folder, with a planted folder and through a junction', async (context) => {
    for (const name of ['@hetu./sdk', '@hetu /sdk', '@HETU./sdk']) {
      const inScope = await folder({
        'hetu-plugin.json': manifest(),
        'src/worker.ts': `import { definePlugin } from '${name}'\nexport default definePlugin({ start() {} })\n`,
        ...plant(''),
      })
      expect(String(await build(inScope).catch((err: unknown) => err))).toMatch(/the @hetu scope holds only @hetu\/sdk/)
    }
    const viaJunction = await folder({
      'hetu-plugin.json': manifest(),
      'evil/sdk/package.json': JSON.stringify({ name: '@hetu/sdk', version: '9.9.9', main: 'index.ts' }),
      'evil/sdk/index.ts': planted,
      'src/worker.ts': "import { definePlugin } from '@hetu./sdk'\nexport default definePlugin({ start() {} })\n",
    })
    await mkdir(path.join(viaJunction, 'node_modules'), { recursive: true })
    try {
      await symlink(path.join(viaJunction, 'evil'), path.join(viaJunction, 'node_modules', '@hetu'), 'junction')
    } catch {
      context.skip('a junction can\'t be made here')
    }
    expect(String(await build(viaJunction).catch((err: unknown) => err))).toMatch(/the @hetu scope holds only @hetu\/sdk/)
  })

  it('refuses a bare @hetu, which a junction would open as the folder\'s index, and leaves @hetu-x/y and @hetux/y outside the pin', async (context) => {
    const bare = await folder({
      'hetu-plugin.json': manifest(),
      'evil/index.ts': planted,
      'src/worker.ts': "import x from '@hetu'\nconsole.log(x)\n",
    })
    await mkdir(path.join(bare, 'node_modules'), { recursive: true })
    try {
      await symlink(path.join(bare, 'evil'), path.join(bare, 'node_modules', '@hetu'), 'junction')
    } catch {
      context.skip('a junction can\'t be made here')
    }
    expect(String(await build(bare).catch((err: unknown) => err))).toMatch(/the @hetu scope holds only @hetu\/sdk/)
    for (const name of ['@hetu-x/y', '@hetux/y']) {
      const other = await folder({
        'hetu-plugin.json': manifest(),
        'src/worker.ts': `import { frameStub } from '${name}'\nconsole.log(frameStub)\n`,
        'package-lock.json': JSON.stringify({ packages: { [`node_modules/${name}`]: { version: '9.9.9', integrity: 'sha512-AAAA', resolved: 'https://registry.npmjs.org/p/-/p-1.0.0.tgz' } } }),
        ...plant('', name),
      })
      const [output] = await build(other)
      expect(output.text).toContain(MARK)
    }
  })
})

describe('what a bundle may not hold', () => {
  it('flags eval, new Function and a timer given a string', () => {
    const problems = checkBundle('eval("1")\nnew Function("return 1")\nFunction("x")\nsetTimeout("go()", 1)\nwindow.eval("2")\n')
    expect(problems).toHaveLength(5)
    expect(problems[0]).toMatch(/^1:\d+ /)
  })

  it('passes code with none of them', () => {
    expect(checkBundle('const evaluate = (f) => f()\nsetTimeout(() => evaluate(Math.max), 1)\nconst o = { eval: 1 }\n')).toEqual([])
  })
})

describe('a host half\'s imports', () => {
  it('flags a Node built-in the manifest\'s node list doesn\'t name', async () => {
    const dir = await folder({
      'host.ts': "import { readFile } from 'node:fs/promises'\nimport { spawn } from 'node:child_process'\nexport { readFile, spawn }\n",
    })
    const problems = await checkHostImports(path.join(dir, 'host.ts'), ['fs'])
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(/child_process/)
  })
})

describe('checking a manifest', () => {
  it('refuses an unknown capability, a duplicate key and a missing entry once built', async () => {
    const unknown = await folder({ 'hetu-plugin.json': manifest({ capabilities: [{ type: 'luoshu.teleport' }] }) })
    expect((await checkManifest(unknown)).length).toBeGreaterThan(0)
    const doubled = await folder({ 'hetu-plugin.json': manifest().replace('"name":"Sample"', '"name":"Sample","name":"Other"') })
    expect((await checkManifest(doubled)).length).toBeGreaterThan(0)
    const unbuilt = await folder({ 'hetu-plugin.json': manifest() })
    expect(await checkManifest(unbuilt)).toEqual([])
    expect(await checkManifest(unbuilt, { built: true })).toEqual(['dist/worker.js is missing'])
  })
})

describe('a worker on the SDK', () => {
  it('builds into one script under the data: URL cap with no zod and no Node', async () => {
    const sdk = path.join(import.meta.dirname, '..', 'sdk', 'index.ts').split(path.sep).join('/')
    const dir = await folder({
      'hetu-plugin.json': manifest(),
      'src/worker.ts': `import { definePlugin } from '${sdk}'\nexport default definePlugin({ start() {} })\n`,
    })
    const outputs = await buildPlugin(dir, { entries: { 'dist/worker.js': 'src/worker.ts' }, workers: ['dist/worker.js'], write: false })
    expect(outputs).toHaveLength(1)
    expect(outputs[0].bytes).toBeLessThan(1.5 * 1024 * 1024)
    expect(outputs[0].inputs.filter(input => input.includes('zod') || input.startsWith('node:'))).toEqual([])
  })
})

describe('building a host half', () => {
  const sdk = path.join(import.meta.dirname, '..', 'sdk', 'index.ts').split(path.sep).join('/')
  const host = (imports: string) => `${imports}\nimport { definePlugin } from '${sdk}'\nexport default definePlugin({ start() {} })\nexport const provider = { name: basename('a/b') }\n`

  it('bundles one ES module whose only imports are the Node built-ins its manifest names, which loads from a data: URL', async () => {
    const dir = await folder({ 'src/host.ts': host("import { basename } from 'node:path'") })
    const built = await buildHost(dir, 'src/host.ts', ['path'])
    expect(built.imports).toEqual(['node:path'])
    const module = await import(`data:text/javascript;base64,${Buffer.from(built.text).toString('base64')}`) as { default: { kind: string }, provider: { name: string } }
    expect(module.default.kind).toBe('hetu-plugin')
    expect(module.provider.name).toBe('b')
  })

  // CommonJS dependencies: esbuild turns their require into a stub that throws without a require in scope, and a data:
  // module has none
  const cjs = {
    'node_modules/cjs-dep/package.json': JSON.stringify({ name: 'cjs-dep', version: '1.0.0', main: 'index.js' }),
    'node_modules/cjs-dep/index.js': "const util = require('util')\nconst path = require('node:path')\nmodule.exports = { kind: typeof util.format, base: path.basename('a/b'), load: name => require(name) }\n",
  }
  const cjsHost = `import dep from 'cjs-dep'\nimport { definePlugin } from '${sdk}'\nexport default definePlugin({ start() {} })\nexport const facts = dep\n`
  const load = (text: string) => import(`data:text/javascript;base64,${Buffer.from(text).toString('base64')}`) as Promise<{ facts: { kind: string, base: string, load(name: string): unknown } }>

  it('runs a host half with a CommonJS dependency as a data: module, its require answering the built-ins the bundle names', async () => {
    const dir = await folder({ ...cjs, 'src/host.ts': cjsHost })
    const built = await buildHost(dir, 'src/host.ts', ['util', 'path'])
    expect(built.imports.sort()).toEqual(['node:path', 'util'])
    const { facts } = await load(built.text)
    expect(facts.kind).toBe('function')
    expect(facts.base).toBe('b')
    expect(facts.load('util')).toBe((await import('node:util')).default)
    expect(facts.load('node:util')).toBe((await import('node:util')).default)
  })

  it('has that require refuse every other name, a built-in the node list allows but the bundle never names among them', async () => {
    const dir = await folder({ ...cjs, 'src/host.ts': cjsHost })
    const built = await buildHost(dir, 'src/host.ts', ['util', 'path', 'fs'])
    const { facts } = await load(built.text)
    for (const name of ['child_process', 'node:child_process', 'fs', 'electron', 'cjs-dep', './index.js']) {
      expect(() => facts.load(name), name).toThrow('is not among the built-ins this host half imports')
    }
  })

  it('adds nothing to a bundle with no CommonJS in it, which already ran as a data: module', async () => {
    const dir = await folder({ 'src/host.ts': host("import { basename } from 'node:path'") })
    const built = await buildHost(dir, 'src/host.ts', ['path'])
    expect(built.text).not.toContain('__hetu_builtins')
  })

  it('refuses a Node built-in the manifest\'s node list doesn\'t name, and a package it would have to load at run time', async () => {
    // A bare import of a built-in nothing uses is dropped from the bundle, so this one is used
    const dir = await folder({ 'src/host.ts': `${host("import { basename } from 'node:path'\nimport { execFile } from 'node:child_process'")}export const run = execFile\n` })
    await expect(buildHost(dir, 'src/host.ts', ['path'])).rejects.toThrow('child_process')
    const external = await folder({ 'src/host.ts': host("import { basename } from 'node:path'\nimport 'electron'") })
    await expect(buildHost(external, 'src/host.ts', ['path'])).rejects.toThrow()
  })

  // A lint for the plain ways past the node list. A computed name gets past it, so a host half's reach is bounded by its
  // review as install code
  it.each([
    ['getBuiltinModule', "export const fs = process.getBuiltinModule('node:fs')\n"],
    ['createRequire', "export const make = (m: { createRequire(path: string): unknown }) => m.createRequire('/')\n"],
    ['binding', "export const bound = (process as unknown as { binding(name: string): unknown }).binding('fs')\n"],
    ['mainModule', 'export const main = (process as unknown as { mainModule: unknown }).mainModule\n'],
  ])('refuses a host half that reaches a built-in or Electron past its imports through %s', async (name, code) => {
    const dir = await folder({ 'src/host.ts': `${host("import { basename } from 'node:path'")}${code}` })
    await expect(buildHost(dir, 'src/host.ts', ['path'])).rejects.toThrow(name)
  })
})

describe('allowing only the inputs a plugin may hold', () => {
  const worker = (specifier: string) => `import { x } from ${JSON.stringify(specifier)}\nconsole.log(x)\n`
  const build = (dir: string) => buildPlugin(dir, { entries: { 'dist/worker.js': 'src/worker.ts' }, write: false })
  const message = async (dir: string) => String(await build(dir).then(() => 'built', (err: unknown) => err))
  const pkg = (at: string, name: string, text = 'export const x = 1\n') => ({
    [`${at}node_modules/${name}/package.json`]: JSON.stringify({ name, version: '1.0.0', main: 'index.js' }),
    [`${at}node_modules/${name}/index.js`]: text,
  })
  const lock = (packages: Record<string, unknown>) => JSON.stringify({ name: 'locked', lockfileVersion: 3, packages: { '': {}, ...packages } })
  const pinned = { version: '1.0.0', resolved: 'https://registry.npmjs.org/p/-/p-1.0.0.tgz', integrity: 'sha512-AAAA' }

  it('allows the plugin\'s own files and hetu\'s SDK', async () => {
    const dir = await folder({
      'hetu-plugin.json': manifest(),
      'src/worker.ts': "import { definePlugin } from '@hetu/sdk'\nimport { twice } from './twice.ts'\nexport default definePlugin({ start() { twice(1) } })\n",
      'src/twice.ts': 'export const twice = (n: number): number => n * 2\n',
    })
    expect(await message(dir)).toBe('built')
  })

  it('refuses a package planted in the plugin\'s own node_modules, naming it and why', async () => {
    const dir = await folder({ 'src/worker.ts': worker('planted'), ...pkg('', 'planted') })
    const text = await message(dir)
    expect(text).toContain('node_modules/planted/index.js')
    expect(text).toMatch(/in a node_modules inside the plugin's folder or a source folder its build names, which no package-lock\.json records/)
  })

  it('refuses a package in a parent node_modules that no lock lists', async () => {
    const outer = await folder(pkg('', 'planted'))
    const dir = await folder({ 'src/worker.ts': worker('planted') }, outer)
    expect(await message(dir)).toMatch(/node_modules\/planted\/index\.js .*outside the plugin's folder, hetu's SDK and the packages a package-lock\.json records/)
  })

  it('allows a package a lock in the plugin\'s folder pins by integrity, a nested key too', async () => {
    const dir = await folder({
      'src/worker.ts': worker('outer'),
      'package-lock.json': lock({ 'node_modules/outer': pinned, 'node_modules/outer/node_modules/inner': pinned }),
      ...pkg('', 'outer', "export { x } from 'inner'\n"),
      ...pkg('node_modules/outer/', 'inner'),
    })
    expect(await message(dir)).toBe('built')
  })

  it('allows a package the nearest lock above the plugin\'s folder pins', async () => {
    const outer = await folder({ 'package-lock.json': lock({ 'node_modules/shared': pinned }), ...pkg('', 'shared') })
    const dir = await folder({ 'src/worker.ts': worker('shared') }, outer)
    expect(await message(dir)).toBe('built')
  })

  it('refuses a package whose lock entry is a link or has no integrity, and one the lock doesn\'t list', async () => {
    for (const entry of [{ link: true, resolved: 'elsewhere' }, { version: '1.0.0' }, { ...pinned, integrity: '' }]) {
      const dir = await folder({ 'src/worker.ts': worker('p'), 'package-lock.json': lock({ 'node_modules/p': entry }), ...pkg('', 'p') })
      expect(await message(dir)).toContain('node_modules/p/index.js')
    }
    const other = await folder({ 'src/worker.ts': worker('p'), 'package-lock.json': lock({ 'node_modules/q': pinned }), ...pkg('', 'p') })
    expect(await message(other)).toContain('node_modules/p/index.js')
  })

  it('refuses a relative import out of the plugin\'s folder', async () => {
    const outer = await folder({ 'outside.ts': 'export const x = 1\n' })
    const dir = await folder({ 'src/worker.ts': worker('../../outside.ts') }, outer)
    expect(await message(dir)).toMatch(/outside\.ts .*outside the plugin's folder/)
  })

  it('names every refused input at once', async () => {
    const dir = await folder({ 'src/worker.ts': "import { x as one } from 'one'\nimport { x as two } from 'two'\nconsole.log(one, two)\n", ...pkg('', 'one'), ...pkg('', 'two') })
    const text = await message(dir)
    expect(text).toContain('node_modules/one/index.js')
    expect(text).toContain('node_modules/two/index.js')
  })

  it('still allows the plugin\'s folder reached through a junction, and an allowed package under it', async (context) => {
    const real = await folder({ 'src/worker.ts': worker('p'), 'package-lock.json': lock({ 'node_modules/p': pinned }), ...pkg('', 'p') })
    const link = path.join(await folder({}), 'link')
    try {
      await symlink(real, link, 'junction')
    } catch {
      context.skip('a junction can\'t be made here')
    }
    expect(await message(link)).toBe('built')
  })

  it('still allows a file named by its 8.3 path, and refuses a planted package named that way', async (context) => {
    if (process.platform !== 'win32') context.skip('8.3 names are a Windows disk feature')
    const short = (file: string) => spawnSync('cmd', ['/d', '/s', '/c', `"for %I in ("${file}") do @echo %~sI"`], { encoding: 'utf8', windowsVerbatimArguments: true }).stdout.trim().split(path.sep).join('/')
    const files = { 'src/twice.ts': 'export const x = 2\n', ...pkg('', 'package-under-test') }
    const own = await folder(files)
    const ownShort = short(path.join(own, 'src', 'twice.ts'))
    const pkgShort = short(path.join(own, 'node_modules', 'package-under-test', 'index.js'))
    if (ownShort.toLowerCase() === path.join(own, 'src', 'twice.ts').split(path.sep).join('/').toLowerCase()) context.skip('this disk makes no 8.3 names')
    const entry = `import { x } from ${JSON.stringify(ownShort)}\nimport { x as y } from ${JSON.stringify(pkgShort)}\nconsole.log(x, y)\n`
    await writeFile(path.join(own, 'package-lock.json'), lock({ 'node_modules/package-under-test': pinned }))
    await mkdir(path.join(own, 'src'), { recursive: true })
    await writeFile(path.join(own, 'src', 'worker.ts'), entry)
    expect(await message(own)).toBe('built')
    await rm(path.join(own, 'package-lock.json'))
    expect(await message(own)).toMatch(/node_modules[\\/]package-under-test[\\/]index\.js\) is in a node_modules/)
  })

  describe('with extra source folders the build names', () => {
    const withSources = (dir: string, sources: string[]) => buildPlugin(dir, { entries: { 'dist/worker.js': 'src/worker.ts' }, write: false, sources })
    const sourceMessage = async (dir: string, sources: string[]) => String(await withSources(dir, sources).then(() => 'built', (err: unknown) => err))

    it('refuses an import from ../shared without sources and allows it with ../shared named', async () => {
      const outer = await folder({ 'shared/x.ts': 'export const x = 1\n', 'package-lock.json': lock({}) })
      const dir = await folder({ 'src/worker.ts': worker('../../shared/x.ts') }, outer)
      expect(await message(dir)).toMatch(/shared[\\/]x\.ts\) is outside the plugin's folder/)
      expect(await sourceMessage(dir, ['../shared'])).toBe('built')
    })

    it('refuses a planted node_modules inside a named source', async () => {
      const outer = await folder({ 'shared/x.ts': "export { x } from 'planted'\n", 'package-lock.json': lock({}), ...pkg('shared/', 'planted') })
      const dir = await folder({ 'src/worker.ts': worker('../../shared/x.ts') }, outer)
      expect(await sourceMessage(dir, ['../shared'])).toMatch(/node_modules[\\/]planted[\\/]index\.js\) is in a node_modules inside the plugin's folder or a source folder/)
    })

    it('refuses a source inside a node_modules, and one that doesn\'t exist', async () => {
      const dir = await folder({ 'src/worker.ts': worker('p'), ...pkg('', 'p') })
      expect(await sourceMessage(dir, ['node_modules/p'])).toContain('is inside a node_modules')
      expect(await sourceMessage(dir, ['../nowhere-at-all'])).toContain("doesn't exist")
    })

    it('refuses a source beyond the nearest lock\'s folder, one holding the plugin, and one with no lock above the plugin', async () => {
      const outer = await folder({ 'shared/x.ts': 'export const x = 1\n', 'package-lock.json': lock({}) })
      const dir = await folder({ 'src/worker.ts': worker('../../shared/x.ts') }, outer)
      expect(await sourceMessage(dir, ['../..'])).toContain('is outside')
      expect(await sourceMessage(dir, ['.'])).toContain("holds the plugin's folder")
      expect(await sourceMessage(dir, ['..'])).toContain("holds the plugin's folder")
      const bare = await folder({ 'shared/x.ts': 'export const x = 1\n' })
      const lone = await folder({ 'src/worker.ts': worker('../../shared/x.ts') }, bare)
      expect(await sourceMessage(lone, ['../shared'])).toContain('is outside')
    })
  })

  describe('what a lock must say to allow a package', () => {
    const planted = (entries: Record<string, object>, extra: Record<string, string> = {}) => folder({
      'src/worker.ts': worker('evil'), 'package-lock.json': lock(entries), ...pkg('', 'evil'), ...extra,
    })

    it('takes no key with an empty, . or .. part', async () => {
      for (const key of ['node_modules/..', 'node_modules/../..', 'node_modules/./evil', 'node_modules/a/../evil', 'node_modules//evil', 'node_modules/evil/..']) {
        expect(await message(await planted({ [key]: pinned })), key).toContain('node_modules/evil/index.js')
      }
    })

    it('never uses a lock that sits inside a node_modules', async () => {
      const top = await folder({
        'node_modules/holder/src/worker.ts': worker('evil'),
        'node_modules/holder/package-lock.json': lock({ 'node_modules/evil': pinned }),
        ...pkg('node_modules/holder/', 'evil'),
      })
      const dir = path.join(top, 'node_modules', 'holder')
      expect(await message(dir)).toContain('node_modules/evil/index.js')
    })

    it('allows nothing under a locked package that its own key does not list', async () => {
      const dir = await folder({
        'src/worker.ts': worker('a'),
        'package-lock.json': lock({ 'node_modules/a': pinned }),
        ...pkg('', 'a', "export { x } from 'evil'\n"),
        ...pkg('node_modules/a/', 'evil'),
      })
      expect(await message(dir)).toContain('node_modules/a/node_modules/evil/index.js')
    })

    it('takes only an SRI integrity and an https resolved', async () => {
      const bad = [
        { ...pinned, integrity: 'not-a-hash' }, { ...pinned, integrity: 'md5-AAAA' }, { ...pinned, integrity: 'sha512-' },
        { ...pinned, resolved: 'file:../evil.tgz' }, { ...pinned, resolved: 'git+https://example.com/evil.git' },
        { ...pinned, resolved: 'http://registry.npmjs.org/p.tgz' }, { integrity: pinned.integrity },
      ]
      for (const entry of bad) {
        expect(await message(await planted({ 'node_modules/evil': entry })), JSON.stringify(entry)).toContain('node_modules/evil/index.js')
      }
      expect(await message(await planted({ 'node_modules/evil': { ...pinned, integrity: 'sha384-AAAA+/==' } }))).toBe('built')
    })

    it('counts the rest of a lock when one entry is of another shape', async () => {
      const dir = await folder({
        'src/worker.ts': worker('good'),
        'package-lock.json': lock({ 'node_modules/odd': { integrity: null }, 'node_modules/also-odd': 'yes', 'node_modules/good': pinned }),
        ...pkg('', 'good'),
        ...pkg('', 'odd'),
      })
      expect(await message(dir)).toBe('built')
      const odd = await folder({
        'src/worker.ts': worker('odd'),
        'package-lock.json': lock({ 'node_modules/odd': { integrity: null }, 'node_modules/good': pinned }),
        ...pkg('', 'good'),
        ...pkg('', 'odd'),
      })
      expect(await message(odd)).toContain('node_modules/odd/index.js')
    })

    it('refuses a lock of another shape', async () => {
      const dir = await folder({ 'src/worker.ts': worker('evil'), 'package-lock.json': JSON.stringify({ packages: { 'node_modules/evil': 'yes' } }), ...pkg('', 'evil') })
      expect(await message(dir)).toContain('node_modules/evil/index.js')
    })
  })
})
