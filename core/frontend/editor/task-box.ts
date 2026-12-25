import { isolateHistory } from '@codemirror/commands'
import { syntaxTree } from '@codemirror/language'
import type { EditorState, Extension } from '@codemirror/state'
import { Decoration, type EditorView, ViewPlugin, type ViewUpdate, WidgetType } from '@codemirror/view'
import { placeCaret } from './hidden-rules.ts'
import { type Task, taskAt } from './markdown.ts'
import { plainClicks } from './plain-clicks.ts'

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
    box.textContent = this.checked ? '[x]' : '[ ]'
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

// A plain click on a box swaps its one character as the human's change
export const taskClicks = (): Extension => plainClicks(taskUnder, (view, task) => view.dispatch({
  changes: { from: task.at, to: task.at + 1, insert: task.checked ? ' ' : 'x' },
  // A caret placed after a closing marker stays there
  effects: placeCaret.of(view.state.selection.main.head),
  annotations: isolateHistory.of('full'),
  userEvent: 'input.task',
}))

// What a box is named by: its task's own words, or Task with none
export function taskLabel(state: EditorState, at: number): string {
  const task = taskAt(syntaxTree(state), state.doc, at)
  const words = task === null ? '' : state.doc.sliceString(task.to, state.doc.lineAt(task.to).to).trim()
  return words === '' ? 'Task' : words
}

// A box is named by its task's text, so a reader hears which task it turns and its state from aria-checked
export const taskLabels = (): Extension => ViewPlugin.fromClass(class {
  // On every update, since a plugin's marks come as an effect with no change to the text
  update(update: ViewUpdate): void {
    const { view } = update
    view.requestMeasure({
      read: () => [...view.contentDOM.querySelectorAll<HTMLElement>('.cm-hetu-task')].map(box => ({ box, label: taskLabel(view.state, view.posAtDOM(box)) })),
      write: named => {
        for (const { box, label } of named) if (box.getAttribute('aria-label') !== label) box.setAttribute('aria-label', label)
      },
    })
  }
})
