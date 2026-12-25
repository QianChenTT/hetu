import type { BigIntStats } from 'node:fs'
import { lstat, open, stat, unlink, type FileHandle } from 'node:fs/promises'
import type { ProviderRefusal } from '../../../api/policy-jobs.ts'
import type { Opened } from '../../../lib/canonical.ts'
import { retried } from '../../../lib/disk.ts'

// What a name on the disk holds, asked again right before or after hetu acts on it

export const absent = (err: unknown) => ['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '')

export const stampFrom = (found: BigIntStats) => `${found.size}:${found.mtimeNs}`

// A file's size and modified time to the nanosecond, null for no file
export async function stampOf(file: string): Promise<string | null> {
  try {
    const found = await stat(file, { bigint: true })
    return found.isFile() ? stampFrom(found) : null
  } catch (err) {
    if (absent(err)) return null
    throw err
  }
}

// The name claimed by an exclusive create, which fails when anything answers to it, then act run over the claim. A
// claim act leaves behind is taken back while the name still holds it. Between the claim and the act only another
// program can change the name, since hetu's writes to one key wait on each other and no other key reaches a claim
export async function claimed(target: string, act: () => Promise<void>): Promise<void> {
  let claim: FileHandle
  try {
    claim = await open(target, 'wx')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw { code: 'stale' } satisfies ProviderRefusal
    throw err
  }
  let mine: Opened
  try {
    mine = await claim.stat({ bigint: true })
  } finally {
    await claim.close()
  }
  try {
    await act()
  } catch (err) {
    // A claim that can't be taken back stays as an empty file at the note's name, the act's error still goes up
    if (await holds(target, mine)) await retried(() => unlink(target), target).catch(() => {})
    throw err
  }
}

// Whether the name holds the file given, by file id
export async function holds(absolute: string, file: Opened): Promise<boolean> {
  const there = await lstat(absolute, { bigint: true }).catch(() => null)
  return there !== null && there.ino === file.ino && there.dev === file.dev
}

// Anything at the name, a link included, which lstat never follows
export async function present(absolute: string): Promise<boolean> {
  try {
    await lstat(absolute)
    return true
  } catch (err) {
    if (absent(err)) return false
    throw err
  }
}

// A regular file at the name itself, never a link put there since prepare and never a folder
export async function isNote(absolute: string): Promise<boolean> {
  try {
    return (await lstat(absolute)).isFile()
  } catch (err) {
    if (absent(err)) return false
    throw err
  }
}
