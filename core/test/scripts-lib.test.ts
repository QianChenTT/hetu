import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writeOrCheck } from '../../scripts/lib.ts'

// What the scripts that generate a page share: write it, or with --check fail when the committed one differs

let folder: string
const said = { log: [] as string[], error: [] as string[] }

beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), 'hetu-generated-'))
  said.log = []
  said.error = []
  vi.spyOn(console, 'log').mockImplementation(line => void said.log.push(line))
  vi.spyOn(console, 'error').mockImplementation(line => void said.error.push(line))
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(folder, { recursive: true, force: true })
})

const run = (check: boolean, problems: string[] = []) => writeOrCheck({ root: folder, file: 'page.md', command: 'npm run page', page: 'one\ntwo\n', problems, check })
const onDisk = () => readFileSync(path.join(folder, 'page.md'), 'utf8')

describe('a generated page', () => {
  it('is written, its problems said and the run passing', () => {
    expect(run(false, ['a name is gone'])).toBe(0)
    expect(onDisk()).toBe('one\ntwo\n')
    expect(said.log).toEqual(['wrote page.md, 3 lines', 'a name is gone'])
  })

  it('passes the check when it matches, whatever its line ends', () => {
    writeFileSync(path.join(folder, 'page.md'), 'one\r\ntwo\r\n')
    expect(run(true)).toBe(0)
    expect(said.error).toEqual([])
  })

  it('fails the check when it differs or is missing, writing nothing', () => {
    expect(run(true)).toBe(1)
    writeFileSync(path.join(folder, 'page.md'), 'old\n')
    expect(run(true)).toBe(1)
    expect(onDisk()).toBe('old\n')
    expect(said.error).toEqual(['page.md is stale: run npm run page', 'page.md is stale: run npm run page'])
  })

  it('fails the check on a problem alone', () => {
    writeFileSync(path.join(folder, 'page.md'), 'one\ntwo\n')
    expect(run(true, ['a name is gone'])).toBe(1)
    expect(said.error).toEqual(['a name is gone'])
  })
})
