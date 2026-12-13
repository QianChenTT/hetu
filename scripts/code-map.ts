// the core's map, generated from its folders' READMEs and the code beside them, so nothing in it is written twice.
// Run as `node scripts/code-map.ts`, it writes docs/code-map.md: one line per folder of core/ with a README, the
// README's first sentence and the shipped files the folder holds. `--check` writes nothing and fails when the file
// differs from a fresh run, when a README names a file in backticks that no file of the repo carries or when
// docs/flows.md gives a name for a path that the file no longer holds as a word, listing each
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const repo = path.join(import.meta.dirname, '..')
const mapFile = path.join(repo, 'docs', 'code-map.md')
const source = /\.(ts|tsx|js|html|css)$/
const skipped = new Set(['node_modules', 'dist', 'out', 'test-results'])

// Every folder under core/ holding a README.md, repo relative with forward slashes, parents before children
export function readmeFolders(root = repo): string[] {
  const found: string[] = []
  const walk = (rel: string): void => {
    const dir = path.join(root, rel)
    if (existsSync(path.join(dir, 'README.md'))) found.push(rel)
    for (const name of readdirSync(dir).sort()) {
      if (skipped.has(name) || name.startsWith('.')) continue
      if (statSync(path.join(dir, name)).isDirectory()) walk(`${rel}/${name}`)
    }
  }
  walk('core')
  return found
}

// The first sentence of the README's first paragraph, cut at the first full stop followed by a space or the line's end
export function firstSentence(readme: string): string {
  const paragraph = readme.split(/\r?\n\s*\r?\n/).map((p) => p.trim()).find((p) => p && !p.startsWith('#')) ?? ''
  const line = paragraph.replace(/\s*\r?\n\s*/g, ' ')
  const end = line.search(/\.(\s|$)/)
  return end === -1 ? line : line.slice(0, end)
}

// The source files directly in a folder, tests left out
export function filesIn(dir: string): string[] {
  return readdirSync(dir).filter((name) => source.test(name) && !/\.test\.tsx?$/.test(name)
    && statSync(path.join(dir, name)).isFile()).sort()
}

// Files a README may name that are made at build or at run, not kept in the repo, each with where it comes from
export const made: Record<string, string> = {
  'main.js': 'core/build bundles core/backend/main.ts',
  'door.js': 'core/build bundles the door',
  'utility.js': 'core/build bundles a plugin\'s host half',
  'hetu-update.json': 'the package step writes it beside the setup',
  'hetu-install.json': 'the installer writes it',
  'hetu-plugin.json': 'a plugin\'s manifest, in each plugin\'s folder',
  'hetu-theme.css': 'the runtime serves it to a plugin\'s page',
}

// Every file name a README writes in backticks, such as `route.ts`, that no file of the repo carries
export function missingNames(readme: string, held: ReadonlySet<string>): string[] {
  const named = new Set([...readme.matchAll(/`([\w.-]+\.(?:ts|tsx|js|html|css|json))`/g)].map((m) => m[1]))
  return [...named].filter((name) => !held.has(name) && !(name in made)).sort()
}

// The base name of every file the repo tracks
export function trackedNames(root = repo): Set<string> {
  const out = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' })
  return new Set(out.split('\n').filter(Boolean).map((f) => path.posix.basename(f)))
}

// What docs/flows.md says a file holds: `path` `name` or `name` in `path`. Each name must still be a word of its file,
// the last part of a dotted name, so a function renamed or removed shows up here and the doc gets fixed. The check is a
// whole-word text search of the named file, so a name only used there (a call, an import) passes as well as one defined
// there, and after a path only the first backticked name is read, the rest of a list is not
const fileName = '[\\w./-]+\\.(?:ts|tsx|js|html|css|json|md)'
const nameThenPath = new RegExp(`\`([^\`]+)\` in \`(${fileName})\``, 'g')
const pathThenName = new RegExp(`\`(${fileName})\` \`([^\`]+)\``, 'g')

export function flowNameProblems(flows: string, root = repo): string[] {
  const problems = new Set<string>()
  const pairs = [
    ...[...flows.matchAll(pathThenName)].map((m) => ({ file: m[1], name: m[2] })),
    ...[...flows.matchAll(nameThenPath)].map((m) => ({ file: m[2], name: m[1] })),
  ]
  const texts = new Map<string, string | null>()
  for (const { file, name } of pairs) {
    if (!/^[A-Za-z_$][\w$.]*(\(.*\))?$/.test(name)) continue
    if (!texts.has(file)) texts.set(file, existsSync(path.join(root, file)) ? readFileSync(path.join(root, file), 'utf8') : null)
    const text = texts.get(file)
    if (text === null || text === undefined) {
      problems.add(`docs/flows.md names \`${file}\`, which does not exist`)
      continue
    }
    const last = name.replace(/\(.*$/, '').split('.').pop() ?? ''
    if (!new RegExp(`(?<![\\w$])${last.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w$])`).test(text)) {
      problems.add(`docs/flows.md gives \`${name}\` for \`${file}\`, which no longer holds \`${last}\``)
    }
  }
  return [...problems].sort()
}

export function generate(root = repo): { map: string, missing: string[] } {
  const lines = [
    '# hetu code map',
    '',
    'Generated by `npm run map` from each folder\'s README and the files beside it. Do not edit: change the README or the code, then run `npm run map` again. Read the folder\'s README for what it holds and the code for how',
    '',
  ]
  const missing: string[] = []
  const held = trackedNames(root)
  for (const rel of readmeFolders(root)) {
    const dir = path.join(root, rel)
    const readme = readFileSync(path.join(dir, 'README.md'), 'utf8')
    const files = filesIn(dir)
    lines.push(`- [${rel}/](../${rel}/README.md): ${firstSentence(readme)}${files.length ? `. Files: ${files.map((f) => `\`${f}\``).join(', ')}` : ''}`)
    for (const name of missingNames(readme, held)) missing.push(`${rel}/README.md names \`${name}\`, which no file of the repo carries`)
  }
  const flows = path.join(root, 'docs', 'flows.md')
  if (existsSync(flows)) missing.push(...flowNameProblems(readFileSync(flows, 'utf8'), root))
  return { map: `${lines.join('\n')}\n`, missing }
}

if (import.meta.main) {
  const { map, missing } = generate()
  if (process.argv.includes('--check')) {
    const stale = !existsSync(mapFile) || readFileSync(mapFile, 'utf8').replace(/\r\n/g, '\n') !== map
    if (stale) console.error('docs/code-map.md is stale: run npm run map')
    for (const line of missing) console.error(line)
    process.exit(stale || missing.length ? 1 : 0)
  }
  writeFileSync(mapFile, map)
  console.log(`wrote docs/code-map.md, ${map.split('\n').length} lines`)
  for (const line of missing) console.log(line)
}
