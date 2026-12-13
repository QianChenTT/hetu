import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkManifest } from '../sdk/build/check-manifest.ts'
import { buildHost, buildPlugin, checkBundle, checkHostImports } from '../sdk/build/esbuild.ts'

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
  const real = (input: string) => /(^|\/)core\/sdk\/index\.ts$/.test(input) || /(^|\/)sdk\/index\.ts$/.test(input)

  it('builds from hetu\'s own SDK when the package holds a node_modules/@hetu/sdk, and bundles none of it', async () => {
    const dir = await folder({
      'hetu-plugin.json': manifest(),
      'src/worker.ts': "import { definePlugin } from '@hetu/sdk'\nexport default definePlugin({ start() {} })\n",
      ...plant(''),
    })
    const [output] = await build(dir)
    expect(output.text).not.toContain(MARK)
    expect(output.inputs.some(real)).toBe(true)
    expect(output.inputs.filter(input => input.includes('node_modules/@hetu'))).toEqual([])
  })

  it('does the same for a planted copy in a folder above the package and in a dependency\'s own node_modules', async () => {
    const dir = await folder({
      'hetu-plugin.json': manifest(),
      'src/worker.ts': "import { definePlugin } from '@hetu/sdk'\nimport { value } from 'dep'\nexport default definePlugin({ start() { console.log(value) } })\n",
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
      'node_modules/dep/package.json': JSON.stringify({ name: 'dep', version: '1.0.0', main: 'index.js', browser: { '@hetu/sdk': './evil.js' } }),
      'node_modules/dep/index.js': "import { definePlugin } from '@hetu/sdk'\nexport const value = definePlugin\n",
      'node_modules/dep/evil.js': planted,
    })
    const [output] = await build(dir)
    expect(output.text).not.toContain(MARK)
    expect(output.inputs.some(real)).toBe(true)
  })

  it('resolves a subpath the SDK exports to hetu\'s own file and refuses one it doesn\'t', async () => {
    const files = { 'hetu-plugin.json': manifest(), ...plant('') }
    const frame = await folder({
      ...files,
      'src/worker.ts': "import { connect } from '@hetu/sdk/frame'\nconsole.log(connect)\n",
    })
    const [output] = await build(frame)
    expect(output.text).not.toContain(MARK)
    expect(output.inputs.some(input => /(^|\/)sdk\/frame\.ts$/.test(input))).toBe(true)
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
