import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { parse, type Node } from 'acorn'
import { full } from 'acorn-walk'
import { plainCode } from './plain-code.ts'

// What a wait is: a call that sleeps or polls with a time written as a number, or a limit written as a number. A time
// from waits.ts, from another name or computed isn't a bare number. A number of 0 is a yield to the event loop, not a wait
//   delay    setTimeout, sleep, delay or waitForTimeout given a number as its first or second argument
//   poll     until, waitUntil or waitFor given a number after its first argument, such as until(check, 5000)
//   limit    a timeout, testTimeout, hookTimeout, actionTimeout or navigationTimeout property set to a number, which
//            takes Playwright's { timeout: n } and vitest's options and configs
//   body     the number last in it(...), test(...), a describe or a hook, which is that test's limit
// A wait is explained when a comment of at least 10 characters sits on its line or on the comment lines directly above it

export type Wait = { file: string, line: number, text: string, form: 'delay' | 'poll' | 'limit' | 'body', why: string | null }

type Comment = { text: string, start: number, end: number }
type Call = Node & { callee: Node & { name?: string, property?: Node & { name?: string }, object?: Node, callee?: Node }, arguments: Node[] }

const DELAY = new Set(['setTimeout', 'sleep', 'delay', 'waitForTimeout'])
const POLL = new Set(['until', 'waitUntil', 'waitFor'])
const LIMIT = new Set(['timeout', 'testTimeout', 'hookTimeout', 'actionTimeout', 'navigationTimeout'])
const BODY = new Set(['it', 'test', 'describe', 'suite', 'beforeAll', 'afterAll', 'beforeEach', 'afterEach'])

// The number a node writes out of numbers alone, else null
function numberOf(node: Node): number | null {
  const any = node as Node & { value?: unknown, operator?: string, argument?: Node, left?: Node, right?: Node }
  if (node.type === 'Literal') return typeof any.value === 'number' ? any.value : null
  if (node.type === 'UnaryExpression' && (any.operator === '-' || any.operator === '+')) {
    const inner = numberOf(any.argument!)
    return inner === null ? null : any.operator === '-' ? -inner : inner
  }
  if (node.type === 'BinaryExpression') {
    const left = numberOf(any.left!)
    const right = numberOf(any.right!)
    if (left === null || right === null) return null
    return { '+': left + right, '-': left - right, '*': left * right, '/': left / right, '**': left ** right }[any.operator!] ?? null
  }
  return null
}
const written = (node: Node | undefined) => node !== undefined && (numberOf(node) ?? 0) !== 0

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

const plain = (text: string) => text.split('\n').map(line => line.replace(/^\s*\*?\s?/, '').trim()).join(' ').trim()

// Each wait in a file with the why written for it
export function waitsIn(file: string, source: string): Wait[] {
  const comments: Comment[] = []
  const program = parse(plainCode(file, source), {
    ecmaVersion: 'latest', sourceType: 'module', onComment: (_block, text, start, end) => comments.push({ text: plain(text), start, end }),
  })
  const lines = source.split('\n')
  const starts = [0]
  for (const line of lines) starts.push(starts[starts.length - 1] + line.length + 1)
  const lineOf = (offset: number) => starts.findIndex(start => start > offset)
  // A comment on the wait's own line, or the comment lines that end on the line above, each alone on its line
  const whyFor = (offset: number) => {
    const line = lineOf(offset)
    const here = comments.filter(each => lineOf(each.start) === line).map(each => each.text)
    if (here.length > 0) return here.join(' ')
    const above: string[] = []
    for (let up = line - 1; up > 0; up--) {
      const comment = comments.find(each => lineOf(each.end - 1) === up && lines[up - 1].slice(0, each.start - starts[up - 1]).trim() === '')
      if (comment === undefined) break
      above.unshift(comment.text)
      up = lineOf(comment.start)
    }
    return above.length > 0 ? above.join(' ') : null
  }
  const found: Wait[] = []
  const add = (at: Node, form: Wait['form']) => {
    const line = lineOf(at.start)
    found.push({ file, line, text: lines[line - 1].trim(), form, why: whyFor(at.start) })
  }
  full(program, node => {
    if (node.type === 'Property') {
      const { key, value, computed } = node as Node & { key: Node & { name?: string, value?: unknown }, value: Node, computed: boolean }
      const name = computed ? undefined : key.type === 'Identifier' ? key.name : String(key.value)
      if (name !== undefined && LIMIT.has(name) && written(value)) add(value, 'limit')
      return
    }
    if (node.type !== 'CallExpression') return
    const call = node as Call
    const name = nameOf(call.callee)
    const args = call.arguments
    if (name !== undefined && DELAY.has(name)) {
      const number = args.slice(0, 2).find(written)
      if (number !== undefined) add(number, 'delay')
    } else if (name !== undefined && POLL.has(name)) {
      const number = args.slice(1).find(written)
      if (number !== undefined) add(number, 'poll')
    }
    const root = rootOf(call.callee)
    if (root !== undefined && BODY.has(root) && args.length >= 2 && written(args[args.length - 1])) add(args[args.length - 1], 'body')
  })
  return found.sort((a, b) => a.line - b.line)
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

// The waits with no why, by file
export function unexplained(repo: string): Record<string, Wait[]> {
  const found: Record<string, Wait[]> = {}
  for (const file of testFiles(repo)) {
    const bare = waitsIn(file, readFileSync(path.join(repo, file), 'utf8')).filter(each => each.why === null || each.why.length < 10)
    if (bare.length > 0) found[file] = bare
  }
  return found
}
