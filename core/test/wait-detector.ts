import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { parse, type Node } from 'acorn'
import { ancestor, full } from 'acorn-walk'
import { plainCode } from './plain-code.ts'

// What a wait is: a call that sleeps or polls with a time written as a number, or a limit written as a number. A name
// that the file itself declares once as a const bound to a number counts as that number (const HALF = 500). A time from
// waits.ts, from another name or computed isn't a bare number. A number of 0 is a yield to the event loop, not a wait
//   delay       setTimeout, setInterval, sleep, delay, tick, later, wait, pause or waitForTimeout given a number as its first or second
//               argument, and a call to any function of the scanned files that hands its parameter to setTimeout as the
//               delay (a helper such as const nap = ms => new Promise(r => setTimeout(r, ms))), at that parameter
//   poll        until, pollUntil, waitUntil or waitFor given a number after its first argument, such as until(check, 5000)
//   limit       a timeout, testTimeout, hookTimeout, actionTimeout or navigationTimeout property set to a number, which
//               takes Playwright's { timeout: n } and vitest's options and configs, and a deadline built as
//               Date.now() + n or performance.now() + n
//   test-limit  the number last in it(...), test(...), a describe or a hook, which is that test's limit
// A wait is explained when a comment of at least 10 characters sits on its line, on the first line of the call it is in,
// or on the comment lines directly above either. A comment that is only a tool directive (eslint-, @ts-, prettier-ignore,
// istanbul) explains nothing

export type Wait = { file: string, line: number, text: string, form: 'delay' | 'poll' | 'limit' | 'test-limit', why: string | null }

type Comment = { text: string, start: number, end: number }
// The functions of the scanned files that give a parameter to setTimeout as the delay: the name and which parameter
export type Helpers = Map<string, number>
type Call = Node & { callee: Node & { name?: string, property?: Node & { name?: string }, object?: Node, callee?: Node }, arguments: Node[] }

const DELAY = new Set(['setTimeout', 'setInterval', 'sleep', 'delay', 'waitForTimeout', 'tick', 'later', 'wait', 'pause'])
const POLL = new Set(['until', 'waitUntil', 'waitFor', 'pollUntil'])
const LIMIT = new Set(['timeout', 'testTimeout', 'hookTimeout', 'actionTimeout', 'navigationTimeout'])
const TEST = new Set(['it', 'test', 'describe', 'suite', 'beforeAll', 'afterAll', 'beforeEach', 'afterEach'])

// The number a node writes out of numbers alone, else null. A name in consts is the number it is bound to
type Consts = Map<string, number>
function numberOf(node: Node, consts: Consts = new Map()): number | null {
  const any = node as Node & { value?: unknown, operator?: string, argument?: Node, left?: Node, right?: Node, name?: string }
  if (node.type === 'Literal') return typeof any.value === 'number' ? any.value : null
  if (node.type === 'Identifier') return consts.get(any.name!) ?? null
  if (node.type === 'UnaryExpression' && (any.operator === '-' || any.operator === '+')) {
    const inner = numberOf(any.argument!, consts)
    return inner === null ? null : any.operator === '-' ? -inner : inner
  }
  if (node.type === 'BinaryExpression') {
    const left = numberOf(any.left!, consts)
    const right = numberOf(any.right!, consts)
    if (left === null || right === null) return null
    return { '+': left + right, '-': left - right, '*': left * right, '/': left / right, '**': left ** right }[any.operator!] ?? null
  }
  return null
}

// The name a call is made through: setTimeout, or timers.setTimeout's setTimeout
function nameOf(callee: Call['callee']): string | undefined {
  if (callee.type === 'Identifier') return callee.name
  if (callee.type === 'MemberExpression' && callee.property?.type === 'Identifier') return callee.property.name
  return undefined
}

// The name at the root of it.skipIf(x)('a', fn, 5000) or describe.runIf(x)(...): it and describe
function rootOf(callee: Node): string | undefined {
  let at: Node | undefined = callee
  while (at !== undefined) {
    const each = at as Node & { name?: string, object?: Node, callee?: Node }
    if (each.type === 'Identifier') return each.name
    at = each.type === 'MemberExpression' ? each.object : each.type === 'CallExpression' ? each.callee : undefined
  }
  return undefined
}

const DIRECTIVE = /^(eslint-|@ts-|prettier-ignore|istanbul)/
// A comment's words on one line. A tool directive says nothing of the wait, so it is no words
const plain = (text: string) => {
  const words = text.split('\n').map(line => line.replace(/^\s*\*?\s?/, '').trim()).join(' ').trim()
  return DIRECTIVE.test(words) ? '' : words
}

type Parsed = { file: string, source: string, program: Node, comments: Comment[] }

// A file's syntax tree and comments
export function parsed(file: string, source: string): Parsed {
  const comments: Comment[] = []
  const program = parse(plainCode(file, source), {
    ecmaVersion: 'latest', sourceType: 'module', onComment: (_block, text, start, end) => comments.push({ text: plain(text), start, end }),
  })
  return { file, source, program, comments }
}

// Whether a node mentions the identifier anywhere inside it
function mentions(node: Node, name: string): boolean {
  let found = false
  full(node, each => { if (each.type === 'Identifier' && (each as Node & { name: string }).name === name) found = true })
  return found
}

// The names a file declares once, as a const bound to a number written out of numbers alone. A name that is declared any
// other way anywhere in the file (a let, a parameter, a function, an import, a second const of another value) is left
// out, because a use of it could be the other one
export function constsIn(file: Parsed): Consts {
  const consts: Consts = new Map()
  const barred = new Set<string>()
  const names = (pattern: Node | null | undefined, into: string[] = []): string[] => {
    if (pattern === null || pattern === undefined) return into
    const any = pattern as Node & { name?: string, properties?: Node[], elements?: (Node | null)[], argument?: Node, left?: Node, value?: Node }
    if (any.type === 'Identifier') into.push(any.name!)
    else if (any.type === 'ObjectPattern') for (const each of any.properties!) names(each.type === 'Property' ? (each as typeof any).value : each, into)
    else if (any.type === 'ArrayPattern') for (const each of any.elements!) names(each, into)
    else if (any.type === 'RestElement') names(any.argument, into)
    else if (any.type === 'AssignmentPattern') names(any.left, into)
    return into
  }
  const bar = (pattern: Node | null | undefined) => { for (const name of names(pattern)) barred.add(name) }
  full(file.program, node => {
    const any = node as Node & { kind?: string, declarations?: (Node & { id: Node, init?: Node | null })[], params?: Node[], id?: Node | null, param?: Node | null, local?: Node }
    if (node.type === 'VariableDeclaration') {
      for (const each of any.declarations!) {
        const value = each.id.type === 'Identifier' && any.kind === 'const' && each.init ? numberOf(each.init) : null
        if (value === null) { bar(each.id); continue }
        const name = (each.id as Node & { name: string }).name
        if (consts.has(name) && consts.get(name) !== value) barred.add(name)
        consts.set(name, value)
      }
    } else if (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression') {
      for (const param of any.params!) bar(param)
      if (node.type !== 'ArrowFunctionExpression') bar(any.id)
    } else if (node.type === 'ClassDeclaration' || node.type === 'ClassExpression') bar(any.id)
    else if (node.type === 'CatchClause') bar(any.param)
    else if (node.type === 'ImportSpecifier' || node.type === 'ImportDefaultSpecifier' || node.type === 'ImportNamespaceSpecifier') bar(any.local)
  })
  for (const name of barred) consts.delete(name)
  return consts
}

// The functions of a file that give a parameter to setTimeout as its delay, each by the parameter's place. The delay is
// setTimeout's second argument, or its first when it is the promise form setTimeout(ms) of node:timers/promises
export function helpersIn(file: Parsed): Helpers {
  const helpers: Helpers = new Map()
  const check = (name: string, fn: Node & { params: Node[], body: Node }) => {
    fn.params.forEach((param, index) => {
      const id = param.type === 'AssignmentPattern' ? (param as Node & { left: Node }).left : param
      if (id.type !== 'Identifier') return
      const parameter = (id as Node & { name: string }).name
      let hands = false
      full(fn.body, node => {
        if (node.type !== 'CallExpression') return
        const call = node as Call
        if (nameOf(call.callee) !== 'setTimeout') return
        const [first, second] = call.arguments
        if ((second !== undefined && mentions(second, parameter)) || (first?.type === 'Identifier' && mentions(first, parameter))) hands = true
      })
      if (hands && !helpers.has(name)) helpers.set(name, index)
    })
  }
  full(file.program, node => {
    const any = node as Node & { id?: Node & { name: string } | null, init?: Node | null }
    if (node.type === 'FunctionDeclaration' && any.id) check(any.id.name, node as never)
    else if (node.type === 'VariableDeclarator' && any.id?.type === 'Identifier' && any.init && (any.init.type === 'ArrowFunctionExpression' || any.init.type === 'FunctionExpression')) check(any.id.name, any.init as never)
  })
  return helpers
}

// Each wait in a parsed file with the why written for it. The helpers are those of every scanned file, the file's own are
// added to them
export function waitsOf(file: Parsed, others: Helpers = new Map()): Wait[] {
  const { source, comments } = file
  const helpers: Helpers = new Map([...others, ...helpersIn(file)])
  const consts = constsIn(file)
  const written = (node: Node | undefined) => node !== undefined && (numberOf(node, consts) ?? 0) !== 0
  const lines = source.split('\n')
  const starts = [0]
  for (const line of lines) starts.push(starts[starts.length - 1] + line.length + 1)
  const lineOf = (offset: number) => starts.findIndex(start => start > offset)
  // A comment on the offset's own line, or the comment lines that end on the line above, each alone on its line. A
  // directive between them is passed over and says nothing
  const whyAt = (offset: number) => {
    const line = lineOf(offset)
    const here = comments.filter(each => lineOf(each.start) === line && each.text !== '').map(each => each.text)
    if (here.length > 0) return here.join(' ')
    const above: string[] = []
    for (let up = line - 1; up > 0; up--) {
      const comment = comments.find(each => lineOf(each.end - 1) === up && lines[up - 1].slice(0, each.start - starts[up - 1]).trim() === '')
      if (comment === undefined) break
      if (comment.text !== '') above.unshift(comment.text)
      up = lineOf(comment.start)
    }
    return above.length > 0 ? above.join(' ') : null
  }
  const found: Wait[] = []
  // The why of the number's line, else of the first line of the call it is in
  const add = (at: Node, form: Wait['form'], call?: Node) => {
    const line = lineOf(at.start)
    found.push({ file: file.file, line, text: lines[line - 1].trim(), form, why: whyAt(at.start) ?? (call === undefined ? null : whyAt(call.start)) })
  }
  const isNow = (node: Node) => {
    if (node.type !== 'CallExpression') return false
    const callee = (node as Call).callee
    return callee.type === 'MemberExpression' && callee.property?.type === 'Identifier' && callee.property.name === 'now'
      && callee.object?.type === 'Identifier' && ['Date', 'performance'].includes((callee.object as Node & { name: string }).name)
  }
  const call = (node: Node) => {
    const here = node as Call
    const name = nameOf(here.callee)
    const args = here.arguments
    if (name !== undefined && DELAY.has(name)) {
      const number = args.slice(0, 2).find(written)
      if (number !== undefined) add(number, 'delay', here)
    } else if (name !== undefined && POLL.has(name)) {
      const number = args.slice(1).find(written)
      if (number !== undefined) add(number, 'poll', here)
    } else if (name !== undefined && helpers.has(name)) {
      const number = args[helpers.get(name)!]
      if (number !== undefined && written(number)) add(number, 'delay', here)
    }
    const root = rootOf(here.callee)
    if (root !== undefined && TEST.has(root) && args.length >= 2 && written(args[args.length - 1])) add(args[args.length - 1], 'test-limit', here)
  }
  ancestor(file.program as never, {
    Property(node: Node, _state: unknown, up: Node[]) {
      const { key, value, computed } = node as Node & { key: Node & { name?: string, value?: unknown }, value: Node, computed: boolean }
      const name = computed ? undefined : key.type === 'Identifier' ? key.name : String(key.value)
      if (name === undefined || !LIMIT.has(name) || !written(value)) return
      // A property of an object given straight to a call, such as waitFor({ timeout: 2000 }), is explained at the call
      const owner = up[up.length - 3]
      add(value, 'limit', owner?.type === 'CallExpression' && up[up.length - 2].type === 'ObjectExpression' ? owner : undefined)
    },
    BinaryExpression(node: Node) {
      const { operator, left, right } = node as Node & { operator: string, left: Node, right: Node }
      if (operator === '+' && ((isNow(left) && written(right)) || (isNow(right) && written(left)))) add(node, 'limit')
    },
    CallExpression: call as never,
  })
  return found.sort((a, b) => a.line - b.line)
}

// Each wait in a file with the why written for it. Helpers from other files can be given
export function waitsIn(file: string, source: string, others?: Helpers): Wait[] {
  return waitsOf(parsed(file, source), others)
}

// Every ts and tsx file of the tests folder and the vitest config above it, as paths from the repo. The fixtures are
// plugins and sample code the tests read, not tests
export function testFiles(repo: string): string[] {
  const files = ['core/vitest.config.ts']
  const walk = (dir: string) => {
    for (const name of readdirSync(path.join(repo, dir))) {
      const here = `${dir}/${name}`
      if (statSync(path.join(repo, here)).isDirectory()) {
        if (name !== 'node_modules' && name !== 'fixtures') walk(here)
      } else if (/\.tsx?$/.test(name) && !/\.d\.ts$/.test(name)) files.push(here)
    }
  }
  walk('core/test')
  return files.sort()
}

// The waits with no why, by file. Every file is read once for the helpers of all, then each is searched
export function unexplained(repo: string): Record<string, Wait[]> {
  const files = testFiles(repo).map(file => parsed(file, readFileSync(path.join(repo, file), 'utf8')))
  const helpers: Helpers = new Map()
  for (const file of files) for (const [name, index] of helpersIn(file)) if (!helpers.has(name)) helpers.set(name, index)
  const found: Record<string, Wait[]> = {}
  for (const file of files) {
    const bare = waitsOf(file, helpers).filter(each => each.why === null || each.why.length < 10)
    if (bare.length > 0) found[file.file] = bare
  }
  return found
}
