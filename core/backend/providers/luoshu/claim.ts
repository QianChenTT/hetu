import { randomBytes } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { lstat, open, rename, unlink, type FileHandle } from 'node:fs/promises'
import path from 'node:path'
import type { ProviderRefusal } from '../../../api/policy-jobs.ts'
import { MAX_SCOPE_LENGTH } from '../../../api/scope.ts'
import type { Canonical } from '../../../lib/canonical.ts'
import { retried, syncDir } from '../../../lib/disk.ts'
import { absent, TEMP } from './names.ts'
import { hashOpen, NOTE_READ } from './same-file.ts'

// Landing a file on a name nothing answers to, on a volume with no hard links

const stale = { code: 'stale' } satisfies ProviderRefusal
const lookedAt = (file: string) => lstat(file, { bigint: true }).catch(() => null)
// Where another program's text sits while it is given back or shown. No name the walk at open removes, since after a
// crash it can be the only copy
const keptBeside = (target: string) => {
  const end = `.${randomBytes(6).toString('hex')}.kept${TEMP}`
  return path.join(path.dirname(target), cutFor(`.${path.basename(target)}`, end) + end)
}

// The longest name every system takes: Linux counts bytes, the others UTF-16 units, never more than the bytes
const NAME_BYTES = 255
// How many visible names are tried for one text
const SHOWN_NAMES = 1000

// As much of the text as leaves a name room for its end, cut between characters. Empty when nothing does
function cutFor(text: string, end: string, units = NAME_BYTES): string {
  let cut = ''
  for (const char of text) {
    const name = cut + char + end
    if (Buffer.byteLength(name) > NAME_BYTES || name.length > units) break
    cut += char
  }
  return cut
}

// The longest absolute path a note of the same luoshu may have, by the length a path hetu takes may have
export const longestBeside = (note: Canonical) => note.absolute.length - note.relative.length + MAX_SCOPE_LENGTH

// The file renamed onto a name nothing answers to: the name is claimed by an exclusive create, which fails when
// anything does, then the file is renamed over the claim. hetu's writes to one key wait on each other, no other key
// reaches a claim and a visible name for kept text is no caller's, so in practice only another program can put text
// there in between. That answers stale and its text stays: seen by a look right before each try of the rename, or after
// it through the claim's own handle, which still reads the file the rename replaced. What is left is a file of its own
// renamed over the claim between that look and the rename, and text still being written through a handle it opened
// before the rename once hetu has looked. longest is what longestBeside gives. version is the hash of a file hetu made
// itself, which has no name to go back to
export async function renamedOnto(source: string, target: string, longest: number, version?: string): Promise<void> {
  const sent = await lstat(source, { bigint: true })
  let claim: FileHandle
  try {
    claim = await open(target, 'wx+')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw stale
    throw err
  }
  try {
    const mine = await claim.stat({ bigint: true })
    try {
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
      await claimTakenBack(target, mine, longest)
      throw err
    }
    // First the sync of the folder the landing needs anyway, which gives a program that opened the claim before the
    // rename time to write. One that fails is told by the caller's own
    await syncDir(path.dirname(target)).catch(() => {})
    // The file has landed, so a claim that can't be looked at is no failure
    const replaced = await claim.stat({ bigint: true }).catch(() => null)
    if (replaced !== null && replaced.size > 0n && await givenBack(claim, source, target, sent, longest, version)) throw stale
  } finally {
    await claim.close()
  }
}

// Whether the name holds the claim with nothing written into it. exFAT and FAT give a file another id once it has text
async function stillEmpty(target: string, claim: BigIntStats): Promise<boolean> {
  const there = await lookedAt(target)
  return there !== null && there.isFile() && there.size === 0n && there.ino === claim.ino && there.dev === claim.dev
}

// The hash of what the name holds, null for nothing or a link
async function hashAt(file: string): Promise<string | null> {
  let handle: FileHandle
  try {
    handle = await open(file, NOTE_READ)
  } catch (err) {
    if (absent(err) || (err as NodeJS.ErrnoException).code === 'ELOOP') return null
    throw err
  }
  try {
    return await hashOpen(handle)
  } finally {
    await handle.close()
  }
}

// No refusal, since the file may have landed. Names the file another program's text is in
const leftIn = (kept: string, err: unknown) => {
  const { left, code } = err as { left?: string, code?: string }
  const text = `text another program wrote at a claimed name is left in ${path.basename(kept)}: ${left ?? code ?? 'no code'}`
  return Object.assign(new Error(text), { left: text })
}
const writtenSince = { code: 'the name was written since' }

// The visible name for text that belongs to the note, with the note's own extension. An extension that leaves no room
// is cut as part of the name. null when no name in that folder fits the path rules
function shownName(target: string, nth: number, longest: number): string | null {
  const { base, name, ext } = path.parse(target)
  const units = longest - path.dirname(target).length - 1
  const mark = nth === 1 ? ' (kept by hetu)' : ` (kept by hetu ${nth})`
  for (const [stem, end] of [[name, mark + ext], [base, mark]]) {
    const cut = cutFor(stem, end, units)
    if (cut !== '') return cut + end
  }
  return null
}

// Text that can't go back to its name, moved from its hidden file to a visible one beside the note, so the person finds
// it. By a rename onto a claimed name, so it replaces nothing, needs no room for a second copy and leaves the text in
// the hidden file until the visible one holds it. Any failure leaves it there. Answers the error that names the file
async function shown(kept: string, target: string, longest: number, err: unknown): Promise<Error> {
  // One that is missing or empty holds no text to show, as when the copy into it failed at once
  const found = await lookedAt(kept)
  if (found === null || (found.isFile() && found.size === 0n)) return leftIn(kept, err)
  for (let nth = 1; nth <= SHOWN_NAMES; nth++) {
    const name = shownName(target, nth, longest)
    if (name === null) break
    const visible = path.join(path.dirname(target), name)
    try {
      await renamedOnto(kept, visible, longest)
      // The rename holds without it, a crash can only bring the hidden name back
      await syncDir(path.dirname(visible)).catch(() => {})
      return leftIn(visible, err)
    } catch (failed) {
      if (failed === stale) continue
      // It can fail once the text has landed, when another program wrote at the visible name too
      if ((await lookedAt(kept)) === null) return leftIn(visible, err)
      break
    }
  }
  return leftIn(kept, err)
}

// The claim, still empty at the name, renamed aside and removed there, so text that came between the look and the
// rename is found aside and goes back to the name. A claim that can't be renamed stays as an empty file: an unlink at
// the name could remove a file another program saved over it since the look, which nothing would show
async function claimTakenBack(target: string, claim: BigIntStats, longest: number): Promise<void> {
  const aside = keptBeside(target)
  try {
    if (!(await stillEmpty(target, claim))) return
    await retried(() => rename(target, aside), target)
  } catch {
    return
  }
  try {
    const taken = await lstat(aside, { bigint: true })
    if (!taken.isFile() || taken.size > 0n) return await renamedOnto(aside, target, longest)
  } catch (err) {
    throw await shown(aside, target, longest, err)
  }
  // Empty, so what stays is a dot file with no text in it
  await retried(() => unlink(aside), aside).catch(() => {})
}

// The text written into a claim the rename replaced, back at the name it was written to and the landed file back where
// it came from. Copied out first, under a name nothing removes. false when the file stays landed
async function givenBack(claim: FileHandle, source: string, target: string, sent: BigIntStats, longest: number, version: string | undefined): Promise<boolean> {
  const kept = keptBeside(target)
  try {
    const copy = await open(kept, 'wx')
    try {
      await copied(claim, copy)
    } finally {
      await copy.close()
    }
    const there = await hashAt(target)
    // A moved note has no hash to compare, so its size and file id. On exFAT and FAT an empty file's id changes with
    // its name
    const now = version === undefined ? await lookedAt(target) : sent
    if (now === null || now.size !== sent.size || (sent.size > 0n && now.ino !== sent.ino)) throw writtenSince
    if (there !== null && there === await hashAt(kept)) {
      // The name holds the same text, so the copy goes. The landed file's own bytes are what a volume shows that
      // answers an open handle by its path, other ones a second save of the text by the other program
      await unlink(kept)
      return version !== undefined && there !== version
    }
    // Text saved at the name since the landing is newer and stays there
    if (there === null || (version !== undefined && there !== version)) throw writtenSince
    // A file hetu made goes aside and never to its temp name, which a write and the walk at open remove
    const back = version === undefined ? source : keptBeside(target)
    await renamedOnto(target, back, longest)
    if (await hashAt(back) !== there) {
      // Saved at the name between the look and the rename, so it goes back
      await renamedOnto(back, target, longest).catch(async err => {
        // A move's from end is a visible note already
        throw version === undefined ? leftIn(back, err) : await shown(back, target, longest, err)
      })
      throw writtenSince
    }
    // hetu's own text, which the caller still holds, so one that stays loses nothing
    if (version !== undefined) await unlink(back).catch(() => {})
    await renamedOnto(kept, target, longest)
    await syncDir(path.dirname(target))
    return true
  } catch (err) {
    throw await shown(kept, target, longest, err)
  }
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
