import { readFileSync } from 'node:fs'
import path from 'node:path'
import { parse, type Node } from 'acorn'
import { ancestor, simple } from 'acorn-walk'
import { describe, expect, it } from 'vitest'
import { plainCode } from './plain-code.ts'
import { shippedFiles } from './shipped-files.ts'

// An open call's fields are readonly and tsc fails any write but a cast to Writable<...>, which drops only readonly.
// An owner's setter writes its own field through that cast. Every other cast is a clash: it carries its why on its
// line and is on the list below, so a growing list says the rule needs updating (D-628, D-632). Readonly and Writable
// cover typed writes only, so the router's files also fail an Object.assign on anything but a fresh object and any
// as any or as unknown as, each with its why on its line and on a list of its own

const repo = path.join(import.meta.dirname, '..', '..')
// Every shipped file of core, since a Writable of its own elsewhere is a clash all the same
const files = shippedFiles({ kinds: ['ts'] })
const router = 'core/backend/router/'

// Which step file owns each field of an open call after creation, the router README's table. A field set only in
// admitted is no one's to write. children is open-calls.ts's and only ever changed in place, so it has no setter
export const owners: Readonly<Record<string, string>> = {
  timer: 'open-calls.ts', children: 'open-calls.ts', done: 'open-calls.ts', revoked: 'open-calls.ts', live: 'open-calls.ts',
  gate: 'provide.ts', scope: 'provide.ts', refusedScope: 'provide.ts', judged: 'provide.ts', performing: 'provide.ts',
  callee: 'route.ts', coalesce: 'route.ts',
}

// Each clash as file and its line's text, why included. Empty today
export const clashes: readonly string[] = []

// The files that may call a setter of another step file, by setter. Any other setter stays unexported (D-632)
export const callers: Readonly<Record<string, readonly string[]>> = {
  setScope: ['core/backend/router/route.ts'],
}

// Each loose write in the router as file and its line's text, why included. Empty today
export const loose: readonly string[] = []

export type Cast = { file: string, line: number, text: string, setter: boolean, why: string | null }

type Fn = Node & { type: 'FunctionDeclaration' | 'FunctionExpression' | 'ArrowFunctionExpression', id?: { name: string } | null, params: Node[], body: Node & { body?: Node[] } }
const isFn = (node: Node): node is Fn => ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(node.type)

// One parse of a file for both scans: the tree, whether an offset is inside a comment and the line and text of an offset.
// The plain code keeps every character where it was, so offsets in the source are the tree's
function read(file: string, source: string) {
  const comments: [number, number][] = []
  const program = parse(plainCode(file, source), {
    ecmaVersion: 'latest', sourceType: 'module', locations: true, onComment: (_block, _text, start, end) => comments.push([start, end]),
  })
  const lines = source.split('\n')
  return {
    program,
    inComment: (index: number) => comments.some(([start, end]) => index >= start && index < end),
    lineOf: (index: number) => {
      const line = source.slice(0, index).split('\n').length
      return { line, text: lines[line - 1].trim() }
    },
  }
}

// Each Writable cast in a file. A setter's own write is the one statement of set<Field> in the field's owner, writing
// that field of the setter's first parameter, so a write in a nested function, a loop or beside other code is a clash
export function castsIn(file: string, source: string): Cast[] {
  const { program, inComment, lineOf } = read(file, source)
  const at = [...source.matchAll(/\bWritable</g)].map(match => match.index)
    .filter(index => !inComment(index) && !/\btype\s+$/.test(source.slice(0, index)))
  const setters = new Set<number>()
  ancestor(program, {
    AssignmentExpression(node, _state, above) {
      const left = node.left
      if (left.type !== 'MemberExpression' || left.computed || left.property.type !== 'Identifier') return
      const field = left.property.name
      const index = at.find(index => index >= left.start && index < left.property.start)
      if (index === undefined || !source.startsWith('Writable<Pending>', index)) return
      const depth = above.findLastIndex(isFn)
      if (depth === -1) return
      const fn = above[depth] as Fn
      const declarator = above[depth - 1] as Node & { id?: { name?: string } } | undefined
      const name = fn.id?.name ?? (declarator?.type === 'VariableDeclarator' ? declarator.id?.name : undefined)
      const first = fn.params[0] as Node & { name?: string } | undefined
      const only = fn.body === node || (fn.body.body?.length === 1 && (fn.body.body[0] as Node & { expression?: Node }).expression === node)
      if (owners[field] === path.posix.basename(file) && name === `set${field[0].toUpperCase()}${field.slice(1)}` && only
        && first?.type === 'Identifier' && left.object.type === 'Identifier' && left.object.name === first.name) setters.add(index)
    },
  })
  return at.map(index => {
    const { line, text } = lineOf(index)
    const why = /\/\/ clash:(.*)$/.exec(text)?.[1].trim() ?? null
    return { file, line, text, setter: setters.has(index), why }
  })
}

// What fails: a cast with no why or one under 10 characters, one off the list and a listed one gone from the code
function listProblems(found: readonly Cast[], listed: readonly string[], what: string, tag: string): string[] {
  const problems: string[] = []
  for (const cast of found) {
    const at = `${cast.file}:${cast.line} ${cast.text}`
    if (cast.why === null) problems.push(`${at} ${what} with no // ${tag}: <why>`)
    else if (cast.why.length < 10) problems.push(`${at} has a why under 10 characters`)
    if (!listed.includes(`${cast.file} ${cast.text}`)) problems.push(`${at} is a ${tag} off the list: add it, a growing list says the rule needs updating`)
  }
  for (const entry of listed) {
    if (!found.some(cast => `${cast.file} ${cast.text}` === entry)) problems.push(`${entry} is on the list and no longer in the code: remove the entry`)
  }
  return problems
}

export const clashProblems = (casts: readonly Cast[], listed: readonly string[]): string[] =>
  listProblems(casts.filter(cast => !cast.setter), listed, 'casts to Writable', 'clash')

// Each loose write in a router file: an Object.assign whose first argument is not a fresh object or array, which can
// be a Pending whatever it is called, and each as any or as unknown as, which tsc takes for any type and so for a
// write to a readonly field. Other files are none of this check's
export function looseIn(file: string, source: string): Cast[] {
  if (!file.startsWith(router)) return []
  const { program, inComment, lineOf } = read(file, source)
  const starts = new Set<number>()
  for (const match of source.matchAll(/\bas\s+(?:any\b|unknown\s+as\b)/g)) {
    if (!inComment(match.index)) starts.add(match.index)
  }
  simple(program, {
    CallExpression(node) {
      const { callee } = node
      const first = node.arguments[0]
      if (callee.type !== 'MemberExpression' || callee.computed || callee.object.type !== 'Identifier' || callee.object.name !== 'Object') return
      if (callee.property.type !== 'Identifier' || callee.property.name !== 'assign') return
      if (first !== undefined && (first.type === 'ObjectExpression' || first.type === 'ArrayExpression')) return
      starts.add(node.start)
    },
  })
  // Two writes on one line are one finding, since the list holds the line's text and its one why
  const byLine = new Map<number, Cast>()
  for (const index of [...starts].sort((a, b) => a - b)) {
    const { line, text } = lineOf(index)
    if (!byLine.has(line)) byLine.set(line, { file, line, text, setter: false, why: /\/\/ loose:(.*)$/.exec(text)?.[1].trim() ?? null })
  }
  return [...byLine.values()]
}

export const looseProblems = (found: readonly Cast[], listed: readonly string[]): string[] =>
  listProblems(found, listed, 'writes loosely', 'loose')

// What fails: a file naming another file's exported setter off that setter's list, an exported setter with no list
// and a listed caller that no longer names it. A setter is a router file's set<Name>, a setVariable in core/lib is not
export function setterProblems(sources: ReadonlyMap<string, string>, listed: Readonly<Record<string, readonly string[]>>): string[] {
  const trees = new Map([...sources].map(([file, source]) => [file, parse(plainCode(file, source), { ecmaVersion: 'latest', sourceType: 'module', locations: true })]))
  const exported = new Map<string, string>()
  for (const [file, tree] of trees) {
    if (!file.startsWith(router)) continue
    for (const statement of tree.body) {
      const declared = statement.type === 'ExportNamedDeclaration' ? statement.declaration : null
      if (declared?.type === 'FunctionDeclaration' && /^set[A-Z]/.test(declared.id.name)) exported.set(declared.id.name, file)
    }
  }
  const problems: string[] = []
  const named = new Map<string, Set<string>>()
  for (const [file, tree] of trees) {
    simple(tree, {
      Identifier(node) {
        const owner = exported.get(node.name)
        if (owner === undefined || owner === file) return
        named.set(node.name, (named.get(node.name) ?? new Set()).add(file))
        if (!(listed[node.name] ?? []).includes(file)) problems.push(`${file}:${node.loc!.start.line} calls ${node.name}, a setter of ${owner} off its list`)
      },
    })
  }
  for (const [setter, owner] of exported) {
    if (!Object.hasOwn(listed, setter)) problems.push(`${owner} exports ${setter} with no list of callers: keep it unexported or list them`)
  }
  for (const [setter, files] of Object.entries(listed)) {
    for (const file of files) if (!named.get(setter)?.has(file)) problems.push(`${file} is on ${setter}'s list and no longer calls it: remove it`)
  }
  return [...new Set(problems)]
}

const sources = new Map(files.map(file => [file, readFileSync(path.join(repo, file), 'utf8')]))
const casts = files.flatMap(file => castsIn(file, sources.get(file)!))
const looseFound = files.flatMap(file => looseIn(file, sources.get(file)!))
// The setter callers check reads every shipped file of core, each through read so a sample can plant one
const scanned = (read: (file: string) => string) => new Map(files.map(file => [file, read(file)]))

describe('the casts that drop readonly', () => {
  it('reads every shipped file and finds each owner\'s setters in its owner', () => {
    expect(files).toContain(`${router}context.ts`)
    expect(files.some(file => file.startsWith('core/api/'))).toBe(true)
    const setters = casts.filter(cast => cast.setter).map(cast => `${cast.file.slice(router.length)} ${cast.text}`).sort()
    const expected = Object.entries(owners).filter(([field]) => field !== 'children')
      .map(([field, owner]) => `${owner} (pending as Writable<Pending>).${field} = ${field}`).sort()
    expect(setters).toEqual(expected)
  })

  it('has every clash with its why and on the list', () => {
    expect(clashProblems(casts, clashes)).toEqual([])
  })

  it('has every loose write of the router with its why and on the list', () => {
    expect(looseProblems(looseFound, loose)).toEqual([])
  })

  it('lets a setter be called only by its owner and the files on its list', () => {
    expect(setterProblems(scanned(file => sources.get(file)!), callers)).toEqual([])
  })
})

describe('the clash casts check itself', () => {
  const at = 'core/backend/router/route.ts'
  const problems = (source: string, listed: readonly string[] = [], file = at) => clashProblems(castsIn(file, source), listed)
  const write = '(pending as Writable<Pending>).scope = undefined'
  const offList = (line: number, text: string) => `${at}:${line} ${text} is a clash off the list: add it, a growing list says the rule needs updating`

  it('fails a cast with no why, and lists it', () => {
    expect(problems(write)).toEqual([`${at}:1 ${write} casts to Writable with no // clash: <why>`, offList(1, write)])
  })

  it('fails a cast in a .tsx file, at its own line', () => {
    const file = 'core/frontend/trusted/planted.tsx'
    const source = 'export const View = () => (\n  <p title="a" onClick={() => {\n    (pending as Writable<Pending>).scope = undefined\n  }}>it\'s Writable&lt;x</p>\n)\n'
    expect(clashProblems(castsIn(file, source), [])).toEqual([
      `${file}:3 ${write} casts to Writable with no // clash: <why>`,
      `${file}:3 ${write} is a clash off the list: add it, a growing list says the rule needs updating`,
    ])
  })

  it('fails a why under 10 characters', () => {
    const text = `${write} // clash: short`
    expect(problems(text, [`${at} ${text}`])).toEqual([`${at}:1 ${text} has a why under 10 characters`])
  })

  it('passes a cast with its why once it is listed, and lists it', () => {
    const text = `${write} // clash: only the bus knows which topics went live`
    expect(castsIn(at, `const x = 1\n${text}\n`)).toEqual([{ file: at, line: 2, text, setter: false, why: 'only the bus knows which topics went live' }])
    expect(problems(text)).toEqual([offList(1, text)])
    expect(problems(text, [`${at} ${text}`])).toEqual([])
  })

  it('fails a listed clash gone from the code', () => {
    expect(problems('const x = 1', [`${at} ${write} // clash: only the bus knows`])).toEqual([
      `${at} ${write} // clash: only the bus knows is on the list and no longer in the code: remove the entry`,
    ])
  })

  const setter = 'export function setScope(pending: Pending, scope: Scope | undefined): void {\n  (pending as Writable<Pending>).scope = scope\n}\n'

  it('takes the owner\'s setter writing its own field as no clash', () => {
    expect(problems(setter, [], 'core/backend/router/provide.ts')).toEqual([])
    expect(problems(setter.replace('export function', 'function'), [], 'core/backend/router/provide.ts')).toEqual([])
    expect(problems('const setDone = (pending: Pending) => {\n  (pending as Writable<Pending>).done = true\n}\n', [], 'core/backend/router/open-calls.ts')).toEqual([])
  })

  it.each([
    ['the same setter outside the owner', setter, at],
    ['a setter writing a field its name does not', setter.replace('.scope = scope', '.judged = null'), 'core/backend/router/provide.ts'],
    ['an owner writing its field outside a setter', 'function run(pending: Pending) {\n  (pending as Writable<Pending>).scope = undefined\n}\n', 'core/backend/router/provide.ts'],
    ['a field written by a computed key', 'function setScope(pending: Pending) {\n  (pending as Writable<Pending>)[\'scope\'] = undefined\n}\n', 'core/backend/router/provide.ts'],
    ['a type that names it', 'type Open = Writable<Pending>\n', at],
    ['a cast to another type', 'function setScope(way: Way) {\n  (way as Writable<Way>).scope = undefined\n}\n', 'core/backend/router/provide.ts'],
    ['a write to another call in a loop in a setter', 'function setScope(pending: Pending, scope: Scope) {\n  for (const other of others) { (other as Writable<Pending>).scope = scope }\n}\n', 'core/backend/router/provide.ts'],
    ['a write in an arrow nested in a setter', 'function setScope(pending: Pending, scope: Scope) {\n  others.forEach(() => { (pending as Writable<Pending>).scope = undefined })\n}\n', 'core/backend/router/provide.ts'],
    ['a setter writing a parameter but its first', 'function setScope(first: Pending, pending: Pending) {\n  (pending as Writable<Pending>).scope = undefined\n}\n', 'core/backend/router/provide.ts'],
    ['a setter doing more than its write', 'function setScope(pending: Pending, scope: Scope) {\n  (pending as Writable<Pending>).scope = scope\n  others.push(pending)\n}\n', 'core/backend/router/provide.ts'],
  ])('counts %s as a clash', (_name, source, file) => {
    expect(castsIn(file, source).map(cast => cast.setter)).toEqual([false])
  })

  it.each([
    '// a write outside the owner is a cast to Writable<Pending> with its why\nconst x = 1',
    'export type Writable<T> = { -readonly [K in keyof T]: T[K] }',
    'pending.children.add(child)',
  ])('counts nothing in %j', source => {
    expect(castsIn(at, source)).toEqual([])
  })
})

describe('the loose writes check itself', () => {
  const at = 'core/backend/router/route.ts'
  const found = (source: string, file = at) => looseIn(file, source).map(cast => `${cast.line} ${cast.text}`)

  it.each([
    ['an Object.assign on a variable', 'Object.assign(pending, { scope: undefined })'],
    ['an Object.assign on a call result', 'Object.assign(openOf(id), { done: true })'],
    ['an as any', 'const open = pending as any'],
    ['an as unknown as', 'const open = pending as unknown as { scope: unknown }'],
    ['an Object.assign of spread arguments', 'Object.assign(...args)'],
    ['an Object.assign with no argument', 'Object.assign()'],
    ['a string holding as any', "const note = 'cast it as any'"],
  ])('fails %s with no why, and lists it', (_name, text) => {
    expect(found(`const x = 1\n${text}\n`)).toEqual([`2 ${text}`])
    expect(looseProblems(looseIn(at, text), [])).toEqual([
      `${at}:1 ${text} writes loosely with no // loose: <why>`,
      `${at}:1 ${text} is a loose off the list: add it, a growing list says the rule needs updating`,
    ])
  })

  it('fails a why under 10 characters, passes one once listed and fails a listed one gone', () => {
    const text = 'Object.assign(pending, { done: true }) // loose: short'
    expect(looseProblems(looseIn(at, text), [`${at} ${text}`])).toEqual([`${at}:1 ${text} has a why under 10 characters`])
    const why = 'Object.assign(pending, { done: true }) // loose: the test fake builds a call'
    expect(looseProblems(looseIn(at, why), [`${at} ${why}`])).toEqual([])
    expect(looseProblems(looseIn(at, 'const x = 1'), [`${at} ${why}`])).toEqual([`${at} ${why} is on the list and no longer in the code: remove the entry`])
  })

  it('fails an as and any split across lines, at the line of the as', () => {
    const source = 'const x = 1\nconst open = pending as\n  any\n'
    expect(found(source)).toEqual(['2 const open = pending as'])
    expect(found('const open = pending as\n  unknown as { scope: unknown }')).toEqual(['1 const open = pending as'])
  })

  it('reads two loose writes on one line as one finding with one entry and one why', () => {
    const text = 'const both = [pending as any, other as any] // loose: the fake builds both'
    expect(looseIn(at, text)).toEqual([{ file: at, line: 1, text, setter: false, why: 'the fake builds both' }])
    expect(looseProblems(looseIn(at, text), [`${at} ${text}`])).toEqual([])
    expect(looseProblems(looseIn(at, text.replace(/ \/\/.*/, '')), []).length).toBe(2)
  })

  it('reads a .tsx file of the router at its own line', () => {
    const source = 'export const View = () => (\n  <p>{(pending as any).scope}</p>\n)\n'
    expect(found(source, 'core/backend/router/view.tsx')).toEqual(['2 <p>{(pending as any).scope}</p>'])
  })

  it.each([
    'const copy = Object.assign({}, base, { done: true })',
    'const rows = Object.assign([], rows)',
    '// a write by Object.assign(pending, x) or as any is a loose one\nconst x = 1',
    'const x = value as string',
    'const x = value as unknown',
    'const alias = pending.assign(x)',
    "Object['assign'](pending, x)",
    'const { assign } = Object\nassign(pending, x)',
  ])('counts nothing in %j', source => {
    expect(found(source)).toEqual([])
  })

  it('leaves a file outside the router alone', () => {
    expect(found('Object.assign(pending, {})\nconst x = y as any', 'core/backend/main.ts')).toEqual([])
  })
})

describe('the setter callers check itself', () => {
  const provide = 'core/backend/router/provide.ts'
  const route = 'core/backend/router/route.ts'
  const bus = 'core/backend/router/bus.ts'
  const owner = 'export function setScope(pending: Pending, scope: Scope | undefined): void {}\nfunction setGate() {}\n'
  const calls = "import { setScope } from './provide.ts'\nsetScope(pending, undefined)\n"
  const listed = { setScope: [route] }

  it('passes a listed caller and a setter left unexported', () => {
    expect(setterProblems(new Map([[provide, owner], [route, calls]]), listed)).toEqual([])
  })

  it('fails a caller off the list, an exported setter with no list and a listed caller gone', () => {
    expect(setterProblems(new Map([[provide, owner], [route, calls], [bus, calls]]), listed)).toEqual([`${bus}:2 calls setScope, a setter of ${provide} off its list`])
    expect(setterProblems(new Map([[provide, owner], [route, calls]]), {})).toEqual([
      `${route}:2 calls setScope, a setter of ${provide} off its list`,
      `${provide} exports setScope with no list of callers: keep it unexported or list them`,
    ])
    expect(setterProblems(new Map([[provide, owner], [route, 'const x = 1']]), listed)).toEqual([`${route} is on setScope's list and no longer calls it: remove it`])
  })

  it('reads every shipped file of core, so a caller outside the router fails', () => {
    const outside = 'core/backend/main.ts'
    expect(files).toContain(outside)
    expect(setterProblems(scanned(file => file === outside ? calls : sources.get(file)!), callers)).toEqual([`${outside}:2 calls setScope, a setter of ${provide} off its list`])
  })
})
