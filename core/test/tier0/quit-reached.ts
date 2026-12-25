// How far a quit got, for one that hung: marks main writes as it goes and what hetu's log holds of the stop. The words
// name steps only, so a public log may print them
import { readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication } from 'playwright'
import { logged, stampOf } from './log.ts'

const marksIn = (data: string) => path.join(data, 'quit-marks.txt')

// Asks main for the quit as app.quit() does and answers with main's time then. The marks go first, in the same call,
// into a file opened once and written at once, so what main reached can be read after it is killed. A mark that can't be
// written is left out and the quit goes on. The marks of an earlier run of the data folder go before main is asked, so
// they are never taken for this quit's
export async function askQuit(app: ElectronApplication, data: string): Promise<number> {
  await rm(marksIn(data), { force: true }).catch(() => {
    // Main empties the file with its first mark
  })
  return app.evaluate(markAndQuit, marksIn(data))
}

// Runs in main, so it takes all it needs as arguments
const markAndQuit = ({ app }: typeof import('electron'), file: string) => {
  const { openSync, writeSync } = process.getBuiltinModule('node:fs')
  let marks: number | null = null
  const mark = (name: string) => {
    try {
      marks ??= openSync(file, 'w')
      writeSync(marks, `${Date.now()} ${name}\n`)
    } catch {
      // Left out, as said above
    }
  }
  mark('asked')
  // Ahead of hetu's own listener, which may hang
  app.prependOnceListener('before-quit', () => mark('begun'))
  const exit = app.exit
  app.exit = code => {
    mark('done')
    exit.call(app, code)
  }
  process.once('exit', () => mark('ending'))
  const at = Date.now()
  setTimeout(() => app.quit(), 0)
  return at
}

export const REACHED = {
  unread: 'how far is not known, its marks could not be read',
  nothing: 'main left no mark of the quit',
  asked: 'main took the quit and left no mark of beginning it',
  begun: 'hetu began to quit and logged no stop',
  unlogged: 'hetu began to quit and its log could not be read',
  stopping: 'hetu was stopping its plugins and logged no end of that',
  stopped: 'hetu had stopped its plugins and left no mark of being done',
  done: 'hetu was done and its process did not end',
  ending: 'its process said it ends and stayed',
} as const
// A step main marked says when, counted from the ask, so a main busy at first shows in it
const timed = (words: string, ms: number | string) => `${words}, ${ms} ms after it was asked`
// Every answer quitReached can give, as the public log's filter reads it
export const REACHED_WORDS = `(?:${[
  ...Object.values(REACHED), ...[REACHED.begun, REACHED.done, REACHED.ending].map(words => timed(words, '\\d+')),
].join('|')})`

// The last step of the quit asked for at asked, in the run launched at launched. It never throws, so a hung quit fails its test whatever can be read
export async function quitReached(data: string, launched: number, asked: number): Promise<string> {
  const text = await readFile(marksIn(data), 'utf8').catch((err: NodeJS.ErrnoException) => (err.code === 'ENOENT' ? '' : null))
  if (text === null) return REACHED.unread
  const marks = new Map(text.split('\n').slice(0, -1).map(line => [line.split(' ')[1]!, Number(line.split(' ')[0])]))
  for (const name of ['ending', 'done'] as const) if (marks.has(name)) return timed(REACHED[name], marks.get(name)! - asked)
  if (!marks.has('begun')) return marks.has('asked') ? REACHED.asked : REACHED.nothing
  const records = await logged(data).catch(() => null)
  if (records === null) return REACHED.unlogged
  // The data folder's earlier runs stopped too. This one may have before the ask, by a quit a test began with its keys
  const since = records.filter(record => Date.parse(stampOf(record)) >= launched)
  // The modules close once every plugin stopped, and one that fails or is switched off meanwhile names another reason
  if (since.some(record => record.event === 'module.state' && record.reason === 'shutdown')) return REACHED.stopped
  return since.some(record => record.event === 'core.stopping') ? REACHED.stopping : timed(REACHED.begun, marks.get('begun')! - asked)
}
