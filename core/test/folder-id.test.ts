import { chmod, mkdir, readdir, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { withHash } from '../lib/hashed-file.ts'
import { FolderId } from '../backend/plugins-manager/folder-id.ts'
import { tempBase } from './plugins-manager-fakes.ts'

const bases: string[] = []
afterEach(async () => {
  for (const base of bases.splice(0)) await rm(base, { recursive: true, force: true })
})

async function made() {
  const base = await tempBase()
  bases.push(base)
  const dataDir = path.join(base, 'data')
  const [work, school] = [path.join(base, 'Work'), path.join(base, 'School')]
  for (const dir of [dataDir, work, school]) await mkdir(dir)
  return { base, dataDir, work, school, file: path.join(dataDir, 'folder-key'), ids: new FolderId(dataDir) }
}

describe('the id of a notes folder', () => {
  it('is one for a folder asked twice, across a restart and under another spelling, and says nothing of the path', async () => {
    const { base, dataDir, work, ids } = await made()
    const id = await ids.of(work)
    expect(id).toMatch(/^[0-9a-f]{64}$/)
    expect(await ids.of(work)).toBe(id)
    expect(await new FolderId(dataDir).of(work)).toBe(id)
    await symlink(work, path.join(base, 'link'), 'junction')
    for (const spelled of [path.join(base, 'link'), `${work}${path.sep}`, `${base}${path.sep}School${path.sep}..${path.sep}Work`]) expect(await ids.of(spelled)).toBe(id)
  })

  // Only where the disk takes both spellings for one folder
  it('is one for a folder spelled in another case where the disk holds them for one', async context => {
    const { base, work, ids } = await made()
    const other = path.join(base, 'WORK')
    if (await realpath(other).catch(() => null) === null) return context.skip()
    expect(await ids.of(other)).toBe(await ids.of(work))
  })

  it('is another one for another folder, for a renamed one and under another data folder', async () => {
    const { base, work, school, ids } = await made()
    const id = await ids.of(work)
    expect(await ids.of(school)).not.toBe(id)
    await rename(work, path.join(base, 'Work 2'))
    expect(await ids.of(path.join(base, 'Work 2'))).not.toBe(id)
    await rename(path.join(base, 'Work 2'), work)
    expect(await ids.of(work)).toBe(id)
    expect(await new FolderId((await made()).dataDir).of(work)).not.toBe(id)
  })

  it('is none for a folder with no real path, and makes no key for it', async () => {
    const { base, dataDir, ids } = await made()
    expect(await ids.of(path.join(base, 'gone'))).toBeNull()
    expect(await readdir(dataDir)).toEqual([])
  })

  it('keeps one key for asks made at once, of 32 bytes under a hash line, and leaves no other file', async () => {
    const { dataDir, work, file, ids } = await made()
    const both = await Promise.all([ids.of(work), ids.of(work)])
    expect(both[0]).toBe(both[1])
    expect(await readFile(file, 'latin1')).toMatch(/^[0-9a-f]{64}\n[0-9a-f]{64}\n$/)
    expect(await readdir(dataDir)).toEqual(['folder-key'])
  })

  it.each([
    ['missing', (file: string) => rm(file)],
    ['empty', (file: string) => writeFile(file, '')],
    ['cut short', async (file: string) => writeFile(file, (await readFile(file, 'latin1')).slice(0, 90))],
    ['changed by a byte', async (file: string) => writeFile(file, (await readFile(file, 'latin1')).replace(/^./, first => (first === '0' ? '1' : '0')))],
    ['whole and holds a shorter key', (file: string) => writeFile(file, withHash(Buffer.from('00\n')))],
  ] as const)('gets a new key when the file is %s, kept from then on', async (_why, breaks) => {
    const { dataDir, work, file, ids } = await made()
    const before = await ids.of(work)
    await breaks(file)
    const after = await new FolderId(dataDir).of(work)
    expect(after).toMatch(/^[0-9a-f]{64}$/)
    expect(after).not.toBe(before)
    expect(await new FolderId(dataDir).of(work)).toBe(after)
    expect(await readFile(file, 'latin1')).toMatch(/^[0-9a-f]{64}\n[0-9a-f]{64}\n$/)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('throws while the key can\'t be read and leaves the file, so the id is the one before once it can', async () => {
    const { dataDir, work, file, ids } = await made()
    const id = await ids.of(work)
    await chmod(file, 0o000)
    const later = new FolderId(dataDir)
    await expect(later.of(work)).rejects.toMatchObject({ code: 'EACCES' })
    await chmod(file, 0o600)
    expect(await later.of(work)).toBe(id)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('throws when the key can\'t be written, rather than an id that is gone at the next start', async () => {
    const { dataDir, work, ids } = await made()
    await chmod(dataDir, 0o500)
    await expect(ids.of(work)).rejects.toMatchObject({ code: 'EACCES' })
    await chmod(dataDir, 0o700)
    expect(await ids.of(work)).toMatch(/^[0-9a-f]{64}$/)
  })
})
