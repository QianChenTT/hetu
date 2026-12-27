import { insertBlankLine } from '@codemirror/commands'
import type { StateCommand } from '@codemirror/state'

// Mod+Enter: an empty line below the line the selection ends on, and the selected text stays. CodeMirror's command puts the
// line there too. But when the selection starts on an empty line it also clears everything from that line on, the selected text
// with it, as it takes all of that for white space on one line. So it is asked as if only a caret stood at the selection's end
// (EP-19.99)
export const lineBelow: StateCommand = ({ state, dispatch }) => {
  const { main } = state.selection
  if (main.empty) return insertBlankLine({ state, dispatch })
  return insertBlankLine({
    state: state.update({ selection: { anchor: main.to } }).state,
    dispatch: tr => dispatch(state.update({ changes: tr.changes, selection: tr.newSelection, scrollIntoView: true, userEvent: 'input' })),
  })
}
