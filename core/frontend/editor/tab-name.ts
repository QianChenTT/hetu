// What a note's tab says of it. The store keeps each open note's name as one string, so a change in any part is a change,
// and the tab and the bar's title each read the part they draw

export type TabName = { path: string, unsaved: boolean, gone: boolean }

// As JSON, since a note's path may hold any character
export function encodeName({ path, unsaved, gone }: TabName): string {
  return JSON.stringify([path, unsaved, gone])
}

export function decodeName(text: string): TabName {
  const [path, unsaved, gone] = JSON.parse(text) as [string, boolean, boolean]
  return { path, unsaved, gone }
}

const fileOf = (path: string) => path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/, '')

// A note's file name as text drawn outside its editor. Control characters and the marks that set the direction of text
// could reorder or hide what is drawn around it, so each is U+FFFD
export const shownName = (path: string) => fileOf(path).replace(/[\p{Cc}\p{Bidi_Control}]/gu, '\ufffd')

// The folder part of a path, with its slash, '' for a note at the top
export function folderOf(path: string): string {
  const at = path.lastIndexOf('/')
  return at < 0 ? '' : path.slice(0, at + 1)
}

export type TabLabel = { path: string, folder: string, file: string, unsaved: boolean, gone: boolean }

// A tab names its note by the file name, the part that tells notes apart. A folder is added only for open notes that share
// a file name, as many of the path's last folders as it takes for them to differ
export function tabLabel(names: ReadonlyMap<string, string>, instance: string): TabLabel | null {
  const text = names.get(instance)
  if (text === undefined) return null
  const name = decodeName(text)
  const file = fileOf(name.path)
  const same = [...names.values()].map(decodeName).filter(other => fileOf(other.path) === file && other.path !== name.path)
  const lastOf = (path: string, take: number) => folderOf(path).split('/').filter(part => part !== '').slice(-take).join('/')
  let folder = ''
  if (same.length > 0) {
    const depth = folderOf(name.path).split('/').length - 1
    for (let take = 1; take <= depth; take++) {
      const tail = lastOf(name.path, take)
      folder = `${tail}/`
      if (same.every(other => lastOf(other.path, take) !== tail)) break
    }
  }
  return { path: name.path, folder, file, unsaved: name.unsaved, gone: name.gone }
}
