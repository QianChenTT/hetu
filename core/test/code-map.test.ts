import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { firstSentence, flowNameProblems, generate, made, missingNames } from '../../scripts/code-map.ts'

// The generator behind docs/code-map.md and its check: the first sentence of a README, a README naming a file the repo
// no longer holds, and a name docs/flows.md gives for a path that the file no longer holds. Each test builds its own
// folder in the system's temp folder and removes it

const made1 = Object.keys(made)[0]
const folders: string[] = []

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

// A temp repo: each file given by its path and text, tracked by git, so generate reads it as it reads the real one
function repoWith(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), 'code-map-'))
  folders.push(root)
  execFileSync('git', ['init', '-q'], { cwd: root })
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), text)
  }
  execFileSync('git', ['-c', 'core.autocrlf=false', 'add', '-A'], { cwd: root })
  return root
}

describe('firstSentence', () => {
  it('takes the first paragraph after the heading up to the first full stop and joins its lines', () => {
    expect(firstSentence('# Router\n\nRoutes every call\nto its provider. A second sentence.\n\nAnother paragraph.')).toBe('Routes every call to its provider')
  })

  it('does not stop at a dot inside a name or a number', () => {
    expect(firstSentence('# X\n\nServes `exec.run` and v1.2 of the door. More.')).toBe('Serves `exec.run` and v1.2 of the door')
  })

  it('returns the whole paragraph with no full stop, and an empty text for a README with only a heading', () => {
    expect(firstSentence('# X\n\nNo full stop here')).toBe('No full stop here')
    expect(firstSentence('# X\n')).toBe('')
  })
})

describe('a README naming a file', () => {
  it('is caught when no file of the repo carries the name', () => {
    expect(missingNames('See `route.ts` and `gone.ts`, also `shape.ts`.', new Set(['route.ts', 'shape.ts']))).toEqual(['gone.ts'])
  })

  it('passes a name made at build or run, which no file of the repo carries', () => {
    expect(missingNames(`Built into \`${made1}\`.`, new Set())).toEqual([])
  })

  it('is reported by generate with the README that names it, and passes once the file exists', () => {
    const readme = '# Router\n\nRoutes calls. `route.ts` does it and `gone.ts` once did.\n'
    const root = repoWith({ 'core/router/README.md': readme, 'core/router/route.ts': 'export const x = 1\n' })
    const { map, missing } = generate(root)
    expect(missing).toEqual(['core/router/README.md names `gone.ts`, which no file of the repo carries'])
    expect(map).toContain('- [core/router/](../core/router/README.md): Routes calls. Files: `route.ts`')
    const fixed = repoWith({ 'core/router/README.md': readme, 'core/router/route.ts': '', 'core/router/gone.ts': '' })
    expect(generate(fixed).missing).toEqual([])
  })
})

describe('the names docs/flows.md gives for a path', () => {
  const root = () => repoWith({ 'core/a/route.ts': 'export function call() {}\nclass Notes { save() {} }\n' })

  it('pass while the file holds the name as a word, in both forms', () => {
    const flows = 'A step: `core/a/route.ts` `call`, then `call` in `core/a/route.ts`, then `core/a/route.ts` `Notes.save`.'
    expect(flowNameProblems(flows, root())).toEqual([])
  })

  it('are caught when the file no longer holds the name, each listed once', () => {
    const flows = '`core/a/route.ts` `renamed` and `core/a/route.ts` `renamed`, `gone` in `core/a/route.ts`, `core/a/route.ts` `callAll`'
    expect(flowNameProblems(flows, root())).toEqual([
      'docs/flows.md gives `callAll` for `core/a/route.ts`, which no longer holds `callAll`',
      'docs/flows.md gives `gone` for `core/a/route.ts`, which no longer holds `gone`',
      'docs/flows.md gives `renamed` for `core/a/route.ts`, which no longer holds `renamed`',
    ])
  })

  it('are caught when the path is gone, and a part of a longer word does not count', () => {
    expect(flowNameProblems('`core/a/missing.ts` `call`', root())).toEqual(['docs/flows.md names `core/a/missing.ts`, which does not exist'])
    expect(flowNameProblems('`core/a/route.ts` `cal`', root())).toHaveLength(1)
  })

  it('match a name holding a regex character only as itself', () => {
    const dollar = repoWith({ 'core/a/one.ts': 'const $el = 1\n', 'core/a/two.ts': 'const el = 1\n' })
    expect(flowNameProblems('`core/a/one.ts` `$el`', dollar)).toEqual([])
    expect(flowNameProblems('`core/a/two.ts` `$el`', dollar)).toEqual(['docs/flows.md gives `$el` for `core/a/two.ts`, which no longer holds `$el`'])
  })

  it('are reported by generate from the repo\'s own docs/flows.md', () => {
    const readme = '# A\n\nThe a folder.\n'
    const repo = repoWith({ 'core/a/README.md': readme, 'core/a/route.ts': 'export function call() {}\n', 'docs/flows.md': '`core/a/route.ts` `renamed`' })
    expect(generate(repo).missing).toEqual(['docs/flows.md gives `renamed` for `core/a/route.ts`, which no longer holds `renamed`'])
  })
})
