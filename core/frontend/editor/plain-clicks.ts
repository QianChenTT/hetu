import type { Extension } from '@codemirror/state'
import { EditorView } from '@codemirror/view'

const plain = (event: MouseEvent) => event.button === 0 && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey

// A plain click on what the drawer draws over the note's text, the human's own, pressed and let go over the same one. under
// answers which the event's target is in, act is given the one let go over and the one pressed. The press is taken whole,
// so the caret and focus stay. A change that touched its text between press and release ends it and nothing is done during
// a composition or read-only
export function plainClicks<T extends { from: number, to: number }>(
  under: (view: EditorView, target: EventTarget | null) => T | null, act: (view: EditorView, now: T, pressed: T) => void,
): Extension {
  let pressed: T | null = null
  const ready = (view: EditorView) => !view.compositionStarted && !view.state.readOnly
  return [
    EditorView.domEventHandlers({
      mousedown: (event, view) => {
        pressed = null
        const found = plain(event) ? under(view, event.target) : null
        if (found === null) return false
        if (event.isTrusted && ready(view)) pressed = found
        return true
      },
      click: (event, view) => {
        const held = pressed
        pressed = null
        const now = held !== null && event.isTrusted && plain(event) && ready(view) ? under(view, event.target) : null
        if (held === null || now === null || now.from !== held.from) return false
        act(view, now, held)
        return true
      },
    }),
    EditorView.updateListener.of(({ changes, docChanged }) => {
      if (pressed === null || !docChanged) return
      const { from, to } = pressed
      pressed = changes.touchesRange(from, to) === false ? { ...pressed, from: changes.mapPos(from), to: changes.mapPos(to) } : null
    }),
  ]
}
