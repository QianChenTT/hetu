import { drawnName } from '../../tab-name.ts'
import { type Arrangement, EDITOR, type Key, windowOf } from '../grid/index.ts'
import type { ViewInfo } from './shapes.ts'

// What the grid says of a view. Its title is a plugin's own text, so it is drawn by the rule a note's name is, and its owner's
// id, which the core checks, stands beside it

// Words of hetu's own, and the names its lines give the note, a window and the queue
const HETU_WORDS: ReadonlySet<string> = new Set([
  'away', 'put away', 'keep', 'close', 'editor', 'the editor', 'note', 'notes', 'the note', 'hetu', 'queue', 'the queue', 'to the queue', 'arrange', 'undo', 'undone', 'windows', 'the edge', 'nothing',
])

// A title as the eye reads it: what nobody sees left out first, so none keeps a letter from its mark, a run of spaces read as
// one, a letter and its mark as one letter and capitals as small ones
const asDrawn = (title: string) => title.replace(/[\p{Default_Ignorable_Code_Point}\p{Cf}]/gu, '').normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase()

// Letters drawn as a plus sign, as the number ten is
const PLUS_LETTERS = /[十〸ᐩ𐊛]/gu
// The dots that read as the one between an owner and a title
const DOTS = /[·•‧∙⋅・･ꞏ\u{2d1}\u{830}\u{a76}\u{1427}\u{16eb}\u{2e31}\u{2e33}\u{10101}\u{1091f}\u{11174}\u{111c7}\u{115c4}\u{116b9}\u{12562}]/u

// Whether a title reads as hetu's own: one of its words, a mark or a count with no letter in it (`+2`, `[+]`), a name with an owner
// before it, or nothing at all. A plus sign has too many look-alikes to list, so any title with no letter but a sign counts
function readsAsHetus(title: string): boolean {
  const drawn = asDrawn(title.normalize('NFKC')).replace(PLUS_LETTERS, '+')
  const words = drawn.replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()
  return drawn === '' || HETU_WORDS.has(words) || (/^\P{L}*$/u.test(drawn) && /[\p{S}\p{P}]/u.test(drawn)) || DOTS.test(drawn)
}

// The one rule for where a title can't stand without its owner: another title among those beside it reads the same, or hetu's own
// words would. A tab, the map, the list behind `+n` and every sentence ask it
export const needsOwner = (title: string, among: readonly string[] = []): boolean => readsAsHetus(title) || among.filter(each => asDrawn(each) === asDrawn(title)).length > 1

// The owner said after a title where there is room for it always, '' when the title is that id already and needs none
export const ownerSaid = (title: string, owner: string, among: readonly string[] = []): string => (title.toLowerCase() === owner.toLowerCase() && !needsOwner(title, among) ? '' : owner)

// A view named in one run of words, the owner's id first as in the views menu
export const fullName = (owner: string, title: string) => `${owner} · ${title}`

// A title in a sentence stands between these two marks, which keep the direction of its text to itself. None is ever in a title, as
// drawnName takes each out, so what is between them is a plugin's and all else hetu's (said.tsx draws the two apart)
const [FROM, TO] = ['\u2068', '\u2069']
export const isolated = (title: string): string => `${FROM}${title}${TO}`

// A sentence cut into hetu's words and the titles in it, in order
export const piecesOf = (sentence: string): { text: string, title: boolean }[] =>
  sentence.split(/(\u2068[^\u2069]*\u2069)/).filter(each => each !== '').map(each => (each.startsWith(FROM) ? { text: each.slice(1, -1), title: true } : { text: each, title: false }))

// Titles in one run of words
export const list = (titles: readonly string[]): string => (titles.length <= 1 ? titles.join('') : `${titles.slice(0, -1).join(', ')} and ${titles.at(-1)}`)

// A window of several names its tabs by their manifests, so no plugin moves them under the pointer
export function titleOf(arrangement: Arrangement, views: ReadonlyMap<Key, ViewInfo>, view: Key): string {
  if (view === EDITOR) return 'Editor'
  const info = views.get(view)
  const tabbed = windowOf(arrangement.root, view)?.tabs !== undefined
  return drawnName((tabbed ? info?.name : info?.title) ?? '')
}

// Every view's title, which one in a sentence is told apart from
export const titlesOf = (arrangement: Arrangement, views: ReadonlyMap<Key, ViewInfo>): string[] => [...views.keys()].map(key => titleOf(arrangement, views, key))

// A view as a label with no marks names it, its owner first where the title needs it
export function named(arrangement: Arrangement, views: ReadonlyMap<Key, ViewInfo>, view: Key, mark: (title: string) => string = title => title): string {
  const title = titleOf(arrangement, views, view)
  if (view === EDITOR) return title
  return needsOwner(title, titlesOf(arrangement, views)) ? fullName(views.get(view)?.owner ?? '', mark(title)) : mark(title)
}

// A view as a sentence names it
export const inWords = (arrangement: Arrangement, views: ReadonlyMap<Key, ViewInfo>, view: Key): string => named(arrangement, views, view, isolated)
