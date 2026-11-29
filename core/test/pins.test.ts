import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// Each runtime dependency of core is one exact version, the one the lockfile installs

const repo = path.join(import.meta.dirname, '..', '..')
const read = (...file: string[]) => JSON.parse(readFileSync(path.join(repo, ...file), 'utf8'))

type Versions = Readonly<Record<string, string>>
type Lock = { packages: Readonly<Record<string, { version?: string, dependencies?: Versions }>> }

export function pinProblems(dependencies: Versions, lock: Lock): string[] {
  return Object.entries(dependencies).flatMap(([name, asked]) => {
    if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(asked)) return [`${name} asks for ${asked}, not one exact version`]
    const held = (lock.packages[`core/node_modules/${name}`] ?? lock.packages[`node_modules/${name}`])?.version
    if (held !== asked) return [`${name} asks for ${asked} and the lockfile installs ${held ?? 'none'}`]
    const listed = lock.packages.core?.dependencies?.[name]
    return listed === asked ? [] : [`${name} asks for ${asked} and the lockfile lists ${listed ?? 'none'} for core`]
  })
}

describe('the runtime dependencies of core', () => {
  it('are each one exact version, the one the lockfile installs', () => {
    const { dependencies } = read('core', 'package.json')
    expect(Object.keys(dependencies)).toEqual(expect.arrayContaining(['@ariakit/react', 'react', 'react-dom', 'zod']))
    expect(pinProblems(dependencies, read('package-lock.json'))).toEqual([])
  })
})

describe('the pins check itself', () => {
  const lock = (version: string, listed = version): Lock => ({ packages: { core: { dependencies: { zod: listed } }, 'node_modules/zod': { version } } })

  it.each(['^4.6.7', '~4.6.7', '>=4.6.7', '4.6', '4.x', '*', 'latest', '4.6.7 || 4.6.8'])('fails %s', asked => {
    expect(pinProblems({ zod: asked }, lock('4.6.7', asked))).toEqual([`zod asks for ${asked}, not one exact version`])
  })

  it('fails a version the lockfile does not install, one it lists another of and one it has none of', () => {
    expect(pinProblems({ zod: '4.6.7' }, lock('4.6.8', '4.6.7'))).toEqual(['zod asks for 4.6.7 and the lockfile installs 4.6.8'])
    expect(pinProblems({ zod: '4.6.7' }, lock('4.6.7', '^4.6.7'))).toEqual(['zod asks for 4.6.7 and the lockfile lists ^4.6.7 for core'])
    expect(pinProblems({ yauzl: '3.4.0' }, lock('4.6.7'))).toEqual(['yauzl asks for 3.4.0 and the lockfile installs none'])
  })

  it('reads the copy core has of its own before the shared one', () => {
    const own: Lock = { packages: { core: { dependencies: { zod: '4.6.7' } }, 'core/node_modules/zod': { version: '4.6.6' }, 'node_modules/zod': { version: '4.6.7' } } }
    expect(pinProblems({ zod: '4.6.7' }, own)).toEqual(['zod asks for 4.6.7 and the lockfile installs 4.6.6'])
    expect(pinProblems({ zod: '4.6.7' }, lock('4.6.7'))).toEqual([])
  })
})
