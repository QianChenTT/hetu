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
const keptEnd = () => `.${randomBytes(6).toString('hex')}.kept${TEMP}`
const keptBeside = (target: string) => {
  const end = keptEnd()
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

// The hidden file made empty before anything is claimed, so a disk or a path that has no room for one refuses the call
// while nothing has changed. By random bytes alone where the note's name makes the path too long
async function keptMade(target: string): Promise<string> {
  const named = keptBeside(target)
  const short = path.join(path.dirname(target), keptEnd())
  try {
    await (await open(named, 'wx')).close()
    return named
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENAMETOOLONG') throw err
    await (await open(short, 'wx')).close()
    return short
  }
}

// The hidden file removed unless it holds text. One that can't be stays as a dot file with no text in it
async function emptyRemoved(kept: string): Promise<void> {
  const found = await lookedAt(kept)
  // It holds nothing, so one that can't be removed loses nothing
  if (found?.isFile() && found.size === 0n) await retried(() => unlink(kept), kept).catch(() => {})
}

// The file renamed onto a name nothing answers to: the name is claimed by an exclusive create, which fails when
// anything does, then the file is renamed over the claim. hetu's writes to one key wait on each other. A call under
// another key, as one that writes the visible name of kept text, is refused stale by the claim, so in practice only
// another program can put text there in between. That answers stale and its text stays: seen by a look right before each
// try of the rename, or after it through the claim's own handle, which still reads the file the rename replaced. What is
// left is a file of its own renamed over the claim between that look and the rename, and text still being written
// through a handle it opened before the rename once hetu has looked. longest is what longestBeside gives. version is the hash of a file hetu made
// itself, which has no name to go back to
export async function renamedOnto(source: string, target: string, longest: number, version?: string): Promise<void> {
  const sent = await lstat(source, { bigint: true })
  const kept = await keptMade(target)
  try {
    await landedOver(source, target, kept, sent, longest, version)
  } finally {
    await emptyRemoved(kept)
  }
}

async function landedOver(source: string, target: string, kept: string, sent: BigIntStats, longest: number, version: string | undefined): Promise<void> {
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
      await claimTakenBack(target, mine, kept, longest)
      throw err
    }
    // First the sync of the folder the landing needs anyway, which gives a program that opened the claim before the
    // rename time to write. One that fails is told by the caller's own
    await syncDir(path.dirname(target)).catch(() => {})
    // The file has landed, so a claim that can't be looked at is no failure
    const replaced = await claim.stat({ bigint: true }).catch(() => null)
    if (replaced !== null && replaced.size > 0n && await givenBack(claim, source, target, kept, sent, longest, version)) throw stale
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

const reason = (err: unknown) => {
  const { left, code } = err as { left?: string, code?: string }
  return left ?? code ?? 'no code'
}
// No refusal, since the file may have landed. Says where another program's text is
const told = (where: string, err: unknown) => {
  const text = `text another program wrote at a claimed name ${where}: ${reason(err)}`
  return Object.assign(new Error(text), { left: text })
}
const leftIn = (kept: string, err: unknown) =>
  told(`is ${(err as { cut?: true }).cut ? 'cut short' : 'left'} in ${path.basename(kept)}`, err)
const writtenSince = { code: 'the name was written since' }

// The visible name for text that belongs to the note, with the note's own extension. An extension that leaves no room
// is cut as part of the name. null when no name in that folder fits the path rules
function shownName(target: string, nth: number, longest: number, cut: boolean): string | null {
  const { base, name, ext } = path.parse(target)
  const units = longest - path.dirname(target).length - 1
  const mark = ` (kept by hetu${cut ? ', cut short' : ''}${nth === 1 ? '' : ` ${nth}`})`
  for (const [stem, end] of [[name, mark + ext], [base, mark]]) {
    const start = cutFor(stem, end, units)
    if (start !== '') return start + end
  }
  return null
}

// Text that can't go back to its name, moved from its hidden file to a visible one beside the note, so the person finds
// it. By a rename onto a claimed name, so it replaces nothing, needs no room for a second copy and leaves the text in
// the hidden file until the visible one holds it. Any failure leaves it there. Answers the error that says where it is.
// back says the text is known to have landed at its name again, where a step after that failed
async function madeVisible(kept: string, target: string, longest: number, err: unknown, back = false): Promise<Error> {
  if (back) return told(`was put back at ${path.basename(target)}`, err)
  const found = await lookedAt(kept)
  // Another program moved the folder or the file, so hetu can't tell what became of a copy that held the text
  if (found === null) return told((err as { cut?: true }).cut ? 'is lost' : `was last seen in ${path.basename(kept)}`, err)
  // The copy into it failed at once
  if (found.isFile() && found.size === 0n) return told('is lost', err)
  for (let nth = 1; nth <= SHOWN_NAMES; nth++) {
    const name = shownName(target, nth, longest, (err as { cut?: true }).cut === true)
    if (name === null) break
    const visible = path.join(path.dirname(target), name)
    try {
      await renamedOnto(kept, visible, longest)
      // The rename holds without it, a crash can only bring the hidden name back
      await syncDir(path.dirname(visible)).catch(() => {})
      return leftIn(visible, err)
    } catch (failed) {
      if (failed === stale) continue
      // Another program wrote at the visible name too and hetu says where that text is
      const { left } = failed as { left?: string }
      const both = left === undefined ? err : { ...(err as object), left: `${reason(err)}, and ${left}` }
      // It can fail once the text has landed, when the other program saved over it there
      return (await lookedAt(kept)) === null ? told(`was put in ${path.basename(visible)}`, both) : leftIn(kept, both)
    }
  }
  return leftIn(kept, err)
}

// The claim, still empty at the name, renamed over the empty hidden file and removed there, so text that came between
// the look and the rename is found aside and goes back to the name. A claim that can't be renamed stays as an empty file: an unlink at
// the name could remove a file another program saved over it since the look, which nothing would show
async function claimTakenBack(target: string, claim: BigIntStats, aside: string, longest: number): Promise<void> {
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
    throw await madeVisible(aside, target, longest, err)
  }
}

// The text written into a claim the rename replaced, back at the name it was written to and the landed file back where
// it came from. Copied out first, into the hidden file. false when the file stays landed
async function givenBack(claim: FileHandle, source: string, target: string, kept: string, sent: BigIntStats, longest: number, version: string | undefined): Promise<boolean> {
  let landed = false
  try {
    await copiedInto(kept, claim)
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
    const back = version === undefined ? source : path.join(path.dirname(target), path.basename(kept).slice(0, -keptEnd().length) + keptEnd())
    await renamedOnto(target, back, longest)
    if (await hashAt(back) !== there) {
      // Saved at the name between the look and the rename, so it goes back
      await renamedOnto(back, target, longest).catch(async err => {
        // A move's from end is a visible note already
        throw version === undefined ? leftIn(back, err) : await madeVisible(back, target, longest, err)
      })
      throw writtenSince
    }
    // hetu's own text, which the caller still holds, so one that stays loses nothing
    if (version !== undefined) await unlink(back).catch(() => {})
    await renamedOnto(kept, target, longest)
    landed = true
    await syncDir(path.dirname(target))
    return true
  } catch (err) {
    throw await madeVisible(kept, target, longest, err, landed)
  }
}

// The claim's text in the hidden file. A full disk has no room for a second copy of a text whose file has no name left
// but still takes its room while the claim is open. So a copy that fails is made again from memory with the claim
// closed, which frees that room. When that fails too the file holds a part or nothing, told by cut
async function copiedInto(kept: string, claim: FileHandle): Promise<void> {
  const into = async (write: (copy: FileHandle) => Promise<void>) => {
    const copy = await open(kept, 'w')
    try {
      await write(copy)
    } finally {
      await copy.close()
    }
  }
  try {
    return await into(copy => copied(claim, copy))
  } catch (err) {
    let text: Buffer
    try {
      text = await claim.readFile()
    } catch {
      throw { code: reason(err), cut: true }
    }
    await claim.close()
    await into(async copy => {
      await copy.writeFile(text)
      await copy.sync()
    }).catch(async again => {
      // The whole text is there when only its sync failed
      if ((await lookedAt(kept))?.size !== BigInt(text.length)) throw { code: reason(again), cut: true }
    })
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
