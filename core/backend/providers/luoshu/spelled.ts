import path from 'node:path'
import type { LuoshuOpening } from '../../../api/policy-jobs.ts'
import { canonical, type Canonical, type NotCanonical } from '../../../lib/canonical.ts'

// The folder the luoshu serves, as it was handed
export type Folder = LuoshuOpening & { folder: string }

// A path as its caller wrote it, the folder its call was prepared under and that folder's real path as it was then
export type Spelled = { text: string, under: Folder, root: string }
// The real path of the notes folder a path was resolved in, with the separator after it
export const rootOf = ({ absolute, relative }: Canonical) => absolute.slice(0, -relative.length)

// A caller's spelling resolved again in the folder its call was prepared under. The folder renamed on the disk with a
// link in its place leads to another one, where nothing of the call belongs
export async function again({ text, under, root }: Spelled): Promise<Canonical | NotCanonical> {
  const found = await canonical(under.folder, text, { dataDir: under.dataDir, installDir: under.installDir })
  return found.ok && rootOf(found) !== root ? { ok: false, code: 'not-granted', rule: 'outside' } : found
}

// What a path is latched by: its folder's real path, so two ways to one folder meet on one latch, and its key in it
export const latchKey = (target: Canonical) => rootOf(target) + target.key

// The to end of a move that only changes the spelling of its note's name: the folder the note is in, then the last name
// as the caller wrote it. The one file keeps its one key
export function respelled(from: Canonical, input: string): Canonical {
  const name = input.slice(input.lastIndexOf('/') + 1)
  const folder = from.relative.slice(0, from.relative.lastIndexOf('/') + 1)
  return { ...from, absolute: path.join(path.dirname(from.absolute), name), relative: folder + name }
}
