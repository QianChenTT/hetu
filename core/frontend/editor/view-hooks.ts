import { keyName } from '../../api/keys.ts'
import type { Drawer } from './bridge.ts'
import type { ViewHooks } from './editor.ts'
import type { Layers } from './layers.ts'
import type { Notes } from './notes.ts'
import type { EditorStore } from './store.ts'

// What the views tell the page: the drawer, the notes, the store and the layers each hear their part. parts answers the
// ones made after the views, read each time a hook runs
export function viewHooks(store: EditorStore, parts: () => { notes: Notes | null, drawer: Drawer | null, layers: Layers | null }, drawRawSoon: () => void, endNotice: (id: string) => void, mac: boolean): ViewHooks {
  return {
    created: instance => {
      parts().drawer?.opened(instance)
      // The notes hold it once this call is over
      queueMicrotask(() => store.noteAt(instance.id, instance.path))
    },
    viewport: (instance, from, to) => parts().drawer?.viewport(instance, from, to),
    // A composition's end lets go the plugins' edits held for the note, then an outside save that waited on it, which
    // goes on even when the drawer's throws
    releaseHeld: instance => {
      try {
        parts().drawer?.releaseHeld(instance)
      } finally {
        parts().notes?.compositionEnded(instance)
      }
    },
    changed: (instance, changes, by, hid) => {
      parts().drawer?.changed(instance, changes, by === 'human')
      if (by !== 'outside') parts().notes?.changed(instance.id)
      if (by === 'human') store.typed(instance.id)
      else if (by === 'plugin') store.noteChanged(instance.id)
      for (const plugin of hid) parts().notes?.edited(instance.id, plugin)
      parts().layers?.schedule()
      drawRawSoon()
    },
    key: (instance, event) => {
      const name = keyName(event, mac)
      const { drawer } = parts()
      return name !== null && drawer !== null && drawer.key(instance, name)
    },
    focused: () => parts().layers?.schedule(),
    link: (instance, hit, human) => parts().drawer?.linkClicked(instance, hit, human),
    // Each plugin's reach to the note is judged again at its new path. A gone or locked notice no longer holds
    moved: instance => {
      parts().drawer?.forget()
      const notice = store.snapshot().notices.get(instance.id)?.kind
      if (notice === 'gone' || notice === 'locked') endNotice(instance.id)
      store.noteAt(instance.id, instance.path)
    },
  }
}
