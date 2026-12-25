import { appendFileSync } from 'node:fs'
import path from 'node:path'
import { createHook } from 'node:async_hooks'

// Diagnostic, never merged: when each step of the quit ended, one line each, written at once so the last ones before the
// process ends are there too
let file: string | null = null

export function quitStepsTo(dataDir: string): void {
  file = path.join(dataDir, 'quit-steps.txt')
}

export function quitStep(name: string): void {
  if (file === null) return
  try {
    appendFileSync(file, `${Date.now()} ${name}\n`)
  } catch {
    // A step not written is missing from the log, nothing else
  }
}

// What Node still waits on, by kind, and how long main stood still at a time since the quit was asked
export const pending = () => {
  const kinds: Record<string, number> = {}
  for (const kind of process.getActiveResourcesInfo()) kinds[kind] = (kinds[kind] ?? 0) + 1
  return Object.entries(kinds).map(([kind, count]) => `${kind}=${count}`).join('+')
}
// Where each file operation not over yet was asked for, by the code that asked
const open = new Map<number, string>()
export function watchFiles(): void {
  createHook({
    init: (id, type) => {
      if (type !== 'FSREQCALLBACK' && type !== 'FSREQPROMISE' && type !== 'FILEHANDLECLOSEREQ') return
      const stack = (new Error().stack ?? '').split('\n').slice(2).map(line => line.trim().replace(/^at /, '').replace(/\(?[^( ]*[\\/](?=[^\\/]*$)/, '(')).slice(0, 9)
      open.set(id, `${type}<${stack.join('<')}`)
    },
    after: id => void open.delete(id),
    destroy: id => void open.delete(id),
    promiseResolve: id => void open.delete(id),
  }).enable()
}
export const openFiles = () => [...open.values()].map(each => each.replace(/,/g, ';')).join(' && ') || 'none'
let last = 0
export function watchLag(): void {
  last = Date.now()
  setInterval(() => {
    const now = Date.now()
    if (now - last > 300) quitStep(`main-stood-still-${now - last}`)
    last = now
  }, 50)
}
