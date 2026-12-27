// The editor window's page in a plain browser: esbuild bundles the real page with the fake core and serves it with live
// reload, every state named on the index. Plugin panes are labelled stand-ins and hidden-marks' own built worker (copied from
// hetu-plugins, read only) runs beside the page. Run from the repo root: node bench/editor/serve.ts [port]. HETU_BENCH_PAGE
// names a folder whose index.html and hetu.css are read in place of the tree's, for a test that changes them
import { copyFile, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync, watch } from 'node:fs'
import path from 'node:path'
import { context } from 'esbuild'
import { pageCopier } from './page-copy.ts'
import { states } from './states.ts'

const here = import.meta.dirname
const repo = path.join(here, '..', '..')
const editor = path.join(repo, 'core', 'frontend', 'editor')
// Where the page's two files are read from
const sdk = process.env.HETU_BENCH_PAGE ?? path.join(repo, 'core', 'sdk')
const html = process.env.HETU_BENCH_PAGE ?? editor
const port = Number(process.argv[2] ?? 5178)
// A folder per port, so two servers of one worktree never write over or reload each other
const out = path.join(here, 'out', String(port))
// The plugins repo beside this one, or HETU_PLUGINS. Only read, its dist folders are what `npm run build` there makes
const plugins = process.env.HETU_PLUGINS ?? path.join(repo, '..', 'hetu-plugins')

// Every plugin a state names
const ids = [...new Set(Object.values(states).flatMap(state => state.plugins))]

// Only hidden-marks runs its own worker, which is copied. Every plugin's manifest is read for its views and grants
const real = ['hidden-marks']

async function copyPlugins(): Promise<void> {
  await rm(path.join(out, 'plugins'), { recursive: true, force: true })
  const manifests: Record<string, unknown> = {}
  for (const id of ids) {
    const from = path.join(plugins, id)
    manifests[id] = JSON.parse(await readFile(path.join(from, 'hetu-plugin.json'), 'utf8'))
    if (!real.includes(id)) continue
    const worker = path.join(from, 'dist', 'worker.js')
    if (!existsSync(worker)) throw new Error(`${worker} is missing, run npm run build in ${plugins}`)
    await mkdir(path.join(out, 'plugins', id), { recursive: true })
    await copyFile(worker, path.join(out, 'plugins', id, 'worker.js'))
  }
  await writeFile(path.join(out, 'plugins', 'manifests.json'), JSON.stringify(manifests))
}

// The real index.html as it ships, page.js being the bench's bundle. Copied again when it changes, then the stamp put in
// the bundle moves, so esbuild rebuilds and its reload event goes out as for any other file (page-copy.ts)
const stamp = path.join(out, '.html-stamp.ts')
const copyPage = pageCopier({ sdk, editor: html, out, stamp })

async function writeIndex(): Promise<void> {
  const template = await readFile(path.join(here, 'index.html'), 'utf8')
  // The states read again each time, so a state added while the bench runs gets its link
  const now = await import(`./states.ts?${Date.now()}`) as typeof import('./states.ts')
  const items = Object.entries(now.states).map(([name, { title }]) => `<li><a href="?state=${name}">${title}</a></li>`).join('\n')
  await writeFile(path.join(out, 'index.html'), template.replace('<!-- states -->', items))
}

await mkdir(out, { recursive: true })
// The faces the page is drawn in, from the docs' own copies, as the build puts them beside the page
await cp(path.join(repo, 'docs', 'fonts'), path.join(out, 'fonts'), { recursive: true })
await copyPlugins()
await copyFile(path.join(here, 'pane.html'), path.join(out, 'pane.html'))
await copyPage()
await writeIndex()
watch(here, (_, name) => {
  if (name === 'states.ts') writeIndex().catch(() => {})
})
watch(html, (_, name) => {
  if (name === 'index.html') copyPage().catch(() => {})
})
watch(sdk, (_, name) => {
  if (name === 'hetu.css') copyPage().catch(() => {})
})

const ctx = await context({
  entryPoints: { page: path.join(here, 'frame.ts'), shell: path.join(editor, 'shell.css'), grid: path.join(editor, 'grid.css') },
  outdir: out,
  inject: [stamp],
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'chrome156',
  jsx: 'automatic',
  sourcemap: true,
  external: ['*.woff2', '*.woff'],
  define: { 'process.env.NODE_ENV': '"development"', PRELUDE: '""' },
  logLevel: 'info',
})
await ctx.watch()
const { hosts } = await ctx.serve({ servedir: out, port, host: '127.0.0.1' })
console.log(`bench at http://${hosts[0]}:${port}/`)
