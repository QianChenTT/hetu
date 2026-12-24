import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { fakesDeclared, listedTests, portable, render, skipMarks, tier0Files, unrunFakes, type Collected } from '../../scripts/behaviour-table.ts'
import type { Part } from './contract/behaviour-parts.ts'

// The generator behind docs/behaviours.md and its check: the rows read from the tests' names, the real checks named beside
// the contract cases and the fakes no contract side runs, all on names and sources given here

const test = (name: string, file = 'core/test/contract/a.test.ts'): Collected => ({ name, file })
const tier0 = (name: string, file = 'core/test/tier0/a.real.test.ts') => test(name, file)

const parts: Part[] = [
  { name: 'storage', fake: 'MemoryStorage', source: 'the storage module', driven: null, checks: [{ test: 'drafts > are kept', meets: 'one value read back' }] },
  { name: 'lock', fake: 'memoryLock', source: 'the lock module', driven: null, checks: 'No tier 0 test takes a lock, none is planned' },
  { name: 'drawer', fake: 'FakeDrawer', source: null, driven: 'the drawer on the driven build', checks: 'none' },
]
const contract = [
  test('MemoryStorage > keeps a value'), test('MemoryStorage > refuses a | pipe'), test('the storage module > keeps a value'),
  test('memoryLock > locks'), test('the lock module > locks'), test('FakeDrawer > opens'),
  test('what the fakes refuse > ModeGate refuses a snapshot'),
]
const driven = [
  tier0('the drawer on the driven build > opens'), tier0('the drawer on the driven build > only here'), tier0('drafts > are kept'),
  tier0('zed > last', 'core/test/tier0/z.real.test.ts'), tier0('notes > save', 'core/test/tier0/journeys/notes.real.test.ts'),
]
const made = (given: { parts?: Part[], contract?: Collected[], tier0?: Collected[] } = {}) =>
  render(given.parts ?? parts, given.contract ?? contract, given.tier0 ?? driven, [{ name: 'FakeLog', file: 'core/test/fakes.ts' }])

describe('the behaviour table', () => {
  it('has a row per behaviour with each side that lacks the case visibly empty', () => {
    const { page, problems } = made()
    expect(problems).toEqual([])
    expect(page).toContain('| Behaviour | Fake: `MemoryStorage` | Real from source: `the storage module` | Driven build |')
    expect(page).toContain('| keeps a value | case | case | — |')
    expect(page).toContain('| refuses a \\| pipe | case | — | — |')
    expect(page).toContain('| opens | case | — | case |')
    expect(page).toContain('| only here | — | — | case |')
  })

  it('says at its top that a name is not a pass', () => {
    expect(made().page.split('\n').slice(0, 5).join('\n')).toContain('A test name is not a pass')
  })

  it('says how a fake is found and what a planned check names', () => {
    const { page } = made()
    expect(page.split('## storage')[0]).toContain('A planned real check names a test that asserts part of a behaviour, not every test that passes through')
    expect(page.split('## Fakes with no contract cases')[1]).toContain('A fake is found by its name')
    expect(page.split('## Fakes with no contract cases')[1]).toContain('by what it implements')
  })

  it('lists under each part its real checks with what they meet, or its line that none is planned', () => {
    const { page } = made()
    expect(page).toContain('- `drafts > are kept`: one value read back')
    expect(page).toContain('No tier 0 test takes a lock, none is planned')
  })

  it('lists tier 0\'s other tests by file, leaving out the named ones and the driven sides', () => {
    const rest = made().page.split('## What the driven build is asked')[1]!.split('\n## ')[0]!
    expect(rest).toContain('### core/test/tier0/journeys/notes.real.test.ts\n\n- notes > save')
    expect(rest).toContain('- zed > last')
    expect(rest).not.toContain('drafts > are kept')
    expect(rest).not.toContain('only here')
    expect(rest.indexOf('journeys/notes')).toBeLessThan(rest.indexOf('z.real'))
  })

  it('lists what the fakes refuse and the fakes with no contract cases, and no counts', () => {
    const { page } = made()
    expect(page).toContain('- ModeGate refuses a snapshot')
    expect(page).toContain('- `FakeLog` in `core/test/fakes.ts`')
  })

  it('writes the same page whatever order the files were collected in', () => {
    expect(made({ tier0: [...driven].sort((a, b) => b.file.localeCompare(a.file)) }).page).toBe(made().page)
  })

  it('fails on a named tier 0 test no longer collected', () => {
    expect(made({ tier0: driven.filter(each => each.name !== 'drafts > are kept') }).problems)
      .toEqual(['storage names the tier 0 test `drafts > are kept`, which tier 0 no longer collects'])
  })

  it('fails on a side that collects no test and a contract side no part names', () => {
    expect(made({ contract: [...contract.filter(each => !each.name.startsWith('the lock module')), test('MemoryBus > sends')] }).problems).toEqual([
      'lock names the side `the lock module`, which collects no test',
      'the contract tests collect the side `MemoryBus`, which no part of core/test/contract/behaviour-parts.ts names',
    ])
  })

  it('fails on a part with an empty list of checks', () => {
    expect(made({ parts: [{ ...parts[0]!, checks: [] }, ...parts.slice(1)] }).problems)
      .toEqual(['storage names no tier 0 test, so it says in one line that none is planned'])
  })
})

describe('the fakes found in code', () => {
  const source = [
    'export class MemoryBus {}', 'class FakePort {}', 'export class ModeGate implements Gate {}', 'function fakeLater() {}',
    'function fakes() {}', 'export const fakeDoor = (x: string) => x', 'export function allowAll(): Gate & { seen: number[] } {}',
    'const fake = core()', 'export type FakeState = 1', 'export function harness(): void {}', 'export class Faker {}',
    'it("x", () => { class FakeWindow {} ; class FakeWindow {} })',
    // The real part with a spy on it, and a number about the machine's memory
    'function spied(): Gate & { seen: number[] } { return Object.assign(createGate(), { seen: [] }) }',
    'export const memoryWait = (ms: number) => ms', 'export function memoryBus(): { send: () => void } {}',
  ].join('\n')

  it('are the declarations named fake or memory, a class implementing an interface and a factory of an interface with knobs', () => {
    expect(fakesDeclared('a.ts', source)).toEqual(['FakePort', 'FakeWindow', 'MemoryBus', 'ModeGate', 'allowAll', 'fakeDoor', 'fakeLater', 'fakes', 'memoryBus'])
  })

  it('leave out a class of a package\'s interface, which stands in for no part of hetu, unless named a fake', () => {
    const source = "import * as fc from 'fast-check'\nimport { type Port } from 'electron'\nimport { type Gate } from '../api/gate.ts'\n"
      + 'class Command implements fc.AsyncCommand<M, R> {}\nclass Wire implements Port {}\nclass FakeWire implements Port {}\nclass Open implements Gate {}\nclass Both implements Port, Gate {}'
    expect(fakesDeclared('a.ts', source)).toEqual(['Both', 'FakeWire', 'Open'])
  })

  it('leave out the class an imported factory answers with, not the other fakes used inside it', () => {
    const sources = [{ file: 'core/sdk/testing/index.ts', text: 'class FakeTable implements T {}\nexport class FakeCore {}\nexport function fakeCore(): FakeCore { new FakeTable() }' }]
    const sides = [{ file: 'core/test/contract/a.test.ts', text: "import { fakeCore } from '../../sdk/testing/index.ts'" }]
    expect(unrunFakes(sources, sides)).toEqual([{ name: 'FakeTable', file: 'core/sdk/testing/index.ts' }])
  })

  it('leave out what a contract file imports from the file declaring it, not one of the same name elsewhere', () => {
    const sources = [{ file: 'core/sdk/testing/index.ts', text: 'export function fakeCore() {}' }, { file: 'core/test/editor-fakes.ts', text: 'export function fakeCore() {}' }]
    const sides = [{ file: 'core/test/contract/drawer.test.ts', text: "import { fakeCore } from '../../sdk/testing/index.ts'" }]
    expect(unrunFakes(sources, sides)).toEqual([{ name: 'fakeCore', file: 'core/test/editor-fakes.ts' }])
  })
})

describe('the list of tests vitest writes', () => {
  it('is read as a name and a file each, whatever else it says', () => {
    expect(listedTests('[{"name":"a > b","file":"/r/a.test.ts","projectName":"x"}]')).toEqual([{ name: 'a > b', file: '/r/a.test.ts' }])
  })

  it('throws saying what was wrong when it has another shape', () => {
    expect(() => listedTests('[{"name":"a > b"}]')).toThrow(/vitest's list of tests[\s\S]*file/)
    expect(() => listedTests('{}')).toThrow(/vitest's list of tests[\s\S]*array/)
  })
})

describe('the same output on every system', () => {
  it('reads tier 0\'s test files by the patterns of its own config, the timing among them and no fixture', () => {
    const files = tier0Files()
    expect(files).toContain('core/test/tier0/timing.real.test.ts')
    expect(files.some(file => file.startsWith('core/test/tier0/journeys/'))).toBe(true)
    expect(files.filter(file => file.includes('/fixtures/') || !file.endsWith('.real.test.ts'))).toEqual([])
    expect(files).toEqual([...files].sort())
  })

  it('names a file with forward slashes from the repo root', () => {
    expect(portable('C:\\repo\\core\\test\\a.test.ts', 'C:\\repo', path.win32)).toBe('core/test/a.test.ts')
    expect(portable('/repo/core/test/a.test.ts', '/repo', path.posix)).toBe('core/test/a.test.ts')
  })

  it('catches a test marked skipped, which is not collected, so the table would differ by system', () => {
    const text = "it.skipIf(win)('a', f)\ndescribe.skip('b', f)\ntest.runIf(x)('c', f)\nit.todo('d')\nit.each([1])('e', f)\ncontext.skip('for memory')"
    expect(skipMarks(text)).toEqual(['it.skipIf', 'describe.skip', 'test.runIf', 'it.todo'])
  })

  it.each(['skip', 'todo', 'only'])('catches %s given in a test\'s options', option => {
    expect(skipMarks(`it('a', { ${option}: true }, f)`)).toEqual([`{ ${option} }`])
    expect(skipMarks(`describe('b', { timeout: 1, ${option} }, f)`)).toEqual([`{ ${option} }`])
    expect(skipMarks(`test.each([1])('c %s', { ${option}: win }, f)`)).toEqual([`{ ${option} }`])
  })

  it('takes no other object for a test\'s options', () => {
    expect(skipMarks("it('a', { timeout: 1 }, () => open({ only: true }))\nit.each([{ skip: 1 }])('b', f)\nrun({ todo: 1 })")).toEqual([])
  })
})
