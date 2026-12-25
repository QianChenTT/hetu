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
