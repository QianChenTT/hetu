// Required with -r before main in one e2e run from the source. Once main listens for a second start, one comes at
// once, while the core is still starting, as a second launch of hetu does then. secondStart holds how many windows
// were open then and afterSecond how many the second start left open
const { app, BrowserWindow } = require('electron')

const on = app.on.bind(app)
app.on = (name, listener) => {
  const out = on(name, listener)
  if (name === 'second-instance') {
    setImmediate(() => {
      globalThis.secondStart = BrowserWindow.getAllWindows().length
      app.emit('second-instance', {}, [], '', null)
      globalThis.afterSecond = BrowserWindow.getAllWindows().length
    })
  }
  return out
}
