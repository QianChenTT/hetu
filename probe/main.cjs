// EP-88.10 probe: whether event.timeStamp in a page is the time the OS took a click or key, or the time the page got it,
// while main or the page is stuck. A child process posts real OS input at a named moment and says when it did
const { app, BrowserWindow, ipcMain } = require('electron')
const { spawn } = require('node:child_process')
const path = require('node:path')

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const stick = until => { while (Date.now() < until) { /* main does nothing else */ } }
const mac = process.platform === 'darwin'

// The poster, up and waiting before anything sticks. It posts at the epoch ms given and prints when it did
function poster(kind, x, y, at) {
  const [file, args] = mac
    ? [path.join(__dirname, 'post'), [kind, String(x), String(y), String(at)]]
    : ['powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'post.ps1'), kind, String(x), String(y), String(at)]]
  const child = spawn(file, args, { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true })
  let text = ''
  let up = () => {}
  const ready = new Promise(resolve => { up = resolve })
  child.stdout.on('data', chunk => { text += chunk; if (text.includes('READY')) up() })
  const done = new Promise(resolve => child.once('close', () => { up(); resolve(text) }))
  return { ready, done }
}

app.whenReady().then(async () => {
  console.log(`electron ${process.versions.electron} chrome ${process.versions.chrome} ${process.platform} ${process.arch} ${require('node:os').release()}`)
  const window = new BrowserWindow({ x: 100, y: 100, width: 500, height: 400, alwaysOnTop: true, webPreferences: { nodeIntegration: true, contextIsolation: false } })
  await window.loadFile(path.join(__dirname, 'page.html'))
  window.show(); app.focus({ steal: true }); window.focus()
  await wait(1500)
  const got = []
  ipcMain.on('got', (_event, one) => got.push({ ...one, main: Date.now() }))
  // What main itself can read of the same input, and when it heard it
  const heard = []
  window.webContents.on('before-mouse-event', (_event, mouse) => heard.push({ type: mouse.type, at: Date.now() }))
  window.webContents.on('before-input-event', (_event, input) => heard.push({ type: input.type, at: Date.now() }))
  // Where the page sits on the screen, in the poster's units: points on macOS, pixels on Windows
  const { screen } = require('electron')
  const box = window.getContentBounds()
  const middle = { x: box.x + 250, y: box.y + 150 }
  const at = mac ? middle : screen.dipToScreenPoint(middle)
  // [name, main sticks for, page sticks for, the input comes this long after the stall starts]
  const shapes = [['idle', 0, 0, 0], ['main stuck 1 s', 1000, 0, 300], ['main stuck 3 s', 3000, 0, 500], ['page stuck 1 s', 0, 1000, 300], ['both stuck 2 s', 2000, 2000, 500], ['main in 300 ms pieces', 1500, 0, 400, 300]]
  const rows = []
  for (const kind of ['click', 'key']) for (const [name, main, page, after, piece] of shapes) for (let i = 0; i < 5; i++) {
    window.focus()
    const start = Date.now() + (mac ? 700 : 4000)
    const post = poster(kind, at.x, at.y, start + after)
    await post.ready
    if (Date.now() > start - 50) { console.log('poster was late'); await post.done; continue }
    await wait(start - Date.now() - 40)
    if (!window.isFocused()) console.log('the window has no focus')
    got.length = 0; heard.length = 0
    if (page > 0) window.webContents.send('stick', start + page)
    await wait(Math.max(0, start - Date.now()))
    if (main > 0) {
      if (piece === undefined) stick(start + main)
      else for (let end = start + piece; end <= start + main; end += piece) { stick(end); await new Promise(resolve => setImmediate(resolve)) }
    }
    const text = await post.done
    // Past the end of every stall, so an input held back by one is not taken for the next row's
    await wait(Math.max(0, start + Math.max(main, page) - Date.now()) + 700)
    const posted = [...text.matchAll(/POSTED (\d+(?:\.\d+)?)/g)].map(one => Number(one[1]))
    const down = got.find(one => one.type === (kind === 'click' ? 'pointerdown' : 'keydown'))
    const hear = heard.find(one => one.type === (kind === 'click' ? 'mouseDown' : 'keyDown'))
    rows.push({ kind, name, trusted: down?.trusted ?? null, stampLate: down === undefined ? null : +(down.stamp - posted[0]).toFixed(1), mainLate: hear === undefined ? null : +(hear.at - posted[0]).toFixed(1), pageLate: down === undefined ? null : +(down.now - posted[0]).toFixed(1) })
    console.log(JSON.stringify(rows.at(-1)))
  }
  console.log('\nms after the OS input was posted, least to most: the stamp | main heard it | the page got it')
  for (const kind of ['click', 'key']) for (const [name] of shapes) {
    const own = rows.filter(row => row.kind === kind && row.name === name)
    const span = key => { const all = own.map(row => row[key]).filter(value => value !== null).sort((a, b) => a - b); return all.length === 0 ? 'none' : `${all[0]} to ${all.at(-1)}` }
    console.log(`${kind}, ${name}: ${own.filter(row => row.stampLate !== null).length} of ${own.length} came | ${span('stampLate')} | ${span('mainLate')} | ${span('pageLate')}`)
  }
  app.exit(rows.some(row => row.stampLate !== null) ? 0 : 1)
}).catch(err => { console.error(err); app.exit(2) })
