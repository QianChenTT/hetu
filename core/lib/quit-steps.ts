import { appendFileSync } from 'node:fs'
import path from 'node:path'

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
let last = 0
export function watchLag(): void {
  last = Date.now()
  setInterval(() => {
    const now = Date.now()
    if (now - last > 300) quitStep(`main-stood-still-${now - last}`)
    last = now
  }, 50)
}
