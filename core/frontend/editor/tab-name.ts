import { disambiguated } from './tab-strip.ts'

// What a note's tab says of it, worked out from every open note's name at once when a name changes, then kept. The tab and
// the bar's title each read the part they draw

export type TabName = { path: string, unsaved: boolean, gone: boolean }

// file and folder as they are drawn, short the file without what its siblings share at its start
export type TabLabel = TabName & { folder: string, file: string, short: string }

// A name as hetu draws one. Control characters and the marks that set the direction of text could reorder or hide what
// stands around it, so each is U+FFFD
export const drawnName = (name: string) => name.replace(/[\p{Cc}\p{Bidi_Control}]/gu, '\ufffd')

// The name a note's tab and the window's title draw: the file name, without .md
export const fileOf = (path: string) => drawnName(path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/, ''))

// The folder part of a path, with its slash, '' for a note at the top
export function folderOf(path: string): string {
  const at = path.lastIndexOf('/')
  return at < 0 ? '' : path.slice(0, at + 1)
}

const lastOf = (path: string, take: number) => folderOf(path).split('/').filter(part => part !== '').slice(-take).join('/')

// As many of the path's last folders as it takes to differ from the others of its file name
function tellingFolder(path: string, others: readonly string[]): string {
  const depth = folderOf(path).split('/').length - 1
  let folder = ''
  for (let take = 1; take <= depth; take++) {
    const tail = lastOf(path, take)
    folder = `${tail}/`
    if (others.every(other => lastOf(other, take) !== tail)) break
  }
  return folder
}

// A tab names its note by the file name, the part that tells notes apart. A folder is added only for open notes that share
// a file name
export function tabLabels(names: ReadonlyMap<string, TabName>): Map<string, TabLabel> {
  const files = [...names.values()].map(name => fileOf(name.path))
  const short = disambiguated(files)
  const paths = new Map<string, string[]>()
  for (const [at, { path }] of [...names.values()].entries()) paths.set(files[at]!, [...paths.get(files[at]!) ?? [], path])
  return new Map([...names].map(([instance, name], at) => {
    const file = files[at]!
    const others = paths.get(file)!.filter(other => other !== name.path)
    const folder = others.length === 0 ? '' : drawnName(tellingFolder(name.path, others))
    return [instance, { ...name, folder, file, short: short[at]! }]
  }))
}
