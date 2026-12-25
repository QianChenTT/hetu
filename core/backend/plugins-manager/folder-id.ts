import { createHmac, randomBytes } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import { retried } from '../../lib/disk.ts'
import { checkHash, replaceFile, withHash } from '../../lib/hashed-file.ts'
import { folders } from './folders.ts'

const KEY_BYTES = 32

// How a key file didn't check out: no hash line, bytes changed under it or a body that is no key
export type BrokenKey = 'hash-missing' | 'hash-mismatch' | 'invalid'

// An id of a notes folder for the editor window, which keeps its drafts under it: HMAC-SHA-256 of the folder's real
// path, so two spellings of one folder have one id and a renamed folder has another. The key is random, made once and
// kept in the data folder, so the id says nothing of the path to who doesn't hold the key. Neither is ever recorded
export class FolderId {
  private readonly file: string
  private readonly replaced: (result: BrokenKey) => void
  // The key once it was read or made. A try that failed isn't kept, so the next ask tries again
  private key: Promise<Buffer> | null = null

  // replaced hears how a key that was there didn't check out, once a new one took its place
  constructor(dataDir: string, replaced: (result: BrokenKey) => void) {
    this.file = folders.folderKey(dataDir)
    this.replaced = replaced
  }

  // null for a folder with no real path, one deleted or on a drive that is gone. Throws when no key can be kept: an id
  // under a key that is gone at the next start would hide every draft kept under it
  async of(folder: string): Promise<string | null> {
    const real = await realpath(folder).catch(() => null)
    if (real === null) return null
    this.key ??= this.load().catch(err => {
      this.key = null
      throw err
    })
    return createHmac('sha256', await this.key).update(real).digest('hex')
  }

  // The key as it was kept, the hash line over it as on a state file. A missing or broken file gets a new key. All that
  // costs is that the drafts kept under the ids of the key before no longer match a folder, so a broken one is told. One
  // that can't be read just now is left as it is
  private async load(): Promise<Buffer> {
    const bytes = await retried(() => readFile(this.file), this.file, 'read').catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return null
      throw err
    })
    const checked = bytes === null ? null : checkHash(bytes)
    if (checked !== null && 'body' in checked && checked.body.length === KEY_BYTES * 2 + 1) return Buffer.from(checked.body.toString('latin1').trim(), 'hex')
    const key = randomBytes(KEY_BYTES)
    await replaceFile(this.file, withHash(Buffer.from(`${key.toString('hex')}\n`)))
    if (checked !== null) this.replaced('result' in checked ? checked.result : 'invalid')
    return key
  }
}
