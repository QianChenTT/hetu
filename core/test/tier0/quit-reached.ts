// How far a quit got, for one that hung: marks main writes as it goes and what hetu's log holds of the stop. The words
// name steps only, so a public log may print them
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication } from 'playwright'
import { logged } from './log.ts'

const marksIn = (data: string) => path.join(data, 'quit-marks.txt')

// Asks main for the quit as app.quit() does and answers with main's time then. The marks go first, in the same call,
// into a file opened once and written at once, so what main reached can be read after it is killed. A mark that can't be
// written is left out and the quit goes on
export const askQuit = (app: ElectronApplication, data: string): Promise<number> => app.evaluate(({ app }, file) => {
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
  app.once('before-quit', () => mark('begun'))
  const exit = app.exit
  app.exit = code => {
    mark('done')
    exit.call(app, code)
  }
  process.once('exit', () => mark('ending'))
  const at = Date.now()
  setTimeout(() => app.quit(), 0)
  return at
}, marksIn(data))

export const REACHED = {
  nothing: 'main never took the quit',
  asked: 'main took the quit and never began it',
  begun: 'hetu began to quit and logged no stop',
  stopping: 'hetu was stopping its plugins',
  stopped: 'hetu had stopped its plugins and was not done',
  done: 'hetu was done and its process did not end',
  ending: 'its process said it ends and stayed',
} as const

// The last step reached, with how long after the quit was asked for main wrote it. The log's steps have no time here
export async function quitReached(data: string): Promise<string> {
  const text = await readFile(marksIn(data), 'utf8').catch(() => '')
  const marks = new Map(text.split('\n').slice(0, -1).map(line => [line.split(' ')[1]!, Number(line.split(' ')[0])]))
  const asked = marks.get('asked')
  if (asked === undefined) return REACHED.nothing
  const after = (name: 'begun' | 'done' | 'ending') => `${REACHED[name]}, ${marks.get(name)! - asked} ms after it was asked`
  if (marks.has('ending')) return after('ending')
  if (marks.has('done')) return after('done')
  if (!marks.has('begun')) return REACHED.asked
  // This run's records alone, from its last boot
  const events = (await logged(data)).map(record => record.event)
  const stop = events.indexOf('core.stopping', events.lastIndexOf('boot.check') + 1)
  if (stop === -1) return after('begun')
  // The modules close once every plugin stopped
  return events.includes('module.state', stop) ? REACHED.stopped : REACHED.stopping
}
