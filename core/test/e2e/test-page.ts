import { mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { build } from 'esbuild'
import { buildMain, pageOptions } from '../../build/main.ts'
import { writeFolder } from '../plugins-manager-fakes.ts'
import { repo, temp } from './helpers.ts'

// The app as built, its editor page's script built from entry, a test page around the editor page's own, which hetu
// ships nowhere. A packed build has none of it
export async function appWithPage(entry: string): Promise<string> {
  const app = await temp()
  const { version } = JSON.parse(await readFile(path.join(repo, 'package.json'), 'utf8')) as { version: string }
  await writeFolder(app, { 'package.json': JSON.stringify({ name: 'hetu', version, type: 'module', main: 'core/dist/main.js' }) })
  const dist = path.join(app, 'core', 'dist')
  await mkdir(dist, { recursive: true })
  await buildMain(dist)
  await build(pageOptions(entry, path.join(dist, 'frontend', 'editor', 'page.js'), ''))
  return app
}
