import { connect } from '../../sdk/frame.ts'
import { openThen } from './drawer-probe-then.ts'

// The probe's frame script: the frame's SDK as a shipped plugin's frame uses it, held where a test's evaluate reaches
// it, with what the worker posted kept in order
void connect().then(view => {
  const received: unknown[] = []
  view.onMessage(data => {
    received.push(data)
    openThen(data, path => view.open(path))
  })
  Object.assign(globalThis, { probeFrame: { view, received } })
})
