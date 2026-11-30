import { isolateHistory } from '@codemirror/commands'
import { syntaxTree } from '@codemirror/language'
import type { Extension } from '@codemirror/state'
import { Decoration, EditorView, WidgetType } from '@codemirror/view'
import { placeCaret } from './hidden-rules.ts'
import { type Task, taskAt } from './markdown.ts'

// hetu's own box over a task's marker. A plugin says only where, and what it draws and turns is the note's text

class TaskBox extends WidgetType {
  readonly checked: boolean

  constructor(checked: boolean) {
    super()
    this.checked = checked
  }

  eq(other: TaskBox): boolean {
    return other.checked === this.checked
  }

  toDOM(): HTMLElement {
    const box = document.createElement('span')
    box.className = 'cm-hetu-task'
    box.setAttribute('role', 'checkbox')
    this.updateDOM(box)
    return box
  }

  // The element kept as its box turns
  updateDOM(box: HTMLElement): boolean {
    box.setAttribute('aria-checked', String(this.checked))
    box.textContent = this.checked ? '☑' : '☐'
    return true
  }

  // Its clicks reach the editor
  ignoreEvent(): boolean {
    return false
  }
}

const boxes = [false, true].map(checked => Decoration.replace({ widget: new TaskBox(checked), task: true }))
export const boxOf = (task: Task): Decoration => boxes[Number(task.checked)] as Decoration

// The task whose box the event's target is
export function taskUnder(view: EditorView, target: EventTarget | null): Task | null {
  const box = target instanceof Element ? target.closest<HTMLElement>('.cm-hetu-task') : null
  return box === null ? null : taskAt(syntaxTree(view.state), view.state.doc, view.posAtDOM(box))
}

// The user event of a box turned
export const TURNED = 'input.task'

const plain = (event: MouseEvent) => event.button === 0 && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey

// A plain click on a box, pressed and let go over it, swaps its one character as the human's change. The press is taken
// whole, so the caret and focus stay. A change that touched the task between press and release ends it and nothing turns
// during a composition
export function taskClicks(): Extension {
  let pressed: { from: number, to: number } | null = null
  const ready = (view: EditorView) => !view.compositionStarted && !view.state.readOnly
  return [
    EditorView.domEventHandlers({
      mousedown: (event, view) => {
        pressed = null
        const task = plain(event) ? taskUnder(view, event.target) : null
        if (task === null) return false
        if (event.isTrusted && ready(view)) pressed = task
        return true
      },
      click: (event, view) => {
        const held = pressed
        pressed = null
        const task = held !== null && event.isTrusted && plain(event) && ready(view) ? taskUnder(view, event.target) : null
        if (held === null || task === null || task.from !== held.from) return false
        view.dispatch({
          changes: { from: task.at, to: task.at + 1, insert: task.checked ? ' ' : 'x' },
          // A caret placed after a closing marker stays there
          effects: placeCaret.of(view.state.selection.main.head),
          annotations: isolateHistory.of('full'),
          userEvent: TURNED,
        })
        return true
      },
    }),
    EditorView.updateListener.of(({ changes, docChanged }) => {
      if (pressed === null || !docChanged) return
      const { from, to } = pressed
      pressed = changes.touchesRange(from, to) === false ? { from: changes.mapPos(from), to: changes.mapPos(to) } : null
    }),
  ]
}
