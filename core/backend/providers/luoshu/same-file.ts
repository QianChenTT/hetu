import { createHash } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { lstat, open, type FileHandle } from 'node:fs/promises'
import type { Opened } from '../../../lib/canonical.ts'

// Opening a note to read it: no link at the last name and no wait on a FIFO, where the system has the flags
export const NOTE_READ = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)

const same = (one: Opened, other: Opened) => one.ino === other.ino && one.dev === other.dev

// The hash of a note's bytes read through its open handle a piece at a time, so a large note never sits whole in main
export async function hashOpen(handle: FileHandle): Promise<string> {
  const hash = createHash('sha256')
  const piece = Buffer.alloc(64 * 1024)
  for (let at = 0; ;) {
    const { bytesRead } = await handle.read(piece, 0, piece.length, at)
    if (bytesRead === 0) return hash.digest('hex')
    hash.update(piece.subarray(0, bytesRead))
    at += bytesRead
  }
}

// Whether the name holds the file given, by file id
export async function holds(absolute: string, file: Opened): Promise<boolean> {
  const there = await lstat(absolute, { bigint: true }).catch(() => null)
  return there !== null && same(there, file)
}

// Whether the name holds the file given at the version given, file as it was before that version was hashed. A write in
// place keeps the file id, so a file whose size or modified time differs is hashed again. Only other bytes are a change:
// a program that sets the time or writes the same bytes again made none. All of it through one handle, then the name
// once more, since a note opened by name can be a link where the system has no flag against it
export async function holdsVersion(absolute: string, file: BigIntStats, version: string): Promise<boolean> {
  let handle: FileHandle
  try {
    handle = await open(absolute, NOTE_READ)
  } catch (err) {
    // Gone, or a link by now
    if (['ENOENT', 'ELOOP'].includes((err as NodeJS.ErrnoException).code ?? '')) return false
    throw err
  }
  try {
    const now = await handle.stat({ bigint: true })
    if (!same(now, file)) return false
    const untouched = now.size === file.size && now.mtimeNs === file.mtimeNs
    if (!untouched && await hashOpen(handle) !== version) return false
  } finally {
    await handle.close()
  }
  return holds(absolute, file)
}
