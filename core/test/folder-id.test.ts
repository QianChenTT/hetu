import { chmod, mkdir, readdir, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { retried } from '../lib/disk.ts'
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
  return { base, dataDir, work, school, file: path.join(dataDir, 'folder-key'), ids: new FolderId(dataDir, () => {}) }
}

describe('the id of a notes folder', () => {
  it('is one for a folder asked twice, across a restart and under another spelling, and says nothing of the path', async () => {
    const { base, dataDir, work, ids } = await made()
    const id = await ids.of(work)
    expect(id).toMatch(/^[0-9a-f]{64}$/)
    expect(await ids.of(work)).toBe(id)
    expect(await new FolderId(dataDir, () => {}).of(work)).toBe(id)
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

  // What happens today, not what is wanted: the id is made of the real path, which holds the name as the disk stores it, so
  // drafts kept before such a rename are offered no more though the folder picked still opens under its old spelling
  it('is another one once the folder was renamed in its capitals alone, though the old spelling still opens it', async context => {
    const { base, work, ids } = await made()
    if (await realpath(path.join(base, 'WORK')).catch(() => null) === null) return context.skip()
    const id = await ids.of(work)
    await retried(() => rename(work, path.join(base, 'work')))
    const after = await ids.of(work)
    expect(after).toMatch(/^[0-9a-f]{64}$/)
    expect(after).not.toBe(id)
    await retried(() => rename(path.join(base, 'work'), work))
    expect(await ids.of(work)).toBe(id)
  })

  it('is another one for another folder, for a renamed one and under another data folder', async () => {
    const { base, work, school, ids } = await made()
    const id = await ids.of(work)
    expect(await ids.of(school)).not.toBe(id)
    // Tried again on Windows, where another program can hold a folder for a moment
    await retried(() => rename(work, path.join(base, 'Work 2')))
    expect(await ids.of(path.join(base, 'Work 2'))).not.toBe(id)
    await retried(() => rename(path.join(base, 'Work 2'), work))
    expect(await ids.of(work)).toBe(id)
    expect(await new FolderId((await made()).dataDir, () => {}).of(work)).not.toBe(id)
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
    ['missing', [], (file: string) => rm(file)],
    ['empty', ['hash-missing'], (file: string) => writeFile(file, '')],
    ['cut short', ['hash-missing'], async (file: string) => writeFile(file, (await readFile(file, 'latin1')).slice(0, 90))],
    ['changed by a byte', ['hash-mismatch'], async (file: string) => writeFile(file, (await readFile(file, 'latin1')).replace(/^./, first => (first === '0' ? '1' : '0')))],
    ['whole and holds a shorter key', ['invalid'], (file: string) => writeFile(file, withHash(Buffer.from('00\n')))],
  ] as const)('gets a new key when the file is %s, kept from then on, and says how one that was there didn\'t check out', async (_why, results, breaks) => {
    const { dataDir, work, file, ids } = await made()
    const before = await ids.of(work)
    await breaks(file)
    const said: string[] = []
    const after = await new FolderId(dataDir, result => said.push(result)).of(work)
    expect(after).toMatch(/^[0-9a-f]{64}$/)
    expect(after).not.toBe(before)
    expect(await new FolderId(dataDir, result => said.push(result)).of(work)).toBe(after)
    expect(said).toEqual(results)
    expect(await readFile(file, 'latin1')).toMatch(/^[0-9a-f]{64}\n[0-9a-f]{64}\n$/)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('throws while the key can\'t be read and leaves the file, so the id is the one before once it can', async () => {
    const { dataDir, work, file, ids } = await made()
    const id = await ids.of(work)
    await chmod(file, 0o000)
    const later = new FolderId(dataDir, () => {})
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

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('says nothing of a broken key it could not replace', async () => {
    const { dataDir, work, file } = await made()
    await writeFile(file, '')
    await chmod(dataDir, 0o500)
    const said: string[] = []
    const ids = new FolderId(dataDir, result => said.push(result))
    await expect(ids.of(work)).rejects.toMatchObject({ code: 'EACCES' })
    expect(said).toEqual([])
    await chmod(dataDir, 0o700)
    await ids.of(work)
    expect(said).toEqual(['hash-missing'])
  })
})
