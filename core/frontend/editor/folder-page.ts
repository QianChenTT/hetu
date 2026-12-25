import type { Drawer, Instance } from './bridge.ts'
import type { EditorViews } from './editor.ts'
import type { Layers } from './layers.ts'
import type { Notes } from './notes.ts'
import type { FolderPage } from './notes-folder.ts'
import type { RawSource } from './raw.ts'
import type { EditorStore } from './store.ts'

// What the window's name begins with once it holds the notes folder's id
const FOLDER_NAME = 'notes-folder '

// The open notes as the drawer and its plugins see them, none once its folder is being left
export function servedInstances(views: Pick<EditorViews, 'instances'>, notes: Pick<Notes, 'served'>): Instance[] {
  return views.instances().filter(({ id }) => notes.served(id))
}

// What the page does as its notes folder is left and once the next one is read: the plugins hear each note closed, the
// tabs, their names and their notices go, and after a pick that came to nothing they come back. ready is waited on
// before a tab opens by itself, for the arrangement it is placed in
export function folderPage(
  parts: { views: EditorViews, store: EditorStore, notes: Notes, drawer: Drawer, layers: Layers, raw: RawSource, named: { name: string } }, ready: Promise<unknown>, drawRaw: () => void,
): FolderPage {
  const { views, store, notes, drawer, layers, raw, named } = parts
  const reopened = (instance: string, late: boolean) => {
    if (late && drawer.ui.viewInMain()) layers.schedule()
    else if (views.current() === null) views.show(instance, false)
  }
  return {
    current: () => views.current(),
    closed: tabs => {
      for (const { instance } of tabs) {
        drawer.closed(instance)
        store.noteClosed(instance)
      }
      // A tab that stays with its text is closed to the plugins alone
      for (const id of views.ids()) drawer.closed(id)
      layers.schedule()
    },
    arrived: same => {
      for (const instance of servedInstances(views, notes)) drawer.opened(instance)
      if (same) return
      // The note bar speaks of the current note alone, so a tab left behind with its text is the current one
      const [left] = views.ids()
      if (left !== undefined && views.current() === null) views.show(left, false)
      raw.forget()
      if (store.snapshot().layer === 'raw') drawRaw()
    },
    // The tab the human was in is current again. The notes holding drafts open beside whatever they work in, with no
    // focus. The one kept last becomes current only with none current, and one that came late never takes the place of a
    // view in front in main
    reopen: async (tabs, current, still) => {
      await ready
      if (!still()) return
      const now = (await notes.openAgain(tabs)).get(current ?? '')
      if (!still()) return
      if (now !== undefined) reopened(now, false)
      await notes.reopen(reopened)
    },
    // In the window's own name, which a reload keeps, one after a crash too, where the state of its history entry is lost.
    // No plugin's frame reads it, as its origin is another
    remembered: () => (named.name.startsWith(FOLDER_NAME) ? named.name.slice(FOLDER_NAME.length) : null),
    remember: id => { named.name = `${FOLDER_NAME}${id}` },
  }
}
