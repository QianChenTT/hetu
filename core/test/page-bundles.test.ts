import { spawnSync } from 'node:child_process'
import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import vm from 'node:vm'
import { build, type BuildOptions } from 'esbuild'
import { describe, expect, it } from 'vitest'
import { buildMain, pageEntry, pageOptions } from '../build/main.ts'
import { bundledPackages } from '../build/notices.ts'
import { LONG_TEST_BODY } from './waits.ts'
import { tempDir } from './temp-dir.ts'

// How the pages are bundled: React's production build, minified. Also what the trusted page may hold

const core = path.join(import.meta.dirname, '..')
const repo = path.join(core, '..')
const posix = (file: string) => file.split(path.sep).join('/')

async function temp(files: Record<string, string> = {}): Promise<string> {
  const dir = await tempDir('hetu-pages-')
  for (const [file, text] of Object.entries(files)) await writeFile(path.join(dir, file), text)
  return dir
}

// A page of this code, bundled with the page options and what change sets over them
async function bundled(contents: string, change: BuildOptions = {}, prelude = '') {
  const { entryPoints: _entry, ...options } = pageOptions('page.tsx', 'page.js', prelude)
  const result = await build({ ...options, ...change, write: false, absWorkingDir: core, stdin: { contents, resolveDir: core, sourcefile: 'page.tsx', loader: 'tsx' } })
  const inputs = Object.keys(result.metafile!.inputs)
  const packages = (await bundledPackages([{ metafile: result.metafile!, from: core }])).map(each => each.name)
  return { text: result.outputFiles![0]!.text, inputs, packages }
}

const small = `import { createRoot } from 'react-dom/client'
createRoot(document.getElementById('root')!).render(<p title="small">hello</p>)
`

describe('a page with React in it', () => {
  const development = (inputs: readonly string[]) => inputs.filter(input => /node_modules\/.*\.development\.js$/.test(input))
  const DEVTOOLS = 'Download the React DevTools'

  it("holds React's production build and none of its development build", async () => {
    const { text, inputs, packages } = await bundled(small)
    expect(packages).toEqual(['react', 'react-dom', 'scheduler'])
    expect(inputs.filter(input => input.endsWith('react-dom-client.production.js'))).toHaveLength(1)
    expect(inputs.filter(input => input.endsWith('react-jsx-runtime.production.js'))).toHaveLength(1)
    expect(development(inputs)).toEqual([])
    expect(inputs.filter(input => input.includes('jsx-dev-runtime'))).toEqual([])
    expect(text).not.toContain(DEVTOOLS)
    expect(text).not.toContain('process.env')
  })

  it('would hold the development build with neither the define nor minify', async () => {
    const { text, inputs } = await bundled(small, { minify: false, define: {} })
    expect(development(inputs).length).toBeGreaterThan(0)
    expect(text).toContain(DEVTOOLS)
  })

  // The define alone keeps it, so a page built unminified for a look at its code holds no development build
  it('holds the production build unminified too', async () => {
    expect(development((await bundled(small, { minify: false })).inputs)).toEqual([])
  })
})

describe("the editor window's page", () => {
  // The bench alone starts the page on the grid. In hetu's own page there is none of its code to start, so nothing the page
  // reads or is sent (what storage holds, a plugin, a theme or its own address) can bring it
  it('holds none of the grid, starts itself with none and links none of its style', async () => {
    const editor = path.join(core, 'frontend', 'editor')
    const { outputFiles, metafile } = await build({ ...pageOptions(path.join(editor, 'page.ts'), 'page.js', ''), write: false, absWorkingDir: core })
    const inputs = Object.keys(metafile!.inputs)
    expect(inputs).toContain('frontend/editor/layout/layout.ts')
    expect(inputs.filter(input => /layout\/grid|grid\.css/.test(input))).toEqual([])
    expect(outputFiles![0]!.text).not.toMatch(/data-grid-|grid-room/)
    const page = await readFile(path.join(editor, 'page.ts'), 'utf8')
    expect(page.match(/^ *(?:if \(.*\) )?start\(.*$/gm)).toEqual(['if (bridge !== undefined) start(bridge)'])
    expect(await readFile(path.join(editor, 'index.html'), 'utf8')).not.toContain('grid')
  })
})

describe("a page's script", () => {
  it('is bundled from page.ts or page.tsx, a page with neither has none and one with both stops the build', async () => {
    const ts = await temp({ 'page.ts': '' })
    const tsx = await temp({ 'page.tsx': '' })
    expect(await pageEntry(ts)).toBe(path.join(ts, 'page.ts'))
    expect(await pageEntry(tsx)).toBe(path.join(tsx, 'page.tsx'))
    expect(await pageEntry(await temp({ 'index.html': '' }))).toBe(null)
    await expect(pageEntry(await temp({ 'page.ts': '', 'page.tsx': '' }))).rejects.toThrow('both page.ts and page.tsx')
  })

  it('is minified on every page and stays under its size, main.js too', async () => {
    const out = await temp()
    await buildMain(out)
    for (const page of ['editor', 'trusted', 'workers']) {
      const text = await readFile(path.join(out, 'frontend', page, 'page.js'), 'utf8')
      // The prelude in the workers page's script keeps its lines, so the start is what says the rest is minified
      expect(text, page).toMatch(/^(?:"use strict";)?\(\(\)=>\{/)
    }
    // zod's z object brings all of zod, the words of its errors in some 60 languages too: close to 290 KB more on a page
    // and 490 in main. New code of hetu's own can raise a limit. An import that brings in what nothing uses is fixed at
    // the import
    const kilobytes = async (...file: string[]) => (await stat(path.join(out, ...file))).size / 1000
    expect(await kilobytes('frontend', 'trusted', 'page.js')).toBeLessThan(550)
    expect(await kilobytes('frontend', 'editor', 'page.js')).toBeLessThan(1250)
    expect(await kilobytes('main.js')).toBeLessThan(1150)
  }, LONG_TEST_BODY)

  // The prelude runs in each plugin's worker in the same script as its bytes, so it is text to the bundle
  it('holds the prelude as written', async () => {
    const prelude = await readFile(path.join(core, 'frontend', 'workers', 'prelude.js'), 'utf8')
    const { text } = await bundled('declare const PRELUDE: string\n;(globalThis as { held?: string }).held = PRELUDE', {}, prelude)
    const scope: { held?: string } = {}
    vm.runInContext(text, vm.createContext(scope))
    expect(scope.held).toBe(prelude)
  })
})

// Every package in this bundle runs with the power of a Confirm
export const trustedPackages = ['react', 'react-dom', 'scheduler', 'zod']
const beyond = (packages: readonly string[]) => packages.filter(name => !trustedPackages.includes(name))

describe("the trusted page's bundle", () => {
  it('holds no package but react, react-dom, scheduler and zod', async () => {
    const entry = await pageEntry(path.join(core, 'frontend', 'trusted'))
    const { metafile } = await build({ ...pageOptions(entry!, 'page.js', ''), write: false })
    const packages = (await bundledPackages([{ metafile: metafile!, from: process.cwd() }])).map(each => each.name)
    expect(packages).toContain('zod')
    expect(beyond(packages)).toEqual([])
  })

  it('would be refused with another package', async () => {
    const { packages } = await bundled(`${small}import { z } from 'zod'\nimport { Tree } from '@lezer/common'\nconsole.log(z, Tree)`)
    expect(packages).toContain('zod')
    expect(beyond(packages)).toEqual(['@lezer/common'])
  })
})

// Every package the widgets bring into a page, each in the notices with its license
const widgetPackages = [
  '@ariakit/components', '@ariakit/react', '@ariakit/react-components', '@ariakit/react-store', '@ariakit/react-utils', '@ariakit/store', '@ariakit/utils',
  '@floating-ui/core', '@floating-ui/dom', '@floating-ui/utils', 'react', 'react-dom', 'scheduler', 'use-sync-external-store',
]

describe("the widgets' bundle", () => {
  const widgets = async () => {
    const names = (await readdir(path.join(core, 'frontend', 'ui'))).filter(name => name.endsWith('.tsx'))
    const imports = names.map((name, at) => `import * as w${at} from './frontend/ui/${name}'`).join('\n')
    return bundled(`${imports}\n${small}console.log(${names.map((_, at) => `w${at}`).join(', ')})`)
  }

  it('holds no package but Ariakit with what it needs, each MIT with the text of its license', async () => {
    const { packages, inputs } = await widgets()
    expect(packages).toEqual(widgetPackages)
    const held = await bundledPackages([{ metafile: { inputs: Object.fromEntries(inputs.map(input => [input, { bytes: 1, imports: [] }])), outputs: {} }, from: core }])
    expect(held.filter(each => each.license !== 'MIT' || !/permission is hereby granted/i.test(each.text)).map(each => each.name)).toEqual([])
  })

  // The page's policy refuses both, quietly where the code catches it
  it('makes no code of text', async () => {
    const { text } = await widgets()
    expect(text).toContain('menuitem')
    expect(text.match(/\beval\(|\bFunction\(/g)).toBeNull()
  })

  it('would be seen making code of text', async () => {
    expect((await bundled('new Function("return 1")()')).text).toMatch(/\bFunction\(/)
  })

  it('is in no trusted or workers page', async () => {
    for (const page of ['trusted', 'workers']) {
      const entry = await pageEntry(path.join(core, 'frontend', page))
      const { metafile } = await build({ ...pageOptions(entry!, 'page.js', ''), write: false, absWorkingDir: core })
      expect(Object.keys(metafile!.inputs).filter(input => /@ariakit|frontend\/ui\//.test(input)), page).toEqual([])
    }
  })
})

describe("the frontend's typecheck", () => {
  // A project of its own under the frontend's options, with React's types found where hetu's are
  async function checked(source: string) {
    const dir = await temp({ 'view.tsx': source })
    const types = (file: string) => [posix(path.join(repo, 'node_modules', '@types', file))]
    await writeFile(path.join(dir, 'tsconfig.json'), JSON.stringify({
      extends: posix(path.join(core, 'frontend', 'tsconfig.json')),
      compilerOptions: { paths: { react: types('react/index.d.ts'), 'react/*': types('react/*') } },
      include: ['view.tsx'],
    }))
    return spawnSync(process.execPath, [path.join(repo, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', dir], { encoding: 'utf8' })
  }

  it('reads JSX with no import of React and refuses a wrong prop', async () => {
    const right = await checked('export const view = <button type="button" disabled={true}>Go</button>\n')
    expect(right.stdout + right.stderr).toBe('')
    expect((await checked('export const view = <button disabled="yes">Go</button>\n')).stdout).toMatch(/view\.tsx\(1,\d+\): error TS2322/)
  })
})
