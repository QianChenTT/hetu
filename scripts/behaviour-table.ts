// The table of hetu's behaviours and how each was checked, generated from the tests' names so nobody writes a row. Run as
// `node scripts/behaviour-table.ts`, it writes docs/behaviours.md: per part with a fake, a row per behaviour and the
// sides that run it, the real checks core/test/contract/behaviour-parts.ts names, tier 0's other tests and the fakes no
// contract side runs. `--check` writes nothing and fails when the file differs from a fresh run, when a named test is no
// longer collected or when a contract side has no part, listing each. The tests are collected by name, none is run
import { spawnSync } from 'node:child_process'
import { globSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import ts from 'typescript'
import * as z from 'zod'
import { parts, type Part } from '../core/test/contract/behaviour-parts.ts'
import { TEST_FILES } from '../core/test/tier0/vitest.config.ts'
import { writeOrCheck } from './lib.ts'

const repo = path.join(import.meta.dirname, '..')
const contractFolder = 'core/test/contract'
const fakeFolders = ['core/test', 'core/sdk/testing']
const REFUSALS = 'what the fakes refuse'

export type Collected = { name: string, file: string }
export type SourceFile = { file: string, text: string }
export type Fake = { name: string, file: string }

// Plain code-unit order, the same on every system, where a locale's order is not
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
const inFileOrder = (tests: readonly Collected[]) => [...tests].sort((a, b) => byText(a.file, b.file))
const sideOf = (test: Collected) => test.name.split(' > ')[0]!
const titleOf = (test: Collected) => test.name.slice(sideOf(test).length + 3)

// A file as the page names it, from the repo root with forward slashes
export function portable(file: string, root: string, system: path.PlatformPath = path): string {
  return system.relative(root, file).split(system.sep).join('/')
}

const sidesOf = (part: Part) => [part.fake, part.source, part.driven]

function problemsOf(of: readonly Part[], contract: readonly Collected[], tier0: readonly Collected[]): string[] {
  const problems: string[] = []
  const collected = new Set([...contract, ...tier0].map(sideOf))
  const named = new Set(tier0.map(test => test.name))
  for (const part of of) {
    for (const side of sidesOf(part)) if (side !== null && !collected.has(side)) problems.push(`${part.name} names the side \`${side}\`, which collects no test`)
    if (typeof part.checks === 'string') continue
    if (part.checks.length === 0) problems.push(`${part.name} names no tier 0 test, so it says in one line that none is planned`)
    for (const { test } of part.checks) if (!named.has(test)) problems.push(`${part.name} names the tier 0 test \`${test}\`, which tier 0 no longer collects`)
  }
  const known = new Set([REFUSALS, ...of.flatMap(sidesOf)])
  for (const side of new Set(contract.map(sideOf))) {
    if (!known.has(side)) problems.push(`the contract tests collect the side \`${side}\`, which no part of ${contractFolder}/behaviour-parts.ts names`)
  }
  return problems
}

function partLines(part: Part, tests: readonly Collected[]): string[] {
  const titles = sidesOf(part).map(side => new Set(tests.filter(test => sideOf(test) === side).map(titleOf)))
  const rows = [...new Set(titles.flatMap(set => [...set]))]
  const head = (label: string, side: string | null) => (side === null ? label : `${label}: \`${side}\``)
  const lines = [
    `## ${part.name}`, '',
    `| Behaviour | ${head('Fake', part.fake)} | ${head('Real from source', part.source)} | Driven build |`,
    '|---|---|---|---|',
    ...rows.map(title => `| ${title.replaceAll('|', '\\|')} | ${titles.map(set => (set.has(title) ? 'case' : '—')).join(' | ')} |`),
    '', 'Real check planned:', '',
  ]
  if (typeof part.checks === 'string') return [...lines, part.checks, '']
  return [...lines, ...part.checks.map(check => `- \`${check.test}\`: ${check.meets}`), '']
}

// Tier 0's tests that no part names and no driven side holds, under each file
function otherLines(of: readonly Part[], tier0: readonly Collected[]): string[] {
  const named = new Set(of.flatMap(part => (typeof part.checks === 'string' ? [] : part.checks.map(check => check.test))))
  const driven = new Set(of.map(part => part.driven))
  const others = inFileOrder(tier0).filter(test => !named.has(test.name) && !driven.has(sideOf(test)))
  const files = [...new Set(others.map(test => test.file))]
  return files.flatMap(file => [`### ${file}`, '', ...others.filter(test => test.file === file).map(test => `- ${test.name}`), ''])
}

export function render(of: readonly Part[], contract: readonly Collected[], tier0: readonly Collected[], fakes: readonly Fake[]): { page: string, problems: string[] } {
  const tests = [...inFileOrder(contract), ...inFileOrder(tier0)]
  const lines = [
    '# hetu behaviours and how each was checked',
    '',
    'A test name is not a pass: `case` says a test of that name exists on that side, not that it passed. Only a driven run of the packaged build on the current build says something works',
    '',
    'A planned real check names a test that asserts part of a behaviour, not every test that passes through',
    '',
    'Generated by `npm run behaviours` from the tests\' names and `core/test/contract/behaviour-parts.ts`. Do not edit: change the tests or that file, then run it again. `—` is a side with no case for the behaviour',
    '',
    ...of.flatMap(part => partLines(part, tests)),
    '## What the fakes refuse', '',
    ...contract.filter(test => sideOf(test) === REFUSALS).map(test => `- ${titleOf(test)}`),
    '',
    '## What the driven build is asked', '',
    'Tier 0\'s other tests, by file', '',
    ...otherLines(of, tier0),
    '## Fakes with no contract cases', '',
    'Declared in core\'s tests or the SDK\'s testing folder and run by no contract side, so nothing compares them with the part they stand in for. A fake used only inside another fake is listed too', '',
    'A fake is found by its name (`fake` or `memory`, as a function or a class) or by what it implements (a class of an interface of hetu\'s, a function answering an interface with extras for the test). A stand-in with neither, such as a function that only answers an interface, is not listed', '',
    ...fakes.map(fake => `- \`${fake.name}\` in \`${fake.file}\``),
  ]
  return { page: `${lines.join('\n')}\n`, problems: problemsOf(of, contract, tier0) }
}

const parsed = (file: string, text: string) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)

// A function that builds the real part and adds to it, a spy or a fault, is no stand-in
function buildsReal(node: ts.Node): boolean {
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && /^create[A-Z]/.test(node.expression.text)) return true
  return ts.forEachChild(node, buildsReal) === true
}

// A function that stands in for something: named fake, named memory with a declared answer, or a factory whose answer is
// an interface with knobs for the test added, such as Gate & { seen: number[] }
function standsIn(name: string, made: ts.FunctionLikeDeclaration): boolean {
  const type = made.type
  if (/^fake(?=[A-Z0-9_]|s?$)/.test(name) || (/^memory(?=[A-Z0-9_])/.test(name) && type !== undefined)) return true
  return type !== undefined && ts.isIntersectionTypeNode(type) && type.types.some(ts.isTypeReferenceNode)
    && type.types.some(ts.isTypeLiteralNode) && !buildsReal(made)
}

// The names a file imports from packages, a namespace's own name among them
function fromPackages(source: ts.SourceFile): Set<string> {
  const found = new Set<string>()
  for (const node of source.statements) {
    if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier) || node.moduleSpecifier.text.startsWith('.')) continue
    const { name, namedBindings } = node.importClause ?? {}
    if (name !== undefined) found.add(name.text)
    if (namedBindings === undefined) continue
    if (ts.isNamespaceImport(namedBindings)) found.add(namedBindings.name.text)
    else for (const each of namedBindings.elements) found.add(each.name.text)
  }
  return found
}

// A declaration that stands in for something: a function above, a class named fake or memory or one implementing an
// interface of hetu's own. A package's interface, such as fast-check's command, is no part of hetu
export function fakesDeclared(file: string, text: string): string[] {
  const found = new Set<string>()
  const source = parsed(file, text)
  const packaged = fromPackages(source)
  const visit = (node: ts.Node): void => {
    if (ts.isClassDeclaration(node) && node.name !== undefined) {
      const implemented = node.heritageClauses?.some(clause => clause.token === ts.SyntaxKind.ImplementsKeyword
        && clause.types.some(each => !packaged.has(each.expression.getText().split('.')[0]!))) === true
      if (implemented || /^(Fake|Memory)(?=[A-Z0-9_])/.test(node.name.text)) found.add(node.name.text)
    } else if (ts.isFunctionDeclaration(node) && node.name !== undefined) {
      if (standsIn(node.name.text, node)) found.add(node.name.text)
    } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer !== undefined) {
      const made = node.initializer
      if ((ts.isArrowFunction(made) || ts.isFunctionExpression(made)) && standsIn(node.name.text, made)) found.add(node.name.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return [...found].sort(byText)
}

// Each file and name a contract file imports, the file named from the repo root
function importedBy(sides: readonly SourceFile[]): Set<string> {
  const found = new Set<string>()
  for (const { file, text } of sides) {
    for (const node of parsed(file, text).statements) {
      if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) continue
      const from = path.posix.join(path.posix.dirname(file), node.moduleSpecifier.text)
      const named = node.importClause?.namedBindings
      if (named === undefined || !ts.isNamedImports(named)) continue
      for (const each of named.elements) found.add(`${from}#${(each.propertyName ?? each.name).text}`)
    }
  }
  return found
}

// The class each function of a file says it answers with, so an imported fakeCore(): FakeCore runs FakeCore too
function answeredBy(sources: readonly SourceFile[]): Map<string, string> {
  return new Map(sources.flatMap(({ file, text }) => parsed(file, text).statements.flatMap(node => (
    ts.isFunctionDeclaration(node) && node.name !== undefined && node.type !== undefined && ts.isTypeReferenceNode(node.type)
      ? [[`${file}#${node.name.text}`, `${file}#${node.type.typeName.getText()}`] as const] : []))))
}

// The fakes declared in these sources that no contract file runs, by importing them or the factory that makes them. A
// name the SDK's testing index passes on from another file counts for the file that declares it
export function unrunFakes(sources: readonly SourceFile[], sides: readonly SourceFile[]): Fake[] {
  const run = importedBy(sides)
  const answers = answeredBy(sources)
  for (const each of [...run]) run.add(answers.get(each) ?? each)
  const passedOn = importedBy(sources.filter(source => source.file.endsWith('testing/index.ts')))
  const names = new Set([...run].map(each => each.split('#')[1]))
  return [...sources].sort((a, b) => byText(a.file, b.file)).flatMap(({ file, text }) => fakesDeclared(file, text)
    .filter(name => !run.has(`${file}#${name}`) && !(names.has(name) && passedOn.has(`${file}#${name}`)))
    .map(name => ({ name, file })))
}

// The word a call, a chain or a tagged table starts with, such as it in it.each(rows)
function rootOf(node: ts.Expression): string {
  if (ts.isCallExpression(node) || ts.isPropertyAccessExpression(node)) return rootOf(node.expression)
  if (ts.isTaggedTemplateExpression(node)) return rootOf(node.tag)
  return ts.isIdentifier(node) ? node.text : ''
}

// The marks given in a test's options, such as it('a', { skip: true }, f)
function optionMarks(text: string): string[] {
  const found: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ['it', 'test', 'describe'].includes(rootOf(node.expression))) {
      for (const option of node.arguments.filter(ts.isObjectLiteralExpression).flatMap(each => [...each.properties])) {
        const name = option.name?.getText()
        if (name === 'skip' || name === 'todo' || name === 'only') found.push(`{ ${name} }`)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(parsed('test.ts', text))
  return found
}

// A test marked skipped or to do is not collected, so one skipped by system would leave the page differing by system
export function skipMarks(text: string): string[] {
  const chained = [...text.matchAll(/(?<![\w.$])(?:it|test|describe)(?:\.\w+)*?\.(?:skip|skipIf|runIf|todo|only)\b/g)].map(found => found[0])
  return [...chained, ...optionMarks(text)]
}

// The TypeScript files under a folder, from the repo root
function sourcesUnder(folder: string, root = repo): SourceFile[] {
  return readdirSync(path.join(root, folder), { recursive: true, encoding: 'utf8' })
    .map(name => `${folder}/${name.split(path.sep).join('/')}`)
    .filter(file => /\.tsx?$/.test(file))
    .sort(byText)
    .map(file => ({ file, text: readFileSync(path.join(root, file), 'utf8') }))
}

const listing = z.array(z.object({ name: z.string(), file: z.string() }))

export function listedTests(json: string): Collected[] {
  const read = listing.safeParse(JSON.parse(json))
  if (!read.success) throw new Error(`vitest's list of tests has another shape than expected:\n${z.prettifyError(read.error)}`)
  return read.data
}

// Tier 0's test files, the timing among them
export function tier0Files(root = repo): string[] {
  return globSync(TEST_FILES, { cwd: path.join(root, 'core') }).map(file => `core/${file.split(path.sep).join('/')}`).sort(byText)
}

// vitest's own list of the tests in core, each file loaded so the cases made by a function are seen, no test run
function collect(more: readonly string[], env: Record<string, string> = {}): Collected[] {
  const folder = mkdtempSync(path.join(tmpdir(), 'hetu-behaviours-'))
  try {
    const out = path.join(folder, 'tests.json')
    const vitest = path.join(repo, 'node_modules', 'vitest', 'vitest.mjs')
    const clean = { ...process.env }
    delete clean.HETU_TIER0_FIXTURES
    delete clean.HETU_TIER0_TIMING
    const run = spawnSync(process.execPath, [vitest, 'list', '--no-static-parse', `--json=${out}`, ...more], {
      cwd: path.join(repo, 'core'), env: { ...clean, ...env }, encoding: 'utf8',
    })
    if (run.status !== 0) throw new Error(`vitest couldn't list the tests:\n${run.stdout}${run.stderr}`)
    return listedTests(readFileSync(out, 'utf8')).map(test => ({ name: test.name, file: portable(test.file, repo) }))
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

export function generate(): { page: string, problems: string[] } {
  const contract = collect(['test/contract/'])
  const driven = ['--config', 'test/tier0/vitest.config.ts']
  // The timing runs alone and only when asked, so it is listed by a pass of its own
  const tier0 = [...collect(driven), ...collect(driven, { HETU_TIER0_TIMING: '1' })]
  const sides = sourcesUnder(contractFolder)
  const declaring = fakeFolders.flatMap(folder => sourcesUnder(folder)).filter(source => !source.file.startsWith(`${contractFolder}/`))
  const { page, problems } = render(parts, contract, tier0, unrunFakes(declaring, sides))
  const listed = [...sides, ...tier0Files().map(file => ({ file, text: readFileSync(path.join(repo, file), 'utf8') }))]
  const skipped = listed.flatMap(({ file, text }) => skipMarks(text).map(mark => `${file} marks a test with \`${mark}\`, which is not collected, so the table would differ by system`))
  return { page, problems: [...problems, ...skipped] }
}

if (import.meta.main) {
  const { page, problems } = generate()
  process.exitCode = writeOrCheck({ root: repo, file: 'docs/behaviours.md', command: 'npm run behaviours', page, problems, check: process.argv.includes('--check') })
}
