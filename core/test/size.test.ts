import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { shippedFiles } from './shipped-files.ts'
import { sizeExceptions } from './size-exceptions.ts'

// a size ratchet. No shipped file may cross 800 lines and a file on size-exceptions.ts may not cross its own
// cap. ESLint holds the functions and prints its own warning for a file of logic over 400 lines

export const FILE_LIMIT = 800

const core = path.join(import.meta.dirname, '..')
const repo = path.join(core, '..')

// Shipped code: what hetu runs, not its tests, build tooling or the SDK's testing and build helpers
const shipped = () => shippedFiles({ kinds: ['ts', 'js', 'css', 'html'] })

// Lines as wc -l counts them, a last line with no newline included
export function lineCount(source: string): number {
  if (source === '') return 0
  return source.split('\n').length - (source.endsWith('\n') ? 1 : 0)
}

// What fails: a file over 800 lines that isn't listed, a listed file over its cap and a listed file that is gone or
// back under 800, so the list stays honest
export function sizeProblems(lines: ReadonlyMap<string, number>, exceptions: typeof sizeExceptions): string[] {
  const problems: string[] = []
  for (const [file, count] of lines) {
    const listed = exceptions[file]
    if (listed === undefined && count > FILE_LIMIT) problems.push(`${file} has ${count} lines, over ${FILE_LIMIT}`)
    if (listed !== undefined && count > listed.cap) problems.push(`${file} has ${count} lines, over its cap of ${listed.cap}`)
    // The ratchet: a listed file that shrank lowers its cap in the same change, so it can't grow back
    if (listed !== undefined && count < listed.cap && count > FILE_LIMIT) problems.push(`${file} has ${count} lines, under its cap of ${listed.cap}: lower the cap to ${count}`)
  }
  for (const [file, { cap }] of Object.entries(exceptions)) {
    const count = lines.get(file)
    if (count === undefined) problems.push(`${file} is listed with a cap of ${cap} and no longer exists`)
    else if (count <= FILE_LIMIT) problems.push(`${file} has ${count} lines, no more than ${FILE_LIMIT} and is still listed`)
  }
  return problems
}

const files = shipped()
const sources = new Map(files.map(file => [file, readFileSync(path.join(repo, file), 'utf8')]))

describe('the size ratchet', () => {
  it('has files to check in every shipped folder', () => {
    for (const dir of ['core/api/', 'core/lib/', 'core/sdk/', 'core/frontend/', 'core/backend/', 'core/backend/door/']) {
      expect(files.some(file => file.startsWith(dir)), dir).toBe(true)
    }
    expect(files.filter(file => /\/(test|testing)\/|^core\/sdk\/build\/|\.test\.tsx?$/.test(file))).toEqual([])
  })

  it('holds every shipped file to 800 lines, or a listed file to its own cap', () => {
    const lines = new Map([...sources].map(([file, source]) => [file, lineCount(source)]))
    expect(sizeProblems(lines, sizeExceptions)).toEqual([])
  })

  it('gives every exception a cap and a reason', () => {
    for (const [file, { cap, why }] of Object.entries(sizeExceptions)) {
      expect(cap, file).toBeGreaterThan(FILE_LIMIT)
      expect(why.length, file).toBeGreaterThan(0)
    }
  })
})

describe('the size check itself', () => {
  it('counts lines as wc -l does', () => {
    expect(lineCount('')).toBe(0)
    expect(lineCount('a\nb\n')).toBe(2)
    expect(lineCount('a\nb')).toBe(2)
  })

  it('fails a planted file over 800 lines that isn\'t listed', () => {
    expect(sizeProblems(new Map([['core/lib/planted.ts', 801]]), {})).toEqual(['core/lib/planted.ts has 801 lines, over 800'])
    expect(sizeProblems(new Map([['core/lib/planted.ts', 800]]), {})).toEqual([])
  })

  it('fails a listed file that grows past its cap and one that shrank until its cap is lowered to match', () => {
    const listed = { 'core/backend/big.ts': { cap: 900, why: 'a sample' } }
    expect(sizeProblems(new Map([['core/backend/big.ts', 901]]), listed)).toEqual(['core/backend/big.ts has 901 lines, over its cap of 900'])
    expect(sizeProblems(new Map([['core/backend/big.ts', 900]]), listed)).toEqual([])
    expect(sizeProblems(new Map([['core/backend/big.ts', 850]]), listed)).toEqual(['core/backend/big.ts has 850 lines, under its cap of 900: lower the cap to 850'])
  })

  it('fails a listed file that is gone or back under 800', () => {
    const listed = { 'core/backend/big.ts': { cap: 900, why: 'a sample' } }
    expect(sizeProblems(new Map(), listed)).toEqual(['core/backend/big.ts is listed with a cap of 900 and no longer exists'])
    expect(sizeProblems(new Map([['core/backend/big.ts', 700]]), listed)).toEqual(['core/backend/big.ts has 700 lines, no more than 800 and is still listed'])
  })

  it('gives CSS and HTML the 800 line limit', () => {
    expect(sizeProblems(new Map([['core/frontend/editor/shell.css', 801]]), {})).toEqual(['core/frontend/editor/shell.css has 801 lines, over 800'])
    expect(sizeProblems(new Map([['core/frontend/trusted/list.tsx', 801]]), {})).toEqual(['core/frontend/trusted/list.tsx has 801 lines, over 800'])
  })
})
