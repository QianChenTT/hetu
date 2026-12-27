import type { BigIntStats } from 'node:fs'
import { lstat, stat } from 'node:fs/promises'
import type { Opened } from '../../../lib/canonical.ts'

// What a name on the disk holds, asked again right before or after hetu acts on it

// The end of every temp file's name
export const TEMP = '.hetu-tmp'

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
