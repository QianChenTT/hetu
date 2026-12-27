import { drawnName } from '../../tab-name.ts'
import { type Arrangement, EDITOR, type Key, windowOf } from '../grid/index.ts'
import type { ViewInfo } from './shapes.ts'

// What the grid says of a view. Its title is a plugin's own text, so it is drawn by the rule a note's name is, and its owner's
// id, which the core checks, stands beside it

// Words of hetu's own. A title that is one of them, by a plugin of that very id, still gets its owner said, so no head reads
// as hetu's control twice
const HETU_WORDS: ReadonlySet<string> = new Set(['away', 'put-away', 'keep', 'close', 'editor', 'note', 'notes', 'hetu', 'queue', 'arrange', 'undo'])

// The owner a head says after a title, '' when the title says that id already
export function ownerSaid(title: string, owner: string): string {
  return title.toLowerCase() === owner.toLowerCase() && !HETU_WORDS.has(owner.toLowerCase()) ? '' : owner
}

// A title as the eye reads it: what nobody sees left out first, so none keeps a letter from its mark, a run of spaces read as
// one, a letter and its mark as one letter and capitals as small ones
const asDrawn = (title: string) => title.replace(/[\p{Default_Ignorable_Code_Point}\p{Cf}]/gu, '').normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase()

// Whether more than one of a window's titles reads as this one
export const alikeAmong = (titles: readonly string[], title: string): boolean => titles.filter(each => asDrawn(each) === asDrawn(title)).length > 1

// Whether a title reads as a word or a count of hetu's own: `away`, `+2`, `[+]`
function likeHetus(title: string): boolean {
  const drawn = asDrawn(title.normalize('NFKC'))
  return HETU_WORDS.has(drawn) || /^\P{L}*\+\P{L}*$/u.test(drawn)
}

// Whether a tab says its owner beside its title: where another of the window reads the same, or hetu's own would
export const ownerInTab = (titles: readonly string[], title: string): boolean => alikeAmong(titles, title) || likeHetus(title)

// A view named in one run of words, the owner's id first as in the views menu
export const fullName = (owner: string, title: string) => `${owner} · ${title}`

// Titles in one run of words
export const list = (titles: readonly string[]): string => (titles.length <= 1 ? titles.join('') : `${titles.slice(0, -1).join(', ')} and ${titles.at(-1)}`)

// A window of several names its tabs by their manifests, so no plugin moves them under the pointer
export function titleOf(arrangement: Arrangement, views: ReadonlyMap<Key, ViewInfo>, view: Key): string {
  if (view === EDITOR) return 'Editor'
  const info = views.get(view)
  const tabbed = windowOf(arrangement.root, view)?.tabs !== undefined
  return drawnName((tabbed ? info?.name : info?.title) ?? '')
}
