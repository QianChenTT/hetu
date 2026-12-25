// Required with -r before main in one e2e run from the source. The plugin folder's scan, which goes on behind the editor,
// waits for a quit and then throws, so the start fails once the quit started. scanHeld says it waits. What the OS's
// error box was asked to say goes to stderr. The stand-in then blocks main as the real one does until somebody closes
// it, past the quit's own 5 s
const { app, dialog } = require('electron')
const promises = require('node:fs/promises')
const { syncBuiltinESMExports } = require('node:module')

const BOX_OPEN_MS = 6_000

globalThis.scanHeld = false
dialog.showErrorBox = (title, why) => {
  process.stderr.write(`error box: ${title}: ${why}\n`)
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, BOX_OPEN_MS)
}

const quitting = new Promise(resolve => app.prependOnceListener('before-quit', resolve))
// In place before main freezes the built-ins. The scan sorts the ids it found outside its own try
let armed = false
const sort = Array.prototype.sort
Array.prototype.sort = function (...args) {
  if (armed && this.includes('fails-late')) {
    armed = false
    throw new Error('the scan failed late')
  }
  return sort.apply(this, args)
}
const { readdir } = promises
promises.readdir = async (dir, ...rest) => {
  const found = await readdir(dir, ...rest)
  if (/[\\/]plugins$/.test(String(dir)) && found.some(entry => (entry.name ?? entry) === 'fails-late')) {
    globalThis.scanHeld = true
    await quitting
    armed = true
  }
  return found
}
syncBuiltinESMExports()
