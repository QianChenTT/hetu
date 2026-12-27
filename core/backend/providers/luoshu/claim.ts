import { randomBytes } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { lstat, open, rename, unlink, type FileHandle } from 'node:fs/promises'
import path from 'node:path'
import type { ProviderRefusal } from '../../../api/policy-jobs.ts'
import { retried, syncDir } from '../../../lib/disk.ts'
import { TEMP } from './names.ts'

// Landing a file on a name nothing answers to, on a volume with no hard links

const stale = { code: 'stale' } satisfies ProviderRefusal
const lookedAt = (file: string) => lstat(file, { bigint: true }).catch(() => null)
// Where another program's text sits while it is given back. No name the walk at open removes, since after a crash it
// can be the only copy
const keptBeside = (target: string) => path.join(path.dirname(target), `.${path.basename(target)}.${randomBytes(6).toString('hex')}.kept${TEMP}`)

// The file renamed onto a name nothing answers to: the name is claimed by an exclusive create, which fails when
// anything does, then the file is renamed over the claim. hetu's writes to one key wait on each other and no other key
// reaches a claim, so only another program can put text there in between. That answers stale and its text stays: seen
// by a look right before each try of the rename, or after it through the claim's own handle, which still reads the file
// the rename replaced. What is left is a file of its own renamed over the claim between that look and the rename, and
// text still being written through a handle it opened before the rename once hetu has looked
export async function renamedOnto(source: string, target: string): Promise<void> {
  let claim: FileHandle
  try {
    claim = await open(target, 'wx+')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw stale
    throw err
  }
  try {
    const mine = await claim.stat({ bigint: true })
    let sent: BigIntStats
    try {
      sent = await lstat(source, { bigint: true })
      const land = async () => {
        if (!(await stillEmpty(target, mine))) throw stale
        await rename(source, target)
      }
      await land().catch(async err => {
        if (err === stale) throw err
        // Windows and some network volumes refuse a rename over a file held open, so again with the claim closed. No
        // look after the rename is possible then
        await claim.close()
        await retried(land, target)
      })
    } catch (err) {
      // A claim that can't be taken back stays as an empty file at the name, the error of the landing still goes up
      await claimTakenBack(target, mine).catch(() => {})
      throw err
    }
    // Looked at here and not before the rename, which gives a file on FAT another modified time
    const landed = await lookedAt(target)
    // The file has landed, so a claim that can't be looked at is no failure
    const replaced = await claim.stat({ bigint: true }).catch(() => null)
    if (replaced === null || replaced.size === 0n) return
    try {
      if (landed === null || !sameFile(landed, sent)) throw new Error('changed since')
      await givenBack(claim, source, target, landed)
    } catch (err) {
      // No refusal, since the file may have landed
      throw new Error(`text another program wrote at a claimed name could not be put back: ${(err as NodeJS.ErrnoException).code ?? err}`)
    }
    throw stale
  } finally {
    await claim.close()
  }
}

// Whether the name holds the claim with nothing written into it. exFAT and FAT give a file another id once it has text
async function stillEmpty(target: string, claim: BigIntStats): Promise<boolean> {
  const there = await lookedAt(target)
  return there !== null && there.isFile() && there.size === 0n && there.ino === claim.ino && there.dev === claim.dev
}

// By size and file id. On exFAT and FAT an empty file's id changes with its name
const sameFile = (one: BigIntStats, other: BigIntStats) => one.size === other.size && (one.size === 0n || one.ino === other.ino)

// The claim, still empty at the name, renamed aside and removed there, so text that came between the look and the rename is found
// aside and goes back to the name
async function claimTakenBack(target: string, claim: BigIntStats): Promise<void> {
  if (!(await stillEmpty(target, claim))) return
  const aside = keptBeside(target)
  await retried(() => rename(target, aside), target)
  const taken = await lstat(aside, { bigint: true })
  if (taken.isFile() && taken.size === 0n) await retried(() => unlink(aside), aside)
  else await renamedOnto(aside, target)
}

// The text written into a claim the rename replaced, copied out through the claim's handle, then the landed file back
// at the name it came from and the text at the name it was written to
async function givenBack(claim: FileHandle, source: string, target: string, landed: BigIntStats): Promise<void> {
  const kept = keptBeside(target)
  const copy = await open(kept, 'wx')
  try {
    await copied(claim, copy)
  } finally {
    await copy.close()
  }
  // A file written since the landing holds newer text than either and is left
  const there = await lookedAt(target)
  if (there === null || !sameFile(there, landed) || there.mtimeNs !== landed.mtimeNs) throw new Error('changed since')
  await renamedOnto(target, source)
  await renamedOnto(kept, target)
  await syncDir(path.dirname(target))
}

// Everything the file holds, what is written into it while the copy syncs included
async function copied(from: FileHandle, to: FileHandle): Promise<void> {
  const piece = Buffer.alloc(64 * 1024)
  let synced = false
  for (let at = 0; ;) {
    const { bytesRead } = await from.read(piece, 0, piece.length, at)
    if (bytesRead === 0) {
      if (synced) return
      await to.sync()
      synced = true
      continue
    }
    await to.writeFile(piece.subarray(0, bytesRead))
    at += bytesRead
    synced = false
  }
}
