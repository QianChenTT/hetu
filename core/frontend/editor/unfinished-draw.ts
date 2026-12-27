import { Prec } from '@codemirror/state'
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'

// CodeMirror takes a line it hasn't drawn for one of full height. Where many lines in a row turn out to have none, as when
// a plugin hides each of them, it draws and measures again a few times and then gives up, with the last lines and heights it
// measured never drawn (@codemirror/view 6.43.15 to 6.44.5, "Viewport failed to stabilize"). Nothing asks it to go on, so
// text on screen stays blank and a click or drag there may throw. Here an update makes it draw them, which has it measure
// again by the next frame, until what it measured last is drawn. A key or a click may have asked for the measure and then
// moves the caret in the state it read before, so the update carries no transaction and leaves the state as it is. It comes
// at once, since what asked goes on to read the lines drawn

// Keys held for another key, a dead key and one an IME takes
const typing = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'Dead', 'Process'])

// A key whose command may read where lines are, any but those that only type. A character typed with Option comes with Alt
// down and one typed with AltGr with neither Ctrl nor Alt, on Windows too
const readsLines = (event: KeyboardEvent) =>
  !event.isComposing && !typing.has(event.key) && (event.key.length > 1 || event.ctrlKey || event.metaKey)

const unfinished = ViewPlugin.define(view => {
  const measuredNow = () => `${view.viewport.from} ${view.viewport.to} ${view.contentHeight}`
  // The viewport and height of the last draw, and those left undrawn since a measure last ended with its own drawn
  let drawn = measuredNow()
  const left = new Set<string>()
  let drawing = false
  // How many draws it took up again
  let draws = 0
  return {
    // CodeMirror draws right after it updates its plugins
    update({ docChanged, transactions }: ViewUpdate) {
      drawn = measuredNow()
      if (docChanged || transactions.some(tr => tr.effects.length > 0)) left.clear()
    },
    // After CodeMirror's update or measure. What is left undrawn a second time goes back and forth and would never be done,
    // so it stays as CodeMirror left it
    goOn(measured: boolean) {
      if (drawing) return
      const now = measuredNow()
      if (now === drawn) {
        if (measured) left.clear()
        return
      }
      if (left.has(now)) return
      left.add(now)
      drawing = true
      draws++
      try {
        view.update([])
      } finally {
        drawing = false
      }
      // An update with nothing in it isn't told to the plugins
      drawn = measuredNow()
    },
    // Draws all that is left now. A command that reads twice, as Home does, would find its line moved between by a measure
    finish() {
      for (let before = -1; before !== draws;) {
        before = draws
        // Any read of the layout has CodeMirror do a measure that waits
        view.lineBlockAtHeight(0)
      }
    },
  }
}, {
  // Observers come before the key's command and before CodeMirror finds the place of a press
  eventObservers: {
    keydown(event) {
      if (readsLines(event)) this.finish()
    },
    mousedown() {
      this.finish()
    },
  },
})

// Last of the listeners, so the others hear of the measure before the update it brings. A measure comes with no transaction
export const unfinishedDraw = [unfinished, Prec.lowest(EditorView.updateListener.of(({ view, transactions }) => view.plugin(unfinished)?.goOn(transactions.length === 0)))]
