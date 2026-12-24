import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { canonical } from '../lib/canonical.ts'

// What another write or program puts at a name right after canonical's realpath found nothing there, once
const racing = { name: '', act: async () => {} }

vi.mock('node:fs/promises', async original => {
  const real = await original<typeof import('node:fs/promises')>()
  return {
    ...real,
    realpath: (async (at: string) => {
      try {
        return await real.realpath(at)
      } catch (err) {
        if (at === racing.name) {
          racing.name = ''
          await racing.act()
        }
        throw err
      }
    }) as typeof real.realpath,
  }
})

let base: string
let root: string

beforeEach(async () => {
  base = await realpath(await mkdtemp(path.join(tmpdir(), 'hetu-canonical-since-')))
  root = path.join(base, 'notes')
  for (const folder of [path.join(root, '.obsidian'), path.join(base, 'outside')]) await mkdir(folder, { recursive: true })
})

afterEach(async () => {
  racing.name = ''
  await rm(base, { recursive: true, force: true })
})

const at = (...names: string[]) => path.join(root, ...names)
const since = (act: () => Promise<unknown>) => Object.assign(racing, { name: at('area'), act })

describe('a name something is put at between the two looks canonical takes at it', () => {
  it('resolves to the folder made there', async () => {
    since(() => mkdir(at('area')))
    expect(await canonical(root, 'area/b.md')).toMatchObject({ ok: true, relative: 'area/b.md', absolute: at('area', 'b.md') })
    expect(racing.name).toBe('')
  })

  it.runIf(process.platform === 'win32' || process.platform === 'darwin')('resolves to the folder made there under another case, by the case it was made in', async () => {
    since(() => mkdir(at('Area')))
    expect(await canonical(root, 'area/b.md')).toMatchObject({ ok: true, relative: 'Area/b.md', absolute: at('Area', 'b.md') })
  })

  it.each([
    ['a missing target', 'unresolved', () => path.join(base, 'nowhere')],
    ['a folder outside', 'outside', () => path.join(base, 'outside')],
    ['the dot folder', 'dot', () => at('.obsidian')],
  ])('is refused when it is a link to %s', async (_what, rule, target) => {
    since(() => symlink(target(), at('area'), 'junction'))
    expect(await canonical(root, 'area/b.md')).toMatchObject({ ok: false, code: 'not-granted', rule })
    expect(racing.name).toBe('')
  })
})
