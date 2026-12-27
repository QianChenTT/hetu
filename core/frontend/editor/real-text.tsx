// Real text in the core layer: a note's text as it is, over the editor's box and left open while the human works around
// it. Drawn as text, in fixed styles no theme reaches
import { Dialog } from '../ui/dialog.tsx'
import type { RawView } from './raw.ts'

type RealTextProps = { view: RawView, pick: (path: string | null) => void, open: boolean, onClose: () => void }

export function RealTextBody({ view, pick, onClose }: Omit<RealTextProps, 'open'>) {
  return (
    <>
      <header>
        <span id="raw-label" className="badge">Real text</span><span id="raw-title">{view.title}</span>
        <label>
          {'Written last '}
          <select id="raw-recent" value={view.pick ?? ''} onChange={({ target }) => pick(target.value === '' ? null : target.value)}>
            {['', ...view.recent].map(path => <option key={path} value={path}>{path === '' ? '(the note in the editor)' : path}</option>)}
          </select>
        </label>
        <button id="raw-close" type="button" onClick={onClose}>Close</button>
      </header>
      <pre id="raw-text">{view.text}</pre>
    </>
  )
}

export function RealText({ open, ...shown }: RealTextProps) {
  const { onClose, view } = shown
  return (
    <Dialog name="real-text" id="raw" label="Real text" modal={false} keepsOnOutsidePress focus="box" returnFocus="page" open={open} onClose={onClose} style={view.box}>
      <RealTextBody {...shown} />
    </Dialog>
  )
}
