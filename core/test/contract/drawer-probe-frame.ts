import { connect } from '../../sdk/frame.ts'
import { openNext } from './drawer-probe-next.ts'

// The probe's frame script: the frame's SDK as a shipped plugin's frame uses it, held where a test's evaluate reaches
// it, with what the worker posted kept in order and the note a message names to open next asked for
void connect().then(view => {
  const received: unknown[] = []
  view.onMessage(data => {
    received.push(data)
    openNext(data, path => view.open(path))
  })
  Object.assign(globalThis, { probeFrame: { view, received } })
})
