import { actionPathProblem } from '../../api/paths.ts'

// The drafts as the window's storage space holds them: their keys, the list of the paths holding them and what is read
// back, which is data. The notes' work on them is in notes.ts

// edits names the plugins whose edits the text holds, which the save after a Restore names as onBehalf
export type Draft = { path: string, base: string, text: string, at: number, edits: string[] }

// The storage key of the list of the paths holding drafts, since draft keys say nothing of them and no call lists keys
export const LIST = 'listedDrafts'
// The paths the list holds at most, the ones listed last. Each can hold up to four keys, so all of theirs fit the 1024
// of a space beside the window's other keys, and the longest of them within one call
export const MAX_LISTED = 240

// draft and the first 56 hex digits of the SHA-256 of the path: a storage key, one per note, that says nothing a
// listing of the space could read the path from
export async function draftKey(path: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(path)))
  return `draft${[...digest].map(byte => byte.toString(16).padStart(2, '0')).join('').slice(0, 56)}`
}

// Where the draft of a tab whose note left the path is kept, apart from the draft of a note opened at the path since
export function goneKey(path: string): Promise<string> {
  return draftKey(`${path}\u0000gone`)
}

// Where the offers not answered of the key are kept once text was typed over them, the newest last
export const offerKey = (key: string) => `offer${key.slice('draft'.length)}`

// A draft as stored. One kept before drafts named their plugins reads as naming none
function draftOf(value: unknown): Draft | null {
  if (typeof value !== 'object' || value === null) return null
  const { path, base, text, at, edits } = value as Record<string, unknown>
  if (typeof path !== 'string' || typeof base !== 'string' || typeof text !== 'string' || typeof at !== 'number') return null
  const named = Array.isArray(edits) ? edits.filter((plugin): plugin is string => typeof plugin === 'string') : []
  return { path, base, text, at, edits: named }
}

// The drafts stored under a key, the newest last: one under a draft's key, any number under an offer's
export function draftsOf(value: unknown): Draft[] {
  return (Array.isArray(value) ? value : [value]).map(draftOf).filter(draft => draft !== null)
}

// The list as stored: the paths an action takes, the ones listed last up to the cap. Any other value holds none
export function listOf(value: unknown): Set<string> {
  if (!Array.isArray(value)) return new Set()
  const paths = value.filter((path): path is string => typeof path === 'string' && actionPathProblem(path) === null)
  return new Set(paths.slice(-MAX_LISTED))
}
