import '../../frontend/editor/page.ts'
import type { Instance } from '../../frontend/editor/bridge.ts'
import { EditorViews } from '../../frontend/editor/editor.ts'
import { EditorStore } from '../../frontend/editor/store.ts'

// The editor window's own page with one more editor of the test's own over it, whose hooks it records, so a test sees
// what the views tell the drawer of a composition: whether a note composes and when its held edits are let go. For the
// tests alone

const released: string[] = []
const made = new Map<string, Instance>()
const host = document.createElement('div')
Object.assign(host.style, { position: 'fixed', left: '0', top: '0', width: '400px', height: '200px', zIndex: '10', background: 'white' })
document.body.append(host)
const views = new EditorViews(host, new EditorStore(() => null), {
  created: instance => void made.set(instance.id, instance),
  changed() {},
  key: () => false,
  link() {},
  viewport() {},
  releaseHeld: instance => void released.push(instance),
}, '', false)

;(window as unknown as { composePage: unknown }).composePage = {
  // A note of its own in the test's editor, focus in it
  open(id: string, text: string) {
    views.create(id, text)
    views.place(id, { left: 0, top: 0, width: 400, height: 200 })
    views.show(id)
  },
  composing: (id: string) => made.get(id)?.composing() ?? null,
  // As the notes ask it, null once no view holds the note
  viewComposing: (id: string) => views.composing(id),
  text: (id: string) => made.get(id)?.text() ?? null,
  destroy: (id: string) => views.destroy(id),
  released,
}
