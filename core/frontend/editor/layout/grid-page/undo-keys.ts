import { pressedLetter } from '../../../../api/keys.ts'
import type { GridPage } from './controller.ts'
import { pageLayerHeld } from './mapping.ts'

// The keys that take back what the person did to the windows. Cmd+Z, Ctrl+Z elsewhere than on macOS, takes the last act back
// only while focus is on what is hetu's own: a divider, a strip, a head, a tab or the bar. In the note or any box text is typed
// in it is that text's own, in a view drawn for a plugin it does nothing to the windows, and in a plugin's frame the page never
// hears it. While a divider or a window is held it calls the drag off wherever focus is, as Escape does, and
// takes nothing older back. Escape leaves the map of the windows and the open queue too, once nothing is in hand

type Key = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>

export const isUndo = ({ key, code, ctrlKey, metaKey, shiftKey, altKey }: Key, mac: boolean): boolean =>
  pressedLetter({ key, code }, 'z', 'KeyZ') && !shiftKey && !altKey && (mac ? metaKey && !ctrlKey : ctrlKey && !metaKey)

// The grid's own drawing, which no view is drawn in, the queue's control, the bar and the notes' tabs
const OWN = '[data-grid-room], [data-grid-map], [data-grid-queue], #bar, .hetu-title'

const layoutHas = (target: EventTarget | null) => target instanceof Element && target.closest(OWN) !== null && target.closest('input, textarea, select, [contenteditable]') === null

// drawn runs an act and lays everything over its new box. Heard before the note, any view or any binding
export function watchKeys(grid: GridPage, mac: boolean, drawn: (act: () => void) => void): void {
  window.addEventListener('keydown', event => {
    if (!event.isTrusted) return
    const { dragging, undo, carried, arranging, queue } = grid.snapshot()
    const undoes = isUndo(event, mac)
    const leaves = event.key === 'Escape' && carried === null && (arranging || queue.open) && !pageLayerHeld()
    if (leaves) {
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) drawn(() => (arranging ? grid.arrange(false) : grid.openQueue(false)))
      return
    }
    if (dragging !== null || (carried !== null && !pageLayerHeld()) ? !undoes && event.key !== 'Escape' : !undoes || !undo || !layoutHas(event.target)) return
    event.preventDefault()
    event.stopPropagation()
    // Held on, it takes nothing older back. Where the act takes away what holds focus, focus.ts keeps the held key from the note
    if (!event.repeat) drawn(() => { grid.undo() })
  }, true)
}
