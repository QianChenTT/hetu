import { keepHeldKey } from '../../acts.ts'
import type { GridPage } from './controller.ts'

// The keys that take back what the person did to the windows. Cmd+Z, Ctrl+Z elsewhere than on macOS, takes the last act back
// while focus is on what hetu draws itself: a divider, a strip, a head, a tab, the bar. In the note or any box text is typed in
// it is that text's own, and in a plugin's frame the page never hears it. While a divider is held it calls the drag off
// wherever focus is, as Escape does, and takes nothing older back

type Key = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>

export const isUndo = ({ key, ctrlKey, metaKey, shiftKey, altKey }: Key, mac: boolean): boolean =>
  key.toLowerCase() === 'z' && !shiftKey && !altKey && (mac ? metaKey && !ctrlKey : ctrlKey && !metaKey)

// Whether text can be typed where focus is, or a dialog of hetu's own is open there
const typesIn = (target: EventTarget | null) => target instanceof Element && target.closest('input, textarea, select, [contenteditable], .cm-editor, #page-layers') !== null

// drawn runs an act and lays everything over its new box. Heard before the note, any view or any binding
export function watchKeys(grid: GridPage, mac: boolean, drawn: (act: () => void) => void): void {
  window.addEventListener('keydown', event => {
    if (!event.isTrusted) return
    const { dragging, undo } = grid.snapshot()
    const undoes = isUndo(event, mac)
    if (dragging !== null ? !undoes && event.key !== 'Escape' : !undoes || !undo || typesIn(event.target)) return
    event.preventDefault()
    event.stopPropagation()
    if (event.repeat) return
    drawn(() => { grid.undo() })
    // Held on, it takes nothing older back, in the note either
    keepHeldKey()
  }, true)
}
