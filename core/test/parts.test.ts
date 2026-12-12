import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire, stripTypeScriptTypes } from 'node:module'
import { parse } from 'acorn'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { shippedFiles } from './shipped-files.ts'

// What .dependency-cruiser.cjs can't hold about hetu's parts, read from its tables: every part has files, every shipped
// file is in a part, every file listed as an exception is there, each header.ts holds nothing but types, interfaces
// and constant values, and code is loaded another way than a static import only by the joins, tooling and the one file
// listed for it. dependency-cruiser reads a file in no part only by its imports, so one that imports nothing and is
// imported by a test alone passes it, and its required rules hold only for a file that is there. dependency-cruiser reads an import() or require() only when
// it names a file, so a computed one is caught here by its text

const core = path.join(import.meta.dirname, '..')
const repo = path.join(core, '..')

type Tables = {
  parts: readonly { part: string, under: string }[]
  arrows: Readonly<Record<string, readonly string[]>>
  headers: readonly string[]
  exceptions: Readonly<Record<string, { may: readonly string[], dynamic?: true, why: string }>>
}
const { parts, arrows, headers, exceptions } = (createRequire(import.meta.url)(path.join(repo, '.dependency-cruiser.cjs')) as { tables: Tables }).tables

const posix = (file: string) => file.split(path.sep).join('/')

// The parts are listed the longest match first
export function partOf(file: string): string | null {
  return parts.find(({ under }) => file === under || file.startsWith(under))?.part ?? null
}

// Each file that loads code another way than a static import, as text, comments read too, which can only flag more
export function loadingProblems(file: string, source: string): string[] {
  const from = partOf(file)
  if (from === 'tooling' || from === 'join' || exceptions[file]?.dynamic === true) return []
  return [/\bimport\s*\(/.test(source) ? `${file}: <dynamic import>` : null, /\brequire\s*\(/.test(source) ? `${file}: <require>` : null]
    .filter(problem => problem !== null)
}

// A constant value: a literal, an array or a plain object of constant values, or one frozen. No call but
// Object.freeze, no method, no getter, nothing computed
type Node = { type: string, [key: string]: unknown }
function constant(node: Node | null): boolean {
  if (node === null) return false
  switch (node.type) {
    case 'Literal':
      return true
    case 'TemplateLiteral':
      return (node.expressions as Node[]).length === 0
    case 'UnaryExpression':
      return node.operator === '-' && constant(node.argument as Node)
    case 'ArrayExpression':
      return (node.elements as (Node | null)[]).every(constant)
    case 'ObjectExpression':
      return (node.properties as Node[]).every(property => property.type === 'Property' && property.kind === 'init' && property.method === false
        && property.computed === false && constant(property.value as Node))
    case 'CallExpression': {
      const callee = node.callee as Node
      const freezes = callee.type === 'MemberExpression' && (callee.object as Node).type === 'Identifier' && (callee.object as Node).name === 'Object'
        && (callee.property as Node).type === 'Identifier' && (callee.property as Node).name === 'freeze' && callee.computed === false
      const args = node.arguments as Node[]
      return freezes && args.length === 1 && constant(args[0])
    }
    default:
      return false
  }
}

// A header holds definitions only: types, interfaces and constant values and imports of types alone. Read
// with its types stripped by Node, which leaves only the code that would run, each in its place, then parsed: every
// statement left must be a const of a constant value
export function headerProblems(file: string, source: string): string[] {
  const problems: string[] = []
  const code = stripTypeScriptTypes(source, { mode: 'strip' })
  const tree = parse(code, { ecmaVersion: 'latest', sourceType: 'module', locations: true }) as unknown as { body: Node[] }
  for (const statement of tree.body) {
    const line = (statement.loc as { start: { line: number } }).start.line
    if (statement.type === 'EmptyStatement') continue
    if (statement.type === 'ImportDeclaration') {
      problems.push(`${file}:${line} imports ${(statement.source as Node).value} for more than its types`)
      continue
    }
    const declaration = statement.type === 'ExportNamedDeclaration' ? statement.declaration as Node | null : statement
    const constants = declaration?.type === 'VariableDeclaration' && declaration.kind === 'const'
      && (declaration.declarations as Node[]).every(each => constant(each.init as Node | null))
    if (!constants) problems.push(`${file}:${line} holds code that runs (${declaration?.type ?? statement.type})`)
  }
  return problems
}

// The shipped files in no part
export function unplaced(files: readonly string[]): string[] {
  return files.filter(file => partOf(file) === null)
}

// The files listed as exceptions that are not in the tree at root, so a new file under an old name can't inherit one
export function missingExceptions(root: string): string[] {
  return Object.keys(exceptions).filter(file => !existsSync(path.join(root, file)))
}

const files = shippedFiles({ kinds: ['ts', 'js'] })

describe('the parts', () => {
  it('has files to check in every part', () => {
    const seen = new Set(files.map(partOf))
    for (const part of Object.keys(arrows).filter(part => part !== 'tooling')) expect(seen, part).toContain(part)
  })

  it('places every shipped file in a part', () => {
    expect(unplaced(files)).toEqual([])
  })

  it('lists as exceptions only files that are there', () => {
    expect(missingExceptions(repo)).toEqual([])
  })

  it('loads code another way than a static import only in the joins and the file listed for it', () => {
    expect(files.flatMap(file => loadingProblems(file, readFileSync(path.join(repo, file), 'utf8')))).toEqual([])
  })

  it('builds one set of open layers in shipped code, the editor page\'s own', () => {
    const files = readdirSync(path.join(repo, 'core'), { recursive: true, encoding: 'utf8' }).map(file => posix(path.join('core', file)))
      .filter(file => /\.(tsx?|js|cjs|mjs)$/.test(file) && !/(^|\/)(node_modules|dist|test)\//.test(file))
    const building = files.flatMap(file => [...readFileSync(path.join(repo, file), 'utf8').matchAll(/\bnew\s+OpenLayers\b|\bextends\s+OpenLayers\b/g)].map(() => file))
    expect(building).toEqual(['core/frontend/editor/page.ts'])
    // Built as the page starts, not by what a part draws
    expect(readFileSync(path.join(repo, 'core/frontend/editor/page.ts'), 'utf8')).toMatch(/^ {2}const openLayers = new OpenLayers\(/m)
  })
})

describe('one header per part, header.ts', () => {
  it.each([...headers])('%s has a header.ts holding definitions only', part => {
    const under = parts.find(entry => entry.part === part)!.under
    const header = path.join(repo, under, 'header.ts')
    expect(headerProblems(`${under}header.ts`, readFileSync(header, 'utf8'))).toEqual([])
  })

  it('leaves no file named seams.ts', () => {
    expect(files.filter(file => file.endsWith('/seams.ts'))).toEqual([])
  })

  it('names no folder utils, helpers, common or misc', () => {
    expect(files.filter(file => /\/(utils|helpers|common|misc)\//.test(file))).toEqual([])
  })
})

describe('the check itself', () => {
  // Planted in a tree of its own, never the repo: a file in no part that imports nothing, imported by a test alone, and
  // an exception's file gone
  it('finds a shipped file in no part and an exception whose file is gone', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'hetu-parts-'))
    try {
      for (const dir of ['core/api', 'core/lib', 'core/sdk', 'core/frontend', 'core/backend', 'core/test']) mkdirSync(path.join(root, dir), { recursive: true })
      mkdirSync(path.join(root, 'core/backend/newpart'))
      writeFileSync(path.join(root, 'core/backend/newpart/x.ts'), 'export const x = 1')
      writeFileSync(path.join(root, 'core/test/x.test.ts'), "import { x } from '../backend/newpart/x.ts'")
      mkdirSync(path.join(root, 'core/backend/runtime'))
      writeFileSync(path.join(root, 'core/backend/runtime/hosts.ts'), 'export const x = 1')
      expect(unplaced(shippedFiles({ kinds: ['ts', 'js'], root }))).toEqual(['core/backend/newpart/x.ts'])
      expect(missingExceptions(root)).toEqual(['core/backend/runtime/utility-child.ts'])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it.each([
    ['core/lib/disk.ts', "const fs = await import('node:fs')", 'core/lib/disk.ts: <dynamic import>'],
    ['core/frontend/trusted/planted.tsx', "const row = await import('./row.tsx')\nexport const view = <p>{row}</p>", 'core/frontend/trusted/planted.tsx: <dynamic import>'],
    ['core/backend/runtime/hosts.ts', 'export const load = (url: string) => import(url)', 'core/backend/runtime/hosts.ts: <dynamic import>'],
    ['core/api/planted.ts', "const fs = await import('node:fs')", 'core/api/planted.ts: <dynamic import>'],
    ['core/api/planted.ts', "const fs = require('fs')", 'core/api/planted.ts: <require>'],
    ['core/backend/router/planted.ts', 'const m = module.require(name)', 'core/backend/router/planted.ts: <require>'],
  ])('refuses %s loading code another way: %j', (file, source, problem) => {
    expect(loadingProblems(file, source)).toEqual([problem])
  })

  it.each([
    ['core/backend/runtime/utility-child.ts', 'importer: url => import(url)'],
    ['core/backend/main.ts', "const m = await import('./late.ts')"],
    ['core/build/planted.ts', "const m = require('x')"],
  ])('lets %s load code another way: %j', (file, source) => {
    expect(loadingProblems(file, source)).toEqual([])
  })

  it.each([
    ['export function f() {}', 'holds code that runs (FunctionDeclaration)'],
    ['export const f = () => 1', 'holds code that runs (VariableDeclaration)'],
    ['export class C {}', 'holds code that runs (ClassDeclaration)'],
    ['export let n = 1', 'holds code that runs (VariableDeclaration)'],
    ['export const o = { f() { return 1 } }', 'holds code that runs (VariableDeclaration)'],
    ['export const o = { get f() { return 1 } }', 'holds code that runs (VariableDeclaration)'],
    ['export const o = Date.now()', 'holds code that runs (VariableDeclaration)'],
    ['export const o = new Map()', 'holds code that runs (VariableDeclaration)'],
    ["export const u = 'http://a', f = () => 1", 'holds code that runs (VariableDeclaration)'],
    ["console.log('x')", 'holds code that runs (ExpressionStatement)'],
    ['if (globalThis.x) {}', 'holds code that runs (IfStatement)'],
    ['export default 1', 'holds code that runs (ExportDefaultDeclaration)'],
    ["export { x } from './x.ts'", 'holds code that runs (ExportNamedDeclaration)'],
    ["import { x } from './x.ts'", 'imports ./x.ts for more than its types'],
  ])('refuses a header that %j', (source, problem) => {
    expect(headerProblems('h/header.ts', source)).toEqual([`h/header.ts:1 ${problem}`])
  })

  it('takes a header of types, interfaces, constant values and imports of types', () => {
    const source = "import type { A } from './a.ts'\nexport type B = { a: A, f: (x: number) => string }\nexport interface C { b: B }\nexport const D = 3\n"
      + "export const E = Object.freeze({ a: Object.freeze(['x'] as const), b: -1, c: `t` })\nexport type { F } from './f.ts'\n"
    expect(headerProblems('h/header.ts', source)).toEqual([])
  })
})
